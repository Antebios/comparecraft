//! Headless protocol server for `comparecraft-backend`, used by the VS Code extension.
//!
//! JSON-RPC 2.0 over stdin/stdout with `Content-Length` framing. The contract (limits, error codes,
//! lifecycle) is documented in `docs/vscode-extension/backend-protocol.md`; keep the two in sync.
//! Every method is read-only: the helper never writes, deletes or executes anything, except the empty
//! temporary file `report.make` reads for a missing side (`report::empty_file`).

use crate::protocol::{self, params, to_value};
use crate::{fileio, folder, folder_merge, hex, pix, quick, report, snapshot, table};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::io::{self, BufRead, Read, Write};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::Path;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Instant;

pub const PROTOCOL_VERSION: u64 = 1;
pub const SERVER_NAME: &str = "comparecraft-backend";
pub const MAX_MESSAGE_BYTES: usize = 64 << 20;
pub const MAX_HEADER_BYTES: usize = 8 << 10;
pub const MAX_CONCURRENT: usize = 4;
pub const MAX_QUEUED: usize = 64;
pub use crate::protocol::{code, RpcError, MAX_LINES_PER_SIDE, MAX_PICTURE_FILE_BYTES, MAX_TABLE_FILE_BYTES};
pub const METHODS: [&str; 15] = [
    "path.info",
    "text.load",
    "text.diff",
    "text.merge",
    "hex.align",
    "table.compare",
    "pix.compare",
    "pix.image",
    "folder.compare",
    "folder.compareItems",
    "folder.planSync",
    "folder.merge",
    "folder.snapshot",
    "file.quickCompare",
    "report.make",
];

/// Folder Sync modes (`folder.planSync`).
const SYNC_MODES: [&str; 5] = ["update-right", "update-left", "update-both", "mirror-right", "mirror-left"];

/// Diagnostics on stderr; stdout is reserved for protocol frames.
#[derive(Clone, Copy, Debug, Default)]
pub struct Logger {
    pub debug: bool,
}

impl Logger {
    pub fn from_env() -> Self {
        Logger { debug: std::env::var("COMPARECRAFT_BACKEND_LOG").is_ok_and(|v| v.eq_ignore_ascii_case("debug")) }
    }

    pub fn debug(&self, message: impl AsRef<str>) {
        if self.debug {
            eprintln!("{SERVER_NAME}: debug: {}", message.as_ref());
        }
    }

    pub fn warn(&self, message: impl AsRef<str>) {
        eprintln!("{SERVER_NAME}: warning: {}", message.as_ref());
    }

    pub fn error(&self, message: impl AsRef<str>) {
        eprintln!("{SERVER_NAME}: error: {}", message.as_ref());
    }
}

#[derive(Debug, PartialEq)]
pub enum Frame {
    Message(Vec<u8>),
    /// A body above `MAX_MESSAGE_BYTES`; it was read and discarded so the stream stays in sync.
    TooLarge(usize),
    Eof,
}

fn invalid(message: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message.into())
}

/// Reads one `Content-Length` framed message. Errors mean the stream is no longer trustworthy.
pub fn read_frame<R: BufRead>(input: &mut R) -> io::Result<Frame> {
    let mut header_bytes = 0usize;
    let mut length: Option<usize> = None;
    let mut first = true;
    loop {
        let mut line = Vec::new();
        let n = input.by_ref().take((MAX_HEADER_BYTES + 1 - header_bytes) as u64).read_until(b'\n', &mut line)?;
        if n == 0 {
            return if first { Ok(Frame::Eof) } else { Err(io::Error::new(io::ErrorKind::UnexpectedEof, "end of input inside a frame header")) };
        }
        first = false;
        header_bytes += n;
        if header_bytes > MAX_HEADER_BYTES || !line.ends_with(b"\n") {
            return Err(invalid("frame header is too large or truncated"));
        }
        let text = std::str::from_utf8(&line).map_err(|_| invalid("frame header is not UTF-8"))?;
        let text = text.trim_end_matches(['\r', '\n']);
        if text.is_empty() {
            break;
        }
        let (name, value) = text.split_once(':').ok_or_else(|| invalid(format!("malformed header line: {text}")))?;
        if name.trim().eq_ignore_ascii_case("content-length") {
            let parsed = value.trim().parse::<usize>().map_err(|_| invalid(format!("invalid Content-Length: {}", value.trim())))?;
            length = Some(parsed);
        }
    }
    let length = length.ok_or_else(|| invalid("missing Content-Length header"))?;
    if length > MAX_MESSAGE_BYTES {
        let skipped = io::copy(&mut input.by_ref().take(length as u64), &mut io::sink())?;
        if skipped != length as u64 {
            return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "end of input inside an oversized frame"));
        }
        return Ok(Frame::TooLarge(length));
    }
    let mut body = vec![0u8; length];
    input.read_exact(&mut body)?;
    Ok(Frame::Message(body))
}

pub fn write_frame<W: Write + ?Sized>(output: &mut W, body: &[u8]) -> io::Result<()> {
    write!(output, "Content-Length: {}\r\n\r\n", body.len())?;
    output.write_all(body)?;
    output.flush()
}

