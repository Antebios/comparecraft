//! Request validation and in-memory methods shared by the headless helper (`backend`) and the
//! WebAssembly engine (`wasm`), so both answer the same requests with the same results and errors.
//!
//! Path-based methods (folders, `text.load`, ...) stay in `backend`; this module only handles data the
//! caller passes in: line arrays for `text.diff`/`text.merge`, and file contents for the WebAssembly
//! engine's `*Data` methods. The contract is documented in `docs/vscode-extension/backend-protocol.md`.

use crate::{diff, fileio, hex, merge, pix, quick, table};
#[cfg(feature = "folders")]
use crate::{folder, folder_merge, snapshot};
#[cfg(feature = "reports")]
use crate::report;
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Map, Value};

pub const MAX_LINES_PER_SIDE: usize = 2_000_000;
/// Table files are parsed whole in memory; larger files get `LIMIT`.
pub const MAX_TABLE_FILE_BYTES: u64 = 64 << 20;
/// Picture files are decoded whole and returned as PNG data URLs; larger files get `LIMIT`.
pub const MAX_PICTURE_FILE_BYTES: u64 = 64 << 20;
/// Largest buffer the in-memory (`*Data`, `text.decode`) methods accept per side.
pub const MAX_DATA_BYTES: u64 = 64 << 20;

/// Methods of the in-memory engine (`call_memory`).
pub const MEMORY_METHODS: [&str; 11] = [
    "engine.info",
    "text.diff",
    "text.validateRules",
    "text.merge",
    "text.decode",
    "kind.detect",
    "hex.alignData",
    "table.compareData",
    "pix.compareData",
    "pix.imageData",
    "quick.compareData",
];

/// Folder methods of the in-memory engine, on folder trees the client lists (`folders` builds).
#[cfg(feature = "folders")]
pub const TREE_METHODS: [&str; 5] = ["folder.compareTrees", "folder.compareTreeItems", "folder.planSyncTree", "folder.mergeTrees", "folder.snapshotTree"];

/// Reports from file contents the client supplies (`reports` builds).
#[cfg(feature = "reports")]
pub const REPORT_METHODS: [&str; 1] = ["report.makeData"];
/// Largest total of the file contents one `report.makeData` request supplies.
pub const MAX_REPORT_DATA_BYTES: u64 = 256 << 20;

/// Every method of the in-memory engine.
pub fn memory_methods() -> Vec<&'static str> {
    let mut methods = MEMORY_METHODS.to_vec();
    #[cfg(feature = "folders")]
    methods.extend(TREE_METHODS);
    #[cfg(feature = "reports")]
    methods.extend(REPORT_METHODS);
    methods
}

pub mod code {
    pub const PARSE_ERROR: i64 = -32700;
    pub const INVALID_REQUEST: i64 = -32600;
    pub const METHOD_NOT_FOUND: i64 = -32601;
    pub const INVALID_PARAMS: i64 = -32602;
    pub const INTERNAL: i64 = -32603;
    pub const NOT_INITIALIZED: i64 = -32002;
    pub const CANCELLED: i64 = -32800;
    pub const UNSUPPORTED_PROTOCOL: i64 = -32010;
    pub const IO: i64 = -32020;
    pub const LIMIT: i64 = -32021;
    pub const BUSY: i64 = -32022;
    pub const CONFLICT: i64 = -32023;
}

#[derive(Debug, Clone, PartialEq)]
pub struct RpcError {
    pub code: i64,
    pub message: String,
    pub data: Option<Value>,
}

impl RpcError {
    pub fn new(code: i64, message: impl Into<String>) -> Self {
        RpcError { code, message: message.into(), data: None }
    }

    pub fn with_data(mut self, data: Value) -> Self {
        self.data = Some(data);
        self
    }

    pub fn to_json(&self) -> Value {
        let mut e = json!({ "code": self.code, "message": self.message });
        if let Some(d) = &self.data {
            e["data"] = d.clone();
        }
        e
    }
}

pub fn params<T: DeserializeOwned>(value: Value) -> Result<T, RpcError> {
    let value = if value.is_null() { Value::Object(Map::new()) } else { value };
    serde_json::from_value(value).map_err(|e| RpcError::new(code::INVALID_PARAMS, format!("invalid params: {e}")))
}

