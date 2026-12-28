//! Versioned, shared text-rule profiles stored outside application settings and sessions.

use crate::{diff, sessions};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

const SCHEMA_VERSION: u32 = 1;
const MAX_LIBRARY_BYTES: u64 = 4 * 1024 * 1024;
const MAX_PROFILES: usize = 100;
static TEMP_ID: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TextRuleProfile {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub revision: u64,
    pub rules: Vec<diff::TextRule>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TextRuleLibrary {
    pub schema_version: u32,
    pub revision: u64,
    pub profiles: Vec<TextRuleProfile>,
}

impl Default for TextRuleLibrary {
    fn default() -> Self {
        Self {
            schema_version: SCHEMA_VERSION,
            revision: 0,
            profiles: Vec::new(),
        }
    }
}

#[derive(Debug)]
pub enum ProfileError {
    Io(io::Error),
    Invalid(String),
    Conflict(String),
}

impl std::fmt::Display for ProfileError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Io(error) => write!(f, "{error}"),
            Self::Invalid(message) | Self::Conflict(message) => f.write_str(message),
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct LoadParams {
    #[serde(default)]
    path: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SaveParams {
    #[serde(default)]
    path: Option<String>,
    expected_revision: u64,
    profile: TextRuleProfile,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct DeleteParams {
    #[serde(default)]
    path: Option<String>,
    expected_revision: u64,
    id: String,
}

fn rpc_error(error: ProfileError) -> crate::protocol::RpcError {
    use crate::protocol::{code, RpcError};
    match error {
        ProfileError::Io(error) => RpcError::new(code::IO, error.to_string()),
        ProfileError::Invalid(message) => RpcError::new(code::INVALID_PARAMS, message),
        ProfileError::Conflict(message) => RpcError::new(code::CONFLICT, message),
    }
}

/// Handles native-only library operations in the helper protocol.
pub fn dispatch(method: &str, value: Value) -> Result<Value, crate::protocol::RpcError> {
    use crate::protocol::{code, params, to_value, RpcError};
    match method {
        "textRuleProfiles.load" => {
            let p: LoadParams = params(value)?;
            to_value(load(p.path.as_deref()).map_err(rpc_error)?)
        }
        "textRuleProfiles.save" => {
            let p: SaveParams = params(value)?;
            to_value(save(p.path.as_deref(), p.expected_revision, p.profile).map_err(rpc_error)?)
        }
        "textRuleProfiles.delete" => {
            let p: DeleteParams = params(value)?;
            to_value(delete(p.path.as_deref(), p.expected_revision, &p.id).map_err(rpc_error)?)
        }
        _ => Err(RpcError::new(
            code::METHOD_NOT_FOUND,
            format!("unknown method: {method}"),
        )),
    }
}

fn library_path(path: Option<&str>) -> Result<PathBuf, ProfileError> {
    let path = path
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| sessions::config_dir().join("text-rule-profiles.json"));
    if !path.is_absolute() {
        return Err(ProfileError::Invalid(
            "The text-rule profile library path must be absolute.".into(),
        ));
    }
    Ok(path)
}

pub fn load(path: Option<&str>) -> Result<TextRuleLibrary, ProfileError> {
    let path = library_path(path)?;
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Ok(TextRuleLibrary::default())
        }
        Err(error) => return Err(ProfileError::Io(error)),
    };
    if bytes.len() as u64 > MAX_LIBRARY_BYTES {
        return Err(ProfileError::Invalid(format!(
            "The profile library exceeds the {MAX_LIBRARY_BYTES}-byte limit."
        )));
    }
    let library: TextRuleLibrary = serde_json::from_slice(&bytes).map_err(|error| {
        ProfileError::Invalid(format!(
            "Could not read the text-rule profile library: {error}"
        ))
    })?;
    validate_library(&library)?;
    Ok(library)
}

pub fn save(
    path: Option<&str>,
    expected_revision: u64,
    mut profile: TextRuleProfile,
) -> Result<TextRuleLibrary, ProfileError> {
    let path = library_path(path)?;
    validate_profile(&profile)?;
    let _lock = acquire_lock(&path)?;
    let mut library = load_from_path(&path)?;
    check_revision(&library, expected_revision)?;
    if let Some(other) = library
        .profiles
        .iter()
        .find(|other| other.id != profile.id && other.name.eq_ignore_ascii_case(&profile.name))
    {
        return Err(ProfileError::Invalid(format!(
            "A profile named \"{}\" already exists.",
            other.name
        )));
    }
    match library
        .profiles
        .iter()
        .position(|existing| existing.id == profile.id)
    {
        Some(index) => {
            profile.revision = library.profiles[index].revision.saturating_add(1);
            library.profiles[index] = profile;
        }
        None => {
            if library.profiles.len() >= MAX_PROFILES {
                return Err(ProfileError::Invalid(format!(
                    "The profile library is limited to {MAX_PROFILES} profiles."
                )));
            }
            if profile.revision != 0 {
                return Err(ProfileError::Conflict(
                    "This profile no longer exists. Reload the library before saving.".into(),
                ));
            }
            profile.revision = 1;
            library.profiles.push(profile);
        }
    }
    library.revision = library.revision.saturating_add(1);
    write_library(&path, &library)?;
    Ok(library)
}

