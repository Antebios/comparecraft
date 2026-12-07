pub mod align;
pub mod backend;
pub mod cli;
pub mod diff;
pub mod fileio;
pub mod folder;
pub mod folder_merge;
pub mod fonts;
pub mod hex;
pub mod merge;
pub mod pix;
pub mod quick;
pub mod report;
pub mod script;
pub mod sessions;
pub mod settings;
pub mod shell;
pub mod snapshot;
pub mod table;

/// Application version: the release version for release builds, otherwise `<Cargo version>-dev`.
pub const APP_VERSION: &str = env!("COMPARECRAFT_APP_VERSION");

use base64::Engine;
use serde::Serialize;
use std::sync::Mutex;
use tauri::{Emitter, Manager};

struct Launch(Mutex<Option<cli::LaunchSpec>>);

/// A tab dragged out of another window into this one (see `move_tab_to_new_window`).
struct MovedTab(Mutex<Option<serde_json::Value>>);

type CmdResult<T> = Result<T, String>;

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> CmdResult<T> + Send + 'static) -> CmdResult<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

fn s<E: ToString>(e: E) -> String {
    e.to_string()
}

#[tauri::command]
fn take_launch_spec(state: tauri::State<Launch>) -> Option<cli::LaunchSpec> {
    state.0.lock().ok().and_then(|mut g| g.take())
}

#[tauri::command]
fn path_info(path: String) -> fileio::PathInfo {
    fileio::path_info(&path)
}

#[tauri::command]
async fn load_text(path: String) -> CmdResult<fileio::TextFile> {
    blocking(move || fileio::load_text(&path).map_err(s)).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn save_text(
    path: String,
    lines: Vec<String>,
    encoding: String,
    bom: bool,
    eol: String,
    final_newline: bool,
    backup: bool,
    backup_kind: Option<String>,
    backup_dir: Option<String>,
) -> CmdResult<fileio::PathInfo> {
    blocking(move || {
        let spec = backup.then(|| fileio::BackupSpec { kind: backup_kind.unwrap_or_default(), dir: backup_dir });
        fileio::save_text(&path, &lines, &encoding, bom, &eol, final_newline, spec.as_ref()).map_err(s)?;
        Ok(fileio::path_info(&path))
    })
    .await
}

#[tauri::command]
async fn diff_texts(left: Vec<String>, right: Vec<String>, rules: diff::Rules) -> CmdResult<diff::DiffResult> {
    blocking(move || Ok(diff::diff_lines(&left, &right, &rules))).await
}

#[tauri::command]
async fn merge_texts(
    base: Vec<String>,
    left: Vec<String>,
    right: Vec<String>,
    rules: diff::Rules,
) -> CmdResult<merge::MergeResult> {
    blocking(move || Ok(merge::merge3(&base, &left, &right, &rules))).await
}

#[tauri::command]
async fn compare_folders(window: tauri::WebviewWindow, left: String, right: String, options: folder::FolderOptions, request_id: Option<String>) -> CmdResult<folder::FolderResult> {
    blocking(move || {
        if let Some(request_id) = request_id {
            folder::compare_folders_with_progress(&left, &right, &options, &|progress| {
                let _ = window.emit_to(window.label(), "folder-comparison-progress", serde_json::json!({
                    "requestId": request_id,
                    "phase": progress.phase,
                    "completed": progress.completed,
                    "total": progress.total,
                    "discovered": progress.discovered,
                }));
            }).map_err(s)
        } else {
            folder::compare_folders(&left, &right, &options).map_err(s)
        }
    }).await
}

#[tauri::command]
async fn compare_folder_merge(
    left: String,
    right: String,
    base: Option<String>,
    output: Option<String>,
    options: folder::FolderOptions,
) -> CmdResult<folder_merge::FolderMergeResult> {
    blocking(move || {
        let base = base.filter(|b| !b.is_empty());
        folder_merge::compare_merge(&left, &right, base.as_deref(), output.as_deref(), &options).map_err(s)
    })
    .await
}

#[tauri::command]
async fn plan_sync(
    left: String,
    right: String,
    options: folder::FolderOptions,
    mode: String,
) -> CmdResult<Vec<folder::Action>> {
    blocking(move || folder::plan_sync_folders(&left, &right, &options, &mode).map_err(s)).await
}

/// Re-compares individual items; `None` marks an item that no longer exists or is filtered out.
#[tauri::command]
async fn compare_items(left: String, right: String, rels: Vec<String>, options: folder::FolderOptions) -> CmdResult<Vec<Option<folder::Node>>> {
    blocking(move || Ok(folder::compare_items(&left, &right, &rels, &options))).await
}

/// What a report dialog reports on.
#[derive(serde::Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
enum ReportRequest {
    /// The two files of an open file viewer (`kind`: text, hex, table, picture).
    Pair {
        kind: String,
        left: String,
        right: String,
        #[serde(default)]
        view: report::ViewState,
    },
    /// Selected files of a folder comparison; `forced` picks the viewer for all of them.
    Files { files: Vec<(String, Option<String>, Option<String>)>, left_base: String, right_base: String, forced: Option<String> },
    /// The folder comparison as shown, honouring its expanded folders.
    Folder { root: folder::Node, left_base: String, right_base: String, options: folder::FolderOptions, expanded: Vec<String> },
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct GuiReportSpec {
    layout: String,
    options: Vec<String>,
    title: Option<String>,
    output_options: Vec<String>,
    css: Option<String>,
}

/// Replaces references to report attachments with data URLs, for previews.
fn inline_files(out: &report::Output) -> String {
    let mut html = out.content.clone();
    for (name, data) in &out.files {
        let mime = match name.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
            "png" => "image/png",
            "css" => "text/css",
            "html" | "htm" => "text/html",
            _ => "application/octet-stream",
        };
        let url = format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(data));
        html = html.replace(&format!("\"{name}\""), &format!("\"{url}\""));
    }
    html
}

