//! Archives read as folders, read-only: zip (and jar, war, ear), tar (plain or compressed
//! with gzip, bzip2, xz or zstd), 7z, RAR, Debian packages, and single files compressed with
//! gzip, bzip2, xz or zstd.
//!
//! A path inside an archive is written like a path inside a folder: `x/a.zip/dir/file`
//! (or with `\` separators). Folder Compare lists an archive through [`Archive::children`];
//! file views open a member through [`resolve`], which unpacks it to a temporary cache.
//!
//! Zip archives can also be changed: [`update_zip`] rewrites one with items added, replaced
//! or removed. Folder Compare does that only for copies and deletes the user confirmed.
//!
//! Zip entries are read one at a time. Tar and compressed files have no index to jump to,
//! and 7z and RAR archives are usually solid, so the first read of those unpacks the whole
//! archive once; later reads come from that copy.

use crate::folder::Meta;
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::hash::{Hash, Hasher};
use std::io::{self, BufReader, Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

/// Compression around a tar archive or a single file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Codec {
    None,
    Gzip,
    Bzip2,
    Xz,
    Zstd,
}

/// How an archive file is read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    Zip,
    Tar(Codec),
    /// One compressed file, shown as a folder holding it.
    Single(Codec),
    SevenZ,
    Rar,
    /// A Debian package: an `ar` archive whose `control.tar.*` and `data.tar.*` members are
    /// shown as the folders `control` and `data`.
    Deb,
}

/// Archive types: settings id, format and default name masks (Options › Archive Types).
pub const TYPES: &[(&str, Format, &str)] = &[
    ("zip", Format::Zip, "*.zip;*.jar;*.war;*.ear"),
    ("tar", Format::Tar(Codec::None), "*.tar"),
    ("tar-gz", Format::Tar(Codec::Gzip), "*.tar.gz;*.tgz"),
    ("tar-bz2", Format::Tar(Codec::Bzip2), "*.tar.bz2;*.tbz2;*.tbz"),
    ("tar-xz", Format::Tar(Codec::Xz), "*.tar.xz;*.txz"),
    ("tar-zst", Format::Tar(Codec::Zstd), "*.tar.zst;*.tzst"),
    ("7z", Format::SevenZ, "*.7z"),
    ("rar", Format::Rar, "*.rar"),
    ("deb", Format::Deb, "*.deb;*.udeb;*.ddeb"),
    ("gz", Format::Single(Codec::Gzip), "*.gz"),
    ("bz2", Format::Single(Codec::Bzip2), "*.bz2"),
    ("xz", Format::Single(Codec::Xz), "*.xz"),
    ("zst", Format::Single(Codec::Zstd), "*.zst"),
];

/// Opened archives kept in memory; the oldest is dropped beyond this.
const CACHE_LIMIT: usize = 16;

type MaskTable = Vec<(Format, String)>;

/// Name masks in use, set by [`configure`]; the defaults of [`TYPES`] until then.
fn masks() -> &'static std::sync::RwLock<MaskTable> {
    static MASKS: OnceLock<std::sync::RwLock<MaskTable>> = OnceLock::new();
    MASKS.get_or_init(|| std::sync::RwLock::new(mask_table(&serde_json::Value::Null)))
}

/// The mask table for an `archiveTypes` settings object (type id -> `;`-separated masks);
/// types it leaves out keep their default masks.
fn mask_table(types: &serde_json::Value) -> MaskTable {
    TYPES
        .iter()
        .flat_map(|&(id, format, default)| {
            let masks = types.get(id).and_then(|v| v.as_str()).unwrap_or(default);
            masks.split(';').map(str::trim).filter(|m| !m.is_empty()).map(move |m| (format, m.to_ascii_lowercase())).collect::<Vec<_>>()
        })
        .collect()
}

/// Uses the archive masks of the application settings (their `archiveTypes` object).
pub fn configure(settings: &serde_json::Value) {
    let table = mask_table(settings.get("archiveTypes").unwrap_or(&serde_json::Value::Null));
    *masks().write().unwrap_or_else(|e| e.into_inner()) = table;
    cache().lock().unwrap_or_else(|e| e.into_inner()).clear();
}

/// Length of the archive part at the end of `name` for a mask: the literal after a leading `*`
/// (`*.tar.gz`), or else the last extension.
fn suffix_len(mask: &str, name: &str) -> usize {
    match mask.strip_prefix('*').filter(|rest| !rest.contains(['*', '?'])) {
        Some(rest) => rest.len(),
        None => name.rfind('.').map_or(0, |dot| name.len() - dot),
    }
}

/// The archive format a file name stands for, with the length of its archive suffix. Of the
/// masks that match, the longest wins, so `*.tar.gz` beats `*.gz`. A name that is only the
/// suffix (`.gz`) is no archive.
fn suffix_of(name: &str) -> Option<(Format, usize)> {
    suffix_in(&masks().read().unwrap_or_else(|e| e.into_inner()), name)
}

fn suffix_in(table: &MaskTable, name: &str) -> Option<(Format, usize)> {
    table
        .iter()
        .filter(|(_, m)| crate::folder::glob_match(m, name))
        .map(|(f, m)| (*f, m.len(), suffix_len(m, name)))
        .filter(|&(_, _, len)| name.len() > len)
        .max_by_key(|&(_, mask_len, _)| mask_len)
        .map(|(f, _, len)| (f, len))
}