/// `Rules` ignores unknown fields for desktop compatibility; the protocol rejects them so typos are visible.
pub fn rules(value: Option<Value>) -> Result<diff::Rules, RpcError> {
    let Some(value) = value.filter(|v| !v.is_null()) else {
        return Ok(diff::Rules::default());
    };
    let Value::Object(given) = &value else {
        return Err(RpcError::new(code::INVALID_PARAMS, "rules must be an object"));
    };
    let known = serde_json::to_value(diff::Rules::default()).unwrap_or_default();
    if let Some(unknown) = given.keys().find(|k| known.get(k.as_str()).is_none()) {
        return Err(RpcError::new(code::INVALID_PARAMS, format!("unknown rules field: {unknown}")));
    }
    serde_json::from_value(value).map_err(|e| RpcError::new(code::INVALID_PARAMS, format!("invalid rules: {e}")))
}

pub fn limit_lines(sides: &[&[String]]) -> Result<(), RpcError> {
    if let Some(actual) = sides.iter().map(|s| s.len()).find(|n| *n > MAX_LINES_PER_SIDE) {
        return Err(RpcError::new(code::LIMIT, format!("input has {actual} lines; the limit is {MAX_LINES_PER_SIDE}"))
            .with_data(json!({ "limit": MAX_LINES_PER_SIDE, "actual": actual })));
    }
    Ok(())
}

/// Rejects an in-memory input above `limit` bytes; `name` identifies it in the message.
pub fn limit_bytes(name: &str, actual: usize, limit: u64) -> Result<(), RpcError> {
    if actual as u64 > limit {
        return Err(RpcError::new(code::LIMIT, format!("{name} is {actual} bytes; the limit is {limit}"))
            .with_data(json!({ "limit": limit, "actual": actual })));
    }
    Ok(())
}