/// Builds a report. `target` is "content" (returned, attachments inlined), "browser" (written to a
/// temporary folder; returns the file path) or "file:<path>" (written with its attachments).
#[tauri::command]
async fn make_report(request: ReportRequest, spec: GuiReportSpec, target: String) -> CmdResult<String> {
    blocking(move || {
        let html = spec.output_options.iter().any(|o| o.starts_with("html-"));
        let mut rs = report::ReportSpec {
            layout: spec.layout,
            options: spec.options,
            title: spec.title.filter(|t| !t.trim().is_empty()),
            output_to: String::new(),
            output_options: spec.output_options,
            css: spec.css,
        };
        let out = match request {
            ReportRequest::Pair { kind, left, right, view } => report::with_view(view, || report::pair_report(&kind, &left, &right, &rs))?,
            ReportRequest::Files { files, left_base, right_base, forced } => {
                let items: Vec<report::FileItem> = files
                    .into_iter()
                    .map(|(rel, l, r)| report::FileItem { rel, left: l.map(Into::into), right: r.map(Into::into) })
                    .collect();
                report::file_report(&rs, &items, &left_base, &right_base, forced.as_deref())?
            }
            ReportRequest::Folder { root, left_base, right_base, options, expanded } => {
                let open: std::collections::HashSet<String> = expanded.into_iter().collect();
                let is_open = move |rel: &str| open.contains(rel);
                let cx = report::FolderCtx {
                    root: &root,
                    left_base: &left_base,
                    right_base: &right_base,
                    timesize: options.criteria == "timesize",
                    expanded: &is_open,
                    filters: report::folder_filter_lines(&options),
                };
                report::folder_report(&rs, &cx)?
            }
        };
        if target == "content" {
            return Ok(if html { inline_files(&out) } else { out.content });
        }
        let path = match target.strip_prefix("file:") {
            Some(p) => std::path::PathBuf::from(p),
            None if target == "browser" => {
                let dir = std::env::temp_dir().join(format!("comparecraft-report-{}-{}", std::process::id(), report::now_ms()));
                dir.join(if html { "report.html" } else { "report.txt" })
            }
            None => return Err(format!("Unknown report target {target}")),
        };
        rs.output_to = path.to_string_lossy().into_owned();
        report::deliver(&rs, &out, std::path::Path::new("/"))?;
        Ok(rs.output_to)
    })
    .await
}

