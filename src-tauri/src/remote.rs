//! Remote files and folders over SFTP, named by URLs like `sftp://user:password@host:port/path`.
//!
//! The user name and password are URL-escaped (`%40` for `@`, `%3A` for `:`, `%2F` for `/`).
//! A path after the host is absolute; `sftp://host/~/dir` is relative to the home folder.
//! Without a user name the local one is used; without a password, the SSH agent and the default
//! keys in `~/.ssh` are tried.
//!
//! Passwords are kept in memory only: [`sanitize`] stores the password of a URL and returns the
//! URL without it, so what views show, and sessions save, carries no password.
//!
//! File views read a remote file through [`fetch`], which downloads it to a temporary cache
//! (reused while the remote size and time are unchanged); saves write it back with [`write`].
//! Folder Compare lists remote folders through [`list`].
//!
//! Host keys are checked against `~/.ssh/known_hosts` and CompareCraft's own `known_hosts` file in
//! its settings folder. A host seen for the first time is trusted and added to CompareCraft's
//! file; a host whose key changed is refused.

use std::collections::HashMap;
use std::fs;
use std::hash::{Hash, Hasher};
use std::io::{self, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

const SCHEME: &str = "sftp://";
const DEFAULT_PORT: u16 = 22;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
/// Limit for one blocking SSH call (ms).
const CALL_TIMEOUT_MS: u32 = 60_000;

/// Whether `path` is an `sftp://` URL.
pub fn is_remote(path: &str) -> bool {
    path.get(..SCHEME.len()).is_some_and(|p| p.eq_ignore_ascii_case(SCHEME))
}

/// A parsed `sftp://` URL.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Url {
    pub user: Option<String>,
    pub password: Option<String>,
    pub host: String,
    pub port: u16,
    /// The path on the server: absolute (`/dir/f`), or relative to the home folder (`~`, `~/dir/f`).
    pub path: String,
}

fn invalid(msg: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, msg.into())
}

