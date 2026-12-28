# Headless backend: crate boundary and protocol v1

Status: decided and implemented in T007 (Phase 3). See [plan.md](plan.md) and
[decisions.md](decisions.md). This is the contract between the VS Code extension
and `comparecraft-backend`; change it only by adding a protocol version.

## Crate boundary decision

Inspection of `src-tauri/src/` (2026-10-22) found that only `lib.rs` imports
Tauri. The engine modules (`diff`, `merge`, `align`, `fileio`, `folder`,
`folder_merge`, `hex`, `pix`, `table`, `quick`, `report*`, `script`, `snapshot`,
`sessions`, `settings`, `cli`) are plain Rust and already shared with the
console program `ccomp`, which links `comparecraft_lib`.

Decision: **keep `comparecraft_lib` as the shared engine crate and add a third
binary target**, `comparecraft-backend` (`src-tauri/src/backend_main.rs`),
with the protocol implementation in a Tauri-free module `src-tauri/src/backend.rs`.

- No engine files move, so desktop behavior and existing tests cannot regress
  from extraction churn (a [decisions.md](decisions.md) constraint).
- Tauri checks Cargo `required-features` when selecting binaries to bundle.
  The Linux configuration explicitly enables `native` so Tauri includes `ccomp`
  and `comparecraft-backend` even though `desktop` already enables it in Cargo.
  Hand-maintained packaging (portable ZIP, Arch `PKGBUILD`, macOS signing hook)
  lists binaries explicitly and is updated.
- Like `ccomp`, the helper links the library that also contains the Tauri entry
  point; unused GUI code is removed by the linker. Splitting the engine into a
  separate Tauri-free crate stays possible later without changing this protocol.

Update (host support, 2026-11): the crate has Cargo features instead of a split.

