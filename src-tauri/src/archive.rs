//! Archives read as folders: zip and its jar/war/ear variants, read-only.
//!
//! A path inside an archive is written like a path inside a folder: `x/a.zip/dir/file`
//! (or with `\` separators). Folder Compare lists an archive through [`Archive::children`];
//! file views open a member through [`resolve`], which unpacks it to a temporary cache.

use crate::folder::Meta;
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::hash::{Hash, Hasher};
use std::io::{self, Read};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

/// File extensions opened as zip archives.
pub const ZIP_EXTS: &[&str] = &["zip", "jar", "war", "ear"];

/// Opened archives kept in memory; the oldest is dropped beyond this.
const CACHE_LIMIT: usize = 16;

/// Whether a file name has an archive extension.
pub fn has_archive_ext(name: &str) -> bool {
    Path::new(name).extension().and_then(|e| e.to_str()).is_some_and(|e| ZIP_EXTS.iter().any(|x| x.eq_ignore_ascii_case(e)))
}

/// Whether `p` is an archive file this build can read as a folder.
pub fn is_archive(p: &Path) -> bool {
    p.file_name().and_then(|n| n.to_str()).is_some_and(has_archive_ext) && p.is_file()
}

/// The error for writing into an archive.
pub fn read_only_error(path: &str) -> io::Error {
    io::Error::new(io::ErrorKind::PermissionDenied, format!("{path} is inside an archive, and archives are read-only"))
}

/// A zip archive's member tree.
#[derive(Debug)]
pub struct Archive {
    pub path: PathBuf,
    /// Folder path inside the archive ("" = root) -> its entries.
    dirs: HashMap<String, Vec<(String, Meta)>>,
    /// File path inside the archive -> index of its zip entry.
    files: HashMap<String, usize>,
}

fn zip_error(path: &Path, e: zip::result::ZipError) -> io::Error {
    match e {
        zip::result::ZipError::Io(e) => e,
        e => io::Error::new(io::ErrorKind::InvalidData, format!("{}: {e}", path.display())),
    }
}

/// Local DOS time of a zip entry, in milliseconds since the epoch.
fn entry_time(t: zip::DateTime) -> Option<i64> {
    use chrono::TimeZone;
    let d = chrono::NaiveDate::from_ymd_opt(t.year().into(), t.month().into(), t.day().into())?;
    let dt = d.and_hms_opt(t.hour().into(), t.minute().into(), t.second().into())?;
    chrono::Local.from_local_datetime(&dt).earliest().map(|x| x.timestamp_millis())
}

/// A member name as a `/`-separated relative path; None for names that would escape the archive.
fn member_rel(name: &Path) -> Option<String> {
    let parts: Option<Vec<String>> = name
        .components()
        .map(|c| match c {
            Component::Normal(s) => Some(s.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect();
    parts.filter(|p| !p.is_empty()).map(|p| p.join("/"))
}

impl Archive {
    pub fn open(path: &Path) -> io::Result<Archive> {
        let mut zip = zip::ZipArchive::new(fs::File::open(path)?).map_err(|e| zip_error(path, e))?;
        let mut tree: BTreeMap<String, BTreeMap<String, Meta>> = BTreeMap::new();
        tree.insert(String::new(), BTreeMap::new());
        let mut files = HashMap::new();
        // Adds a folder and its parents, keeping the time of an explicit folder entry.
        fn add_dir(tree: &mut BTreeMap<String, BTreeMap<String, Meta>>, rel: &str, modified: Option<i64>) {
            let (parent, name) = rel.rsplit_once('/').unwrap_or(("", rel));
            if !parent.is_empty() {
                add_dir(tree, parent, None);
            }
            let entry = tree.entry(parent.to_string()).or_default().entry(name.to_string()).or_insert_with(|| Meta { is_dir: true, ..Meta::default() });
            entry.is_dir = true;
            if modified.is_some() {
                entry.modified = modified;
            }
            tree.entry(rel.to_string()).or_default();
        }
        for i in 0..zip.len() {
            let f = zip.by_index_raw(i).map_err(|e| zip_error(path, e))?;
            let Some(rel) = f.enclosed_name().and_then(|n| member_rel(&n)) else { continue };
            let modified = f.last_modified().and_then(entry_time);
            if f.is_dir() {
                add_dir(&mut tree, &rel, modified);
                continue;
            }
            let (parent, name) = rel.rsplit_once('/').unwrap_or(("", &rel));
            if !parent.is_empty() {
                add_dir(&mut tree, parent, None);
            }
            let meta = Meta { is_dir: false, len: f.size(), modified, crc: Some(f.crc32()), protected: false };
            tree.entry(parent.to_string()).or_default().insert(name.to_string(), meta);
            files.insert(rel, i);
        }
        let dirs = tree.into_iter().map(|(k, v)| (k, v.into_iter().collect())).collect();
        Ok(Archive { path: path.to_path_buf(), dirs, files })
    }

    /// Entries of a folder inside the archive ("" = root).
    pub(crate) fn children(&self, rel: &str) -> Option<&[(String, Meta)]> {
        self.dirs.get(rel).map(|v| v.as_slice())
    }

    pub fn is_dir(&self, rel: &str) -> bool {
        self.dirs.contains_key(rel)
    }

    /// Facts about a member, or None when the archive has no such path.
    pub(crate) fn meta(&self, rel: &str) -> Option<Meta> {
        let (parent, name) = rel.rsplit_once('/').unwrap_or(("", rel));
        self.children(parent)?.iter().find(|(n, _)| n == name).map(|(_, m)| m.clone())
    }

    /// The unpacked bytes of a file inside the archive.
    pub fn read(&self, rel: &str) -> io::Result<Vec<u8>> {
        let index = *self.files.get(rel).ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, format!("{rel} not found in {}", self.path.display())))?;
        let mut zip = zip::ZipArchive::new(fs::File::open(&self.path)?).map_err(|e| zip_error(&self.path, e))?;
        let mut f = zip.by_index(index).map_err(|e| zip_error(&self.path, e))?;
        let mut out = Vec::with_capacity(f.size().min(1 << 26) as usize);
        f.read_to_end(&mut out)?;
        Ok(out)
    }
}

type Stamp = (u64, Option<i64>);

fn stamp(p: &Path) -> io::Result<Stamp> {
    let m = fs::metadata(p)?;
    Ok((m.len(), crate::fileio::modified_ms(&m)))
}

fn cache() -> &'static Mutex<Vec<(PathBuf, Stamp, Arc<Archive>)>> {
    static CACHE: OnceLock<Mutex<Vec<(PathBuf, Stamp, Arc<Archive>)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(Vec::new()))
}