/// Decodes `%XX` escapes; a `%` not followed by two hex digits stays as it is.
fn decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = |c: u8| (c as char).to_digit(16);
        if b[i] == b'%' && i + 2 < b.len() {
            if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Escapes the characters that would change how a URL part is read.
fn encode(s: &str, keep: &[char]) -> String {
    s.chars()
        .map(|c| match c {
            '%' | '@' | ':' | '/' | '?' | '#' | '[' | ']' | ' ' if !keep.contains(&c) => format!("%{:02X}", c as u32),
            c => c.to_string(),
        })
        .collect()
}

impl Url {
    pub fn parse(s: &str) -> io::Result<Url> {
        if !is_remote(s) {
            return Err(invalid(format!("not an sftp:// URL: {s}")));
        }
        let rest = &s[SCHEME.len()..];
        let (authority, path) = rest.find('/').map_or((rest, ""), |i| (&rest[..i], &rest[i..]));
        let (userinfo, hostport) = authority.rfind('@').map_or((None, authority), |i| (Some(&authority[..i]), &authority[i + 1..]));
        let (user, password) = match userinfo {
            Some(u) => match u.split_once(':') {
                Some((name, pw)) => (Some(decode(name)), Some(decode(pw))),
                None => (Some(decode(u)), None),
            },
            None => (None, None),
        };
        let (host, port) = if let Some(inner) = hostport.strip_prefix('[') {
            // IPv6: [::1]:2222
            let end = inner.find(']').ok_or_else(|| invalid(format!("bad host in {s}")))?;
            (&inner[..end], inner[end + 1..].strip_prefix(':'))
        } else {
            match hostport.rsplit_once(':') {
                Some((h, p)) => (h, Some(p)),
                None => (hostport, None),
            }
        };
        let port = match port.filter(|p| !p.is_empty()) {
            Some(p) => p.parse::<u16>().map_err(|_| invalid(format!("bad port in {}", redact(s))))?,
            None => DEFAULT_PORT,
        };
        let host = decode(host);
        if host.is_empty() {
            return Err(invalid(format!("no host in {}", redact(s))));
        }
        let mut path = decode(path);
        if path == "/~" || path.starts_with("/~/") {
            path.remove(0);
        }
        while path.len() > 1 && path.ends_with('/') {
            path.pop();
        }
        if path.is_empty() {
            path = "/".into();
        }
        Ok(Url { user: user.filter(|u| !u.is_empty()), password, host, port, path })
    }

    /// `user@host:port`, naming the connection (and the password kept for it).
    fn key(&self) -> String {
        format!("{}@{}:{}", self.user_name().unwrap_or_default(), self.host, self.port)
    }

    fn user_name(&self) -> Option<String> {
        self.user.clone().or_else(local_user)
    }

    /// The path to hand to the server: paths relative to the home folder lose their `~`.
    fn remote_path(&self) -> PathBuf {
        match self.path.as_str() {
            "~" => PathBuf::from("."),
            p => PathBuf::from(p.strip_prefix("~/").unwrap_or(p)),
        }
    }

    /// The same URL for another path on the server.
    pub fn with_path(&self, path: &str) -> Url {
        Url { path: path.to_string(), ..self.clone() }
    }

    /// The URL of `name` inside this folder.
    pub fn child(&self, name: &str) -> Url {
        let sep = if self.path.ends_with('/') { "" } else { "/" };
        self.with_path(&format!("{}{sep}{name}", self.path))
    }

    /// The URL without its password.
    pub fn display(&self) -> String {
        let user = self.user.as_deref().map(|u| format!("{}@", encode(u, &[]))).unwrap_or_default();
        let host = if self.host.contains(':') { format!("[{}]", self.host) } else { encode(&self.host, &[]) };
        let port = if self.port == DEFAULT_PORT { String::new() } else { format!(":{}", self.port) };
        let path = if self.path.starts_with('/') { encode(&self.path, &['/', ' ', ':', '@', '[', ']']) } else { format!("/{}", encode(&self.path, &['/', ' ', ':', '@', '[', ']'])) };
        format!("{SCHEME}{user}{host}{port}{path}")
    }

    /// The last path segment ("" for the root).
    pub fn file_name(&self) -> &str {
        self.path.rsplit('/').next().unwrap_or_default()
    }
}

/// `s` with the password of an `sftp://` URL hidden, for messages.
pub fn redact(s: &str) -> String {
    if !is_remote(s) {
        return s.to_string();
    }
    let rest = &s[SCHEME.len()..];
    let authority = rest.find('/').map_or(rest, |i| &rest[..i]);
    match authority.rfind('@').and_then(|at| authority[..at].find(':').map(|colon| (colon, at))) {
        Some((colon, at)) => format!("{SCHEME}{}{}", &authority[..colon], &rest[at..]),
        None => s.to_string(),
    }
}

fn local_user() -> Option<String> {
    ["USER", "USERNAME", "LOGNAME"].iter().find_map(|v| std::env::var(v).ok().filter(|u| !u.is_empty()))
}

fn passwords() -> &'static Mutex<HashMap<String, String>> {
    static P: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    P.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Keeps the password of an `sftp://` URL in memory and returns the URL without it.
/// Anything else comes back unchanged.
pub fn sanitize(s: &str) -> String {
    match Url::parse(s) {
        Ok(u) => {
            if let Some(pw) = &u.password {
                passwords().lock().unwrap_or_else(|e| e.into_inner()).insert(u.key(), pw.clone());
            }
            u.display()
        }
        Err(_) => s.to_string(),
    }
}

fn password_for(u: &Url) -> Option<String> {
    u.password.clone().or_else(|| passwords().lock().unwrap_or_else(|e| e.into_inner()).get(&u.key()).cloned())
}

// ---------------------------------------------------------------------------------------------
// Connections

struct Conn {
    // The SFTP channel keeps the session alive; the session is kept for clarity.
    _sess: ssh2::Session,
    sftp: ssh2::Sftp,
}

type Pool = Mutex<HashMap<String, Arc<Mutex<Conn>>>>;

fn pool() -> &'static Pool {
    static POOL: OnceLock<Pool> = OnceLock::new();
    POOL.get_or_init(|| Mutex::new(HashMap::new()))
}

/// An error from a remote call: an SSH error (which may mean the connection dropped) or a local one.
enum Fail {
    Ssh(ssh2::Error),
    Io(io::Error),
}