/// The archive format a file name stands for.
pub fn format_of(name: &str) -> Option<Format> {
    suffix_of(name).map(|(f, _)| f)
}

/// Whether a file name has an archive extension.
pub fn has_archive_ext(name: &str) -> bool {
    suffix_of(name).is_some()
}

/// Whether `p` is an archive file this build can read as a folder.
pub fn is_archive(p: &Path) -> bool {
    p.file_name().and_then(|n| n.to_str()).is_some_and(has_archive_ext) && p.is_file()
}

/// Whether items inside this archive file can be written (zip archives only).
pub fn is_writable(p: &Path) -> bool {
    p.file_name().and_then(|n| n.to_str()).and_then(format_of) == Some(Format::Zip)
}

/// The error for writing into an archive.
pub fn read_only_error(path: &str) -> io::Error {
    io::Error::new(io::ErrorKind::PermissionDenied, format!("{path} is inside an archive, and archives are read-only"))
}

/// An archive's member tree.
#[derive(Debug)]
pub struct Archive {
    pub path: PathBuf,
    pub format: Format,
    /// Folder path inside the archive ("" = root) -> its entries.
    dirs: HashMap<String, Vec<(String, Meta)>>,
    /// File path inside the archive -> index of its zip entry (0 for other formats).
    files: HashMap<String, usize>,
    /// Folder the whole archive was unpacked to (tar and compressed files), once read.
    unpacked: OnceLock<Result<PathBuf, String>>,
}

fn zip_error(path: &Path, e: zip::result::ZipError) -> io::Error {
    match e {
        zip::result::ZipError::Io(e) => e,
        e => io::Error::new(io::ErrorKind::InvalidData, format!("{}: {e}", path.display())),
    }
}

fn data_error(path: &Path, e: impl std::fmt::Display) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, format!("{}: {e}", path.display()))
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
        .filter(|c| !matches!(c, Component::CurDir))
        .map(|c| match c {
            Component::Normal(s) => Some(s.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect();
    parts.filter(|p| !p.is_empty()).map(|p| p.join("/"))
}

/// Milliseconds since the epoch of a system time.
fn system_ms(t: std::time::SystemTime) -> Option<i64> {
    let ms = match t.duration_since(std::time::UNIX_EPOCH) {
        Ok(d) => i64::try_from(d.as_millis()).ok()?,
        Err(e) => -i64::try_from(e.duration().as_millis()).ok()?,
    };
    Some(ms)
}

/// The decompressed stream of a file or other stream.
fn decoder<'a>(codec: Codec, r: impl Read + 'a) -> io::Result<Box<dyn Read + 'a>> {
    let r = BufReader::new(r);
    Ok(match codec {
        Codec::None => Box::new(r),
        Codec::Gzip => Box::new(flate2::bufread::MultiGzDecoder::new(r)),
        Codec::Bzip2 => Box::new(bzip2::bufread::MultiBzDecoder::new(r)),
        Codec::Xz => Box::new(lzma_rust2::XzReader::new(r, true)),
        Codec::Zstd => Box::new(ruzstd::decoding::StreamingDecoder::new(r).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?),
    })
}

/// The codec of a Debian package's inner tar, from what follows `.tar` in its member name.
fn deb_codec(ext: &str) -> Option<Codec> {
    match ext {
        "" => Some(Codec::None),
        ".gz" => Some(Codec::Gzip),
        ".bz2" => Some(Codec::Bzip2),
        ".xz" => Some(Codec::Xz),
        ".zst" => Some(Codec::Zstd),
        _ => None,
    }
}

/// A decimal field of an `ar` member header.
fn ar_number(field: &[u8]) -> Option<u64> {
    std::str::from_utf8(field).ok()?.trim().parse().ok()
}