| Build | Features | Contents |
|---|---|---|
| Desktop app (default) | `desktop` (includes `native`) | Tauri app `comparecraft`, `ccomp`, `comparecraft-backend` |
| Helper and console only | `--no-default-features --features native` | `ccomp`, `comparecraft-backend`; no Tauri, WebView or GUI libraries |
| WebAssembly engine | `--no-default-features --features reports`, `wasm32-unknown-unknown` | the library with the `wasm` module, folder trees (`folders`) and reports (`reports`; see [WebAssembly engine](#webassembly-engine)) |

The Tauri commands live in `src-tauri/src/desktop.rs`. `src-tauri/src/protocol.rs`
holds what the helper and the WebAssembly engine share: error codes, parameter
parsing, input limits, `text.diff`/`text.merge` and the in-memory methods. Engine
modules that need the file system, processes or the desktop settings
(`folder`, `script`, `sessions`, `settings`, `shell`, `snapshot`, ...) build only
with `native`. Platform VSIX packages bundle a `native` helper (static musl on
Linux), built by `extensions/vscode/scripts/stage-helper.cjs`.

## Executable and launch

| Platform | Installed location (sibling of the desktop executable) |
|---|---|
| Windows | `%LOCALAPPDATA%\CompareCraft\comparecraft-backend.exe` (per-user NSIS), or the Program Files install folder |
| macOS | `CompareCraft.app/Contents/MacOS/comparecraft-backend` |
| Linux deb/rpm/Arch | `/usr/bin/comparecraft-backend` |
| Linux AppImage | `usr/bin/comparecraft-backend` inside the image |
| VS Code platform package | `<extension>/bin/comparecraft-backend` (`.exe` on Windows) |

The extension uses `comparecraft.backendPath` (machine scope, global value only),
then the helper bundled in its package, then the one next to the desktop app;
without any it uses the WebAssembly engine. An invalid explicit path fails
without falling back.

- `comparecraft-backend --stdio` runs the protocol on stdin/stdout.
- `comparecraft-backend --version` prints `comparecraft-backend <version> (protocol 1)`.
- Any other invocation prints usage to stderr and exits with code 2, so
  double-clicking the helper never leaves a process waiting on a console.
- stdout carries only protocol frames. Diagnostics go to stderr as
  `comparecraft-backend: <level>: <message>` lines. `COMPARECRAFT_BACKEND_LOG=debug`
  adds one line per request (method, id, duration); the default level reports
  only warnings and errors. File contents are never logged.
- No TCP listener, OS service, or shell is used. The extension spawns the helper
  with an argument array and `windowsHide`.

## Framing

LSP-style base protocol in both directions:

```
Content-Length: <bytes>\r\n
\r\n
<UTF-8 JSON body of exactly <bytes> bytes>
```

- Header names are case-insensitive; other headers (for example
  `Content-Type`) are ignored. The header block is limited to 8 KiB.
- `maxMessageBytes` is 64 MiB. A larger body is read and discarded and answered
  with error `-32600` (`id: null`).
- A missing or invalid `Content-Length`, or EOF in the middle of a frame, means
  the stream can't be trusted: the helper logs to stderr and exits with code 2.
- Clean EOF on stdin ends the helper: code 0 after `shutdown`, otherwise 1.

## Messages

JSON-RPC 2.0. Requests carry `id` (number or string), `method`, and optional
`params`; notifications omit `id`. Responses carry exactly one of `result` or
`error: { code, message, data? }`. Responses may arrive in any order.

### Lifecycle

1. The client's first request must be `initialize`:
   `{ protocolVersions: [1], client: { name, version } }`.
   The server picks the highest common version. Result:

   ```json
   {
     "protocolVersion": 1,
     "server": { "name": "comparecraft-backend", "version": "0.1.0" },
     "capabilities": {
       "methods": [
         "path.info", "text.load", "text.diff", "text.validateRules",
         "textRuleProfiles.load", "textRuleProfiles.save", "textRuleProfiles.delete",
         "text.merge", "hex.align",
         "table.compare", "pix.compare", "pix.image", "folder.compare",
         "folder.compareItems", "folder.planSync", "folder.merge",
         "folder.snapshot", "file.quickCompare", "report.make"
       ],
       "folderOptions": [
         "criteria", "timeToleranceSecs", "include", "exclude", "includeFolders",
         "otherFilters", "excludeHidden", "flatten", "ignoreDst", "ignoreTz",
         "ignoreCaseNames", "followSymlinks", "dotNamesFirst", "align",
         "respectGitignore", "detectMoves"
       ]
     },
     "limits": { "maxMessageBytes": 67108864, "maxConcurrentRequests": 4, "maxQueuedRequests": 64, "maxLinesPerSide": 2000000 }
   }
   ```

   With no common version, the error is `-32010` with
   `data: { supported: [1] }`, and the server stays uninitialized. Any other
   request before a successful `initialize` gets `-32002`. A second `initialize`
   gets `-32600`.
2. Clients must check `capabilities.methods` before calling a method.
   Methods may be added within protocol 1; changes to existing methods need a
   new protocol version. `capabilities.folderOptions` lists the folder
   `options` fields the server accepts; new optional fields may be added within
   protocol 1, so clients leave out fields that aren't listed. Helpers from
   v0.5.0 and earlier don't send `folderOptions`; they accept every field
   listed above except `respectGitignore` and `detectMoves`.
3. `shutdown` (request): returns `null` once it has stopped accepting new
   work; later requests get `-32600`.
4. `exit` (notification): the process exits with code 0 after `shutdown`,
   1 otherwise. Clients send `shutdown`, then `exit`, then close stdin, and kill
   the process if it hasn't exited within 2 seconds.

### Cancellation

`$/cancelRequest` notification `{ id }`.

- A queued or running request is answered immediately with `-32800`.
- A late result is discarded.
- A queued job never starts.
- A running engine call can't be interrupted. It finishes on its worker and
  its output is dropped. Unknown or finished ids are ignored.

### Concurrency and limits

- Up to `maxConcurrentRequests` requests run in parallel, at most 4 and capped
  at the available CPUs.
- Up to `maxQueuedRequests` more are queued. Beyond that the server answers
  `-32022` (busy).
- Text inputs above `maxLinesPerSide` lines get `-32021`.
- `table.compare`, `pix.compare` and `pix.image` reject any file above 64 MB
  with `-32021` and `data: { limit, actual }` (they read whole files into
  memory). `pix.compare` skips the check for a side whose decoded image is
  passed as `leftData`/`rightData`.
- `hex.align` has no size limit. Above 256 MB per side the engine compares
  positionally instead of aligning.
- Any response above `maxMessageBytes` becomes `-32021`.

### Methods (protocol 1)

The helper does not write comparison files or execute programs. The
`textRuleProfiles.save` and `textRuleProfiles.delete` methods are the exception:
they update the explicitly selected profile library. The empty stand-in file
of `report.make` is also described below. Writes to compared documents, folder
actions, sync, merge and saved reports stay in VS Code.

| Method | Params | Result |
|---|---|---|
| `path.info` | `{ path }` (absolute) | `{ path, exists, isDir, size, modified, kind }` |
| `text.load` | `{ path }` (absolute file) | `{ path, lines, encoding, bom, eol, finalNewline, size, modified, binary, readOnly }` using the desktop's decoding (BOM, UTF-16, legacy encodings) |
| `text.diff` | `{ left: string[], right: string[], rules? }` | desktop `DiffResult`: `{ rows, hunks, important, unimportant, sameLines, identical }` |
| `text.validateRules` | `{ rules }` | `null` when valid; invalid regexes and malformed text rules return `-32602` |
| `textRuleProfiles.load` | `{ path? }` (absolute file, or omitted for the default configuration-folder library) | `{ schemaVersion, revision, profiles }` |
| `textRuleProfiles.save` | `{ path?, expectedRevision, profile }` | Updated library; profile and library revisions are incremented after a successful save |
| `textRuleProfiles.delete` | `{ path?, expectedRevision, id }` | Updated library; library revision is incremented after a successful delete |
| `text.merge` | `{ base, left, right: string[], rules? }` | desktop `MergeResult`: `{ chunks, conflicts, changes }` |
| `hex.align` | `{ left, right, align? }` (absolute files; `align` is `none`, `fast` or `complete`, default `complete`) | desktop `HexAlignment` (byte alignment rows and sizes) |
| `table.compare` | `{ left, right, options? }` (absolute files; desktop `TableOptions`) | desktop `TableResult` |
| `pix.compare` | `{ left, right, options?, leftData?, rightData? }` (absolute files; `*Data` is an already decoded image as base64 or a data URL) | desktop `PixResult` with a PNG difference image as a data URL |
| `pix.image` | `{ path }` (absolute file) | PNG data URL of the decoded picture (for formats the webview can't show) |
| `folder.compare` | `{ left, right, options? }` (absolute existing directories) | desktop `FolderResult`: `{ root: Node, summary: { files, same, similar, diff, leftOnly, rightOnly, errors } }` |
| `folder.compareItems` | `{ left, right, rels, options? }` (absolute existing directories; `rels` is an array of safe relative item paths) | `Array<Node | null>` with `null` for each item no longer present or filtered out; results retain the input order |
| `folder.planSync` | `{ left, right, mode, options? }` (absolute existing directories; `mode` is `update-right`, `update-left`, `update-both`, `mirror-right` or `mirror-left`) | desktop sync plan: `Array<Action>` (see below); nothing is changed |
| `folder.merge` | `{ left, right, base?, output?, options? }` (absolute existing directories; `base` is an existing directory or empty; `output` is an absolute path that may not exist yet, or empty) | desktop `FolderMergeResult`: `{ items, summary: { same, left, right, both, conflict } }`; nothing is changed |
| `folder.snapshot` | `{ folder, crc?, emptyDirs?, options? }` (absolute existing directory; `crc` defaults to `false`, `emptyDirs` to `true`; `options` selects items with the folder masks and filters) | `{ snapshot, count }`: the snapshot file's JSON object (format `comparecraft-snapshot`) and its number of entries; nothing is written |
| `file.quickCompare` | `{ left, right, mode }` (absolute existing files; `mode` is `rules`, `size`, `crc` or `binary`) | Integer verdict from the desktop quick engine |
| `report.make` | `{ request, spec }`: the desktop report dialog's request and settings (see below) | `{ content, html }`: the report, with any attachments inlined as data URLs |

`FolderResult` and each non-null folder item use the shared desktop shapes.
`Node` contains `name`, `rel`, `dir`, and `status`, with optional `children`,
`left`/`right` sides (`{ name, size, modified }`), `leftPath`/`rightPath`,
`newer`, `error`, and `content`. Status values are `same`, `similar`, `diff`,
`left`, `right` and `error`; content verdicts are `sameBinary`, `same`,
`similar`, `different` and `differentBinary`.

`folder.planSync` returns the desktop Folder Sync plan: what Update and Mirror
would do, as `Action` objects `{ op, from?, to, rel, dir, size }` where `op` is
`copy` or `delete` and `from`/`to` are absolute paths in the two folders.
Update copies orphans and newer items; Mirror also replaces different items
and deletes the target side's orphans. The client decides whether and how to
perform the actions (the VS Code extension writes them itself). Helpers from
v0.6.0 and earlier don't have this method; check `capabilities.methods`.

`folder.merge` is the desktop Folder Merge comparison: each file of the two
folders is classified against the common base (`same`, `left`, `right`,
`both` for the same change on both sides, or `conflict`); without a base,
files are compared two ways. Each item has `rel`, `name`, `status`, the
`left`, `right`, `base` and `output` sides that exist (`{ name, size,
modified }`) and an optional `error`. The client copies the chosen versions
into the output folder itself. Helpers from v0.6.0 and earlier don't have this
method.

`report.make` makes the report the desktop's report dialog asks for.
`request` is `{ type: "pair", kind, left, right, view? }` for an open file
viewer (`kind` is `text`, `hex`, `table` or `picture`; an empty side is text
held in `view`), `{ type: "files", files, leftBase, rightBase, forced? }` for
selected files of a folder comparison (`files` holds `[rel, left?, right?]`
entries), or `{ type: "folder", root, leftBase, rightBase, options, expanded }`
for a folder comparison as shown. `spec` is `{ layout, options, title?,
outputOptions, css? }` as in the desktop's report scripts. `html` tells whether
the content is an HTML page; its pictures and style sheets are inlined, so
large picture reports can exceed `maxMessageBytes` (`-32021`). Paths must be
absolute. The client shows, copies or saves the content. Making a file-list
report with a missing side creates one empty file in the temporary folder,
which stands in for that side; this is the only file the helper creates.
Helpers from v0.6.0 and earlier don't have this method.

Folder sides of `folder.compare`, `folder.compareItems`, `folder.planSync`
and `folder.merge` may also be snapshot files (`.ccsnap`, or JSON starting
with the snapshot format), which stand in for the folder they record and are
never changed: sync plans leave them out. Helpers from v0.6.0 and earlier
accept directories only and don't have `folder.snapshot`.

`folder.compare`, `folder.compareItems`, `folder.planSync` and `folder.merge`
accept the desktop `FolderOptions` object. Its optional fields are `criteria` (`timesize`, `size`, `binary`,
`crc` or `rules`), `timeToleranceSecs`, `include`, `exclude`, `includeFolders`,
`otherFilters`, `excludeHidden`, `flatten`, `ignoreDst`, `ignoreTz`,
`ignoreCaseNames`, `followSymlinks`, `dotNamesFirst`, `align`,
`respectGitignore` and `detectMoves` (both default `false`; see
`capabilities.folderOptions`).
`dotNamesFirst` defaults to `true`: folders sort before files, with dot-prefixed
names first within each group. Set it to `false` for alphabetical sorting within
each group; item comparisons still retain the requested item order.
`timeToleranceSecs` must be between zero and
`i64::MAX / 1000` (the engine stores timestamps in milliseconds). Each `otherFilters` entry
accepts `kind` (`date`, `size` or `content`), `enabled`, `newer`, `days`,
`date`, `larger`, `size`, `notContaining`, `text`, `caseSensitive`,
`wholeWords` and `regex`. Each `align` entry accepts `parent`, `left` and
`right`. Omitted options and fields use the engine's defaults. Unknown fields,
unsupported enum values, out-of-range `timeToleranceSecs`, malformed content
filter regular expressions (including disabled filters), and unsafe alignment or item paths are invalid params. Relative
item paths use slash-separated segments and may not be absolute, empty, `.`,
`..`, contain empty segments, backslashes, drive prefixes or control
characters.

`file.quickCompare` preserves the quick engine's integer verdicts: `1` means
binary-identical, `2` means rules-equivalent, `11` means binary-different,
`12` means similar under rules, `13` means rules-different, and `100` means an
engine I/O/error result. The request mode is required and must be one of the
four listed values.

These methods require the expected path kind (directories for folder
methods, regular files for quick comparison). Nonexistent or inaccessible paths
return `-32020`; wrong path kinds and malformed params return `-32602`.
Folder methods are read-only and use the existing comparison engines. They add
no per-tree or per-item cap; the existing worker/queue and message/response
limits still apply.

Methods beyond the initial four were added incrementally in protocol 1. They
appear in `capabilities.methods` only for helpers built from a release that
implements them; clients must check capabilities before calling them.

`rules` uses the desktop `Rules` shape (camelCase, every field optional). An
omitted field takes the engine default. Unknown fields are rejected as
invalid params so typos are visible.

The profile library uses schema version 1 and at most 100 profiles. Profile
names are case-insensitively unique; each profile stores a revision and a
snapshot of its text rules. Save and delete require the caller's current
library revision, preventing lost updates. Writes are serialized with a lock
file and replace the JSON file atomically, retaining a `.bak` copy. A stale
revision or active lock returns `-32023`; the client should reload and retry
only after resolving the reported conflict.

### Error codes

| Code | Meaning |
|---|---|
| -32700 | Body is not valid JSON |
| -32600 | Invalid request, message too large, duplicate `initialize`, or request after `shutdown` |
| -32601 | Unknown method |
| -32602 | Invalid params (including relative paths and unknown fields) |
| -32603 | Internal error (a caught engine panic; the helper keeps running) |
| -32002 | Not initialized |
| -32800 | Request cancelled |
| -32010 | No common protocol version (`data.supported`) |
| -32020 | File system error (`data: { path, kind }`) |
| -32021 | Input limit exceeded (`data: { limit, actual }`) |
| -32022 | Server busy (queue full) |
| -32023 | Profile library revision conflict or active lock |

## WebAssembly engine

The extension also carries the engine compiled to WebAssembly
(`extensions/vscode/media/engine/comparecraft-engine.wasm`, built by
`npm run build:engine`: `cargo build --lib --release --no-default-features
--features reports --target wasm32-unknown-unknown`). It serves VS Code for the Web, files of
virtual workspaces, hosts without a helper, and methods an older helper lacks.
It needs no WASI, so any JavaScript host can instantiate it; it does no file
I/O: the extension reads files through VS Code and passes their bytes. Its only
imports, module `comparecraft`, are the host's clock and time zone for report
times: `cc_now() -> f64` (`Date.now()`) and `cc_local_offset(ms: f64) -> i32`,
minutes east of UTC at `ms` (`-new Date(ms).getTimezoneOffset()`).

Exports (`src-tauri/src/wasm.rs`):

- `memory`
- `cc_alloc(len) -> ptr`: allocates `len` bytes for the host to fill.
- `cc_free(ptr, len)`: releases a buffer from `cc_alloc` or `cc_call`.
- `cc_call(request, request_len, a, a_len, b, b_len) -> ptr`: runs the UTF-8 JSON
  request `{ "method", "params" }` with up to two input buffers (file contents;
  null and 0 when absent). The response buffer is a 4-byte little-endian length
  followed by `{ "result": ... }` or `{ "error": { "code", "message", "data"? } }`
  using the [error codes](#error-codes) above. The host frees it with length + 4.

Methods (`protocol::call_memory`; results match the corresponding helper method):

| Method | Params | Inputs | Result as |
|---|---|---|---|
| `engine.info` | none | none | `{ version, methods, limits: { maxLinesPerSide, maxDataBytes }, folderOptions }` (`folderOptions` as in `initialize`) |
| `text.diff`, `text.merge` | as in protocol 1 | none | protocol 1 |
| `text.decode` | `{ name }` | file | `text.load`, with `name` as the path, no modification time and `readOnly: false` |
| `kind.detect` | `{ name }` | file | the `kind` of `path.info` |
| `hex.alignData` | `{ align? }` | left, right | `hex.align` |
| `table.compareData` | `{ leftName, rightName, options? }` | left, right | `table.compare` |
| `pix.compareData` | `{ leftName, rightName, options?, leftData?, rightData? }` | left, right | `pix.compare` |
| `pix.imageData` | `{ name }` | file | `pix.image` |
| `quick.compareData` | `{ mode }` (`rules`, `size`, `crc`, `binary`) | left, right | `file.quickCompare` |
| `folder.compareTrees` | `{ left, right, options?, now, verdicts? }` | none | `folder.compare` |
| `folder.compareTreeItems` | `{ left, right, rels, options?, now, verdicts? }` | none | `folder.compareItems` |
| `folder.planSyncTree` | `{ root, mode }` | none | `folder.planSync`, with paths starting `/@left` and `/@right` |
| `folder.mergeTrees` | `{ left, right, base?, output?, options?, now, verdicts? }` | none | `folder.merge` |
| `folder.snapshotTree` | `{ tree, crc?, emptyDirs?, options?, now }` | none | `folder.snapshot` |
| `report.makeData` | `{ request, spec, files: [{ path, length, modified? }] }` | the files' contents, one after another | `report.make` |

Inputs are limited to `maxDataBytes` (64 MiB) each, table and picture files to
their protocol 1 limits, and the files of a report to 256 MiB in all.

`report.makeData` takes the request and settings of `report.make`. `files` lists
every file the request names (a pair's sides, the sides of selected files), by
the same path string, in the order their contents follow each other in the
first input; `modified` is the time patch headers show. Paths needn't be
absolute: virtual workspace URIs appear in the report as given. An empty path
is an empty file. Nothing is read from disk, so folder reports show CRCs only of
supplied files, no attributes, and no links to file reports
(`include-file-links`).

The folder methods compare folders the client lists: `left`, `right`, `base`,
`output` and `tree` are objects in the snapshot file format (`{ format:
"comparecraft-snapshot", version: 1, root, created, entries: [{ rel, dir, size,
modified, crc? }] }`), and `root` of `folder.planSyncTree` is the root `Node` of a
`folder.compareTrees` result (flattening off). The engine applies the masks and
filters of `options` itself; `now` (milliseconds) is the time date filters and
snapshots use, since WebAssembly has no clock. Contents are compared by the
client: `verdicts` maps the left item's relative path to the
`file.quickCompare` code for its pair (byte equality for `crc` and `binary`
criteria, the rules verdict for `rules`); pairs without a verdict are compared
by size and time. `folder.mergeTrees` takes `{ leftRight, leftBase, rightBase }`
verdict maps, one per compared pair. `respectGitignore` is ignored (no
.gitignore reader), and `detectMoves` finds nothing without CRCs. The client
replaces the `/@left` and `/@right` prefixes of sync plans with its folders. `extensions/vscode/src/engine.ts` maps protocol 1 requests onto these
methods and reads the inputs through VS Code's file system API. Calls are
synchronous, and a trap discards the instance (the next call loads a new one).
`extensions/vscode/test/parity.test.ts` runs the engine fixtures through both
engines and requires identical results.

## Client obligations (extension)

- Spawn only the helper bundled with the extension, the desktop app's, or one
  from global/default settings, never an executable a workspace chooses. The
  helper only reads files, so it may also run in Restricted Mode and in remote
  extension hosts.
- Fail explicitly on handshake timeout (10 s), protocol mismatch, missing
  capability, crash, or framing violation. Never silently fall back to another
  mode or installation; only when no helper is installed at all does the
  extension use the WebAssembly engine.
- Reject every pending request when the helper exits, and include the exit
  code/signal plus recent stderr in the error.
- Dispose on deactivation and when the executable settings change, so no helper
  is orphaned.