// ---------------------------------------------------------------------------------------------------
// Methods

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PathParams {
    path: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct HexParams {
    left: String,
    right: String,
    #[serde(default)]
    align: hex::HexAlign,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TableParams {
    left: String,
    right: String,
    #[serde(default)]
    options: table::TableOptions,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct PixParams {
    left: String,
    right: String,
    #[serde(default)]
    options: pix::PixOptions,
    /// Already rasterised pictures (base64 or data URL) for formats the decoder does not support.
    #[serde(default)]
    left_data: Option<String>,
    #[serde(default)]
    right_data: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct FolderParams {
    left: String,
    right: String,
    #[serde(default)]
    options: Option<Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct FolderItemsParams {
    left: String,
    right: String,
    rels: Vec<String>,
    #[serde(default)]
    options: Option<Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SyncParams {
    left: String,
    right: String,
    mode: String,
    #[serde(default)]
    options: Option<Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct MergeParams {
    left: String,
    right: String,
    #[serde(default)]
    base: Option<String>,
    #[serde(default)]
    output: Option<String>,
    #[serde(default)]
    options: Option<Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SnapshotParams {
    folder: String,
    #[serde(default)]
    crc: bool,
    #[serde(default = "yes")]
    empty_dirs: bool,
    #[serde(default)]
    options: Option<Value>,
}

const fn yes() -> bool {
    true
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReportParams {
    request: report::Request,
    spec: report::DialogSpec,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct QuickCompareParams {
    left: String,
    right: String,
    mode: String,
}

fn absolute(path: &str) -> Result<(), RpcError> {
    if path.is_empty() || !Path::new(path).is_absolute() {
        return Err(RpcError::new(code::INVALID_PARAMS, format!("path must be absolute: {path:?}")));
    }
    Ok(())
}

fn require_path_kind(path: &str, directory: bool) -> Result<(), RpcError> {
    absolute(path)?;
    let metadata = std::fs::metadata(path).map_err(|e| io_error(path, &e))?;
    let matches = if directory { metadata.is_dir() } else { metadata.is_file() };
    if !matches {
        return Err(RpcError::new(
            code::INVALID_PARAMS,
            format!("path must be an existing {}: {path:?}", if directory { "directory" } else { "file" }),
        ));
    }
    Ok(())
}

/// A folder side: an existing directory, or a snapshot file standing in for one.
fn require_folder_side(path: &str) -> Result<(), RpcError> {
    absolute(path)?;
    if snapshot::is_snapshot(Path::new(path)) {
        return Ok(());
    }
    require_path_kind(path, true)
}

fn require_readable_directory(path: &str) -> Result<(), RpcError> {
    let mut entries = std::fs::read_dir(path).map_err(|e| io_error(path, &e))?;
    if let Some(Err(e)) = entries.next() {
        return Err(io_error(path, &e));
    }
    Ok(())
}

fn safe_relative_path(path: &str, allow_empty: bool) -> bool {
    if path.is_empty() {
        return allow_empty;
    }
    if path.starts_with('/')
        || path.contains('\\')
        || path.contains(':')
        || path.chars().any(char::is_control)
    {
        return false;
    }
    path.split('/').all(|segment| !segment.is_empty() && segment != "." && segment != "..")
}

fn reject_unknown_fields(value: &Value, path: &str, allowed: &[&str]) -> Result<(), RpcError> {
    let Value::Object(object) = value else {
        return Err(RpcError::new(code::INVALID_PARAMS, format!("{path} must be an object")));
    };
    if let Some(unknown) = object.keys().find(|key| !allowed.contains(&key.as_str())) {
        return Err(RpcError::new(code::INVALID_PARAMS, format!("unknown {path} field: {unknown}")));
    }
    Ok(())
}

/// Folder `options` fields this backend accepts; advertised in `initialize` so clients can leave out newer fields
/// when talking to an older backend.
const OPTION_FIELDS: &[&str] = &[
    "criteria",
    "timeToleranceSecs",
    "include",
    "exclude",
    "includeFolders",
    "otherFilters",
    "excludeHidden",
    "flatten",
    "ignoreDst",
    "ignoreTz",
    "ignoreCaseNames",
    "followSymlinks",
    "dotNamesFirst",
    "align",
    "respectGitignore",
    "detectMoves",
];

fn folder_options(value: Option<Value>) -> Result<folder::FolderOptions, RpcError> {
    let Some(value) = value.filter(|v| !v.is_null()) else {
        return Ok(folder::FolderOptions::default());
    };
    const FILTER_FIELDS: &[&str] = &[
        "kind",
        "enabled",
        "newer",
        "days",
        "date",
        "larger",
        "size",
        "notContaining",
        "text",
        "caseSensitive",
        "wholeWords",
        "regex",
    ];
    const ALIGN_FIELDS: &[&str] = &["parent", "left", "right"];

    reject_unknown_fields(&value, "options", OPTION_FIELDS)?;
    if let Some(filters) = value.get("otherFilters") {
        let filters = filters.as_array().ok_or_else(|| RpcError::new(code::INVALID_PARAMS, "options.otherFilters must be an array"))?;
        for filter in filters {
            reject_unknown_fields(filter, "options.otherFilters[]", FILTER_FIELDS)?;
        }
    }
    if let Some(alignments) = value.get("align") {
        let alignments = alignments.as_array().ok_or_else(|| RpcError::new(code::INVALID_PARAMS, "options.align must be an array"))?;
        for alignment in alignments {
            reject_unknown_fields(alignment, "options.align[]", ALIGN_FIELDS)?;
            let parent = alignment.get("parent").and_then(Value::as_str).unwrap_or("");
            let left = alignment.get("left").and_then(Value::as_str).unwrap_or("");
            let right = alignment.get("right").and_then(Value::as_str).unwrap_or("");
            if !safe_relative_path(parent, true) || !safe_relative_path(left, false) || left.contains('/')
                || !safe_relative_path(right, false) || right.contains('/')
            {
                return Err(RpcError::new(code::INVALID_PARAMS, "alignment paths must use safe relative parent paths and single-segment names"));
            }
        }
    }

    let options: folder::FolderOptions = serde_json::from_value(value)
        .map_err(|e| RpcError::new(code::INVALID_PARAMS, format!("invalid folder options: {e}")))?;
    if !matches!(options.criteria.as_str(), "timesize" | "size" | "binary" | "crc" | "rules") {
        return Err(RpcError::new(code::INVALID_PARAMS, format!("invalid folder comparison criteria: {}", options.criteria)));
    }
    if options.time_tolerance_secs < 0 || options.time_tolerance_secs > i64::MAX / 1000 {
        return Err(RpcError::new(code::INVALID_PARAMS, "timeToleranceSecs must be between 0 and i64::MAX / 1000"));
    }
    for filter in &options.other_filters {
        if !matches!(filter.kind.as_str(), "date" | "size" | "content") {
            return Err(RpcError::new(code::INVALID_PARAMS, format!("invalid folder filter kind: {}", filter.kind)));
        }
        if filter.kind == "content" && filter.regex {
            let pattern = if filter.whole_words { format!(r"\b(?:{})\b", filter.text) } else { filter.text.clone() };
            let mut builder = regex::bytes::RegexBuilder::new(&pattern);
            builder.case_insensitive(!filter.case_sensitive);
            builder.build().map_err(|e| RpcError::new(code::INVALID_PARAMS, format!("invalid content filter regex: {e}")))?;
        }
    }
    Ok(options)
}

fn quick_mode(mode: &str) -> Result<quick::QcMode, RpcError> {
    match mode {
        "rules" => Ok(quick::QcMode::Rules),
        "size" => Ok(quick::QcMode::Size),
        "crc" => Ok(quick::QcMode::Crc),
        "binary" => Ok(quick::QcMode::Binary),
        _ => Err(RpcError::new(code::INVALID_PARAMS, format!("invalid quick comparison mode: {mode}"))),
    }
}

fn io_error(path: &str, e: &io::Error) -> RpcError {
    RpcError::new(code::IO, format!("{path}: {e}")).with_data(json!({ "path": path, "kind": format!("{:?}", e.kind()) }))
}

/// Rejects files above `limit` bytes before an engine reads them whole.
fn limit_file(path: &str, limit: u64) -> Result<(), RpcError> {
    let actual = std::fs::metadata(path).map_err(|e| io_error(path, &e))?.len();
    if actual > limit {
        return Err(RpcError::new(code::LIMIT, format!("{path} is {actual} bytes; the limit is {limit}"))
            .with_data(json!({ "limit": limit, "actual": actual })));
    }
    Ok(())
}

/// Runs one engine method. Public so the method layer can be tested without framing.
pub fn call(method: &str, value: Value) -> Result<Value, RpcError> {
    match method {
        "path.info" => {
            let p: PathParams = params(value)?;
            absolute(&p.path)?;
            to_value(fileio::path_info(&p.path))
        }
        "text.load" => {
            let p: PathParams = params(value)?;
            absolute(&p.path)?;
            let file = fileio::load_text(&p.path).map_err(|e| io_error(&p.path, &e))?;
            to_value(file)
        }
        "hex.align" => {
            let p: HexParams = params(value)?;
            absolute(&p.left)?;
            absolute(&p.right)?;
            // Files above hex::ALIGN_MEMORY_LIMIT are streamed and compared positionally.
            let aligned = hex::hex_align(&p.left, &p.right, p.align).map_err(|e| io_error(&format!("{} / {}", p.left, p.right), &e))?;
            to_value(aligned)
        }
        "table.compare" => {
            let p: TableParams = params(value)?;
            for path in [&p.left, &p.right] {
                absolute(path)?;
                limit_file(path, MAX_TABLE_FILE_BYTES)?;
            }
            let result = table::compare_tables(&p.left, &p.right, &p.options).map_err(|e| io_error(&format!("{} / {}", p.left, p.right), &e))?;
            to_value(result)
        }
        "pix.compare" => {
            let p: PixParams = params(value)?;
            for (path, data) in [(&p.left, &p.left_data), (&p.right, &p.right_data)] {
                absolute(path)?;
                if data.is_none() {
                    limit_file(path, MAX_PICTURE_FILE_BYTES)?;
                }
            }
            let result = pix::pix_compare(&p.left, &p.right, &p.options, p.left_data.as_deref(), p.right_data.as_deref())
                .map_err(|e| RpcError::new(code::IO, e))?;
            to_value(result)
        }
        "pix.image" => {
            let p: PathParams = params(value)?;
            absolute(&p.path)?;
            limit_file(&p.path, MAX_PICTURE_FILE_BYTES)?;
            to_value(pix::pix_image(&p.path).map_err(|e| RpcError::new(code::IO, format!("{}: {e}", p.path)))?)
        }
        "folder.compare" => {
            let p: FolderParams = params(value)?;
            require_folder_side(&p.left)?;
            require_folder_side(&p.right)?;
            let options = folder_options(p.options)?;
            let result = folder::compare_folders(&p.left, &p.right, &options)
                .map_err(|e| io_error(&format!("{} / {}", p.left, p.right), &e))?;
            to_value(result)
        }
        "folder.compareItems" => {
            let p: FolderItemsParams = params(value)?;
            for side in [&p.left, &p.right] {
                require_folder_side(side)?;
                if !snapshot::is_snapshot(Path::new(side)) {
                    require_readable_directory(side)?;
                }
            }
            for rel in &p.rels {
                if !safe_relative_path(rel, false) {
                    return Err(RpcError::new(code::INVALID_PARAMS, format!("item path must be a safe relative path: {rel:?}")));
                }
            }
            let options = folder_options(p.options)?;
            to_value(folder::compare_items(&p.left, &p.right, &p.rels, &options))
        }
        "folder.planSync" => {
            // Only plans: the client performs (or not) the returned actions.
            let p: SyncParams = params(value)?;
            require_folder_side(&p.left)?;
            require_folder_side(&p.right)?;
            if !SYNC_MODES.contains(&p.mode.as_str()) {
                return Err(RpcError::new(code::INVALID_PARAMS, format!("invalid sync mode: {}", p.mode)));
            }
            let options = folder_options(p.options)?;
            let actions = folder::plan_sync_folders(&p.left, &p.right, &options, &p.mode)
                .map_err(|e| io_error(&format!("{} / {}", p.left, p.right), &e))?;
            to_value(actions)
        }
        "folder.merge" => {
            // Classifies changes only; the client copies the chosen versions into the output folder.
            let p: MergeParams = params(value)?;
            require_folder_side(&p.left)?;
            require_folder_side(&p.right)?;
            let base = p.base.filter(|b| !b.is_empty());
            if let Some(base) = &base {
                require_folder_side(base)?;
            }
            // The output folder may not exist yet; its files are only looked up.
            let output = p.output.filter(|o| !o.is_empty());
            if let Some(output) = &output {
                absolute(output)?;
            }
            let options = folder_options(p.options)?;
            let result = folder_merge::compare_merge(&p.left, &p.right, base.as_deref(), output.as_deref(), &options)
                .map_err(|e| io_error(&format!("{} / {}", p.left, p.right), &e))?;
            to_value(result)
        }
        "file.quickCompare" => {
            let p: QuickCompareParams = params(value)?;
            require_path_kind(&p.left, false)?;
            require_path_kind(&p.right, false)?;
            let mode = quick_mode(&p.mode)?;
            Ok(json!(quick::quick_compare(Path::new(&p.left), Path::new(&p.right), mode)))
        }
        "folder.snapshot" => {
            // The snapshot itself; the client writes the file.
            let p: SnapshotParams = params(value)?;
            require_path_kind(&p.folder, true)?;
            let options = match p.options {
                Some(options) if !options.is_null() => Some(folder_options(Some(options))?),
                _ => None,
            };
            let file = snapshot::build(&p.folder, p.crc, p.empty_dirs, options.as_ref()).map_err(|e| io_error(&p.folder, &e))?;
            let count = file.entries.len();
            Ok(json!({ "snapshot": to_value(file)?, "count": count }))
        }
        "report.make" => {
            // The report's content only; the client shows or saves it.
            let p: ReportParams = params(value)?;
            match &p.request {
                report::Request::Pair { left, right, .. } => {
                    // An empty side is text the viewer holds (`view`), not a file.
                    for path in [left, right].into_iter().filter(|p| !p.is_empty()) {
                        absolute(path)?;
                    }
                }
                report::Request::Files { files, .. } => {
                    for path in files.iter().flat_map(|(_, l, r)| [l, r]).flatten() {
                        absolute(path)?;
                    }
                }
                report::Request::Folder { .. } => {}
            }
            let spec = p.spec.into_spec();
            let html = spec.html();
            let out = report::make(p.request, &spec).map_err(|e| RpcError::new(code::IO, e))?;
            Ok(json!({ "content": if html { report::inline_files(&out) } else { out.content }, "html": html }))
        }
        "text.diff" => protocol::text_diff(value),
        "text.merge" => protocol::text_merge(value),
        #[cfg(test)]
        "test.sleep" => {
            std::thread::sleep(std::time::Duration::from_millis(value["ms"].as_u64().unwrap_or(0)));
            Ok(Value::Null)
        }
        _ => Err(RpcError::new(code::METHOD_NOT_FOUND, format!("unknown method: {method}"))),
    }
}

fn dispatchable(method: &str) -> bool {
    METHODS.contains(&method) || (cfg!(test) && method == "test.sleep")
}

// ---------------------------------------------------------------------------------------------------
// Server

struct Job {
    key: String,
    id: Value,
    method: String,
    params: Value,
}

#[derive(Default)]
struct State {
    queue: VecDeque<Job>,
    /// Requests that are queued or running and still owe a response, by id key.
    pending: HashMap<String, Value>,
    closing: bool,
}

struct Shared {
    output: Mutex<Box<dyn Write + Send>>,
    state: Mutex<State>,
    ready: Condvar,
    log: Logger,
}

impl Shared {
    fn send(&self, message: &Value) {
        let mut body = message.to_string().into_bytes();
        if body.len() > MAX_MESSAGE_BYTES {
            let id = message.get("id").cloned().unwrap_or(Value::Null);
            let e = RpcError::new(code::LIMIT, format!("response of {} bytes exceeds maxMessageBytes", body.len()))
                .with_data(json!({ "limit": MAX_MESSAGE_BYTES, "actual": body.len() }));
            self.log.warn(&e.message);
            body = json!({ "jsonrpc": "2.0", "id": id, "error": e.to_json() }).to_string().into_bytes();
        }
        let mut out = self.output.lock().unwrap_or_else(|p| p.into_inner());
        if let Err(e) = write_frame(&mut **out, &body) {
            self.log.error(format!("could not write to stdout: {e}"));
        }
    }

    fn reply(&self, id: &Value, result: Result<Value, RpcError>) {
        let message = match result {
            Ok(r) => json!({ "jsonrpc": "2.0", "id": id, "result": r }),
            Err(e) => json!({ "jsonrpc": "2.0", "id": id, "error": e.to_json() }),
        };
        self.send(&message);
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|p| p.into_inner())
    }
}

fn worker(shared: Arc<Shared>) {
    loop {
        let job = {
            let mut state = shared.lock();
            loop {
                if let Some(job) = state.queue.pop_front() {
                    break job;
                }
                if state.closing {
                    return;
                }
                state = shared.ready.wait(state).unwrap_or_else(|p| p.into_inner());
            }
        };
        if !shared.lock().pending.contains_key(&job.key) {
            continue;
        }
        let started = Instant::now();
        let result = catch_unwind(AssertUnwindSafe(|| call(&job.method, job.params))).unwrap_or_else(|_| {
            shared.log.error(format!("{} (id {}) panicked", job.method, job.key));
            Err(RpcError::new(code::INTERNAL, format!("internal error while running {}", job.method)))
        });
        shared.log.debug(format!("{} id={} {:?} {}", job.method, job.key, started.elapsed(), if result.is_ok() { "ok" } else { "error" }));
        // A cancelled request was already answered; its late result is dropped.
        if shared.lock().pending.remove(&job.key).is_some() {
            shared.reply(&job.id, result);
        } else {
            shared.log.debug(format!("dropped result of cancelled request id={}", job.key));
        }
    }
}

fn id_key(id: &Value) -> String {
    id.to_string()
}

/// Serves the protocol until `exit`, end of input or a framing error, and returns the process exit code.
pub fn serve<R: BufRead>(mut input: R, output: Box<dyn Write + Send>, log: Logger) -> i32 {
    let shared = Arc::new(Shared { output: Mutex::new(output), state: Mutex::new(State::default()), ready: Condvar::new(), log });
    let workers = std::thread::available_parallelism().map_or(1, |n| n.get()).clamp(1, MAX_CONCURRENT);
    for _ in 0..workers {
        let s = Arc::clone(&shared);
        std::thread::spawn(move || worker(s));
    }
    let mut initialized = false;
    let mut shut_down = false;
    let code = loop {
        let body = match read_frame(&mut input) {
            Ok(Frame::Message(body)) => body,
            Ok(Frame::TooLarge(n)) => {
                log.warn(format!("discarded a {n}-byte message above maxMessageBytes"));
                let e = RpcError::new(code::INVALID_REQUEST, format!("message of {n} bytes exceeds maxMessageBytes"))
                    .with_data(json!({ "limit": MAX_MESSAGE_BYTES, "actual": n }));
                shared.reply(&Value::Null, Err(e));
                continue;
            }
            Ok(Frame::Eof) => break if shut_down { 0 } else { 1 },
            Err(e) => {
                log.error(format!("protocol stream error: {e}"));
                break 2;
            }
        };
        let message: Value = match serde_json::from_slice(&body) {
            Ok(v) => v,
            Err(e) => {
                shared.reply(&Value::Null, Err(RpcError::new(code::PARSE_ERROR, format!("invalid JSON: {e}"))));
                continue;
            }
        };
        let id = message.get("id").cloned();
        let bad = |why: &str| RpcError::new(code::INVALID_REQUEST, why.to_string());
        if !message.is_object() || message.get("jsonrpc") != Some(&json!("2.0")) {
            shared.reply(&Value::Null, Err(bad("expected a JSON-RPC 2.0 object")));
            continue;
        }
        let Some(method) = message.get("method").and_then(Value::as_str).map(str::to_string) else {
            if message.get("result").is_none() && message.get("error").is_none() {
                shared.reply(id.as_ref().unwrap_or(&Value::Null), Err(bad("missing method")));
            }
            continue;
        };
        let params = message.get("params").cloned().unwrap_or(Value::Null);

        let Some(id) = id else {
            match method.as_str() {
                "exit" => break if shut_down { 0 } else { 1 },
                "$/cancelRequest" if initialized => {
                    let Some(target) = params.get("id").filter(|v| v.is_number() || v.is_string()) else { continue };
                    let key = id_key(target);
                    let mut state = shared.lock();
                    if state.pending.remove(&key).is_some() {
                        state.queue.retain(|j| j.key != key);
                        drop(state);
                        log.debug(format!("cancelled id={key}"));
                        shared.reply(target, Err(RpcError::new(code::CANCELLED, "request cancelled")));
                    }
                }
                other => log.debug(format!("ignored notification {other}")),
            }
            continue;
        };
        if !(id.is_number() || id.is_string()) {
            shared.reply(&Value::Null, Err(bad("id must be a number or string")));
            continue;
        }
        if shut_down {
            shared.reply(&id, Err(bad("the server is shutting down")));
            continue;
        }
        match method.as_str() {
            "initialize" if initialized => shared.reply(&id, Err(bad("already initialized"))),
            "initialize" => {
                let offered: Vec<u64> = params
                    .get("protocolVersions")
                    .and_then(Value::as_array)
                    .map(|a| a.iter().filter_map(Value::as_u64).collect())
                    .unwrap_or_default();
                if offered.contains(&PROTOCOL_VERSION) {
                    initialized = true;
                    let client = params.get("client").map(Value::to_string).unwrap_or_default();
                    log.debug(format!("initialized protocol {PROTOCOL_VERSION} for {client}"));
                    shared.reply(
                        &id,
                        Ok(json!({
                            "protocolVersion": PROTOCOL_VERSION,
                            "server": { "name": SERVER_NAME, "version": crate::APP_VERSION },
                            "capabilities": { "methods": METHODS, "folderOptions": OPTION_FIELDS },
                            "limits": {
                                "maxMessageBytes": MAX_MESSAGE_BYTES,
                                "maxConcurrentRequests": workers,
                                "maxQueuedRequests": MAX_QUEUED,
                                "maxLinesPerSide": MAX_LINES_PER_SIDE
                            }
                        })),
                    );
                } else {
                    let e = RpcError::new(code::UNSUPPORTED_PROTOCOL, format!("no common protocol version; this backend supports {PROTOCOL_VERSION}"))
                        .with_data(json!({ "supported": [PROTOCOL_VERSION] }));
                    shared.reply(&id, Err(e));
                }
            }
            _ if !initialized => shared.reply(&id, Err(RpcError::new(code::NOT_INITIALIZED, "initialize first"))),
            "shutdown" => {
                shut_down = true;
                shared.reply(&id, Ok(Value::Null));
            }
            m if dispatchable(m) => {
                let key = id_key(&id);
                let mut state = shared.lock();
                if state.pending.contains_key(&key) {
                    drop(state);
                    shared.reply(&id, Err(bad("duplicate request id")));
                } else if state.queue.len() >= MAX_QUEUED {
                    drop(state);
                    shared.reply(&id, Err(RpcError::new(code::BUSY, "too many queued requests")));
                } else {
                    state.pending.insert(key.clone(), id.clone());
                    state.queue.push_back(Job { key, id, method, params });
                    drop(state);
                    shared.ready.notify_one();
                }
            }
            m => shared.reply(&id, Err(RpcError::new(code::METHOD_NOT_FOUND, format!("unknown method: {m}")))),
        }
    };
    let mut state = shared.lock();
    state.closing = true;
    state.queue.clear();
    drop(state);
    shared.ready.notify_all();
    code
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::diff;
    use std::io::Cursor;

    #[derive(Clone, Default)]
    struct Sink(Arc<Mutex<Vec<u8>>>);

    impl Write for Sink {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    fn frame(v: Value) -> Vec<u8> {
        let mut out = Vec::new();
        write_frame(&mut out, v.to_string().as_bytes()).unwrap();
        out
    }

    fn run(messages: &[Value]) -> (i32, Vec<Value>) {
        let input: Vec<u8> = messages.iter().flat_map(|m| frame(m.clone())).collect();
        run_raw(input)
    }

    fn run_raw(input: Vec<u8>) -> (i32, Vec<Value>) {
        let sink = Sink::default();
        let code = serve(Cursor::new(input), Box::new(sink.clone()), Logger::default());
        let bytes = sink.0.lock().unwrap().clone();
        let mut cursor = Cursor::new(bytes);
        let mut out = Vec::new();
        while let Frame::Message(body) = read_frame(&mut cursor).unwrap() {
            out.push(serde_json::from_slice(&body).unwrap());
        }
        (code, out)
    }

    fn init() -> Value {
        json!({ "jsonrpc": "2.0", "id": 0, "method": "initialize", "params": { "protocolVersions": [1], "client": { "name": "test" } } })
    }

    fn req(id: i64, method: &str, params: Value) -> Value {
        json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params })
    }

    fn by_id(out: &[Value], id: i64) -> &Value {
        out.iter().find(|m| m["id"] == json!(id)).unwrap_or_else(|| panic!("no response {id}: {out:?}"))
    }

    // Responses to queued work arrive asynchronously; keep stdin open until they are written.
    fn run_waiting(messages: &[Value], expected: usize) -> (i32, Vec<Value>) {
        let (reader, mut writer) = pipe();
        let sink = Sink::default();
        let s2 = sink.clone();
        let handle = std::thread::spawn(move || serve(io::BufReader::new(reader), Box::new(s2), Logger::default()));
        for m in messages {
            writer.write_all(&frame(m.clone())).unwrap();
        }
        let deadline = Instant::now() + std::time::Duration::from_secs(20);
        loop {
            let count = parse_all(&sink.0.lock().unwrap()).len();
            if count >= expected || Instant::now() > deadline {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        writer.write_all(&frame(json!({ "jsonrpc": "2.0", "id": 999, "method": "shutdown" }))).unwrap();
        writer.write_all(&frame(json!({ "jsonrpc": "2.0", "method": "exit" }))).unwrap();
        drop(writer);
        let code = handle.join().unwrap();
        let out = parse_all(&sink.0.lock().unwrap());
        (code, out)
    }

    fn parse_all(bytes: &[u8]) -> Vec<Value> {
        let mut cursor = Cursor::new(bytes.to_vec());
        let mut out = Vec::new();
        while let Ok(Frame::Message(body)) = read_frame(&mut cursor) {
            out.push(serde_json::from_slice(&body).unwrap());
        }
        out
    }

    /// A minimal in-memory pipe: the reader blocks until data arrives or the writer is dropped.
    fn pipe() -> (PipeReader, PipeWriter) {
        let shared = Arc::new((Mutex::new((VecDeque::new(), false)), Condvar::new()));
        (PipeReader(Arc::clone(&shared)), PipeWriter(shared))
    }

    type PipeState = Arc<(Mutex<(VecDeque<u8>, bool)>, Condvar)>;
    struct PipeReader(PipeState);
    struct PipeWriter(PipeState);

    impl Read for PipeReader {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            let (lock, cv) = &*self.0;
            let mut g = lock.lock().unwrap();
            while g.0.is_empty() && !g.1 {
                g = cv.wait(g).unwrap();
            }
            let n = buf.len().min(g.0.len());
            for (i, b) in g.0.drain(..n).enumerate() {
                buf[i] = b;
            }
            Ok(n)
        }
    }

    impl Write for PipeWriter {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            let (lock, cv) = &*self.0;
            lock.lock().unwrap().0.extend(buf);
            cv.notify_all();
            Ok(buf.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    impl Drop for PipeWriter {
        fn drop(&mut self) {
            let (lock, cv) = &*self.0;
            lock.lock().unwrap().1 = true;
            cv.notify_all();
        }
    }

    #[test]
    fn frames_round_trip_and_reject_bad_headers() {
        let mut c = Cursor::new(b"Content-Type: x\r\ncontent-length: 2\r\n\r\n{}".to_vec());
        assert_eq!(read_frame(&mut c).unwrap(), Frame::Message(b"{}".to_vec()));
        assert_eq!(read_frame(&mut c).unwrap(), Frame::Eof);
        assert!(read_frame(&mut Cursor::new(b"X: 1\r\n\r\n{}".to_vec())).is_err());
        assert!(read_frame(&mut Cursor::new(b"Content-Length: abc\r\n\r\n".to_vec())).is_err());
        assert!(read_frame(&mut Cursor::new(b"Content-Length: 5\r\n\r\n{}".to_vec())).is_err());
        let huge = format!("X-Pad: {}\r\n", "a".repeat(MAX_HEADER_BYTES));
        assert!(read_frame(&mut Cursor::new(huge.into_bytes())).is_err());
    }

    #[test]
    fn oversized_bodies_are_skipped_without_losing_sync() {
        let n = MAX_MESSAGE_BYTES + 1;
        let mut input = format!("Content-Length: {n}\r\n\r\n").into_bytes();
        input.resize(input.len() + n, b' ');
        input.extend(frame(init()));
        let mut c = Cursor::new(input.clone());
        assert_eq!(read_frame(&mut c).unwrap(), Frame::TooLarge(n));
        assert!(matches!(read_frame(&mut c).unwrap(), Frame::Message(_)));
        let (code, out) = run_raw(input);
        assert_eq!(code, 1);
        assert_eq!(out[0]["error"]["code"], json!(code::INVALID_REQUEST));
        assert_eq!(out[0]["id"], Value::Null);
        assert_eq!(out[1]["result"]["protocolVersion"], json!(1));
    }

    #[test]
    fn handshake_negotiates_and_gates_requests() {
        let (code, out) = run(&[
            req(1, "text.diff", json!({ "left": [], "right": [] })),
            json!({ "jsonrpc": "2.0", "id": 2, "method": "initialize", "params": { "protocolVersions": [7, 8] } }),
            init(),
            init(),
            req(3, "nope", json!({})),
            req(4, "shutdown", Value::Null),
            req(5, "path.info", json!({ "path": "/" })),
            json!({ "jsonrpc": "2.0", "method": "exit" }),
        ]);
        assert_eq!(code, 0);
        assert_eq!(by_id(&out, 1)["error"]["code"], json!(code::NOT_INITIALIZED));
        assert_eq!(by_id(&out, 2)["error"]["code"], json!(code::UNSUPPORTED_PROTOCOL));
        assert_eq!(by_id(&out, 2)["error"]["data"]["supported"], json!([1]));
        let inits: Vec<&Value> = out.iter().filter(|m| m["id"] == json!(0)).collect();
        assert_eq!(inits[0]["result"]["server"]["name"], json!(SERVER_NAME));
        assert_eq!(inits[0]["result"]["capabilities"]["methods"], json!(METHODS));
        assert_eq!(inits[0]["result"]["capabilities"]["folderOptions"], json!(OPTION_FIELDS));
        assert_eq!(
            json!(METHODS),
            json!([
                "path.info", "text.load", "text.diff", "text.merge", "hex.align", "table.compare", "pix.compare",
                "pix.image", "folder.compare", "folder.compareItems", "folder.planSync", "folder.merge", "folder.snapshot",
                "file.quickCompare", "report.make"
            ])
        );
        assert_eq!(inits[1]["error"]["code"], json!(code::INVALID_REQUEST));
        assert_eq!(by_id(&out, 3)["error"]["code"], json!(code::METHOD_NOT_FOUND));
        assert_eq!(by_id(&out, 4)["result"], Value::Null);
        assert_eq!(by_id(&out, 5)["error"]["code"], json!(code::INVALID_REQUEST));
    }

    #[test]
    fn exit_without_shutdown_and_eof_report_failure() {
        assert_eq!(run(&[init(), json!({ "jsonrpc": "2.0", "method": "exit" })]).0, 1);
        assert_eq!(run(&[init()]).0, 1);
        assert_eq!(run_raw(b"Content-Length: 9\r\n\r\n{".to_vec()).0, 2);
    }

    #[test]
    fn malformed_messages_get_errors_and_the_server_continues() {
        let mut input = Vec::new();
        write_frame(&mut input, b"not json").unwrap();
        input.extend(frame(json!([1, 2])));
        input.extend(frame(json!({ "jsonrpc": "2.0", "id": [1], "method": "initialize" })));
        input.extend(frame(json!({ "jsonrpc": "2.0", "id": 1, "result": 5 })));
        input.extend(frame(init()));
        let (_, out) = run_raw(input);
        assert_eq!(out[0]["error"]["code"], json!(code::PARSE_ERROR));
        assert_eq!(out[1]["error"]["code"], json!(code::INVALID_REQUEST));
        assert_eq!(out[2]["error"]["code"], json!(code::INVALID_REQUEST));
        assert_eq!(out[3]["result"]["protocolVersion"], json!(1));
        assert_eq!(out.len(), 4);
    }

    #[test]
    fn engine_methods_match_the_desktop_engine() {
        let left = vec!["a".to_string(), "b".to_string()];
        let right = vec!["a".to_string(), "c".to_string()];
        let strict = json!({ "ignoreCase": false, "ignoreLeadingWs": false, "ignoreTrailingWs": false, "ignoreEmbeddedWs": false, "ignoreBlankLines": false });
        let got = call("text.diff", json!({ "left": left, "right": right, "rules": strict.clone() })).unwrap();
        let rules: diff::Rules = serde_json::from_value(strict).unwrap();
        assert_eq!(got, serde_json::to_value(diff::diff_lines(&left, &right, &rules)).unwrap());
        assert_eq!(got["identical"], json!(false));

        let merged = call("text.merge", json!({ "base": ["x"], "left": ["x", "l"], "right": ["r", "x"] })).unwrap();
        assert_eq!(merged["conflicts"], json!(0));

        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("f.txt");
        std::fs::write(&file, "\u{feff}one\r\ntwo\r\n").unwrap();
        let path = file.to_string_lossy().to_string();
        let loaded = call("text.load", json!({ "path": path })).unwrap();
        assert_eq!(loaded["lines"], json!(["one", "two"]));
        assert_eq!(loaded["bom"], json!(true));
        assert_eq!(loaded["eol"], json!("CRLF"));
        assert_eq!(call("path.info", json!({ "path": path })).unwrap()["exists"], json!(true));
    }

    #[test]
    fn invalid_params_are_explicit() {
        let err = |m: &str, p: Value| call(m, p).unwrap_err().code;
        assert_eq!(err("text.diff", json!({ "left": [] })), code::INVALID_PARAMS);
        assert_eq!(err("text.diff", json!({ "left": [], "right": [], "extra": 1 })), code::INVALID_PARAMS);
        assert_eq!(err("text.diff", json!({ "left": [], "right": [], "rules": { "ignoreCas": true } })), code::INVALID_PARAMS);
        assert_eq!(err("text.diff", json!({ "left": [], "right": [], "rules": 3 })), code::INVALID_PARAMS);
        assert_eq!(err("text.load", json!({ "path": "relative.txt" })), code::INVALID_PARAMS);
        assert_eq!(err("path.info", Value::Null), code::INVALID_PARAMS);
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("missing.txt").to_string_lossy().to_string();
        let e = call("text.load", json!({ "path": missing })).unwrap_err();
        assert_eq!(e.code, code::IO);
        assert_eq!(e.data.unwrap()["kind"], json!("NotFound"));
        let big = vec![String::new(); MAX_LINES_PER_SIDE + 1];
        let e = call("text.diff", json!({ "left": big, "right": [] })).unwrap_err();
        assert_eq!(e.code, code::LIMIT);
    }

    #[test]
    fn view_methods_match_the_desktop_engines() {
        let dir = tempfile::tempdir().unwrap();
        let file = |name: &str, bytes: &[u8]| {
            let p = dir.path().join(name);
            std::fs::write(&p, bytes).unwrap();
            p.to_string_lossy().to_string()
        };
        let (a, b) = (file("a.bin", b"0123456789abcdef"), file("b.bin", b"0123X56789abcdefZZ"));
        let got = call("hex.align", json!({ "left": a, "right": b, "align": "none" })).unwrap();
        assert_eq!(got, serde_json::to_value(hex::hex_align(&a, &b, hex::HexAlign::None).unwrap()).unwrap());
        assert_eq!(got["rightSize"], json!(18));
        assert_eq!(call("hex.align", json!({ "left": a, "right": b })).unwrap()["align"], json!("complete"));

        let (l, r) = (file("l.csv", b"id,name\n1,a\n2,b\n"), file("r.csv", b"id,name\n1,a\n2,c\n"));
        let got = call("table.compare", json!({ "left": l, "right": r, "options": {} })).unwrap();
        assert_eq!(got, serde_json::to_value(table::compare_tables(&l, &r, &table::TableOptions::default()).unwrap()).unwrap());
        assert_eq!(got["delimiter"], json!(","));

        let png = |name: &str, px: [u8; 4]| file(name, &pix::encode_png(2, 1, &[px, px].concat()).unwrap());
        let (p, q) = (png("p.png", [10, 20, 30, 255]), png("q.png", [200, 20, 30, 255]));
        let got = call("pix.compare", json!({ "left": p, "right": q, "options": {} })).unwrap();
        assert_eq!(got["counts"]["important"], json!(2));
        assert!(got["image"].as_str().unwrap().starts_with("data:image/png;base64,"));
        let raster = call("pix.image", json!({ "path": q })).unwrap();
        assert!(raster.as_str().unwrap().starts_with("data:image/png;base64,"));
        let got = call("pix.compare", json!({ "left": p, "right": q, "options": {}, "rightData": raster })).unwrap();
        assert_eq!(got["counts"]["important"], json!(2));
    }

    #[test]
    fn view_methods_validate_paths_and_limits() {
        let err = |m: &str, p: Value| call(m, p).unwrap_err();
        let dir = tempfile::tempdir().unwrap();
        let abs = dir.path().join("x").to_string_lossy().to_string();
        assert_eq!(err("hex.align", json!({ "left": "rel", "right": abs })).code, code::INVALID_PARAMS);
        assert_eq!(err("hex.align", json!({ "left": abs, "right": abs, "align": "bogus" })).code, code::INVALID_PARAMS);
        assert_eq!(err("table.compare", json!({ "left": abs, "right": abs, "extra": 1 })).code, code::INVALID_PARAMS);
        assert_eq!(err("pix.image", json!({ "path": "rel.png" })).code, code::INVALID_PARAMS);
        let e = err("hex.align", json!({ "left": abs, "right": abs }));
        assert_eq!(e.code, code::IO);
        assert_eq!(e.data.unwrap()["kind"], json!("NotFound"));
        assert_eq!(err("pix.image", json!({ "path": abs })).code, code::IO);

        let big = dir.path().join("big.csv");
        std::fs::File::create(&big).unwrap().set_len(MAX_TABLE_FILE_BYTES + 1).unwrap();
        let big = big.to_string_lossy().to_string();
        let e = err("table.compare", json!({ "left": big, "right": big }));
        assert_eq!(e.code, code::LIMIT);
        assert_eq!(e.data.unwrap()["limit"], json!(MAX_TABLE_FILE_BYTES));
        assert_eq!(err("pix.compare", json!({ "left": big, "right": big })).code, code::LIMIT);
        assert_eq!(err("pix.image", json!({ "path": big })).code, code::LIMIT);
    }

    #[test]
    fn folder_methods_match_engine_shapes_and_are_read_only() {
        let temp = tempfile::tempdir().unwrap();
        let left = temp.path().join("left");
        let right = temp.path().join("right");
        std::fs::create_dir_all(left.join("sub")).unwrap();
        std::fs::create_dir_all(right.join("sub")).unwrap();
        std::fs::write(left.join("sub/a.txt"), b"same\n").unwrap();
        std::fs::write(right.join("sub/a.txt"), b"same\n").unwrap();
        std::fs::write(left.join("left-only.txt"), b"left\n").unwrap();
        let (left, right) = (left.to_string_lossy().to_string(), right.to_string_lossy().to_string());
        let left_contents = std::fs::read(Path::new(&left).join("sub/a.txt")).unwrap();
        let right_contents = std::fs::read(Path::new(&right).join("sub/a.txt")).unwrap();

        let options = folder::FolderOptions::default();
        let expected = serde_json::to_value(folder::compare_folders(&left, &right, &options).unwrap()).unwrap();
        let got = call("folder.compare", json!({ "left": left, "right": right })).unwrap();
        assert_eq!(got, expected);
        let got = call("folder.compare", json!({ "left": left, "right": right, "options": options })).unwrap();
        assert_eq!(got, expected, "the protocol accepts every serialized desktop option");
        let left_only = got["root"]["children"].as_array().unwrap().iter().find(|node| node["name"] == "left-only.txt").unwrap();
        assert_eq!(left_only["status"], json!("left"));

        let rels = vec!["sub/a.txt".to_string(), "missing.txt".to_string()];
        let expected = serde_json::to_value(folder::compare_items(&left, &right, &rels, &options)).unwrap();
        let got = call("folder.compareItems", json!({ "left": left, "right": right, "rels": rels })).unwrap();
        assert_eq!(got, expected);
        assert!(got[0].is_object());
        assert!(got[1].is_null());

        for mode in ["update-right", "update-left", "update-both", "mirror-right", "mirror-left"] {
            let expected = serde_json::to_value(folder::plan_sync_folders(&left, &right, &options, mode).unwrap()).unwrap();
            assert_eq!(call("folder.planSync", json!({ "left": left, "right": right, "mode": mode })).unwrap(), expected, "{mode}");
        }
        let plan = call("folder.planSync", json!({ "left": left, "right": right, "mode": "mirror-left", "options": { "criteria": "crc" } })).unwrap();
        assert_eq!(plan, json!([{
            "op": "delete", "to": Path::new(&left).join("left-only.txt").to_string_lossy(), "rel": "left-only.txt", "dir": false, "size": 5
        }]));
        assert_eq!(call("folder.planSync", json!({ "left": left, "right": right, "mode": "sideways" })).unwrap_err().code, code::INVALID_PARAMS);
        assert_eq!(call("folder.planSync", json!({ "left": left, "right": right })).unwrap_err().code, code::INVALID_PARAMS);
        assert_eq!(
            call("folder.planSync", json!({ "left": left, "right": right, "mode": "update-right", "extra": 1 })).unwrap_err().code,
            code::INVALID_PARAMS
        );
        assert_eq!(call("folder.planSync", json!({ "left": "relative", "right": right, "mode": "update-right" })).unwrap_err().code, code::INVALID_PARAMS);

        // Folder Merge: the desktop classification, with or without a base and an output that doesn't exist yet.
        let base = temp.path().join("base");
        std::fs::create_dir_all(base.join("sub")).unwrap();
        std::fs::write(base.join("sub/a.txt"), b"old\n").unwrap();
        let base = base.to_string_lossy().to_string();
        let output = temp.path().join("output").to_string_lossy().to_string();
        let expected = serde_json::to_value(folder_merge::compare_merge(&left, &right, Some(&base), Some(&output), &options).unwrap()).unwrap();
        let got = call("folder.merge", json!({ "left": left, "right": right, "base": base, "output": output })).unwrap();
        assert_eq!(got, expected);
        assert_eq!(got["summary"]["both"], json!(1), "sub/a.txt changed the same way on both sides");
        assert_eq!(got["summary"]["left"], json!(1), "left-only.txt was added on the left");
        let two_way = call("folder.merge", json!({ "left": left, "right": right, "base": "", "output": null })).unwrap();
        assert_eq!(two_way, serde_json::to_value(folder_merge::compare_merge(&left, &right, None, None, &options).unwrap()).unwrap());
        assert_eq!(call("folder.merge", json!({ "left": left, "right": right, "base": output })).unwrap_err().code, code::IO);
        assert_eq!(call("folder.merge", json!({ "left": left, "right": right, "output": "relative" })).unwrap_err().code, code::INVALID_PARAMS);
        assert_eq!(call("folder.merge", json!({ "left": left, "right": right, "extra": 1 })).unwrap_err().code, code::INVALID_PARAMS);
        assert!(!Path::new(&output).exists());

        // Nothing above changed either folder; the plans only describe the changes.
        assert!(Path::new(&left).join("left-only.txt").exists());
        assert!(!Path::new(&right).join("left-only.txt").exists());
        assert_eq!(std::fs::read(Path::new(&left).join("sub/a.txt")).unwrap(), left_contents);
        assert_eq!(std::fs::read(Path::new(&right).join("sub/a.txt")).unwrap(), right_contents);
    }

    #[test]
    fn folder_snapshot_returns_the_snapshot_file_and_snapshots_stand_in_for_folders() {
        let temp = tempfile::tempdir().unwrap();
        let (left, right) = (temp.path().join("left"), temp.path().join("right"));
        for folder in [&left, &right] {
            std::fs::create_dir_all(folder.join("sub")).unwrap();
            std::fs::create_dir_all(folder.join("empty")).unwrap();
            std::fs::write(folder.join("sub/a.txt"), b"same\n").unwrap();
        }
        std::fs::write(left.join("only.txt"), b"left\n").unwrap();
        let (left, right) = (left.to_string_lossy().to_string(), right.to_string_lossy().to_string());
        let got = call("folder.snapshot", json!({ "folder": left, "crc": true })).unwrap();
        let expected = snapshot::build(&left, true, true, None).unwrap();
        assert_eq!(got["count"], json!(expected.entries.len()));
        assert_eq!(got["snapshot"]["entries"], serde_json::to_value(&expected.entries).unwrap());
        assert_eq!(got["snapshot"]["format"], json!(snapshot::FORMAT));
        assert!(got["snapshot"]["entries"].as_array().unwrap().iter().any(|e| e["rel"] == "only.txt" && e["crc"].is_number()));
        let filtered = call("folder.snapshot", json!({ "folder": left, "emptyDirs": false, "options": { "exclude": "only.txt" } })).unwrap();
        let rels: Vec<&str> = filtered["snapshot"]["entries"].as_array().unwrap().iter().map(|e| e["rel"].as_str().unwrap()).collect();
        assert_eq!(rels, ["sub", "sub/a.txt"]);
        assert_eq!(call("folder.snapshot", json!({ "folder": "relative" })).unwrap_err().code, code::INVALID_PARAMS);
        assert_eq!(call("folder.snapshot", json!({ "folder": left, "extra": 1 })).unwrap_err().code, code::INVALID_PARAMS);
        // A saved snapshot is compared like the folder it records.
        let snap = temp.path().join("left.ccsnap");
        std::fs::write(&snap, serde_json::to_vec(&got["snapshot"]).unwrap()).unwrap();
        let snap = snap.to_string_lossy().to_string();
        let compared = call("folder.compare", json!({ "left": snap, "right": right })).unwrap();
        assert_eq!(compared["summary"]["leftOnly"], json!(1));
        assert!(call("folder.compareItems", json!({ "left": snap, "right": right, "rels": ["sub/a.txt"] })).unwrap()[0].is_object());
        assert_eq!(call("folder.planSync", json!({ "left": right, "right": snap, "mode": "mirror-right" })).unwrap(), json!([]), "a snapshot isn't changed");
        let not_snapshot = temp.path().join("plain.txt");
        std::fs::write(&not_snapshot, b"x").unwrap();
        assert_eq!(call("folder.compare", json!({ "left": not_snapshot.to_string_lossy(), "right": right })).unwrap_err().code, code::INVALID_PARAMS);
    }

    #[test]
    fn report_make_returns_the_desktop_report_content() {
        let dir = tempfile::tempdir().unwrap();
        let file = |name: &str, bytes: &[u8]| {
            let p = dir.path().join(name);
            std::fs::write(&p, bytes).unwrap();
            p.to_string_lossy().to_string()
        };
        let (a, b) = (file("a.txt", b"one\ntwo\n"), file("b.txt", b"one\nthree\n"));
        let spec = |output: &str| json!({ "layout": "side-by-side", "options": ["display-all"], "title": null, "outputOptions": [output], "css": null });
        let pair = json!({ "type": "pair", "kind": "text", "left": a, "right": b });
        let plain = call("report.make", json!({ "request": pair, "spec": { "layout": "side-by-side", "options": ["display-all"], "outputOptions": [] } })).unwrap();
        assert_eq!(plain["html"], json!(false));
        let request: report::Request = serde_json::from_value(pair.clone()).unwrap();
        let expected = report::make(request, &serde_json::from_value::<report::DialogSpec>(json!({ "layout": "side-by-side", "options": ["display-all"], "outputOptions": [] })).unwrap().into_spec()).unwrap();
        assert_eq!(plain["content"], json!(expected.content));
        assert!(plain["content"].as_str().unwrap().contains("three"));
        let html = call("report.make", json!({ "request": pair, "spec": spec("html-color") })).unwrap();
        assert_eq!(html["html"], json!(true));
        assert!(html["content"].as_str().unwrap().contains("<html"));
        // Picture reports carry their images inline.
        let png = |name: &str, px: [u8; 4]| file(name, &pix::encode_png(2, 1, &[px, px].concat()).unwrap());
        let (p, q) = (png("p.png", [10, 20, 30, 255]), png("q.png", [200, 20, 30, 255]));
        let picture = call("report.make", json!({ "request": { "type": "pair", "kind": "picture", "left": p, "right": q }, "spec": spec("html-color") })).unwrap();
        assert!(picture["content"].as_str().unwrap().contains("data:image/png;base64,"));
        // Folder reports describe the comparison they are given.
        let root = folder::compare_folders(&dir.path().to_string_lossy(), &dir.path().to_string_lossy(), &folder::FolderOptions::default()).unwrap().root;
        let folder_report = call("report.make", json!({
            "request": { "type": "folder", "root": root, "leftBase": "/left base", "rightBase": "/right base", "options": {}, "expanded": [] },
            "spec": { "layout": "summary", "options": ["display-all"], "outputOptions": [] }
        })).unwrap();
        assert!(folder_report["content"].as_str().unwrap().contains("/left base"));
        assert_eq!(call("report.make", json!({ "request": { "type": "pair", "kind": "text", "left": "relative.txt", "right": b }, "spec": spec("html-color") })).unwrap_err().code, code::INVALID_PARAMS);
        assert_eq!(call("report.make", json!({ "request": { "type": "files", "files": [["a.txt", "relative", null]], "leftBase": "", "rightBase": "" }, "spec": spec("html-color") })).unwrap_err().code, code::INVALID_PARAMS);
        assert_eq!(call("report.make", json!({ "request": pair, "spec": spec("html-color"), "extra": 1 })).unwrap_err().code, code::INVALID_PARAMS);
    }

    #[test]
    fn folder_methods_preserve_dot_name_sorting_options() {
        let temp = tempfile::tempdir().unwrap();
        let left = temp.path().join("left");
        let right = temp.path().join("right");
        for base in [&left, &right] {
            std::fs::create_dir_all(base).unwrap();
            for name in ["alpha.txt", ".zeta.txt"] {
                std::fs::write(base.join(name), b"same\n").unwrap();
            }
        }
        for (dot_names_first, first) in [(true, ".zeta.txt"), (false, "alpha.txt")] {
            let options = json!({ "criteria": "binary", "dotNamesFirst": dot_names_first });
            let got = call("folder.compare", json!({ "left": left, "right": right, "options": options })).unwrap();
            assert_eq!(got["root"]["children"][0]["name"], first);
            let got = call("folder.compareItems", json!({
                "left": left, "right": right, "rels": [".zeta.txt", "alpha.txt"], "options": options
            })).unwrap();
            assert_eq!(got[0]["name"], ".zeta.txt");
            assert_eq!(got[1]["name"], "alpha.txt");
        }
    }

    #[test]
    fn folder_methods_reject_invalid_shapes_paths_and_options() {
        let temp = tempfile::tempdir().unwrap();
        let left = temp.path().join("left");
        let right = temp.path().join("right");
        std::fs::create_dir_all(&left).unwrap();
        std::fs::create_dir_all(&right).unwrap();
        let file = temp.path().join("file");
        std::fs::write(&file, b"file").unwrap();
        let (left, right, file) = (
            left.to_string_lossy().to_string(),
            right.to_string_lossy().to_string(),
            file.to_string_lossy().to_string(),
        );
        let err = |method: &str, value: Value| call(method, value).unwrap_err();

        assert_eq!(err("folder.compare", json!({ "left": left, "right": file })).code, code::INVALID_PARAMS);
        assert_eq!(
            err("folder.compare", json!({ "left": left, "right": right, "extra": true })).code,
            code::INVALID_PARAMS
        );
        assert_eq!(
            err("folder.compare", json!({ "left": left, "right": right, "options": { "criteria": "nonsense" } })).code,
            code::INVALID_PARAMS
        );
        assert_eq!(
            err("folder.compare", json!({ "left": left, "right": right, "options": { "otherFilters": [{ "kind": "bad" }] } })).code,
            code::INVALID_PARAMS
        );
        assert_eq!(
            err("folder.compare", json!({ "left": left, "right": right, "options": { "otherFilters": [{ "kind": "size", "typo": 1 }] } })).code,
            code::INVALID_PARAMS
        );
        let oversized_tolerance = i64::MAX;
        assert_eq!(
            err(
                "folder.compare",
                json!({ "left": left, "right": right, "options": { "timeToleranceSecs": oversized_tolerance } })
            )
            .code,
            code::INVALID_PARAMS
        );
        assert_eq!(
            err(
                "folder.compare",
                json!({ "left": left, "right": right, "options": { "otherFilters": [{ "kind": "content", "enabled": false, "regex": true, "text": "[" }] } })
            )
            .code,
            code::INVALID_PARAMS
        );
        for rel in ["", "/absolute", "../escape", "a/../escape", "a\\..\\escape", "a//b", "a/./b", "C:/escape"] {
            assert_eq!(
                err("folder.compareItems", json!({ "left": left, "right": right, "rels": [rel] })).code,
                code::INVALID_PARAMS,
                "{rel:?}"
            );
        }
        assert_eq!(
            err("folder.compareItems", json!({ "left": left, "right": right, "rels": ["ok"], "unexpected": 1 })).code,
            code::INVALID_PARAMS
        );
        assert_eq!(
            err("folder.compare", json!({ "left": "relative", "right": right })).code,
            code::INVALID_PARAMS
        );
        let missing = temp.path().join("missing").to_string_lossy().to_string();
        assert_eq!(err("folder.compare", json!({ "left": left, "right": missing })).code, code::IO);
    }

    #[test]
    fn quick_compare_validates_files_and_preserves_verdict_codes() {
        let temp = tempfile::tempdir().unwrap();
        let left = temp.path().join("left.txt");
        let right = temp.path().join("right.txt");
        std::fs::write(&left, b"hello\n").unwrap();
        std::fs::write(&right, b"hello\n").unwrap();
        let (left, right) = (left.to_string_lossy().to_string(), right.to_string_lossy().to_string());

        for mode in ["rules", "size", "crc", "binary"] {
            let expected = quick::quick_compare(Path::new(&left), Path::new(&right), quick_mode(mode).unwrap());
            assert_eq!(call("file.quickCompare", json!({ "left": left, "right": right, "mode": mode })).unwrap(), json!(expected));
        }
        assert_eq!(
            call("file.quickCompare", json!({ "left": left, "right": right, "mode": "rules" })).unwrap(),
            json!(quick::BINARY_SAME)
        );
        assert_eq!(
            call("file.quickCompare", json!({ "left": left, "right": right, "mode": "unknown" })).unwrap_err().code,
            code::INVALID_PARAMS
        );
        assert_eq!(
            call("file.quickCompare", json!({ "left": left, "right": right, "mode": "rules", "extra": 1 })).unwrap_err().code,
            code::INVALID_PARAMS
        );
        assert_eq!(
            call("file.quickCompare", json!({ "left": left, "right": Path::new(&right).parent().unwrap(), "mode": "rules" }))
                .unwrap_err()
                .code,
            code::INVALID_PARAMS
        );
        assert_eq!(
            call("file.quickCompare", json!({ "left": "relative", "right": right, "mode": "rules" })).unwrap_err().code,
            code::INVALID_PARAMS
        );
    }

    #[test]
    fn many_requests_each_get_exactly_one_response() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().to_string_lossy().to_string();
        let mut messages = vec![init()];
        for id in 1..=10 {
            messages.push(req(id, "path.info", json!({ "path": path })));
        }
        let (code, out) = run_waiting(&messages, 11);
        assert_eq!(code, 0);
        for id in 1..=10 {
            assert_eq!(out.iter().filter(|m| m["id"] == json!(id)).count(), 1);
            assert_eq!(by_id(&out, id)["result"]["isDir"], json!(true));
        }
    }

    fn sleep(id: i64, ms: u64) -> Value {
        req(id, "test.sleep", json!({ "ms": ms }))
    }

    fn cancel(id: i64) -> Value {
        json!({ "jsonrpc": "2.0", "method": "$/cancelRequest", "params": { "id": id } })
    }

    #[test]
    fn cancellation_answers_once_and_drops_late_results() {
        // Request 2 outlives request 1, so a late result from the cancelled sleep would already be in the output.
        let (_, out) = run_waiting(&[init(), sleep(1, 200), sleep(2, 500), cancel(1), cancel(1), cancel(777)], 3);
        let first: Vec<&Value> = out.iter().filter(|m| m["id"] == json!(1)).collect();
        assert_eq!(first.len(), 1, "{first:?}");
        assert_eq!(first[0]["error"]["code"], json!(code::CANCELLED));
        assert_eq!(by_id(&out, 2)["result"], Value::Null);
        assert!(out.iter().all(|m| m["id"] != json!(777)));
    }

    #[test]
    fn a_full_queue_reports_busy() {
        let total = (MAX_CONCURRENT + MAX_QUEUED + 3) as i64;
        let mut messages = vec![init()];
        messages.extend((1..=total).map(|id| sleep(id, 200)));
        messages.extend((1..=total).map(cancel));
        let (_, out) = run_waiting(&messages, total as usize + 1);
        for id in 1..=total {
            assert_eq!(out.iter().filter(|m| m["id"] == json!(id)).count(), 1, "id {id}");
        }
        let busy = out.iter().filter(|m| m["error"]["code"] == json!(code::BUSY)).count();
        assert!(busy >= 3, "busy responses: {busy}");
    }

    #[test]
    fn duplicate_pending_ids_are_rejected() {
        let (_, out) = run_waiting(&[init(), sleep(50, 200), sleep(50, 0)], 3);
        let fifty: Vec<&Value> = out.iter().filter(|m| m["id"] == json!(50)).collect();
        assert_eq!(fifty.len(), 2);
        assert_eq!(fifty[0]["error"]["code"], json!(code::INVALID_REQUEST));
        assert_eq!(fifty[1]["result"], Value::Null);
    }
}