/// Opens an archive, reusing the listing of one opened before when the file is unchanged.
pub fn cached(p: &Path) -> io::Result<Arc<Archive>> {
    let st = stamp(p)?;
    {
        let c = cache().lock().unwrap_or_else(|e| e.into_inner());
        if let Some((_, _, a)) = c.iter().find(|(path, s, _)| path == p && *s == st) {
            return Ok(a.clone());
        }
    }
    let a = Arc::new(Archive::open(p)?);
    let mut c = cache().lock().unwrap_or_else(|e| e.into_inner());
    c.retain(|(path, _, _)| path != p);
    if c.len() >= CACHE_LIMIT {
        c.remove(0);
    }
    c.push((p.to_path_buf(), st, a.clone()));
    Ok(a)
}

/// Splits a path to an item inside an archive into the archive file and the `/`-separated
/// path inside it ("" for the archive itself). None when the path is not inside an archive.
pub fn split(path: &str) -> Option<(PathBuf, String)> {
    let p = Path::new(path);
    if p.exists() && !is_archive(p) {
        return None;
    }
    // `\` separates folders inside archives too, also where it is not a path separator.
    let norm = if cfg!(windows) { path.to_string() } else { path.replace('\\', "/") };
    let p = Path::new(&norm);
    p.ancestors().find(|a| !a.as_os_str().is_empty() && a.is_file()).filter(|a| is_archive(a)).map(|a| {
        let rel = p.strip_prefix(a).ok().and_then(member_rel).unwrap_or_default();
        (a.to_path_buf(), rel)
    })
}

/// Whether `path` names an item inside an archive (not the archive file itself).
pub fn is_member(path: &str) -> bool {
    split(path).is_some_and(|(_, rel)| !rel.is_empty())
}

/// Folder holding unpacked members of one version of an archive.
fn unpack_dir(archive: &Path, st: Stamp) -> PathBuf {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    (archive, st).hash(&mut h);
    std::env::temp_dir().join("comparecraft-archives").join(format!("{:016x}", h.finish()))
}