impl From<ssh2::Error> for Fail {
    fn from(e: ssh2::Error) -> Fail {
        Fail::Ssh(e)
    }
}

impl From<io::Error> for Fail {
    fn from(e: io::Error) -> Fail {
        Fail::Io(e)
    }
}

impl Fail {
    /// Whether a fresh connection may help: the session failed rather than the server refusing the request.
    fn connection_lost(&self) -> bool {
        match self {
            Fail::Ssh(e) => matches!(e.code(), ssh2::ErrorCode::Session(_)),
            Fail::Io(e) => !matches!(
                e.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::PermissionDenied | io::ErrorKind::AlreadyExists | io::ErrorKind::InvalidInput | io::ErrorKind::InvalidData | io::ErrorKind::Unsupported
            ),
        }
    }

    fn into_io(self, u: &Url) -> io::Error {
        match self {
            Fail::Ssh(e) => {
                let kind = match e.code() {
                    // SSH_FX_NO_SUCH_FILE, SSH_FX_NO_SUCH_PATH
                    ssh2::ErrorCode::SFTP(2 | 10) => io::ErrorKind::NotFound,
                    ssh2::ErrorCode::SFTP(3) => io::ErrorKind::PermissionDenied,
                    ssh2::ErrorCode::SFTP(11) => io::ErrorKind::AlreadyExists,
                    _ => io::ErrorKind::Other,
                };
                let msg = match kind {
                    io::ErrorKind::NotFound => "not found".to_string(),
                    io::ErrorKind::PermissionDenied => "permission denied".to_string(),
                    _ => e.message().to_string(),
                };
                io::Error::new(kind, format!("{}: {msg}", u.display()))
            }
            Fail::Io(e) => io::Error::new(e.kind(), format!("{}: {e}", u.display())),
        }
    }
}

fn ssh_err(u: &Url, what: &str, e: ssh2::Error) -> io::Error {
    io::Error::other(format!("{}: {what}: {}", u.display(), e.message()))
}

fn home() -> Option<PathBuf> {
    dirs::home_dir()
}

fn own_known_hosts() -> PathBuf {
    crate::sessions::config_dir().join("known_hosts")
}

fn check_host_key(sess: &ssh2::Session, u: &Url) -> io::Result<()> {
    use ssh2::{CheckResult, KnownHostFileKind};
    let (key, kind) = sess.host_key().ok_or_else(|| io::Error::other(format!("{}: the server sent no host key", u.host)))?;
    let mut known = sess.known_hosts().map_err(|e| ssh_err(u, "known hosts", e))?;
    let own = own_known_hosts();
    for file in home().map(|h| h.join(".ssh").join("known_hosts")).into_iter().chain([own.clone()]) {
        if file.is_file() {
            let _ = known.read_file(&file, KnownHostFileKind::OpenSSH);
        }
    }
    match known.check_port(&u.host, u.port, key) {
        CheckResult::Match => Ok(()),
        CheckResult::Mismatch => Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            format!(
                "The host key of {} does not match the one recorded in known_hosts. If the server's key really changed, remove its old entry from ~/.ssh/known_hosts or {}.",
                u.host,
                own.display()
            ),
        )),
        CheckResult::NotFound | CheckResult::Failure => {
            // First connection to this host: remember its key in CompareCraft's own file.
            let mut mine = sess.known_hosts().map_err(|e| ssh_err(u, "known hosts", e))?;
            if own.is_file() {
                let _ = mine.read_file(&own, KnownHostFileKind::OpenSSH);
            }
            let name = if u.port == DEFAULT_PORT { u.host.clone() } else { format!("[{}]:{}", u.host, u.port) };
            if mine.add(&name, key, "added by CompareCraft", kind.into()).is_ok() {
                if let Some(dir) = own.parent() {
                    let _ = fs::create_dir_all(dir);
                }
                let _ = mine.write_file(&own, KnownHostFileKind::OpenSSH);
            }
            Ok(())
        }
    }
}

/// Answers every keyboard-interactive prompt with the password.
struct PasswordPrompt<'a>(&'a str);

impl ssh2::KeyboardInteractivePrompt for PasswordPrompt<'_> {
    fn prompt<'b>(&mut self, _user: &str, _instructions: &str, prompts: &[ssh2::Prompt<'b>]) -> Vec<String> {
        prompts.iter().map(|_| self.0.to_string()).collect()
    }
}