/// Opens another application window running its own instance.
#[tauri::command]
fn new_window() -> CmdResult<()> {
    let exe = std::env::current_exe().map_err(s)?;
    std::process::Command::new(exe).arg("-solo").spawn().map_err(s)?;
    Ok(())
}

/// Names the file holding a tab moved into a new window; read once at startup and deleted.
const MOVED_TAB_ENV: &str = "COMPARECRAFT_MOVED_TAB";

/// Writes a moved tab (and the screen point the new window opens at) for another process to pick up.
fn write_moved_tab(dir: &std::path::Path, tab: serde_json::Value, x: Option<f64>, y: Option<f64>) -> std::io::Result<std::path::PathBuf> {
    let file = dir.join(format!("comparecraft-tab-{}-{}.json", std::process::id(), report::now_ms()));
    std::fs::write(&file, serde_json::to_vec(&serde_json::json!({ "tab": tab, "x": x, "y": y }))?)?;
    Ok(file)
}

/// Reads and deletes a moved-tab file. A file already taken (an inherited variable) gives `None`.
fn read_moved_tab(file: &std::path::Path) -> Option<serde_json::Value> {
    let data = std::fs::read(file).ok()?;
    let _ = std::fs::remove_file(file);
    serde_json::from_slice(&data).ok()
}

/// Opens a new application window holding `tab` (the frontend's serialized tab state), placed
/// at the screen point `x`, `y` where the tab was dropped when given.
#[tauri::command]
fn move_tab_to_new_window(tab: serde_json::Value, x: Option<f64>, y: Option<f64>) -> CmdResult<()> {
    let file = write_moved_tab(&std::env::temp_dir(), tab, x, y).map_err(s)?;
    let exe = std::env::current_exe().map_err(s)?;
    if let Err(e) = std::process::Command::new(exe).arg("-solo").env(MOVED_TAB_ENV, &file).spawn() {
        let _ = std::fs::remove_file(&file);
        return Err(s(e));
    }
    Ok(())
}

/// The tab this window was opened for by `move_tab_to_new_window`, once.
#[tauri::command]
fn take_moved_tab(state: tauri::State<MovedTab>) -> Option<serde_json::Value> {
    state.0.lock().ok().and_then(|mut g| g.take()).map(|m| m["tab"].clone())
}

#[tauri::command]
async fn item_info(paths: Vec<String>) -> CmdResult<Vec<folder::ItemInfo>> {
    blocking(move || Ok(paths.iter().map(|p| folder::item_info(std::path::Path::new(p))).collect())).await
}

#[tauri::command]
async fn execute_actions(
    actions: Vec<folder::Action>,
    use_trash: bool,
    backup: Option<fileio::BackupSpec>,
) -> CmdResult<Vec<folder::ActionResult>> {
    blocking(move || Ok(folder::execute(&actions, use_trash, backup.as_ref()))).await
}

/// Writes a snapshot of `dir` to `out`; returns the number of entries written.
#[tauri::command]
async fn save_snapshot(
    dir: String,
    out: String,
    crc: bool,
    empty_dirs: bool,
    options: Option<folder::FolderOptions>,
) -> CmdResult<usize> {
    blocking(move || snapshot::save_snapshot(&dir, &out, crc, empty_dirs, options.as_ref()).map_err(s)).await
}

#[tauri::command]
async fn is_snapshot(path: String) -> CmdResult<bool> {
    blocking(move || Ok(snapshot::is_snapshot(std::path::Path::new(&path)))).await
}