/// The path to read for `path`: unchanged, or for a file inside an archive, a copy of it
/// unpacked to a temporary folder (reused while the archive is unchanged).
pub fn resolve(path: &str) -> io::Result<PathBuf> {
    let Some((archive, rel)) = split(path).filter(|(_, rel)| !rel.is_empty()) else { return Ok(PathBuf::from(path)) };
    let a = cached(&archive)?;
    let meta = a.meta(&rel).ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, format!("{path} not found")))?;
    if meta.is_dir {
        return Err(io::Error::other(format!("{path} is a folder")));
    }
    let out = unpack_dir(&archive, stamp(&archive)?).join(&rel);
    if fs::metadata(&out).is_ok_and(|m| m.len() == meta.len) {
        return Ok(out);
    }
    if let Some(parent) = out.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = out.with_extension(format!("part{}", std::process::id()));
    fs::write(&tmp, a.read(&rel)?)?;
    fs::rename(&tmp, &out)?;
    Ok(out)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::io::Write;

    /// Writes a zip with the given (name, contents) members; a name ending in `/` is a folder.
    pub(crate) fn write_zip(path: &Path, members: &[(&str, &[u8])]) {
        let mut z = zip::ZipWriter::new(fs::File::create(path).unwrap());
        let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        for (name, data) in members {
            if let Some(dir) = name.strip_suffix('/') {
                z.add_directory(dir, opts).unwrap();
            } else {
                z.start_file(*name, opts).unwrap();
                z.write_all(data).unwrap();
            }
        }
        z.finish().unwrap();
    }

    #[test]
    fn lists_members_as_folders() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("a.jar");
        write_zip(&p, &[("META-INF/", b""), ("META-INF/MANIFEST.MF", b"Manifest-Version: 1.0\n"), ("com/x/A.class", b"\xca\xfe"), ("../evil.txt", b"x"), ("top.txt", b"top")]);
        let a = Archive::open(&p).unwrap();
        let names = |rel: &str| a.children(rel).unwrap().iter().map(|(n, m)| format!("{n}{}", if m.is_dir { "/" } else { "" })).collect::<Vec<_>>();
        assert_eq!(names(""), ["META-INF/", "com/", "top.txt"]);
        assert_eq!(names("com"), ["x/"]);
        assert_eq!(names("com/x"), ["A.class"]);
        let m = a.meta("top.txt").unwrap();
        assert_eq!((m.len, m.crc), (3, Some(crc32fast::hash(b"top"))));
        assert!(m.modified.is_some());
        assert_eq!(a.read("com/x/A.class").unwrap(), b"\xca\xfe");
        assert!(a.read("evil.txt").is_err());
    }

    #[test]
    fn splits_and_resolves_member_paths() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("b.zip");
        write_zip(&p, &[("dir/f.txt", b"hello\n")]);
        let ps = p.to_string_lossy().into_owned();
        assert_eq!(split(&ps), Some((p.clone(), String::new())));
        assert_eq!(split(&format!("{ps}/dir/f.txt")), Some((p.clone(), "dir/f.txt".into())));
        assert_eq!(split(&format!("{ps}\\dir\\f.txt")), Some((p.clone(), "dir/f.txt".into())));
        assert!(split(&d.path().join("nope/x.txt").to_string_lossy()).is_none());
        assert!(is_member(&format!("{ps}/dir")));
        assert!(!is_member(&ps));
        let out = resolve(&format!("{ps}/dir/f.txt")).unwrap();
        assert_eq!(fs::read(&out).unwrap(), b"hello\n");
        assert_eq!(resolve(&format!("{ps}/dir/f.txt")).unwrap(), out);
        assert!(resolve(&format!("{ps}/dir")).is_err());
        assert!(resolve(&format!("{ps}/missing.txt")).is_err());
        assert_eq!(resolve(&ps).unwrap(), p);
    }

    #[test]
    fn file_views_read_members_read_only() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("c.war");
        write_zip(&p, &[("WEB-INF/web.xml", b"<web-app/>\n"), ("img/x.bin", b"\0\x01\x02")]);
        let member = |rel: &str| format!("{}/{rel}", p.to_string_lossy());
        let t = crate::fileio::load_text(&member("WEB-INF/web.xml")).unwrap();
        assert_eq!((t.lines.as_slice(), t.read_only), (["<web-app/>".to_string()].as_slice(), true));
        let info = crate::fileio::path_info(&member("WEB-INF/web.xml"));
        assert_eq!((info.exists, info.is_dir, info.size, info.kind.as_str()), (true, false, 11, "text"));
        let dir = crate::fileio::path_info(&member("WEB-INF"));
        assert_eq!((dir.exists, dir.is_dir, dir.kind.as_str()), (true, true, "folder"));
        assert!(!crate::fileio::path_info(&member("nope.txt")).exists);
        assert_eq!(crate::fileio::path_info(&member("img/x.bin")).kind, "hex");
        assert_eq!(crate::hex::read_bytes(&member("img/x.bin"), 1, 10).unwrap(), [1, 2]);
        let err = crate::fileio::save_text(&member("WEB-INF/web.xml"), &["x".into()], "UTF-8", false, "LF", true, None).unwrap_err();
        assert!(err.to_string().contains("read-only"));
        assert_eq!(Archive::open(&p).unwrap().read("WEB-INF/web.xml").unwrap(), b"<web-app/>\n");
    }
}