fn authenticate(sess: &ssh2::Session, u: &Url) -> io::Result<()> {
    let user = u.user_name().ok_or_else(|| invalid(format!("{}: no user name; write it as sftp://user@{}/…", u.display(), u.host)))?;
    let password = password_for(u);
    let ok = |r: Result<(), ssh2::Error>| r.is_ok() && sess.authenticated();
    if let Some(pw) = &password {
        if ok(sess.userauth_password(&user, pw)) || ok(sess.userauth_keyboard_interactive(&user, &mut PasswordPrompt(pw))) {
            return Ok(());
        }
    }
    if ok(sess.userauth_agent(&user)) {
        return Ok(());
    }
    if let Some(ssh_dir) = home().map(|h| h.join(".ssh")) {
        for name in ["id_ed25519", "id_ecdsa", "id_rsa"] {
            let key = ssh_dir.join(name);
            if key.is_file() && ok(sess.userauth_pubkey_file(&user, None, &key, password.as_deref())) {
                return Ok(());
            }
        }
    }
    let hint = if password.is_some() { "the password was not accepted" } else { "give a password (sftp://user:password@host/…) or set up an SSH key or agent" };
    Err(io::Error::new(io::ErrorKind::PermissionDenied, format!("Could not sign in to {} as {user}: {hint}", u.host)))
}

fn connect(u: &Url) -> io::Result<Conn> {
    let addrs: Vec<_> = (u.host.as_str(), u.port).to_socket_addrs().map_err(|e| io::Error::new(e.kind(), format!("{}: {e}", u.host)))?.collect();
    let mut last = io::Error::new(io::ErrorKind::NotFound, format!("{}: host not found", u.host));
    let mut tcp = None;
    for a in addrs {
        match TcpStream::connect_timeout(&a, CONNECT_TIMEOUT) {
            Ok(t) => {
                tcp = Some(t);
                break;
            }
            Err(e) => last = io::Error::new(e.kind(), format!("{}:{}: {e}", u.host, u.port)),
        }
    }
    let tcp = tcp.ok_or(last)?;
    let mut sess = ssh2::Session::new().map_err(|e| ssh_err(u, "SSH", e))?;
    sess.set_tcp_stream(tcp);
    sess.set_timeout(CALL_TIMEOUT_MS);
    sess.handshake().map_err(|e| ssh_err(u, "SSH handshake", e))?;
    check_host_key(&sess, u)?;
    authenticate(&sess, u)?;
    let sftp = sess.sftp().map_err(|e| ssh_err(u, "SFTP", e))?;
    Ok(Conn { _sess: sess, sftp })
}

fn conn(u: &Url) -> io::Result<Arc<Mutex<Conn>>> {
    let key = u.key();
    if let Some(c) = pool().lock().unwrap_or_else(|e| e.into_inner()).get(&key) {
        return Ok(c.clone());
    }
    let c = Arc::new(Mutex::new(connect(u)?));
    pool().lock().unwrap_or_else(|e| e.into_inner()).insert(key, c.clone());
    Ok(c)
}

/// Runs `f` with an SFTP channel to the server of `u` and the path to use there, reconnecting
/// once when the kept connection turns out to be gone.
fn with_sftp<T>(u: &Url, f: impl Fn(&ssh2::Sftp, &Path) -> Result<T, Fail>) -> io::Result<T> {
    let path = u.remote_path();
    for attempt in 0..2 {
        let c = conn(u)?;
        let r = {
            let g = c.lock().unwrap_or_else(|e| e.into_inner());
            f(&g.sftp, &path)
        };
        match r {
            Ok(v) => return Ok(v),
            Err(e) if attempt == 0 && e.connection_lost() => {
                pool().lock().unwrap_or_else(|e| e.into_inner()).remove(&u.key());
            }
            Err(e) => return Err(e.into_io(u)),
        }
    }
    unreachable!()
}

// ---------------------------------------------------------------------------------------------
// Operations

/// What the server reports about a file or folder.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Stat {
    pub is_dir: bool,
    pub len: u64,
    /// Modification time, ms since the epoch.
    pub modified: Option<i64>,
}