/// Walks a Debian package in order. `visit` gets each item's path, its time and, for a file,
/// its size and contents (None for a folder). The `control.tar.*` and `data.tar.*` members
/// are unpacked into the folders `control` and `data`; other members are files at the top.
fn deb_walk(path: &Path, mut visit: impl FnMut(&str, Option<i64>, Option<(u64, &mut dyn Read)>) -> io::Result<()>) -> io::Result<()> {
    let mut r = BufReader::new(fs::File::open(path)?);
    let mut magic = [0u8; 8];
    r.read_exact(&mut magic).map_err(|_| data_error(path, "not a Debian package"))?;
    if &magic != b"!<arch>\n" {
        return Err(data_error(path, "not a Debian package"));
    }
    loop {
        let mut h = [0u8; 60];
        match r.read(&mut h[..1])? {
            0 => return Ok(()),
            _ if h[0] == b'\n' => continue, // padding to an even offset
            _ => r.read_exact(&mut h[1..]).map_err(|e| data_error(path, e))?,
        }
        if &h[58..60] != b"`\n" {
            return Err(data_error(path, "damaged ar member header"));
        }
        let name = String::from_utf8_lossy(&h[..16]).trim_end().trim_end_matches('/').to_string();
        let modified = ar_number(&h[16..28]).and_then(|s| i64::try_from(s).ok()).map(|s| s * 1000);
        let size = ar_number(&h[48..58]).ok_or_else(|| data_error(path, "damaged ar member header"))?;
        let mut member = (&mut r).take(size);
        let inner = ["control", "data"].into_iter().find_map(|dir| {
            let ext = name.strip_prefix(dir)?.strip_prefix(".tar")?;
            deb_codec(ext).map(|codec| (dir, codec))
        });
        match inner {
            Some((dir, codec)) => {
                visit(dir, modified, None)?;
                let mut tar = tar::Archive::new(decoder(codec, &mut member).map_err(|e| data_error(path, e))?);
                for entry in tar.entries().map_err(|e| data_error(path, e))? {
                    let mut entry = entry.map_err(|e| data_error(path, e))?;
                    let Some(rel) = entry.path().ok().and_then(|p| member_rel(&p)) else { continue };
                    let rel = format!("{dir}/{rel}");
                    let t = entry.header().mtime().ok().and_then(|s| i64::try_from(s).ok()).map(|s| s * 1000);
                    match entry.header().entry_type() {
                        tar::EntryType::Directory => visit(&rel, t, None)?,
                        k if is_tar_file(k) => {
                            let len = entry.size();
                            visit(&rel, t, Some((len, &mut entry)))?;
                        }
                        _ => {}
                    }
                }
            }
            None if name.is_empty() || name.contains('/') => {}
            None => visit(&name, modified, Some((size, &mut member)))?,
        }
        io::copy(&mut member, &mut io::sink())?;
    }
}

/// Folder tree under construction: folder path -> entries by name.
#[derive(Default)]
struct Tree(BTreeMap<String, BTreeMap<String, Meta>>);

impl Tree {
    fn new() -> Tree {
        let mut t = Tree::default();
        t.0.insert(String::new(), BTreeMap::new());
        t
    }

    /// Adds a folder and its parents, keeping the time of an explicit folder entry.
    fn add_dir(&mut self, rel: &str, modified: Option<i64>) {
        let (parent, name) = rel.rsplit_once('/').unwrap_or(("", rel));
        if !parent.is_empty() {
            self.add_dir(parent, None);
        }
        let entry = self.0.entry(parent.to_string()).or_default().entry(name.to_string()).or_insert_with(|| Meta { is_dir: true, ..Meta::default() });
        entry.is_dir = true;
        if modified.is_some() {
            entry.modified = modified;
        }
        self.0.entry(rel.to_string()).or_default();
    }

    fn add_file(&mut self, rel: &str, meta: Meta) {
        let (parent, name) = rel.rsplit_once('/').unwrap_or(("", rel));
        if !parent.is_empty() {
            self.add_dir(parent, None);
        }
        self.0.entry(parent.to_string()).or_default().insert(name.to_string(), meta);
    }

    fn into_dirs(self) -> HashMap<String, Vec<(String, Meta)>> {
        self.0.into_iter().map(|(k, v)| (k, v.into_iter().collect())).collect()
    }
}

/// Whether a tar entry is a regular file (links and special files are left out).
fn is_tar_file(t: tar::EntryType) -> bool {
    matches!(t, tar::EntryType::Regular | tar::EntryType::Continuous)
}

/// Uncompressed size of a gzip file, from its trailer (exact below 4 GB for a single member).
fn gzip_size(path: &Path) -> io::Result<u64> {
    let mut f = fs::File::open(path)?;
    let mut magic = [0u8; 2];
    f.read_exact(&mut magic)?;
    if magic != [0x1f, 0x8b] {
        return Err(data_error(path, "not a gzip file"));
    }
    f.seek(SeekFrom::End(-4))?;
    let mut b = [0u8; 4];
    f.read_exact(&mut b)?;
    Ok(u32::from_le_bytes(b).into())
}