#[tauri::command]
async fn read_bytes(path: String, offset: u64, len: usize) -> CmdResult<String> {
    blocking(move || {
        let b = hex::read_bytes(&path, offset, len.min(4 << 20)).map_err(s)?;
        Ok(base64::engine::general_purpose::STANDARD.encode(b))
    })
    .await
}

#[tauri::command]
async fn hex_align(left: String, right: String, align: hex::HexAlign) -> CmdResult<hex::HexAlignment> {
    blocking(move || hex::hex_align(&left, &right, align).map_err(s)).await
}

#[tauri::command]
async fn pix_compare(
    left: String,
    right: String,
    options: pix::PixOptions,
    left_data: Option<String>,
    right_data: Option<String>,
) -> CmdResult<pix::PixResult> {
    blocking(move || pix::pix_compare(&left, &right, &options, left_data.as_deref(), right_data.as_deref())).await
}

#[tauri::command]
async fn pix_image(path: String) -> CmdResult<String> {
    blocking(move || pix::pix_image(&path)).await
}

#[tauri::command]
async fn compare_tables(left: String, right: String, options: table::TableOptions) -> CmdResult<table::TableResult> {
    blocking(move || table::compare_tables(&left, &right, &options).map_err(s)).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DataUrl {
    url: String,
    size: u64,
}

#[tauri::command]
async fn read_data_url(path: String) -> CmdResult<DataUrl> {
    blocking(move || {
        let bytes = std::fs::read(&path).map_err(s)?;
        let ext = std::path::Path::new(&path)
            .extension()
            .map(|e| e.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        let mime = match ext.as_str() {
            "png" => "image/png",
            "jpg" | "jpeg" | "jpe" | "jfif" => "image/jpeg",
            "gif" => "image/gif",
            "bmp" | "dib" => "image/bmp",
            "webp" => "image/webp",
            "ico" => "image/x-icon",
            "svg" => "image/svg+xml",
            "avif" => "image/avif",
            _ => "application/octet-stream",
        };
        Ok(DataUrl {
            url: format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(&bytes)),
            size: bytes.len() as u64,
        })
    })
    .await
}

#[tauri::command]
async fn quick_compare(left: String, right: String, mode: String) -> CmdResult<i32> {
    blocking(move || {
        let m = quick::QcMode::parse(&mode).ok_or("invalid mode")?;
        Ok(quick::quick_compare(std::path::Path::new(&left), std::path::Path::new(&right), m))
    })
    .await
}

#[tauri::command]
fn list_sessions() -> Vec<sessions::Session> {
    sessions::list()
}

#[tauri::command]
fn save_session(session: sessions::Session) -> CmdResult<()> {
    sessions::upsert(session).map_err(s)
}

#[tauri::command]
fn delete_session(id: String) -> CmdResult<()> {
    sessions::remove(&id).map_err(s)
}

#[tauri::command]
fn find_session(name: String) -> Option<sessions::Session> {
    sessions::find_by_name(&name)
}

#[tauri::command]
async fn load_settings() -> CmdResult<serde_json::Value> {
    blocking(|| Ok(settings::load())).await
}

#[tauri::command]
async fn save_settings(settings: serde_json::Value) -> CmdResult<()> {
    blocking(move || settings::save(&settings).map_err(s)).await
}

#[tauri::command]
async fn reset_settings() -> CmdResult<()> {
    blocking(|| settings::reset().map_err(s)).await
}

#[tauri::command]
async fn export_settings(
    path: String,
    settings: Option<serde_json::Value>,
    session_ids: Option<Vec<String>>,
) -> CmdResult<()> {
    blocking(move || settings::export(std::path::Path::new(&path), settings, session_ids.as_deref()).map_err(s)).await
}

#[tauri::command]
async fn read_settings_file(path: String) -> CmdResult<settings::ImportData> {
    blocking(move || settings::read_file(std::path::Path::new(&path))).await
}

#[tauri::command]
async fn import_sessions(sessions: Vec<sessions::Session>, replace: bool) -> CmdResult<()> {
    blocking(move || settings::import_sessions(sessions, replace).map_err(s)).await
}

/// Starts a program without waiting for it.
#[tauri::command]
fn spawn_command(program: String, args: Vec<String>) -> CmdResult<()> {
    use std::process::{Command, Stdio};
    let mut child = Command::new(&program)
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("{program}: {e}"))?;
    // Reap the child when it exits so it does not linger as a zombie.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[tauri::command]
async fn list_font_families() -> CmdResult<Vec<String>> {
    blocking(fonts::list_families).await
}

#[tauri::command]
async fn shell_integration_status() -> CmdResult<shell::ShellStatus> {
    blocking(|| Ok(shell::status())).await
}

#[tauri::command]
async fn set_shell_integration(items: Vec<shell::ShellItem>) -> CmdResult<()> {
    blocking(move || shell::set(&items).map_err(s)).await
}

#[tauri::command]
fn usage() -> &'static str {
    cli::USAGE
}