fn stat_of(s: &ssh2::FileStat) -> Stat {
    let is_dir = s.is_dir();
    Stat { is_dir, len: if is_dir { 0 } else { s.size.unwrap_or(0) }, modified: s.mtime.map(|t| t as i64 * 1000) }
}

fn stat_u(u: &Url) -> io::Result<Stat> {
    with_sftp(u, |s, p| Ok(stat_of(&s.stat(p)?)))
}

/// Stats a remote item, following symlinks.
pub fn stat(url: &str) -> io::Result<Stat> {
    stat_u(&Url::parse(url)?)
}

/// Whether `url` names an existing remote folder.
pub fn is_dir(url: &str) -> bool {
    stat(url).is_ok_and(|s| s.is_dir)
}

fn list_u(u: &Url, follow: bool) -> io::Result<Vec<(String, Stat)>> {
    with_sftp(u, |s, p| {
        let mut out = Vec::new();
        for (path, st) in s.readdir(p)? {
            let Some(name) = path.file_name().map(|n| n.to_string_lossy().into_owned()) else { continue };
            if name == "." || name == ".." {
                continue;
            }
            let st = if follow && st.file_type().is_symlink() { s.stat(&p.join(&name)).unwrap_or(st) } else { st };
            out.push((name, stat_of(&st)));
        }
        Ok(out)
    })
}

/// The items of a remote folder, with symlinks followed when `follow` is set.
pub fn list(url: &str, follow: bool) -> io::Result<Vec<(String, Stat)>> {
    list_u(&Url::parse(url)?, follow)
}

fn read_u(u: &Url) -> io::Result<Vec<u8>> {
    with_sftp(u, |s, p| {
        let mut f = s.open(p)?;
        let mut buf = Vec::new();
        f.read_to_end(&mut buf)?;
        Ok(buf)
    })
}

/// The contents of a remote file.
pub fn read(url: &str) -> io::Result<Vec<u8>> {
    read_u(&Url::parse(url)?)
}

fn write_u(u: &Url, data: &[u8]) -> io::Result<()> {
    use ssh2::{OpenFlags, OpenType};
    with_sftp(u, |s, p| {
        let mut f = s.open_mode(p, OpenFlags::WRITE | OpenFlags::CREATE | OpenFlags::TRUNCATE, 0o644, OpenType::File)?;
        f.write_all(data)?;
        Ok(())
    })?;
    // The downloaded copy is out of date now.
    let _ = fs::remove_file(cache_path(u));
    Ok(())
}

/// Writes a remote file, creating or replacing it (an existing file keeps its permissions).
pub fn write(url: &str, data: &[u8]) -> io::Result<()> {
    write_u(&Url::parse(url)?, data)
}

/// The folder holding `u`, None at the root (or the home folder).
fn parent(u: &Url) -> Option<Url> {
    u.path.rsplit_once('/').filter(|(p, _)| !p.is_empty() && *p != "~").map(|(p, _)| u.with_path(p)).or_else(|| (u.path.starts_with('/') && u.path.len() > 1).then(|| u.with_path("/")))
}

fn mkdir_all_u(u: &Url) -> io::Result<()> {
    if stat_u(u).is_ok_and(|s| s.is_dir) {
        return Ok(());
    }
    if let Some(p) = parent(u).filter(|p| p.path != "/") {
        mkdir_all_u(&p)?;
    }
    with_sftp(u, |s, p| Ok(s.mkdir(p, 0o755)?))
}

/// Creates a remote folder and any missing parents.
pub fn mkdir_all(url: &str) -> io::Result<()> {
    mkdir_all_u(&Url::parse(url)?)
}

/// Copies a remote file to `out` with the remote modification time.
fn download(u: &Url, st: &Stat, out: &Path) -> io::Result<()> {
    if let Some(dir) = out.parent() {
        fs::create_dir_all(dir)?;
    }
    let tmp = out.with_extension(format!("part{}", std::process::id()));
    fs::write(&tmp, read_u(u)?)?;
    if let Some(ms) = st.modified {
        let _ = filetime::set_file_mtime(&tmp, filetime::FileTime::from_unix_time(ms / 1000, 0));
    }
    fs::rename(&tmp, out)
}