pub fn to_value<T: serde::Serialize>(value: T) -> Result<Value, RpcError> {
    serde_json::to_value(value).map_err(|e| RpcError::new(code::INTERNAL, format!("could not encode result: {e}")))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DiffParams {
    left: Vec<String>,
    right: Vec<String>,
    #[serde(default)]
    rules: Option<Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MergeParams {
    base: Vec<String>,
    left: Vec<String>,
    right: Vec<String>,
    #[serde(default)]
    rules: Option<Value>,
}

/// `text.diff`: `{ left, right, rules? }` → `DiffResult`.
pub fn text_diff(value: Value) -> Result<Value, RpcError> {
    let p: DiffParams = params(value)?;
    limit_lines(&[&p.left, &p.right])?;
    let r = rules(p.rules)?;
    let result = diff::diff_lines(&p.left, &p.right, &r).map_err(|error| RpcError::new(code::INVALID_PARAMS, error))?;
    to_value(result)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ValidateRulesParams {
    #[serde(default)]
    rules: Option<Value>,
}

/// `text.validateRules`: `{ rules? }` → `{ valid: true }`, or an actionable Rust-regex error.
pub fn text_validate_rules(value: Value) -> Result<Value, RpcError> {
    let p: ValidateRulesParams = params(value)?;
    let rules = rules(p.rules)?;
    diff::validate_rules(&rules).map_err(|error| RpcError::new(code::INVALID_PARAMS, error))?;
    Ok(json!({ "valid": true }))
}

/// `text.merge`: `{ base, left, right, rules? }` → `MergeResult`.
pub fn text_merge(value: Value) -> Result<Value, RpcError> {
    let p: MergeParams = params(value)?;
    limit_lines(&[&p.base, &p.left, &p.right])?;
    let r = rules(p.rules)?;
    to_value(merge::merge3(&p.base, &p.left, &p.right, &r))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NameParams {
    name: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct HexDataParams {
    #[serde(default)]
    align: hex::HexAlign,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct QuickDataParams {
    mode: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct TableDataParams {
    left_name: String,
    right_name: String,
    #[serde(default)]
    options: table::TableOptions,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct PixDataParams {
    left_name: String,
    right_name: String,
    #[serde(default)]
    options: pix::PixOptions,
    #[serde(default)]
    left_data: Option<String>,
    #[serde(default)]
    right_data: Option<String>,
}

/// Runs one in-memory method. `a` and `b` are the file contents of the first and second input for the
/// methods that take them (`text.decode`, `kind.detect`, `*Data`); other methods ignore them.
pub fn call_memory(method: &str, value: Value, a: &[u8], b: &[u8]) -> Result<Value, RpcError> {
    match method {
        "engine.info" => {
            #[allow(unused_mut)]
            let mut info = json!({
                "version": crate::APP_VERSION,
                "methods": memory_methods(),
                "capabilities": { "textRulesVersion": 1 },
                "limits": { "maxLinesPerSide": MAX_LINES_PER_SIDE, "maxDataBytes": MAX_DATA_BYTES }
            });
            // The folder options the tree methods accept, like the helper's `initialize`.
            #[cfg(feature = "folders")]
            {
                info["folderOptions"] = json!(OPTION_FIELDS);
            }
            Ok(info)
        }
        "text.diff" => text_diff(value),
        "text.validateRules" => text_validate_rules(value),
        "text.merge" => text_merge(value),
        "text.decode" => {
            let p: NameParams = params(value)?;
            limit_bytes(&p.name, a.len(), MAX_DATA_BYTES)?;
            to_value(fileio::text_from_bytes(&p.name, a))
        }
        "kind.detect" => {
            let p: NameParams = params(value)?;
            to_value(fileio::kind_of(&p.name, a))
        }
        "hex.alignData" => {
            let p: HexDataParams = params(value)?;
            limit_bytes("left input", a.len(), MAX_DATA_BYTES)?;
            limit_bytes("right input", b.len(), MAX_DATA_BYTES)?;
            to_value(hex::align_data(a, b, p.align))
        }
        "table.compareData" => {
            let p: TableDataParams = params(value)?;
            limit_bytes(&p.left_name, a.len(), MAX_TABLE_FILE_BYTES)?;
            limit_bytes(&p.right_name, b.len(), MAX_TABLE_FILE_BYTES)?;
            to_value(table::compare_table_data(&p.left_name, a, &p.right_name, b, &p.options))
        }
        "pix.compareData" => {
            let p: PixDataParams = params(value)?;
            limit_bytes(&p.left_name, a.len(), MAX_PICTURE_FILE_BYTES)?;
            limit_bytes(&p.right_name, b.len(), MAX_PICTURE_FILE_BYTES)?;
            let left = pix::PictureInput { name: &p.left_name, bytes: a, data: p.left_data.as_deref() };
            let right = pix::PictureInput { name: &p.right_name, bytes: b, data: p.right_data.as_deref() };
            to_value(pix::pix_compare_data(left, right, &p.options).map_err(|e| RpcError::new(code::IO, e))?)
        }
        "pix.imageData" => {
            let p: NameParams = params(value)?;
            limit_bytes(&p.name, a.len(), MAX_PICTURE_FILE_BYTES)?;
            to_value(pix::pix_image_data(&p.name, a).map_err(|e| RpcError::new(code::IO, format!("{}: {e}", p.name)))?)
        }
        "quick.compareData" => {
            let p: QuickDataParams = params(value)?;
            let mode = match p.mode.as_str() {
                "rules" => quick::QcMode::Rules,
                "size" => quick::QcMode::Size,
                "crc" => quick::QcMode::Crc,
                "binary" => quick::QcMode::Binary,
                _ => return Err(RpcError::new(code::INVALID_PARAMS, format!("invalid quick comparison mode: {}", p.mode))),
            };
            limit_bytes("left input", a.len(), MAX_DATA_BYTES)?;
            limit_bytes("right input", b.len(), MAX_DATA_BYTES)?;
            to_value(quick::quick_compare_data(a, b, mode))
        }
        #[cfg(feature = "folders")]
        "folder.compareTrees" | "folder.compareTreeItems" | "folder.planSyncTree" | "folder.mergeTrees" | "folder.snapshotTree" => tree_method(method, value),
        #[cfg(feature = "reports")]
        "report.makeData" => {
            let p: ReportDataParams = params(value)?;
            limit_bytes("the report's files", a.len(), MAX_REPORT_DATA_BYTES)?;
            let mut files = std::collections::HashMap::new();
            let mut at = 0usize;
            for file in p.files {
                let end = at.checked_add(file.length).filter(|&end| end <= a.len());
                let end = end.ok_or_else(|| RpcError::new(code::INVALID_PARAMS, "the file contents are shorter than the files' lengths"))?;
                files.insert(file.path, report::SuppliedFile { data: a[at..end].to_vec(), modified: file.modified });
                at = end;
            }
            if at != a.len() {
                return Err(RpcError::new(code::INVALID_PARAMS, "the file contents are longer than the files' lengths"));
            }
            report::with_files(files, || make_report(p.request, p.spec))
        }
        _ => Err(RpcError::new(code::METHOD_NOT_FOUND, format!("unknown method: {method}"))),
    }
}

/// `report.makeData`: a report of the files the request names, whose contents follow each other in the first
/// input in the order of `files`.
#[cfg(feature = "reports")]
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ReportDataParams {
    request: report::Request,
    spec: report::DialogSpec,
    #[serde(default)]
    files: Vec<ReportDataFile>,
}

#[cfg(feature = "reports")]
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ReportDataFile {
    path: String,
    length: usize,
    #[serde(default)]
    modified: Option<i64>,
}

/// A report's content as the client shows or saves it (`report.make`, `report.makeData`): HTML reports carry
/// their pictures and style sheets inline.
#[cfg(feature = "reports")]
pub fn make_report(request: report::Request, spec: report::DialogSpec) -> Result<Value, RpcError> {
    let spec = spec.into_spec();
    let html = spec.html();
    let out = report::make(request, &spec).map_err(|e| RpcError::new(code::IO, e))?;
    Ok(json!({ "content": if html { report::inline_files(&out) } else { out.content }, "html": html }))
}

/// Paths of `folder.planSyncTree` actions start with these, standing for the two compared folders.
#[cfg(feature = "folders")]
pub const TREE_ROOTS: [&str; 2] = ["/@left", "/@right"];

#[cfg(feature = "folders")]
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct TreeParams {
    left: snapshot::SnapshotFile,
    right: snapshot::SnapshotFile,
    #[serde(default)]
    rels: Option<Vec<String>>,
    #[serde(default)]
    options: Option<Value>,
    /// The client's clock in milliseconds: date filters measure from it.
    now: i64,
    /// `quick` verdicts of item pairs whose contents the client compared, by left item path.
    #[serde(default)]
    verdicts: std::collections::HashMap<String, i32>,
}

#[cfg(feature = "folders")]
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct MergeTreeParams {
    left: snapshot::SnapshotFile,
    right: snapshot::SnapshotFile,
    #[serde(default)]
    base: Option<snapshot::SnapshotFile>,
    #[serde(default)]
    output: Option<snapshot::SnapshotFile>,
    #[serde(default)]
    options: Option<Value>,
    now: i64,
    #[serde(default)]
    verdicts: folder_merge::MergeVerdicts,
}

#[cfg(feature = "folders")]
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct PlanTreeParams {
    root: folder::Node,
    mode: String,
}

#[cfg(feature = "folders")]
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SnapshotTreeParams {
    tree: snapshot::SnapshotFile,
    #[serde(default)]
    crc: bool,
    #[serde(default = "default_true")]
    empty_dirs: bool,
    #[serde(default)]
    options: Option<Value>,
    now: i64,
}

#[cfg(feature = "folders")]
const fn default_true() -> bool {
    true
}

/// Folder trees the client listed (WebAssembly: VS Code for the Web, or no helper), compared with the engine.
#[cfg(feature = "folders")]
fn tree_method(method: &str, value: Value) -> Result<Value, RpcError> {
    let io = |e: std::io::Error| RpcError::new(code::IO, e.to_string());
    match method {
        "folder.planSyncTree" => {
            let p: PlanTreeParams = params(value)?;
            if !["update-right", "update-left", "update-both", "mirror-right", "mirror-left"].contains(&p.mode.as_str()) {
                return Err(RpcError::new(code::INVALID_PARAMS, format!("invalid sync mode: {}", p.mode)));
            }
            to_value(folder::plan_sync(&p.root, TREE_ROOTS[0], TREE_ROOTS[1], &p.mode))
        }
        "folder.snapshotTree" => {
            let p: SnapshotTreeParams = params(value)?;
            let options = p.options.filter(|o| !o.is_null()).map(|o| folder_options(Some(o))).transpose()?;
            let file = folder::with_client_state(Some(p.now), None, || snapshot::build_tree(p.tree, p.crc, p.empty_dirs, options.as_ref(), p.now)).map_err(io)?;
            let count = file.entries.len();
            Ok(json!({ "snapshot": to_value(file)?, "count": count }))
        }
        "folder.mergeTrees" => {
            let p: MergeTreeParams = params(value)?;
            let options = folder_options(p.options)?;
            let result = folder::with_client_state(Some(p.now), None, || folder_merge::compare_merge_trees(p.left, p.right, p.base, p.output, &options, p.verdicts));
            to_value(result.map_err(io)?)
        }
        _ => {
            let p: TreeParams = params(value)?;
            let options = folder_options(p.options)?;
            if let Some(rels) = &p.rels {
                if let Some(rel) = rels.iter().find(|rel| !safe_relative_path(rel, false)) {
                    return Err(RpcError::new(code::INVALID_PARAMS, format!("item path must be a safe relative path: {rel:?}")));
                }
            }
            folder::with_client_state(Some(p.now), Some(p.verdicts), || match method {
                "folder.compareTrees" => to_value(folder::compare_trees(p.left, p.right, &options).map_err(io)?),
                _ => to_value(folder::compare_tree_items(p.left, p.right, p.rels.as_deref().unwrap_or_default(), &options)),
            })
        }
    }
}

#[cfg(feature = "folders")]
pub fn safe_relative_path(path: &str, allow_empty: bool) -> bool {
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

#[cfg(feature = "folders")]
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
#[cfg(feature = "folders")]
pub const OPTION_FIELDS: &[&str] = &[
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

#[cfg(feature = "folders")]
pub fn folder_options(value: Option<Value>) -> Result<folder::FolderOptions, RpcError> {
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

#[cfg(test)]
mod tests {
    use super::*;

    fn call(method: &str, value: Value, a: &[u8], b: &[u8]) -> Result<Value, RpcError> {
        call_memory(method, value, a, b)
    }

    #[test]
    fn text_methods_validate_like_the_helper() {
        let got = call("text.diff", json!({ "left": ["a", "b"], "right": ["a", "c"] }), &[], &[]).unwrap();
        assert_eq!(got["identical"], json!(false));
        assert_eq!(call("text.diff", json!({ "left": [] }), &[], &[]).unwrap_err().code, code::INVALID_PARAMS);
        assert_eq!(call("text.diff", json!({ "left": [], "right": [], "rules": { "ignoreCas": true } }), &[], &[]).unwrap_err().code, code::INVALID_PARAMS);
        let merged = call("text.merge", json!({ "base": ["x"], "left": ["x", "l"], "right": ["r", "x"] }), &[], &[]).unwrap();
        assert_eq!(merged["conflicts"], json!(0));
        assert_eq!(call("folder.compare", json!({}), &[], &[]).unwrap_err().code, code::METHOD_NOT_FOUND);
    }

    #[test]
    fn decode_and_kind_match_the_file_loaders() {
        let bytes = b"\xEF\xBB\xBFone\r\ntwo\r\n";
        let got = call("text.decode", json!({ "name": "a.txt" }), bytes, &[]).unwrap();
        assert_eq!(got["lines"], json!(["one", "two"]));
        assert_eq!(got["encoding"], json!("UTF-8"));
        assert_eq!(got["bom"], json!(true));
        assert_eq!(got["eol"], json!("CRLF"));
        assert_eq!(got["finalNewline"], json!(true));
        assert_eq!(got["size"], json!(bytes.len()));
        assert_eq!(got["modified"], Value::Null);
        assert_eq!(call("kind.detect", json!({ "name": "x.CSV" }), b"a,b", &[]).unwrap(), json!("table"));
        assert_eq!(call("kind.detect", json!({ "name": "x.png" }), &[], &[]).unwrap(), json!("picture"));
        assert_eq!(call("kind.detect", json!({ "name": "x.bin" }), b"ab\0cd", &[]).unwrap(), json!("hex"));
        assert_eq!(call("kind.detect", json!({ "name": "x" }), b"plain", &[]).unwrap(), json!("text"));
    }

    #[test]
    fn data_methods_compare_in_memory_inputs() {
        let got = call("hex.alignData", json!({ "align": "none" }), &[1, 2, 3], &[1, 9, 3, 4]).unwrap();
        assert_eq!(got["leftSize"], json!(3));
        assert_eq!(got["rightSize"], json!(4));
        let got = call("table.compareData", json!({ "leftName": "a.csv", "rightName": "b.csv" }), b"1,x\n2,y\n", b"1,x\n2,z\n").unwrap();
        assert_eq!(got["rows"][1]["k"], json!("changed"));
        let png = pix::encode_png(1, 1, &[255, 0, 0, 255]).unwrap();
        let got = call("pix.compareData", json!({ "leftName": "a.png", "rightName": "b.png" }), &png, &png).unwrap();
        assert_eq!(got["counts"]["important"], json!(0));
        assert_eq!(call("quick.compareData", json!({ "mode": "rules" }), b"a\r\nb\r\n", b"a\nb\n").unwrap(), json!(2));
        assert_eq!(call("quick.compareData", json!({ "mode": "binary" }), b"a", b"b").unwrap(), json!(11));
        assert_eq!(call("quick.compareData", json!({ "mode": "nope" }), b"a", b"b").unwrap_err().code, code::INVALID_PARAMS);
        let url = call("pix.imageData", json!({ "name": "a.png" }), &png, &[]).unwrap();
        assert!(url.as_str().unwrap().starts_with("data:image/png;base64,"));
        let e = call("pix.imageData", json!({ "name": "broken.png" }), b"nope", &[]).unwrap_err();
        assert_eq!(e.code, code::IO);
        assert!(e.message.starts_with("broken.png: "), "{}", e.message);
    }

    #[test]
    fn data_methods_enforce_limits_and_fields() {
        let big = vec![0u8; MAX_DATA_BYTES as usize + 1];
        let e = call("text.decode", json!({ "name": "big.txt" }), &big, &[]).unwrap_err();
        assert_eq!(e.code, code::LIMIT);
        assert_eq!(e.data.unwrap()["limit"], json!(MAX_DATA_BYTES));
        assert_eq!(call("hex.alignData", json!({ "align": "bogus" }), &[], &[]).unwrap_err().code, code::INVALID_PARAMS);
        assert_eq!(call("text.decode", json!({ "name": "a", "extra": 1 }), &[], &[]).unwrap_err().code, code::INVALID_PARAMS);
        let info = call("engine.info", Value::Null, &[], &[]).unwrap();
        assert_eq!(info["methods"].as_array().unwrap().len(), memory_methods().len());
    }

    #[cfg(feature = "reports")]
    #[test]
    fn reports_from_supplied_contents() {
        let spec = json!({ "layout": "side-by-side", "options": ["display-all"], "title": "Web", "outputOptions": [], "css": null });
        let pair = json!({ "type": "pair", "kind": "text", "left": "vscode-vfs://github/o/r/a.txt", "right": "vscode-vfs://github/o/r/b.txt" });
        let files = json!([{ "path": "vscode-vfs://github/o/r/a.txt", "length": 8 }, { "path": "vscode-vfs://github/o/r/b.txt", "length": 10, "modified": 0 }]);
        let data = b"one\ntwo\none\nthree\n";
        let got = call("report.makeData", json!({ "request": pair, "spec": spec, "files": files }), data, &[]).unwrap();
        let content = got["content"].as_str().unwrap();
        assert_eq!(got["html"], json!(false));
        // The report names the files as the client does (here, virtual workspace URIs).
        assert!(content.starts_with("Web\n") && content.contains("vscode-vfs://github/o/r/a.txt") && content.contains("three"), "{content}");
        // HTML reports carry their pictures and style sheets inline.
        let html = json!({ "layout": "side-by-side", "options": ["display-all"], "title": null, "outputOptions": ["html-color"], "css": null });
        let got = call("report.makeData", json!({ "request": pair, "spec": html, "files": files }), data, &[]).unwrap();
        assert!(got["content"].as_str().unwrap().contains("<html") && got["html"] == json!(true));
        // Folder reports need no file contents.
        let root = json!({ "name": "", "rel": "", "dir": true, "status": "diff", "children": [
            { "name": "x.txt", "rel": "x.txt", "dir": false, "status": "diff", "newer": "right",
              "left": { "name": "x.txt", "size": 1, "modified": 0 }, "right": { "name": "x.txt", "size": 2, "modified": 1000 } }
        ] });
        let folder = json!({ "type": "folder", "root": root, "leftBase": "/@l", "rightBase": "/@r", "options": {}, "expanded": [""] });
        let got = call("report.makeData", json!({ "request": folder, "spec": spec, "files": [] }), &[], &[]).unwrap();
        assert!(got["content"].as_str().unwrap().contains("x.txt"), "{got}");
        // The contents must match the lengths, and every file the request names must be supplied.
        let short = call("report.makeData", json!({ "request": pair, "spec": spec, "files": files }), &data[..12], &[]).unwrap_err();
        assert_eq!(short.code, code::INVALID_PARAMS);
        let long = call("report.makeData", json!({ "request": pair, "spec": spec, "files": [files[0]] }), data, &[]).unwrap_err();
        assert_eq!(long.code, code::INVALID_PARAMS);
        let missing = call("report.makeData", json!({ "request": pair, "spec": spec, "files": [files[0]] }), &data[..8], &[]).unwrap_err();
        assert_eq!(missing.code, code::IO);
        assert!(missing.message.contains("b.txt"), "{}", missing.message);
    }
}