/// Runs the GUI. `spec` is the initial launch request resolved from the command line.
pub fn run(spec: cli::LaunchSpec, solo: bool) {
    let moved = std::env::var_os(MOVED_TAB_ENV).and_then(|f| read_moved_tab(std::path::Path::new(&f)));
    let at = moved.as_ref().and_then(|m| Some((m["x"].as_f64()?, m["y"].as_f64()?)));
    let mut builder = tauri::Builder::default();
    if !solo {
        // Like the reference app, a second launch hands its request to the running instance.
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let args: Vec<String> = argv.into_iter().skip(1).collect();
            let cwd = std::path::PathBuf::from(cwd);
            if let Ok(parsed) = cli::parse(&args) {
                if let cli::Outcome::Gui(spec) = cli::resolve(&parsed, &cwd) {
                    let _ = app.emit("launch", spec);
                }
            }
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }));
    }
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(Launch(Mutex::new(Some(spec))))
        .manage(MovedTab(Mutex::new(moved)))
        .setup(move |app| {
            // A tab dragged out of another window opens where it was dropped (a little up and left,
            // so the pointer lands on the new window's tab bar).
            if let (Some((x, y)), Some(w)) = (at, app.get_webview_window("main")) {
                let _ = w.set_position(tauri::LogicalPosition::new((x - 80.0).max(0.0), (y - 40.0).max(0.0)));
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            take_launch_spec,
            path_info,
            load_text,
            save_text,
            diff_texts,
            merge_texts,
            compare_folders,
            plan_sync,
            compare_folder_merge,
            execute_actions,
            compare_items,
            item_info,
            make_report,
            new_window,
            move_tab_to_new_window,
            take_moved_tab,
            read_bytes,
            hex_align,
            pix_compare,
            pix_image,
            compare_tables,
            read_data_url,
            quick_compare,
            list_sessions,
            save_session,
            delete_session,
            find_session,
            save_snapshot,
            is_snapshot,
            load_settings,
            save_settings,
            reset_settings,
            export_settings,
            read_settings_file,
            import_sessions,
            spawn_command,
            list_font_families,
            shell_integration_status,
            set_shell_integration,
            usage
        ])
        .run(tauri::generate_context!())
        .expect("error while running CompareCraft");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn moved_tab_round_trips_once() {
        let dir = tempfile::tempdir().unwrap();
        let tab = serde_json::json!({ "kind": "text", "paths": ["a.txt", "b.txt"], "options": { "ignoreCase": true } });
        let file = write_moved_tab(dir.path(), tab.clone(), Some(100.0), None).unwrap();
        let read = read_moved_tab(&file).unwrap();
        assert_eq!(read["tab"], tab);
        assert_eq!(read["x"], 100.0);
        assert!(read["y"].is_null());
        // The file is gone, so a window started later with the inherited variable opens no tab.
        assert!(!file.exists());
        assert!(read_moved_tab(&file).is_none());
    }
}