pub fn delete(
    path: Option<&str>,
    expected_revision: u64,
    id: &str,
) -> Result<TextRuleLibrary, ProfileError> {
    let path = library_path(path)?;
    if id.is_empty() {
        return Err(ProfileError::Invalid("A profile ID is required.".into()));
    }
    let _lock = acquire_lock(&path)?;
    let mut library = load_from_path(&path)?;
    check_revision(&library, expected_revision)?;
    let original_len = library.profiles.len();
    library.profiles.retain(|profile| profile.id != id);
    if original_len == library.profiles.len() {
        return Err(ProfileError::Conflict(
            "This profile no longer exists. Reload the library before deleting it.".into(),
        ));
    }
    library.revision = library.revision.saturating_add(1);
    write_library(&path, &library)?;
    Ok(library)
}

fn check_revision(library: &TextRuleLibrary, expected: u64) -> Result<(), ProfileError> {
    if library.revision != expected {
        return Err(ProfileError::Conflict(format!(
            "The profile library changed from revision {expected} to {}. Reload it before saving.",
            library.revision
        )));
    }
    Ok(())
}

fn load_from_path(path: &Path) -> Result<TextRuleLibrary, ProfileError> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Ok(TextRuleLibrary::default())
        }
        Err(error) => return Err(ProfileError::Io(error)),
    };
    if bytes.len() as u64 > MAX_LIBRARY_BYTES {
        return Err(ProfileError::Invalid(format!(
            "The profile library exceeds the {MAX_LIBRARY_BYTES}-byte limit."
        )));
    }
    let library: TextRuleLibrary = serde_json::from_slice(&bytes).map_err(|error| {
        ProfileError::Invalid(format!(
            "Could not read the text-rule profile library: {error}"
        ))
    })?;
    validate_library(&library)?;
    Ok(library)
}

fn validate_library(library: &TextRuleLibrary) -> Result<(), ProfileError> {
    if library.schema_version != SCHEMA_VERSION {
        return Err(ProfileError::Invalid(format!(
            "Unsupported text-rule profile schema version {} (supported: {SCHEMA_VERSION}).",
            library.schema_version
        )));
    }
    if library.profiles.len() > MAX_PROFILES {
        return Err(ProfileError::Invalid(format!(
            "The profile library exceeds the {MAX_PROFILES}-profile limit."
        )));
    }
    let mut ids = HashSet::new();
    let mut names = HashSet::new();
    for profile in &library.profiles {
        validate_profile(profile)?;
        if !ids.insert(profile.id.as_str()) {
            return Err(ProfileError::Invalid(format!(
                "The profile library contains duplicate ID \"{}\".",
                profile.id
            )));
        }
        if !names.insert(profile.name.to_lowercase()) {
            return Err(ProfileError::Invalid(format!(
                "The profile library contains duplicate name \"{}\".",
                profile.name
            )));
        }
    }
    Ok(())
}

fn validate_profile(profile: &TextRuleProfile) -> Result<(), ProfileError> {
    if profile.id.is_empty() || profile.id.len() > 128 {
        return Err(ProfileError::Invalid(
            "Profile IDs must contain 1 to 128 bytes.".into(),
        ));
    }
    if profile.name.trim().is_empty() || profile.name.len() > 128 {
        return Err(ProfileError::Invalid(
            "Profile names must contain 1 to 128 bytes.".into(),
        ));
    }
    let rules = diff::Rules {
        text_rules: profile.rules.clone(),
        ..diff::Rules::default()
    };
    diff::validate_rules(&rules).map_err(ProfileError::Invalid)
}

fn lock_path(path: &Path) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(".lock");
    path.with_file_name(name)
}

struct LockGuard(PathBuf);

impl Drop for LockGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn acquire_lock(path: &Path) -> Result<LockGuard, ProfileError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(ProfileError::Io)?;
    }
    let lock = lock_path(path);
    match OpenOptions::new().write(true).create_new(true).open(&lock) {
        Ok(mut file) => {
            if let Err(error) = writeln!(file, "{}", std::process::id()).and_then(|()| file.sync_all()) {
                drop(file);
                let _ = fs::remove_file(&lock);
                return Err(ProfileError::Io(error));
            }
            Ok(LockGuard(lock))
        }
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Err(ProfileError::Conflict(format!(
            "The profile library is locked by another writer: {}. If no CompareCraft process is editing it, remove the lock file and retry.",
            lock.display()
        ))),
        Err(error) => Err(ProfileError::Io(error)),
    }
}