/// Where the downloaded copy of a remote file is kept: named like the remote file, so viewers
/// and file formats can go by its extension.
fn cache_path(u: &Url) -> PathBuf {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    u.display().hash(&mut h);
    let name: String = u.file_name().chars().map(|c| if r#"\:*?"<>|"#.contains(c) { '_' } else { c }).collect();
    let name = if name.is_empty() || name == "~" { "file".to_string() } else { name };
    std::env::temp_dir().join("comparecraft-remote").join(format!("{:016x}", h.finish())).join(name)
}

/// A local copy of a remote file, downloaded unless the copy from before still matches the
/// remote size and modification time.
pub fn fetch(url: &str) -> io::Result<PathBuf> {
    let u = Url::parse(url)?;
    let st = stat_u(&u)?;
    if st.is_dir {
        return Err(io::Error::other(format!("{} is a folder", u.display())));
    }
    let out = cache_path(&u);
    if let Ok(m) = fs::metadata(&out) {
        if m.len() == st.len && st.modified.is_some() && crate::fileio::modified_ms(&m).map(|t| t / 1000) == st.modified.map(|t| t / 1000) {
            return Ok(out);
        }
    }
    download(&u, &st, &out)?;
    Ok(out)
}

/// Saves a copy of an existing remote file next to it (or where `spec` says) before it is overwritten.
pub fn backup(url: &str, spec: &crate::fileio::BackupSpec) -> io::Result<()> {
    let u = Url::parse(url)?;
    if !stat_u(&u).is_ok_and(|s| !s.is_dir) {
        return Ok(());
    }
    let kind = if spec.kind.is_empty() { "nameExtBak" } else { spec.kind.as_str() };
    let bak = crate::fileio::backup_path(Path::new(&u.path), kind, spec.dir.as_deref());
    let bak = u.with_path(&bak.to_string_lossy().replace('\\', "/"));
    if let Some(p) = parent(&bak) {
        mkdir_all_u(&p)?;
    }
    write_u(&bak, &read_u(&u)?)
}

fn download_recursive_u(u: &Url, to: &Path) -> io::Result<()> {
    let st = stat_u(u)?;
    if !st.is_dir {
        return download(u, &st, to);
    }
    fs::create_dir_all(to)?;
    for (name, _) in list_u(u, true)? {
        download_recursive_u(&u.child(&name), &to.join(&name))?;
    }
    Ok(())
}

/// Copies a remote file or folder to `to` on disk, keeping modification times.
pub fn download_recursive(url: &str, to: &Path) -> io::Result<()> {
    download_recursive_u(&Url::parse(url)?, to)
}

fn upload_recursive_u(from: &Path, u: &Url) -> io::Result<()> {
    let m = fs::metadata(from)?;
    if m.is_dir() {
        mkdir_all_u(u)?;
        for e in fs::read_dir(from)?.flatten() {
            upload_recursive_u(&e.path(), &u.child(&e.file_name().to_string_lossy()))?;
        }
        return Ok(());
    }
    write_u(u, &fs::read(from)?)?;
    if let Ok(t) = m.modified() {
        let secs = t.duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        let st = ssh2::FileStat { size: None, uid: None, gid: None, perm: None, atime: Some(secs), mtime: Some(secs) };
        let _ = with_sftp(u, |s, p| Ok(s.setstat(p, st.clone())?));
    }
    Ok(())
}

/// Copies a file or folder on disk to a remote location, keeping modification times where the server allows.
pub fn upload_recursive(from: &Path, url: &str) -> io::Result<()> {
    upload_recursive_u(from, &Url::parse(url)?)
}

/// The error for a folder operation that remote locations don't support.
pub fn unsupported(op: &str, url: &str) -> io::Error {
    io::Error::new(io::ErrorKind::Unsupported, format!("{op} is not supported on SFTP locations: {}", redact(url)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_sftp_urls() {
        assert!(is_remote("sftp://host/x"));
        assert!(is_remote("SFTP://host"));
        assert!(!is_remote("/home/sftp://x"));
        assert!(!is_remote("sft"));
        assert!(!is_remote("C:\\x"));
    }

    #[test]
    fn parses_user_password_host_port_and_path() {
        let u = Url::parse("sftp://me:p%40ss%3Aw%2Frd@example.com:2222/var/log/a.txt").unwrap();
        assert_eq!(u.user.as_deref(), Some("me"));
        assert_eq!(u.password.as_deref(), Some("p@ss:w/rd"));
        assert_eq!(u.host, "example.com");
        assert_eq!(u.port, 2222);
        assert_eq!(u.path, "/var/log/a.txt");
        assert_eq!(u.file_name(), "a.txt");
    }

    #[test]
    fn parses_defaults_ipv6_and_home_paths() {
        let u = Url::parse("sftp://host").unwrap();
        assert_eq!((u.user.clone(), u.port, u.path.as_str()), (None, 22, "/"));
        let u = Url::parse("sftp://u@[::1]:2200/~/dir/").unwrap();
        assert_eq!((u.host.as_str(), u.port, u.path.as_str()), ("::1", 2200, "~/dir"));
        assert_eq!(u.remote_path(), PathBuf::from("dir"));
        assert_eq!(Url::parse("sftp://h/~").unwrap().remote_path(), PathBuf::from("."));
        // The last @ ends the user info, so an unescaped @ in a password still works.
        let u = Url::parse("sftp://a:b@c@h/x").unwrap();
        assert_eq!((u.password.as_deref(), u.host.as_str()), (Some("b@c"), "h"));
        assert_eq!(Url::parse("sftp://h/a%20b%zz").unwrap().path, "/a b%zz");
    }

    #[test]
    fn rejects_bad_urls_without_showing_the_password() {
        assert!(Url::parse("sftp:///path").is_err());
        let e = Url::parse("sftp://u:secret@h:port/x").unwrap_err();
        assert!(!e.to_string().contains("secret"), "{e}");
        assert!(Url::parse("/local").is_err());
    }

    #[test]
    fn display_drops_the_password_and_round_trips() {
        let s = "sftp://me:pw@example.com:2222/var/my file%25.txt";
        let u = Url::parse(s).unwrap();
        let shown = u.display();
        assert_eq!(shown, "sftp://me@example.com:2222/var/my file%25.txt");
        let back = Url::parse(&shown).unwrap();
        assert_eq!(back, Url { password: None, ..u.clone() });
        assert_eq!(Url::parse("sftp://h:22/~/x").unwrap().display(), "sftp://h/~/x");
        assert_eq!(Url::parse("sftp://u%40corp@[::1]/").unwrap().display(), "sftp://u%40corp@[::1]/");
        assert_eq!(u.child("b").path, "/var/my file%.txt/b");
    }

    #[test]
    fn sanitize_keeps_the_password_in_memory() {
        let shown = sanitize("sftp://keeper:s3cret@sanitize.test:23/a");
        assert_eq!(shown, "sftp://keeper@sanitize.test:23/a");
        assert_eq!(password_for(&Url::parse(&shown).unwrap()).as_deref(), Some("s3cret"));
        assert_eq!(sanitize("/local/path"), "/local/path");
        assert_eq!(redact("sftp://u:pw@h/x"), "sftp://u@h/x");
    }

    #[test]
    fn unreachable_servers_fail_without_leaking_the_password() {
        // Port 1 on the local machine refuses connections.
        let url = "sftp://u:hunter2@127.0.0.1:1/x.txt";
        let e = stat(url).unwrap_err();
        assert!(!e.to_string().contains("hunter2"), "{e}");
        assert!(crate::fileio::local_path(url).is_err());
        let info = crate::fileio::path_info(url);
        assert!(!info.exists);
        assert_eq!(info.path, "sftp://u@127.0.0.1:1/x.txt");
        assert!(crate::fileio::load_text(url).is_err());
        assert!(crate::fileio::save_text(url, &["x".into()], "UTF-8", false, "LF", true, None).is_err());
        assert!(crate::folder::open_source(url).is_err());
    }

    #[test]
    fn cache_path_keeps_the_file_name() {
        let p = cache_path(&Url::parse("sftp://h/dir/a:b.csv").unwrap());
        assert_eq!(p.file_name().unwrap(), "a_b.csv");
        assert_ne!(cache_path(&Url::parse("sftp://h/x/a.txt").unwrap()), cache_path(&Url::parse("sftp://h/y/a.txt").unwrap()));
    }
}