impl Archive {
    pub fn open(path: &Path) -> io::Result<Archive> {
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or_default();
        let (format, suffix) = suffix_of(name).ok_or_else(|| data_error(path, "not an archive"))?;
        let mut tree = Tree::new();
        let mut files = HashMap::new();
        match format {
            Format::Zip => {
                let mut zip = zip::ZipArchive::new(fs::File::open(path)?).map_err(|e| zip_error(path, e))?;
                for i in 0..zip.len() {
                    let f = zip.by_index_raw(i).map_err(|e| zip_error(path, e))?;
                    let Some(rel) = f.enclosed_name().and_then(|n| member_rel(&n)) else { continue };
                    let modified = f.last_modified().and_then(entry_time);
                    if f.is_dir() {
                        tree.add_dir(&rel, modified);
                        continue;
                    }
                    tree.add_file(&rel, Meta { is_dir: false, len: f.size(), modified, crc: Some(f.crc32()), protected: false });
                    files.insert(rel, i);
                }
            }
            Format::Tar(codec) => {
                let mut tar = tar::Archive::new(decoder(codec, fs::File::open(path)?)?);
                for entry in tar.entries().map_err(|e| data_error(path, e))? {
                    let entry = entry.map_err(|e| data_error(path, e))?;
                    let h = entry.header();
                    let Some(rel) = entry.path().ok().and_then(|p| member_rel(&p)) else { continue };
                    let modified = h.mtime().ok().and_then(|s| i64::try_from(s).ok()).map(|s| s * 1000);
                    match h.entry_type() {
                        tar::EntryType::Directory => tree.add_dir(&rel, modified),
                        t if is_tar_file(t) => {
                            tree.add_file(&rel, Meta { is_dir: false, len: entry.size(), modified, crc: None, protected: false });
                            files.insert(rel, 0);
                        }
                        _ => {}
                    }
                }
            }
            Format::Single(codec) => {
                let inner = &name[..name.len() - suffix];
                let len = if codec == Codec::Gzip {
                    gzip_size(path)?
                } else {
                    io::copy(&mut decoder(codec, fs::File::open(path)?)?, &mut io::sink()).map_err(|e| data_error(path, e))?
                };
                let modified = fs::metadata(path).ok().and_then(|m| crate::fileio::modified_ms(&m));
                tree.add_file(inner, Meta { is_dir: false, len, modified, crc: None, protected: false });
                files.insert(inner.to_string(), 0);
            }
            Format::SevenZ => {
                let reader = sevenz_rust2::ArchiveReader::open(path, sevenz_rust2::Password::empty()).map_err(|e| data_error(path, e))?;
                for e in reader.archive().files.iter().filter(|e| !e.is_anti_item) {
                    let Some(rel) = member_rel(Path::new(&e.name.replace('\\', "/"))) else { continue };
                    let modified = e.has_last_modified_date.then(|| system_ms(e.last_modified_date.into())).flatten();
                    if e.is_directory {
                        tree.add_dir(&rel, modified);
                        continue;
                    }
                    let crc = e.has_crc.then(|| e.crc as u32);
                    tree.add_file(&rel, Meta { is_dir: false, len: e.size, modified, crc, protected: false });
                    files.insert(rel, 0);
                }
            }
            Format::Rar => {
                let rar = rars::ArchiveReader::read_path(path).map_err(|e| data_error(path, e))?;
                for m in rar.members() {
                    let m = &m.meta;
                    if m.is_redirection {
                        continue;
                    }
                    let name = String::from_utf8_lossy(&m.name).replace('\\', "/");
                    let Some(rel) = member_rel(Path::new(&name)) else { continue };
                    let modified = m.modification_time().map(|t| t.unix_seconds() * 1000);
                    if m.is_directory {
                        tree.add_dir(&rel, modified);
                        continue;
                    }
                    tree.add_file(&rel, Meta { is_dir: false, len: m.unpacked_size, modified, crc: None, protected: false });
                    files.insert(rel, 0);
                }
            }
            Format::Deb => deb_walk(path, |rel, modified, file| {
                match file {
                    None => tree.add_dir(rel, modified),
                    Some((len, _)) => {
                        tree.add_file(rel, Meta { is_dir: false, len, modified, crc: None, protected: false });
                        files.insert(rel.to_string(), 0);
                    }
                }
                Ok(())
            })?,
        }
        Ok(Archive { path: path.to_path_buf(), format, dirs: tree.into_dirs(), files, unpacked: OnceLock::new() })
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

    fn not_found(&self, rel: &str) -> io::Error {
        io::Error::new(io::ErrorKind::NotFound, format!("{rel} not found in {}", self.path.display()))
    }

    /// The unpacked bytes of a file inside the archive.
    pub fn read(&self, rel: &str) -> io::Result<Vec<u8>> {
        let index = *self.files.get(rel).ok_or_else(|| self.not_found(rel))?;
        if self.format != Format::Zip {
            return fs::read(self.unpacked()?.join(rel));
        }
        let mut zip = zip::ZipArchive::new(fs::File::open(&self.path)?).map_err(|e| zip_error(&self.path, e))?;
        let mut f = zip.by_index(index).map_err(|e| zip_error(&self.path, e))?;
        let mut out = Vec::with_capacity(f.size().min(1 << 26) as usize);
        f.read_to_end(&mut out)?;
        Ok(out)
    }

    /// The folder holding the whole unpacked archive (tar and compressed files), unpacked on first use.
    fn unpacked(&self) -> io::Result<PathBuf> {
        let res = self.unpacked.get_or_init(|| self.unpack_all().map_err(|e| e.to_string()));
        res.clone().map_err(io::Error::other)
    }

    fn unpack_all(&self) -> io::Result<PathBuf> {
        let dir = unpack_dir(&self.path, stamp(&self.path)?).join("all");
        if dir.is_dir() {
            return Ok(dir);
        }
        let tmp = dir.with_extension(format!("part{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp)?;
        let write = |rel: &str, r: &mut dyn Read| -> io::Result<()> {
            let out = tmp.join(rel);
            if let Some(p) = out.parent() {
                fs::create_dir_all(p)?;
            }
            io::copy(r, &mut fs::File::create(out)?).map(|_| ())
        };
        match self.format {
            Format::Tar(codec) => {
                let mut tar = tar::Archive::new(decoder(codec, fs::File::open(&self.path)?)?);
                for entry in tar.entries().map_err(|e| data_error(&self.path, e))? {
                    let mut entry = entry.map_err(|e| data_error(&self.path, e))?;
                    if !is_tar_file(entry.header().entry_type()) {
                        continue;
                    }
                    if let Some(rel) = entry.path().ok().and_then(|p| member_rel(&p)) {
                        write(&rel, &mut entry).map_err(|e| data_error(&self.path, e))?;
                    }
                }
            }
            Format::Single(codec) => {
                let rel = self.files.keys().next().cloned().unwrap_or_default();
                write(&rel, &mut decoder(codec, fs::File::open(&self.path)?)?).map_err(|e| data_error(&self.path, e))?;
            }
            Format::SevenZ => {
                let mut reader = sevenz_rust2::ArchiveReader::open(&self.path, sevenz_rust2::Password::empty()).map_err(|e| data_error(&self.path, e))?;
                reader
                    .for_each_entries(|e, r| {
                        let rel = member_rel(Path::new(&e.name.replace('\\', "/")));
                        match rel.filter(|rel| !e.is_directory && !e.is_anti_item && self.files.contains_key(rel)) {
                            Some(rel) => write(&rel, r)?,
                            None => drop(io::copy(r, &mut io::sink())?),
                        }
                        Ok(true)
                    })
                    .map_err(|e| data_error(&self.path, e))?;
            }
            Format::Rar => {
                let rar = rars::ArchiveReader::read_path(&self.path).map_err(|e| data_error(&self.path, e))?;
                rar.extract_to(None, |m| {
                    let name = String::from_utf8_lossy(m.name_bytes()).replace('\\', "/");
                    let target = member_rel(Path::new(&name)).filter(|rel| !m.is_directory && self.files.contains_key(rel));
                    let Some(rel) = target else { return Ok(Box::new(io::sink()) as Box<dyn io::Write>) };
                    let out = tmp.join(rel);
                    if let Some(p) = out.parent() {
                        fs::create_dir_all(p)?;
                    }
                    Ok(Box::new(io::BufWriter::new(fs::File::create(out)?)) as Box<dyn io::Write>)
                })
                .map_err(|e| data_error(&self.path, e))?;
            }
            Format::Deb => deb_walk(&self.path, |rel, _, file| match file {
                Some((_, r)) => write(rel, r).map_err(|e| data_error(&self.path, e)),
                None => Ok(()),
            })?,
            Format::Zip => return Err(io::Error::other("zip archives are read entry by entry")),
        }
        match fs::rename(&tmp, &dir) {
            Ok(()) => Ok(dir),
            // Another process unpacked it first.
            Err(_) if dir.is_dir() => {
                let _ = fs::remove_dir_all(&tmp);
                Ok(dir)
            }
            Err(e) => Err(e),
        }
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
    if a.format != Format::Zip {
        return Ok(a.unpacked()?.join(&rel));
    }
    let out = unpack_dir(&archive, stamp(&archive)?).join("zip").join(&rel);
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

/// An item written into a zip.
#[derive(Debug)]
pub enum Put {
    /// A folder, with its modification time (ms since the epoch).
    Dir(Option<i64>),
    /// A file copied from disk, keeping its modification time.
    File(PathBuf),
    /// File contents, with their modification time.
    Bytes(Vec<u8>, Option<i64>),
}

/// The zip time (local, 2-second steps) for a time in ms since the epoch.
fn zip_time(ms: Option<i64>) -> zip::DateTime {
    use chrono::{Datelike, Timelike};
    let local = ms.and_then(|ms| chrono::DateTime::from_timestamp_millis(ms)).map(|t| t.with_timezone(&chrono::Local));
    let parts = local.and_then(|t| {
        let date = (u16::try_from(t.year()).ok()?, t.month() as u8, t.day() as u8);
        zip::DateTime::from_date_and_time(date.0, date.1, date.2, t.hour() as u8, t.minute() as u8, t.second() as u8).ok()
    });
    parts.unwrap_or_default()
}

/// Whether the zip entry at `rel` (a folder when `is_dir`) goes away when `remove` and `put` are applied:
/// it, or a folder holding it, is removed or replaced, or it is a file where a put needs a folder.
fn superseded(rel: &str, is_dir: bool, remove: &[String], put: &[(String, Put)]) -> bool {
    let at_or_under = |base: &str| rel == base || rel.starts_with(&format!("{base}/"));
    let replaced_file = |(k, p): &(String, Put)| !matches!(p, Put::Dir(_)) && at_or_under(k);
    let needs_folder = |(k, _): &(String, Put)| !is_dir && k.starts_with(&format!("{rel}/"));
    let replaced_dir = |(k, p): &(String, Put)| matches!(p, Put::Dir(_)) && rel == k && !is_dir;
    remove.iter().any(|r| at_or_under(r)) || put.iter().any(|p| replaced_file(p) || needs_folder(p) || replaced_dir(p))
}

/// Rewrites the zip at `path`: removes the items at `remove` (folders with their contents), then
/// adds `put`, replacing items at the same paths. Paths are `/`-separated inside the archive.
/// Untouched entries are copied without recompressing; the file is replaced in one step at the end.
pub fn update_zip(path: &Path, remove: &[String], put: &[(String, Put)]) -> io::Result<()> {
    let mut src = zip::ZipArchive::new(fs::File::open(path)?).map_err(|e| zip_error(path, e))?;
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let tmp = path.with_file_name(format!(".{name}.part{}", std::process::id()));
    let result = (|| -> io::Result<()> {
        let mut out = zip::ZipWriter::new(fs::File::create(&tmp)?);
        for i in 0..src.len() {
            let f = src.by_index_raw(i).map_err(|e| zip_error(path, e))?;
            let rel = f.enclosed_name().and_then(|n| member_rel(&n));
            if rel.is_some_and(|rel| superseded(&rel, f.is_dir(), remove, put)) {
                continue;
            }
            out.raw_copy_file(f).map_err(|e| zip_error(path, e))?;
        }
        let base = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        for (rel, item) in put {
            let (time, data): (Option<i64>, Option<Box<dyn Read + '_>>) = match item {
                Put::Dir(t) => (*t, None),
                Put::File(p) => (fs::metadata(p).ok().and_then(|m| crate::fileio::modified_ms(&m)), Some(Box::new(BufReader::new(fs::File::open(p)?)))),
                Put::Bytes(b, t) => (*t, Some(Box::new(b.as_slice()))),
            };
            let opts = base.last_modified_time(zip_time(time)).large_file(true);
            match data {
                None => out.add_directory(rel.as_str(), opts).map_err(|e| zip_error(path, e))?,
                Some(mut r) => {
                    out.start_file(rel.as_str(), opts).map_err(|e| zip_error(path, e))?;
                    io::copy(&mut r, &mut out)?;
                }
            }
        }
        out.finish().map_err(|e| zip_error(path, e))?.sync_all()?;
        if let Ok(m) = fs::metadata(path) {
            let _ = fs::set_permissions(&tmp, m.permissions());
        }
        fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    forget(path);
    result
}

/// Drops a cached listing, so the next read lists the archive again.
fn forget(p: &Path) {
    cache().lock().unwrap_or_else(|e| e.into_inner()).retain(|(path, _, _)| path != p);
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

    /// Compresses `data` with a codec.
    fn compress(codec: Codec, data: &[u8]) -> Vec<u8> {
        match codec {
            Codec::None => data.to_vec(),
            Codec::Gzip => {
                let mut e = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
                e.write_all(data).unwrap();
                e.finish().unwrap()
            }
            Codec::Bzip2 => {
                let mut e = bzip2::write::BzEncoder::new(Vec::new(), bzip2::Compression::default());
                e.write_all(data).unwrap();
                e.finish().unwrap()
            }
            Codec::Xz => {
                let mut e = lzma_rust2::XzWriter::new(Vec::new(), lzma_rust2::XzOptions::default()).unwrap();
                e.write_all(data).unwrap();
                e.finish().unwrap()
            }
            Codec::Zstd => ruzstd::encoding::compress_to_vec(data, ruzstd::encoding::CompressionLevel::Fastest),
        }
    }

    /// Writes a tar with the given (name, contents) members, compressed with `codec`; a name ending in `/` is a folder.
    pub(crate) fn write_tar(path: &Path, codec: Codec, members: &[(&str, &[u8])]) {
        let mut b = tar::Builder::new(Vec::new());
        for (name, data) in members {
            let mut h = tar::Header::new_gnu();
            h.set_mtime(1_700_000_000);
            h.set_mode(0o644);
            if let Some(dir) = name.strip_suffix('/') {
                h.set_entry_type(tar::EntryType::Directory);
                h.set_size(0);
                b.append_data(&mut h, dir, io::empty()).unwrap();
            } else if name.contains("..") {
                // The builder refuses names that escape, as a hostile archive would have them.
                h.set_size(data.len() as u64);
                h.as_gnu_mut().unwrap().name[..name.len()].copy_from_slice(name.as_bytes());
                h.set_cksum();
                b.append(&h, *data).unwrap();
            } else {
                h.set_size(data.len() as u64);
                b.append_data(&mut h, name, *data).unwrap();
            }
        }
        let mut link = tar::Header::new_gnu();
        link.set_entry_type(tar::EntryType::Symlink);
        link.set_size(0);
        b.append_link(&mut link, "link-to-etc", "/etc").unwrap();
        fs::write(path, compress(codec, &b.into_inner().unwrap())).unwrap();
    }

    /// Writes a Debian package (`ar` archive) with the given (name, contents) members.
    pub(crate) fn write_deb(path: &Path, members: &[(&str, &[u8])]) {
        let mut out = b"!<arch>\n".to_vec();
        for (name, data) in members {
            out.extend(format!("{:<16}{:<12}{:<6}{:<6}{:<8}{:<10}`\n", name, 1_700_000_000, 0, 0, 100644, data.len()).as_bytes());
            out.extend(*data);
            if data.len() % 2 == 1 {
                out.push(b'\n');
            }
        }
        fs::write(path, out).unwrap();
    }

    /// The bytes of a tar written by [`write_tar`].
    fn tar_bytes(codec: Codec, members: &[(&str, &[u8])]) -> Vec<u8> {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("t");
        write_tar(&p, codec, members);
        fs::read(p).unwrap()
    }

    #[test]
    fn reads_debian_packages() {
        let d = tempfile::tempdir().unwrap();
        let control = tar_bytes(Codec::Xz, &[("./", b""), ("./control", b"Package: hello\n"), ("./md5sums", b"abc  usr/bin/hello\n")]);
        for (data_name, codec) in [("data.tar.zst", Codec::Zstd), ("data.tar.gz", Codec::Gzip), ("data.tar.xz", Codec::Xz), ("data.tar", Codec::None)] {
            let data = tar_bytes(codec, &[("./", b""), ("./usr/", b""), ("./usr/bin/", b""), ("./usr/bin/hello", b"#!/bin/sh\necho hi\n"), ("./usr/share/doc/hello/README", b"odd")]);
            let p = d.path().join(format!("hello_{data_name}.deb"));
            write_deb(&p, &[("debian-binary", b"2.0\n"), ("control.tar.xz", &control), (data_name, &data)]);
            let a = Archive::open(&p).unwrap();
            let names: Vec<_> = a.children("").unwrap().iter().map(|(n, m)| (n.as_str(), m.is_dir)).collect();
            assert_eq!(names, [("control", true), ("data", true), ("debian-binary", false)], "{data_name}");
            assert_eq!(a.meta("data/usr/bin/hello").unwrap().len, 18, "{data_name}");
            assert!(a.is_dir("data/usr/share/doc/hello"), "{data_name}");
            assert_eq!(a.read("control/control").unwrap(), b"Package: hello\n", "{data_name}");
            assert_eq!(a.read("data/usr/share/doc/hello/README").unwrap(), b"odd", "{data_name}");
            assert_eq!(a.read("debian-binary").unwrap(), b"2.0\n", "{data_name}");
            assert!(a.read("data/link-to-etc").is_err(), "{data_name}");
            let out = resolve(&format!("{}/data/usr/bin/hello", p.to_string_lossy())).unwrap();
            assert_eq!(fs::read(out).unwrap(), b"#!/bin/sh\necho hi\n", "{data_name}");
        }
        fs::write(d.path().join("bad.deb"), b"not an ar archive").unwrap();
        assert!(Archive::open(&d.path().join("bad.deb")).is_err());
    }

    /// Writes a 7z with the given (name, contents) members; a name ending in `/` is a folder.
    pub(crate) fn write_7z(path: &Path, members: &[(&str, &[u8])]) {
        let mut w = sevenz_rust2::ArchiveWriter::create(path).unwrap();
        for (name, data) in members {
            match name.strip_suffix('/') {
                Some(dir) => drop(w.push_archive_entry::<&[u8]>(sevenz_rust2::ArchiveEntry::new_directory(dir), None).unwrap()),
                None => drop(w.push_archive_entry(sevenz_rust2::ArchiveEntry::new_file(name), Some(*data)).unwrap()),
            }
        }
        w.finish().unwrap();
    }

    /// Writes a RAR 5 archive with the given (name, contents) members; a name ending in `/` is a folder.
    pub(crate) fn write_rar(path: &Path, members: &[(&str, &[u8])]) {
        let mut b = rars::Builder::new(rars::ArchiveVersion::Rar50);
        let t = Some(rars::Timestamp::from_unix_seconds(1_700_000_000));
        for (name, data) in members {
            match name.strip_suffix('/') {
                Some(dir) => b.add_directory(dir.as_bytes().to_vec(), t, None).unwrap(),
                None => b.add_bytes(name.as_bytes().to_vec(), data.to_vec(), t, None).unwrap(),
            }
        }
        fs::write(path, b.to_bytes().unwrap()).unwrap();
    }

    #[test]
    fn reads_7z_and_rar_archives() {
        let d = tempfile::tempdir().unwrap();
        let members: &[(&str, &[u8])] = &[("src/", b""), ("src/main.rs", b"fn main() {}\n"), ("README", b"hi\n"), ("docs/a/b.txt", b"deep")];
        let p7 = d.path().join("a.7z");
        write_7z(&p7, members);
        let rar = d.path().join("a.rar");
        write_rar(&rar, members);
        for p in [&p7, &rar] {
            let a = Archive::open(p).unwrap();
            let names: Vec<_> = a.children("").unwrap().iter().map(|(n, _)| n.as_str()).collect();
            assert_eq!(names, ["README", "docs", "src"], "{}", p.display());
            assert_eq!(a.meta("src/main.rs").unwrap().len, 13, "{}", p.display());
            assert_eq!(a.read("src/main.rs").unwrap(), b"fn main() {}\n", "{}", p.display());
            assert_eq!(a.read("docs/a/b.txt").unwrap(), b"deep", "{}", p.display());
            let out = resolve(&format!("{}/README", p.to_string_lossy())).unwrap();
            assert_eq!(fs::read(out).unwrap(), b"hi\n", "{}", p.display());
        }
        assert_eq!(Archive::open(&p7).unwrap().meta("README").unwrap().crc, Some(crc32fast::hash(b"hi\n")));
        assert_eq!(Archive::open(&rar).unwrap().meta("README").unwrap().modified, Some(1_700_000_000_000));
        fs::write(d.path().join("bad.7z"), b"not 7z").unwrap();
        assert!(Archive::open(&d.path().join("bad.7z")).is_err());
        fs::write(d.path().join("bad.rar"), b"not rar").unwrap();
        assert!(Archive::open(&d.path().join("bad.rar")).is_err());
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
    fn archive_types_take_masks_from_settings() {
        let table = mask_table(&serde_json::json!({ "zip": "*.zip; *.apk", "gz": "", "7z": "backup-*" }));
        let f = |n: &str| suffix_in(&table, n);
        assert_eq!(f("app.APK"), Some((Format::Zip, 4)));
        assert_eq!(f("a.jar"), None);
        assert_eq!(f("log.gz"), None);
        assert_eq!(f("a.tar.gz"), Some((Format::Tar(Codec::Gzip), 7)));
        assert_eq!(f("backup-2026.dat"), Some((Format::SevenZ, 4)));
        assert_eq!(f("backup-2026"), Some((Format::SevenZ, 0)));
        assert_eq!(mask_table(&serde_json::Value::Null).len(), 23);
    }

    #[test]
    fn recognizes_archive_names() {
        let f = |n: &str| format_of(n);
        assert_eq!(f("a.TAR.GZ"), Some(Format::Tar(Codec::Gzip)));
        assert_eq!(f("a.tgz"), Some(Format::Tar(Codec::Gzip)));
        assert_eq!(f("a.tar.bz2"), Some(Format::Tar(Codec::Bzip2)));
        assert_eq!(f("a.tbz"), Some(Format::Tar(Codec::Bzip2)));
        assert_eq!(f("a.txz"), Some(Format::Tar(Codec::Xz)));
        assert_eq!(f("a.tar"), Some(Format::Tar(Codec::None)));
        assert_eq!(f("log.txt.gz"), Some(Format::Single(Codec::Gzip)));
        assert_eq!(f("x.bz2"), Some(Format::Single(Codec::Bzip2)));
        assert_eq!(f("x.xz"), Some(Format::Single(Codec::Xz)));
        assert_eq!(f("app.ear"), Some(Format::Zip));
        assert_eq!(f("x.7Z"), Some(Format::SevenZ));
        assert_eq!(f("x.rar"), Some(Format::Rar));
        assert_eq!(f("hello_1.0_amd64.deb"), Some(Format::Deb));
        assert_eq!(f("a.tar.zst"), Some(Format::Tar(Codec::Zstd)));
        assert_eq!(f("x.zst"), Some(Format::Single(Codec::Zstd)));
        assert_eq!(f(".gz"), None);
        assert_eq!(f("a.txt"), None);
        assert!(!has_archive_ext("tarball"));
    }

    #[test]
    fn reads_tar_archives_with_every_codec() {
        let d = tempfile::tempdir().unwrap();
        for (name, codec) in [("a.tar", Codec::None), ("a.tar.gz", Codec::Gzip), ("a.tbz2", Codec::Bzip2), ("a.tar.xz", Codec::Xz), ("a.tar.zst", Codec::Zstd)] {
            let p = d.path().join(name);
            write_tar(&p, codec, &[("src/", b""), ("src/main.rs", b"fn main() {}\n"), ("./README", b"hi\n"), ("../escape.txt", b"no")]);
            let a = Archive::open(&p).unwrap();
            let names: Vec<_> = a.children("").unwrap().iter().map(|(n, _)| n.as_str()).collect();
            assert_eq!(names, ["README", "src"], "{name}");
            let m = a.meta("src/main.rs").unwrap();
            assert_eq!((m.len, m.modified, m.crc), (13, Some(1_700_000_000_000), None), "{name}");
            assert_eq!(a.read("src/main.rs").unwrap(), b"fn main() {}\n", "{name}");
            assert_eq!(a.read("README").unwrap(), b"hi\n", "{name}");
            assert!(a.read("link-to-etc").is_err(), "{name}");
            let out = resolve(&format!("{}/src/main.rs", p.to_string_lossy())).unwrap();
            assert_eq!(fs::read(out).unwrap(), b"fn main() {}\n", "{name}");
        }
    }

    #[test]
    fn single_compressed_files_hold_one_file() {
        let d = tempfile::tempdir().unwrap();
        for (name, codec) in [("log.txt.gz", Codec::Gzip), ("log.txt.bz2", Codec::Bzip2), ("log.txt.xz", Codec::Xz), ("log.txt.zst", Codec::Zstd)] {
            let p = d.path().join(name);
            fs::write(&p, compress(codec, b"line 1\nline 2\n")).unwrap();
            let a = Archive::open(&p).unwrap();
            let kids = a.children("").unwrap();
            assert_eq!(kids.len(), 1, "{name}");
            assert_eq!((kids[0].0.as_str(), kids[0].1.len), ("log.txt", 14), "{name}");
            assert_eq!(a.read("log.txt").unwrap(), b"line 1\nline 2\n", "{name}");
            let t = crate::fileio::load_text(&format!("{}/log.txt", p.to_string_lossy())).unwrap();
            assert_eq!((t.lines.len(), t.read_only), (2, true), "{name}");
        }
        fs::write(d.path().join("bad.gz"), b"not gzip at all").unwrap();
        assert!(Archive::open(&d.path().join("bad.gz")).is_err());
        fs::write(d.path().join("bad.xz"), b"not xz").unwrap();
        assert!(Archive::open(&d.path().join("bad.xz")).is_err());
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