fn write_library(path: &Path, library: &TextRuleLibrary) -> Result<(), ProfileError> {
    validate_library(library)?;
    let bytes = serde_json::to_vec_pretty(library)
        .map_err(|error| ProfileError::Invalid(error.to_string()))?;
    if bytes.len() as u64 > MAX_LIBRARY_BYTES {
        return Err(ProfileError::Invalid(format!(
            "The saved profile library exceeds the {MAX_LIBRARY_BYTES}-byte limit."
        )));
    }
    let parent = path.parent().ok_or_else(|| {
        ProfileError::Invalid("The profile library path has no parent directory.".into())
    })?;
    fs::create_dir_all(parent).map_err(ProfileError::Io)?;

    let mut temp = None;
    for _ in 0..16 {
        let id = TEMP_ID.fetch_add(1, Ordering::Relaxed);
        let candidate = path.with_file_name(format!(
            "{}.tmp-{}-{id}",
            path.file_name().unwrap_or_default().to_string_lossy(),
            std::process::id()
        ));
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(file) => {
                temp = Some((candidate, file));
                break;
            }
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(ProfileError::Io(error)),
        }
    }
    let (temp_path, mut file) = temp.ok_or_else(|| {
        ProfileError::Io(io::Error::new(
            io::ErrorKind::AlreadyExists,
            "could not allocate a unique profile-library temporary file",
        ))
    })?;
    let write_result = (|| {
        file.write_all(&bytes)?;
        file.sync_all()?;
        drop(file);
        if path.exists() {
            let backup = path.with_file_name(format!(
                "{}.bak",
                path.file_name().unwrap_or_default().to_string_lossy()
            ));
            fs::copy(path, backup)?;
        }
        replace_file(&temp_path, path)
    })();
    if write_result.is_err() {
        let _ = fs::remove_file(&temp_path);
    }
    write_result.map_err(ProfileError::Io)
}

#[cfg(not(windows))]
fn replace_file(from: &Path, to: &Path) -> io::Result<()> {
    fs::rename(from, to)
}

#[cfg(windows)]
fn replace_file(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    let from: Vec<u16> = from
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let to: Vec<u16> = to
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    #[link(name = "Kernel32")]
    extern "system" {
        fn MoveFileExW(existing: *const u16, new: *const u16, flags: u32) -> i32;
    }
    let result = unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 0x1 | 0x8) };
    if result == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile(id: &str, name: &str) -> TextRuleProfile {
        TextRuleProfile {
            id: id.into(),
            name: name.into(),
            revision: 0,
            rules: vec![diff::TextRule::Tokens {
                id: "env".into(),
                name: "Environment".into(),
                enabled: true,
                values: vec!["DEV".into(), "QAT01".into()],
                mode: diff::TokenMatchMode::WholeToken,
                ignore_case: false,
            }],
        }
    }

    #[test]
    fn profile_writes_are_revision_checked_and_keep_a_backup() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir
            .path()
            .join("profiles.json")
            .to_string_lossy()
            .to_string();
        let first = save(Some(&path), 0, profile("p1", "Environment")).unwrap();
        assert_eq!(first.revision, 1);
        assert_eq!(first.profiles[0].revision, 1);

        let second = save(Some(&path), first.revision, profile("p1", "Environment")).unwrap();
        assert_eq!(second.revision, 2);
        assert!(PathBuf::from(&path)
            .with_file_name("profiles.json.bak")
            .exists());
        assert!(matches!(
            save(Some(&path), 1, profile("p2", "Other")),
            Err(ProfileError::Conflict(_))
        ));
        assert_eq!(load(Some(&path)).unwrap(), second);
    }

    #[test]
    fn profile_library_rejects_bad_schema_duplicate_names_and_stale_locks() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("profiles.json");
        fs::write(&path, r#"{"schemaVersion":2,"revision":0,"profiles":[]}"#).unwrap();
        assert!(load(path.to_str())
            .unwrap_err()
            .to_string()
            .contains("Unsupported"));

        let duplicate = TextRuleLibrary {
            schema_version: SCHEMA_VERSION,
            revision: 0,
            profiles: vec![profile("p1", "Environment"), profile("p2", "environment")],
        };
        assert!(validate_library(&duplicate)
            .unwrap_err()
            .to_string()
            .contains("duplicate name"));

        fs::remove_file(&path).unwrap();
        fs::write(lock_path(&path), "stale").unwrap();
        assert!(matches!(
            save(path.to_str(), 0, profile("p1", "Environment")),
            Err(ProfileError::Conflict(_))
        ));
    }
}
