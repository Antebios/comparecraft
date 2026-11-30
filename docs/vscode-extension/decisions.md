# Confirmed decisions and behavior boundaries

See [plan.md](plan.md) for tasks and [handoff.md](handoff.md) for current status.
These are user-confirmed product decisions and implementation constraints.
Protocol and crate boundary were decided in T007: [backend-protocol.md](backend-protocol.md).

## Modes and installation

- One extension, explicit embedded/desktop commands, configurable default initially
  embedded. Missing embedded capability presents a notice and desktop action;
  never silently switch, even during external-only delivery.
- Existing desktop installation is required. Add a headless helper to installers;
  external-only commands remain compatible with older installs where supported.
  *Superseded by [Host support](#host-support): platform packages bundle the
  helper and the desktop app is optional.*
- Separate user/machine executable overrides for desktop and backend. Invalid
  explicit paths fail visibly rather than falling through to a different install.
- On Windows check `%LOCALAPPDATA%\CompareCraft`, not a hardcoded username.
  No Windows PATH modification is required. Verify other installer candidates.
- Inspect real macOS bundle and Linux deb/rpm/AppImage layouts before assuming
  helper locations. Include signing/runtime dependencies in packaging validation.
- Ordinary extension launches use executable plus argument arrays, never shell
  interpolation. Support spaces and option-like filenames using CLI separation.
- Require workspace trust for executable launches and Git mutations. Workspace
  configuration must not supply executable commands.
- Headless communication is versioned/capability-negotiated stdin/stdout;
  diagnostics go to stderr. No TCP listener or OS service.
- Handle crash/shutdown/pending requests explicitly; do not orphan helpers.
- Start with local Windows/macOS/Linux desktop. Detect and explain deferred
  SSH/WSL/container/browser/unsupported-virtual-resource environments.
  *Superseded by [Host support](#host-support).*

## Host support

Owner decisions of 2026-11-28 for [host-support-plan.md](host-support-plan.md),
implemented on `feature/vscode-workspaces`:

- **Packaging:** platform-specific VSIX files (Windows, macOS, Linux and Alpine;
  x64 and Arm64) bundle the `comparecraft-backend` helper built without Tauri
  (Cargo feature `native`; static musl on Linux). The universal VSIX has no
  helper. Every package includes the WebAssembly engine. Releases also carry
  helper-only Linux archives for remote hosts. This reverses "existing desktop
  installation is required": the desktop app is optional.
- **Engines:** the WebAssembly engine is the same Rust code (Cargo features,
  shared `protocol.rs`), checked against the helper by parity tests on the
  engine fixtures. It serves text, Hex, Table and Picture comparisons where no
  helper is installed, for virtual-workspace files and for methods an older
  helper lacks. An invalid configured `backendPath` or `desktopPath` still
  fails visibly instead of falling back.
- **One policy:** `extensions/vscode/src/policy.ts` decides what each
  environment allows (desktop app, Git, saving, folders, changing files from
  folder comparisons, external tools, reports, revealing and opening files in
  the OS). Commands, menus (context keys) and webview
  requests all consult it; hiding UI is never the only guard, and each refusal
  explains why.
- **Restricted Mode:** comparisons are read-only. Saving, all Git commands (a
  repository's configuration can run programs) and the desktop app need trust,
  with a Manage Workspace Trust action. The bundled helper, or one from user
  settings or next to the desktop app, may run: it only reads files and
  workspace settings can't choose it. Trust granted later updates open panels.
- **Remote windows (SSH, WSL, Dev Containers):** the extension runs in the
  workspace extension host (`extensionKind: ["workspace"]`) with the helper for
  that host. The desktop app is refused (it would run on the local computer and
  can't see remote files), revealing files uses VS Code's Explorer, and webview
  drops (`vscode-remote://` URIs) become remote paths.
- **Virtual workspaces:** files are read through `vscode.workspace.fs` and saved
  through VS Code documents where the provider allows it (read-only providers
  are refused with a clear message). Folders are compared from bounded copies
  (20,000 files, 512 MB) in desktop VS Code. Jobs that use a panel's copies run
  one at a time; closing the panel stops them and then removes the copies (H038),
  and copies of crashed windows are swept at the next start. Git and the desktop
  app need files on disk.
- **VS Code for the Web:** a browser entry point with the WebAssembly engine;
  Git, external tools and the desktop app are refused.

Owner decisions of 2026-11-29 for desktop parity in every environment (the
desktop app's folder operations, sync, merge, reports, snapshots and external
tools in VS Code), implemented on the same branch:

- **The helper stays read-only** (T007): new helper methods return data (sync
  plans, merge classifications, report content, snapshot JSON); the extension
  writes every file through `vscode.workspace.fs` or the disk on the extension
  host. The one exception: a file-list report with a missing side has the helper
  create an empty temporary file standing in for that side.
- **Delete uses the recycle bin of the computer the files are on:** VS Code's
  trash in local windows; on Windows extension hosts (Remote-SSH) the Recycle Bin
  through PowerShell and `IFileOperation`; in WSL the Windows Recycle Bin for
  `/mnt/<drive>` items (resolved with `wslpath -w`; symbolic links go to the
  distribution's trash instead, since `wslpath` resolves them) and the XDG home
  trash for the rest; on Linux hosts the XDG home trash for items on its file
  system, never top-level `.Trash-$uid` folders that would appear in repositories
  and mounts. Without one (macOS hosts, virtual providers without trash, the
  browser, blocked PowerShell), CompareCraft asks before deleting permanently,
  where the desktop app would silently delete. Clearing "Use recycle bin if
  possible" deletes permanently without a second question, as on the desktop.
- **Targets:** file operations stay inside the compared folders. Folders outside
  them (Copy/Move to Folder, merge output, backup folders) are used only when
  chosen in that panel's VS Code folder dialog or confirmed in a modal that names
  the folder; reports and snapshots are written only to files chosen in that
  panel's Save dialog. Webview requests stay untrusted.
- **Unsaved changes:** an operation on an item with unsaved VS Code changes is
  refused for that item.
- **Folders without the helper** (browser, platforms without a bundled helper,
  an older helper) are listed through VS Code (20,000 files, depth 64) and
  compared by the WebAssembly engine's tree methods; contents (CRC, Binary,
  Rules-based) are compared per pair. `.gitignore` handling and moved-file
  detection need the helper. Folder Sync plans, Folder Merge and snapshots use the
  same trees; reports use `report.makeData` with file contents read through VS Code
  (folder reports there have no file links, CRCs or attributes). Report times use
  the host's clock and time zone through two WebAssembly imports.
- **Virtual workspaces** keep the helper on bounded local copies where the
  helper runs; file operations change the originals through the provider. Copies
  there don't keep modification times (no API), and Touch and Attributes are
  unavailable.
- **External tools** come only from `comparecraft.externalTools` (machine scope,
  restricted in untrusted workspaces, read from user or remote settings with
  `inspect().globalValue`). The webview names a tool by index and name; the host
  checks that every path belongs to the panel and starts the program without a
  shell on the extension host's computer. Refused in Restricted Mode, for virtual
  files and in the browser. **Open with Default Application** uses the OS default
  application (`env.openExternal`) only in trusted local windows for the panel's
  files, since it can run a file; elsewhere VS Code's editor opens the file.
- **Reports** are viewed in the local browser (a temporary HTML file) in local
  windows and in a script-free report tab elsewhere; VS Code has no printing, so
  the report dialog hides the Printer output.
- **Saved sessions** record their machine (remote kind, host name, and the WSL
  distribution or dev container workspace folder where host names don't tell
  remotes apart; remote extension hosts can't see the window's remote authority).
  Lists put this machine's sessions first and label the others; names are unique
  per machine. Sessions saved earlier belong to every machine.
- **Distribution:** releases publish the tested packages to the Visual Studio
  Marketplace and, when its token is configured, Open VSX.
- **Not planned:** settings export and import, profiles, the Home view and
  workspace manager, shell integration, new windows, the Text Edit view (VS Code's
  editor is used) and the desktop app in remote windows.

## Content and editing safety

- Editor commands use current buffers; no automatic save. Compare to Saved is
  specifically current-buffer versus on-disk content.
- Selections, clipboard, revisions, and unsaved buffers may become immutable
  read-only snapshots. Preserve titles and original resource identity.
- Temporary snapshots are never source-document write-back destinations.
- A launcher may exit after handing off to an existing GUI. Do not delete inputs
  merely because that launcher exited. Use proven completion tracking and
  conservative recovery/retention where lifetime is uncertain.
- Keep ownership metadata; cleanup only owned files. Do not broadly delete temp
  directories. Final retention/recovery policy is decided and tested in T004.
- Embedded writes use document-version checks and VS Code document APIs, preserving
  undo/save/dirty state. Close/reload must not silently lose edits.
- Desktop conflict writes must protect already dirty VS Code buffers and detect
  intervening state changes. Do not blindly import or overwrite external results.
- Preserve read-only, format/backup behavior, and confirmation for destructive
  folder actions. Keep extension settings/session storage separate from desktop
  preferences unless deliberate sharing is specified.
- **Folder panels copy, nothing more:** Copy to Right/Left (and Copy to Side) is
  the only folder file operation in VS Code, with the desktop app's confirmations.
  The extension host performs it with Node file APIs on the disk it runs on
  (locally or on the remote computer), never through the helper. It needs a trusted
  workspace and folders on disk, stays inside the compared folders, refuses items
  with unsaved VS Code changes, never writes through symbolic links, and never
  deletes: no file/folder replacement and no backups. Copies keep their
  modification times. *Superseded by the desktop parity decisions under
  [Host support](#host-support): folder panels offer all of the desktop app's file
  operations, with trash and backups.*
- **Global state through one reader and writer (H039):** sessions, view settings
  and presets, and Git tool records go through `ExtensionState`, which reads back
  this extension host's writes and writes them again when VS Code's copy goes back
  to older state (VS Code does that after two updates 100-200 ms apart).

## Git behavior

- Extend the built-in Git workflows; do not create a duplicate provider.
  Use supported APIs and explicit commands, not private VS Code internals.
- Do not promise a global override of every native merge-editor action.
- Support HEAD/working, HEAD/index, index/working, chosen revisions, and forwarding
  existing diffs, including revision-backed documents.
- Read actual unmerged index stages: base when available, current, incoming,
  and working result. For ordinary three-input CLI merges the conceptual mapping
  is `ccomp LOCAL REMOTE BASE MERGED`; verify quoting and missing-stage behavior.
- During merge, current is normally the checked-out branch. During rebase,
  current is the new base plus replayed commits, incoming the commit being
  replayed. Do not label these simply "your" and "their" changes.
- Handle add/add, modify/delete, rename, and binary conflicts explicitly.
  Unsupported cases explain limitations and preserve Git state.
- Saving is not staging. Stage Resolved File is an explicit review action.
  Never automatically commit, continue, or abort Git operations.
- Revalidate index/worktree/document state before applying a stale result or
  staging. Absence of conflict markers alone does not prove correctness.
- Git mergetool/difftool setup is opt-in. Recommend repository-local scope;
  global configuration requires separate explicit consent.
- Show proposed settings, preserve existing configuration, and provide reversible
  setup without overwriting subsequent user changes.
- Waiting for the GUI to close does not establish resolution success. Keep Git's
  confirmation unless success/cancel semantics justify `trustExitCode=true`.
- Git tool command strings use Git's shell syntax and require platform quoting
  tests, unlike ordinary shell-free extension spawning.
- Desktop Git tools work independently of VS Code. A terminal-to-embedded bridge
  is not part of initial registration.

## Remaining engineering decisions

- T007 (decided): no crate extraction; the Tauri-free engine stays in
  `comparecraft_lib` and the helper is a third bin. Bounded protocol v1 (framing,
  IDs, payload limits, cancellation, capabilities, explicit failures) is in
  [backend-protocol.md](backend-protocol.md). The helper is read-only; writes stay
  in the extension (VS Code document APIs; Node file APIs for folder copies).
- T004: snapshot ownership, lifetime and recovery based on observed process behavior.
- T009 (decided): `src/host/` is the only module that touches platform services.
  `tauriHost` is set by the desktop entry point and `vscodeHost` by the webview
  entry; Tauri packages are imported type-only by shared code, so the separate
  `vite.webview.config.ts` bundle contains no Tauri runtime.
- T010 (decided): a `WebviewPanel` with a serializer, not a `CustomEditor`.
  A comparison spans two documents, and custom editors bind one resource. Each
  side writes through its VS Code `TextDocument` (`WorkspaceEdit` + `save()`), so
  undo, dirty state, local history, and save participants behave as for any edit.
  A per-panel guard remembers the exact text each side loaded; saves are refused
  if the document (VS Code buffer or disk) changed since. Read-only and
  in-memory sides (saved-on-disk, clipboard, Git revisions) are content sides.
  Panel close cannot be vetoed, so closing with unsaved side text offers
  Restore Comparison or Open as Untitled; reload restores from webview state,
  including unsaved text. Settings are separate from the desktop app
  (`globalState`); sessions, reports, backups, and Open With are desktop-only.
  *Superseded by the desktop parity decisions under [Host support](#host-support):
  VS Code has sessions, reports, backups (`comparecraft.backups.*`) and Open With
  (`comparecraft.externalTools`); settings and sessions remain separate.*
- Embedded conflict resolution (T011) reuses the shared `TextMerge` view in the
  same panel type. Git index stages are read-only content sides; only the
  result file may be written, through its VS Code document with the same stale
  guard, and never while that file has unsaved edits in another editor (the
  merge view does not show that buffer). Staging is always an explicit,
  confirmed offer after a marker-free save; the extension never commits,
  continues or aborts the Git operation. Merge choices are not persisted:
  unsaved merged text is offered as an Untitled document on close or reload.
  Panels use `retainContextWhenHidden` so switching tabs keeps choices, undo
  and the loaded baselines. The desktop and embedded commands are both
  offered ("Resolve Conflict in VS Code" / "in Desktop App").
- T012 scope (owner choice B, 2026-10-23): Hex, Table, Picture and Patch are
  embedded as **read-only** views. The helper gains read-only methods
  `hex.align`, `table.compare`, `pix.compare`, `pix.image` (protocol stays 1;
  clients check capabilities). Table and picture inputs are limited to 64 MB
  per file; byte reads (`read_bytes`, 4 MB per call) and picture data URLs
  (64 MB) are served by the extension with Node file APIs. Older helpers keep
  working: these methods are not required at startup, so the extension falls
  back to the text view (Explorer pairs) or offers the desktop app (view
  links). *Since host support, the WebAssembly engine serves the methods an
  older helper lacks, and file reads go through VS Code's file system API.* Explorer file pairs pick the view like the desktop (type of the
  first existing file); a file with unsaved VS Code edits, and any in-memory
  side, stays in the text view. **Text Edit** opens the file in VS Code's own
  editor rather than embedding a second editor. **Folder Compare, Folder Sync
  and Folder Merge stay in the desktop app** (explicit release gap): their
  copy/delete/sync/execute operations would need a destructive-operation
  design in the helper. Desktop fallbacks pass `-fv=<view>`.
- Webviews require restrictive CSP/resource roots and validated message dispatch.
  Never eagerly load Tauri runtime services into the extension webview.
- Preserve desktop behavior through extraction; no unnecessary module churn.
- Marketplace publisher setup/publication is separate from producing a VSIX.
- The Beyond Compare extension is a workflow reference, not a source of copied
  implementation, branding, or assets.

## References

- [VS Code webviews](https://code.visualstudio.com/api/extension-guides/webview)
- [VS Code custom editors](https://code.visualstudio.com/api/extension-guides/custom-editors)
- [VS Code merge conflicts](https://code.visualstudio.com/docs/sourcecontrol/merge-conflicts)
- [Git mergetool](https://git-scm.com/docs/git-mergetool)
- [Git difftool](https://git-scm.com/docs/git-difftool)
- [Beyond Compare extension workflows](https://github.com/ScooterSoftware/bcompare-vscode)
