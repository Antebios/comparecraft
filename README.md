<p align="center">
  <img src="src-tauri/icons/128x128.png" width="96" height="96" alt="CompareCraft" />
</p>

<h1 align="center">CompareCraft</h1>

<h3 align="center">Compare, merge and synchronize files and folders.</h3>

<p align="center">
  <b>A fast, open-source desktop tool for comparing text, folders, tables, binaries and images, built with Tauri 2, SolidJS and Rust.</b><br>
  Native on Linux, Windows and macOS, and inside VS Code. Scriptable from the command line. Works as your git diff and merge tool.
</p>

<p align="center">
  <a href="https://github.com/Antebios/comparecraft/actions/workflows/build.yml"><img src="https://github.com/Antebios/comparecraft/actions/workflows/build.yml/badge.svg" alt="Build" /></a>
  <a href="https://github.com/Antebios/comparecraft/releases"><img src="https://img.shields.io/github/v/release/Antebios/comparecraft?include_prereleases&label=release" alt="Latest release" /></a>
  <img src="https://img.shields.io/badge/Linux%20%C2%B7%20Windows%20%C2%B7%20macOS-informational?style=flat" alt="Linux, Windows and macOS" />
  <img src="https://img.shields.io/badge/Tauri%202-24C8DB?logo=tauri&logoColor=white" alt="Tauri 2" />
  <img src="https://img.shields.io/badge/SolidJS-2C4F7C?logo=solid&logoColor=white" alt="SolidJS" />
  <img src="https://img.shields.io/badge/Rust-000000?logo=rust&logoColor=white" alt="Rust" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="License: MIT" /></a>
</p>

<p align="center">
  <a href="#features">Features</a> ·
  <a href="#vs-code-extension">VS Code</a> ·
  <a href="#download">Download</a> ·
  <a href="#build-from-source">Build from source</a> ·
  <a href="#command-line">Command line</a> ·
  <a href="#using-comparecraft-with-git">Git integration</a> ·
  <a href="#keyboard-shortcuts">Shortcuts</a> ·
  <a href="#project-layout">Project layout</a> ·
  <a href="#status-and-roadmap">Roadmap</a>
</p>

<br>

<p align="center">
  <img src="docs/manual/images/text-compare-current.png" alt="CompareCraft Text Compare: highlighted text changes, four difference-map marks and a blue viewport highlight showing the visible lines" width="100%">
  <br>
  <sub>Text Compare: aligned lines, highlighting within lines, and a difference map showing changes and the current viewport.</sub>
</p>

## Features

### Embedded read-only viewer

The experimental `@comparecraft/embedded` Solid package renders text,
hex, table and picture comparisons and unified patches from in-memory
results. It does not start
CompareCraft, connect to VS Code, or read or write files. The embedding
application supplies the data and owns the surrounding controls.

After installing the root dependencies, run `npm --prefix embedded run build`
to build the local package or `npm pack ./embedded` to produce an archive.
Run `npm --prefix embedded test` for the isolated browser check. The host
must provide SolidJS 1.9 and a container with a defined height. Import
`TextComparisonView` from `@comparecraft/embedded` and pass `left`, `right`
and `diff` as shown in [the two-instance fixture](tests/ui/viewer.tsx).
Version 0.2.0 also accepts `onReady(capture)` and `initialViewport` for
moving a read-only comparison between windows. Call `capture()` before
unmounting and pass its `TextViewport` to the new instance with the same
result. The viewport contains the difference index and scroll offsets, not
file contents or paths.
Version 0.3.0 adds `HexComparisonView`. Supply `left` and `right` with
`label` and `bytes` (`Uint8Array`) plus an `alignment` from the same
snapshot. It shares the desktop byte and offset renderer, windowed
navigation and viewport handoff. The host chooses the alignment strategy.
Version 0.4.0 adds `TableComparisonView`. Supply `data` (`TableResult`),
`leftLabel`, `rightLabel`, `rightHeader`, `rightDelimiter` and the current
zero-based `keys`. The host recomputes on `onKeysChange`. The component
shares the desktop table cells and counts without file or clipboard access.
Version 0.5.0 adds `PictureComparisonView` (two labels, dimensions,
pixel counts and three bounded PNG previews) and `PatchViewer` (one
label and decoded lines, with optional viewport handoff). Patch paths
are display text only. The host decodes all pictures and owns the limits.
Version 0.6.0 adds `WorkbenchTabs`, `SessionList` and `comparisonTitle`.
The host supplies display labels, selection and session actions. The package
does not open files, import desktop state or store session history.
Version 0.7.0 adds `comparisonReport(input, details)` for existing text,
hex, table, picture and patch results. It returns plain text or `null`
above 512 KiB. The host handles escaping for HTML, printing and saving.
Version 0.8.0 additionally builds `desktop.js` and `desktop.css` for
Tycho's isolated docked editor. This is the actual desktop `App` with a
private message-port host, session-only state and local file tools.
Tycho owns native pickers, guarded saves and rendering disk reports.
The standalone application and VS Code entry points remain separate.
Version 0.9.0 keeps that document alive while switching back to Files.
The host waits for `ready` and sends `openComparison` messages on the
private port; tab IDs and the active ID are returned without edit buffers.
Version 0.9.1 enables close-on-last-tab for Tycho only. Closing the last
comparison asks Tycho to remove the workspace, not to quit the file manager.
Version 0.10.0 supports Tycho's unsaved changes checklist. The desktop
host enumerates dirty sides and merge outputs, runs selected save commands
sequentially and reports what remains. No edit buffers are sent for review.
Version 0.11.0 keeps failed text loads inside the desktop editor, with
Retry, Tycho's Comparison settings and a byte check for the selected pair.

### Releasing the embedded UI

The [embedded workflow](.github/workflows/embedded.yml) tests the desktop,
webview and shared package. A push to `main`, a pull request or a manual
run only produces a test artifact. To release, publish a GitHub release
tagged `vX.Y.Z` or `vX.Y.Z-pre`, at a commit **containing this workflow**.

The workflow stamps the tag's version and the checked-out SHA (as
`comparecraftRevision`) in the packed manifest and attaches
`comparecraft-embedded-X.Y.Z.tgz` to that release; it is not published to
npm. The version in [embedded/package.json](embedded/package.json) only
names test artifacts. Keep `tychoContract` at 1 for compatible host messages
and increase it for breaking changes. Consumers must pin the engine to the
stamped SHA. Tycho checks the asset digest, contract, types and license
before accepting the package.

### VS Code extension

Use the [CompareCraft VS Code extension](extensions/vscode/README.md) to open file,
folder, unsaved-text, clipboard and Git comparisons (including merge/rebase
conflict resolution and optional `git mergetool`/`difftool` setup) inside VS Code
or the installed desktop app. Folder panels in VS Code offer the desktop app's
folder operations (copy, move, delete, rename, Folder Sync, Folder Merge, reports,
snapshots and external tools) along with content comparison presets, named
sessions and editable file drill-down. The extension works locally, in remote
windows (SSH, WSL, Dev Containers), in virtual workspaces and in VS Code for the
Web; see [Where CompareCraft works](extensions/vscode/README.md#where-comparecraft-works).

The extension doesn't need the desktop app: its platform packages include
CompareCraft's comparison helper, and elsewhere it compares with CompareCraft's
WebAssembly engine. Both use the same engine, report formats and `.ccsnap` snapshot
files and are released together, while each keeps its own settings and sessions. When
both are installed, the extension can open comparisons in the desktop app and set it up
as Git's merge and diff tool for the terminal. See
[Desktop App and VS Code](docs/manual/desktop-and-vscode.md).

![Folder comparison in VS Code with the row menu of a left-only file open, offering Copy to Right, Move to Right, Copy to Folder, Delete, Rename, Attributes, Touch and other file operations, and Copy and Delete buttons on the toolbar](extensions/vscode/media/screenshots/10-folder-file-operations.png)

*Folder comparison in a VS Code tab, with the desktop app's file operations.*

CompareCraft opens the right view for whatever you give it: two files, two folders, three files to merge, or a saved session.

<table>
<tr>
<td width="50%" valign="top">

### 📝 Text Compare
Side-by-side diff with **Standard** (run-matching with closeness pairing and skew tolerance), **Patience Diff**,
**Myers O(ND)** or **Unaligned** line alignment, an optional *never align differences* mode, and highlighting
of changes within lines.
Differences are classified as **important** (red) or **unimportant** (blue): leading, trailing or embedded
whitespace, case, orphan lines, text **replacements** and sections you mark as **Ignored**. Gutter arrows
copy a section (or the selected lines) to the other side in one click. **Align With** and **Isolate**
fix up the alignment by hand. Edit inline, cut, copy and paste lines, compare a selection to the
clipboard, undo, and save each side on its own or both together. Saves keep the original encoding, BOM
and line endings, and write `.bak` backups.

</td>
<td width="50%" valign="top">

### 🔀 Text Merge
**3-way merge** (left, base, right → output). Non-conflicting changes merge automatically; for each conflict
choose left, right, both or base. The output pane is editable, and conflict navigation takes you from one to
the next.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 📁 Folder Compare
Recursive tree compare by **timestamp & size**, **size**, **CRC32**, **binary** or **rules-based content**.
A **Filters** bar (`*.rs;-target/`) with history and presets, **Peek** at excluded items, and a
**Session Settings** dialog for comparison rules, name filters, date/size/content filters and alignment
overrides. The **View** menu combines display filters (same, orphans, newer, differences), four folder
handling modes, including **Ignore Folder Structure** (flatten), plus Suppress Filters, columns, legend and a log.
The full **Actions** menu and context menu cover copy or move to the other side or to a folder, delete (to trash or
permanently), rename with masks, attributes, touch, new folder, exclude, align with, compare contents,
file reports and your own **Open With** applications. **Compare To** (F7) marks an item and switches to a
question-mark pointer; click any other file or folder (on either side) to compare the two in a new tab.

</td>
<td width="50%" valign="top">

### 🔄 Folder Sync
Update left → right, right → left or both ways, or **mirror** in either direction. Every action is shown in a
preview before anything runs, and syncing can be limited to the current selection.

### ⑃ Folder Merge
**3-way folder merge** (left, base, right → output folder). Each file is classified as unchanged, a left or right
change, the same change or a conflict. **Merge** (Ctrl+M) copies the changed versions to the output; **Take Left**,
**Take Right** or a per-file **Text Merge** resolve conflicts. Start it from Home, `comparecraft L R BASE OUT`, or
**Session › Merge Base Folders** in Folder Compare.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 🔢 Hex Compare
Offsets, bytes and an ASCII column with difference navigation. **Alignment** (Complete, Fast or None) lines up
matching data across inserted and deleted bytes, so an insertion shows as a gap instead of a run of differences.

### 📊 Table Compare
CSV/TSV with delimiter auto-detection, an optional header row, **key columns** for matching rows (column 1 by
default), two independently scrolling sides, and differences shown cell by cell. Numbers compare by value (`0.10` = `0.1`). **Rules** can make columns, case or whitespace
changes, or numbers within a tolerance *unimportant* (blue); **Minor** treats those as same. All / Diffs /
Same filters, a details pane for the selected row, and copy rows to the clipboard.

</td>
<td width="50%" valign="top">

### 🖼️ Picture Compare
Both pictures above a rendered difference picture. **Tolerance** mode marks unimportant differences blue and
important ones red; **mismatch range** shades by size of difference; **blend** mixes the two. Offset, rotate,
flip, auto-scale, zoom/fit and per-pixel colour details. Reads PNG, JPEG, GIF, BMP, TIFF, WebP, ICO, TGA, PNM,
QOI and (through the webview) SVG/AVIF.

### 💾 Sessions, workspaces & reports
Recent sessions are recorded automatically; **Save Session** / **Save Session As…** name them, **Locked** protects
them and **Clear Session** starts over. Reopen them from Home, the **Sessions** toolbar menu of each compare view,
or with `comparecraft "<session name>"`. **Workspaces** save and restore whole sets of tabs. Every view has an
**Info** summary (Ctrl+I), and **Folder Compare Report…**, **Text Compare Report…** and the other report dialogs
produce side-by-side, summary, interleaved, patch, statistics or XML reports as HTML, plain text or print, the
same reports the `ccomp` console writes. **Compare Parent Folders**, **Merge Base Folders** and **Sync Base Folders**
open related comparisons in one step.

### 🛠️ Tools & Options
**Tools › Options** covers startup and workspace, tabs, colours and fonts, text editing, next-difference
behaviour, backups, file-operation confirmations, keyboard shortcuts, Open With applications and tweaks.
There are also Export/Import Settings, Restore Factory Defaults, folder **snapshots** (`.ccsnap`, usable
in place of a folder), a plain **text editor** and a **patch viewer**.

</td>
</tr>
</table>

CompareCraft runs as a single instance: launching `comparecraft a b` again opens a new tab in the existing window. Light,
dark and auto themes are included.

<table>
<tr>
<td width="50%"><img src="docs/manual/images/folder-compare.jpg" alt="Folder Compare with two folder trees side by side, colour-coded by status"><br><sub><b>Folder Compare.</b> Two trees side by side, colour-coded by status.</sub></td>
<td width="50%"><img src="docs/manual/images/text-merge.jpg" alt="Text Merge with left, base and right panes above an editable output pane"><br><sub><b>Text Merge.</b> Left, base and right above an editable output.</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/manual/images/table-compare.jpg" alt="Table Compare of two CSV files with differing cells highlighted"><br><sub><b>Table Compare.</b> Rows matched by key, differing cells highlighted.</sub></td>
<td width="50%"><img src="docs/manual/images/hex-compare.jpg" alt="Hex Compare of two binary files with offsets and ASCII column"><br><sub><b>Hex Compare.</b> Aligned bytes and ASCII; an inserted field shows as a gap.</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/manual/images/picture-compare.jpg" alt="Picture Compare of two images with the tolerance difference picture"><br><sub><b>Picture Compare.</b> Both pictures with a tolerance, range or blend difference picture.</sub></td>
<td width="50%"><img src="docs/manual/images/folder-merge.jpg" alt="Folder Merge with left, base, right and output folders and a conflict selected"><br><sub><b>Folder Merge.</b> Three-way merge of folder trees, with conflicts resolved file by file.</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/manual/images/report-dialog.jpg" alt="Folder Compare Report dialog with layout, report and output options"><br><sub><b>Reports.</b> HTML, plain-text or printed reports from the Session menu.</sub></td>
<td width="50%"><img src="docs/manual/images/home.jpg" alt="Home view with new session cards, saved sessions and recent comparisons"><br><sub><b>Home.</b> Start a comparison or reopen a session.</sub></td>
</tr>
</table>

## Documentation

- **User manual:** <https://antebios.github.io/comparecraft/>. It is searchable and covers every view, the
  options, filters, the command line, scripting and reports.
- **In the app:** press **F1** (**Help › CompareCraft Help**) for the same manual, opened at the page for the
  current view, with full-text search (Ctrl+F). **Help › Online Manual** opens the website.
- **Source:** the pages live in [`docs/manual/`](docs/manual/) and are built with [MkDocs](https://www.mkdocs.org/)
  (Material theme) from [`mkdocs.yml`](mkdocs.yml):

  ```sh
  npm run docs:install                 # create .venv-docs and install documentation dependencies
  npm run docs:serve                   # live preview at http://127.0.0.1:8000
  npm run docs:build                   # static site in site/
  ```

  These commands use a project-local Python virtual environment; no activation or system-wide pip install is needed.
  Python 3 with `venv` support is required (`python3-venv` on Debian/Ubuntu).

  [`.github/workflows/docs.yml`](.github/workflows/docs.yml) publishes the site to GitHub Pages when a release is
  published, built from the release tag with the version in the page footer. Pre-releases don't publish. Pull
  requests only check the build. To publish a docs fix between releases, run the workflow by hand from `main`; the
  footer then shows the last release tag plus the number of commits since it.

  **One-time publishing setup:** in the GitHub repository's **Settings > Pages > Build and deployment**, set
  **Source** to **GitHub Actions**. In **Settings > Environments > github-pages**, allow release tags matching
  **v*** (a tag rule) as well as the `main` branch. A repository administrator must enable Pages;
  the workflow's built-in `GITHUB_TOKEN` cannot enable it automatically.

## Download

Installers for Linux (`.deb`, `.rpm`, AppImage), Windows (`.msi`, NSIS `.exe`) and macOS (`.dmg`, Apple Silicon
and Intel) are published on the [releases page](https://github.com/Antebios/comparecraft/releases).

Install the VS Code extension from VS Code's Extensions view (search for **CompareCraft**) or its
[Marketplace page](https://marketplace.visualstudio.com/items?itemName=MacrossPlusInc.comparecraft); VS Code picks the
package for your platform, or for the remote computer in a remote window. The releases page also has the VSIX files:
`comparecraft-<version>-<platform>.vsix` for Windows, macOS and Linux (x64 and Arm64) and `comparecraft-<version>.vsix`
for other platforms. See [Install](docs/manual/vscode-extension.md#install).

**Arch / Omarchy:** build and install the package from [`packaging/arch/PKGBUILD`](packaging/arch/PKGBUILD)
(see [below](#linux-packages)). On Omarchy, CompareCraft then appears in the app launcher (Super+Space).

> [!NOTE]
> The downloads aren't code-signed yet. On Windows, if SmartScreen warns you, choose **More info**, then
> **Run anyway**. On macOS, the first time, right-click CompareCraft in Applications and choose **Open**.

## Build from source

### Prerequisites

All platforms need **Rust** (stable, via [rustup](https://rustup.rs)) and **Node.js ≥ 20**.

**Arch / Omarchy / Manjaro**
```sh
sudo pacman -S --needed webkit2gtk-4.1 base-devel curl wget file openssl appmenu-gtk-module libappindicator-gtk3 librsvg fontconfig freetype2
```

**Debian / Ubuntu / Pop!_OS / Mint**
```sh
sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev libfontconfig1-dev libfreetype6-dev
```

**Fedora**
```sh
sudo dnf install webkit2gtk4.1-devel openssl-devel curl wget file libappindicator-gtk3-devel librsvg2-devel fontconfig-devel freetype-devel
sudo dnf group install "c-development"
```

**Windows:** Microsoft C++ Build Tools ("Desktop development with C++") and WebView2. WebView2 is preinstalled
on Windows 10 (1803+) and 11.

**macOS:** Xcode Command Line Tools (`xcode-select --install`).

### Develop

```sh
git clone https://github.com/Antebios/comparecraft.git
cd comparecraft
npm install
npm run app:dev                      # hot-reloading app
npm run typecheck                    # TypeScript
npm run test:rust                    # Rust unit tests + text, hex and picture golden suites
npm exec playwright install chromium # install the browser for UI regressions
npm run test:ui                       # browser regressions + verdict unit tests (builds the backend)
npm test                             # typecheck + UI + Rust tests
npm run parity                       # command-line exit-code and merge-output checks (needs a release build)
npm run ccomp -- @script.txt a b     # run the console version (ccomp) from source
```

### Build

```sh
npm run app:build                    # all bundle types for the host OS
npm run app:build:bin                # release binaries (comparecraft, ccomp), no installers
npm run app:build:linux              # deb, rpm, AppImage
npm run app:build:windows            # NSIS, MSI
npm run app:build:macos              # .app, .dmg
```

`npm run tauri -- <args>` passes any other Tauri CLI arguments through.

Installers go to `src-tauri/target/release/bundle/`. The bare binaries are `src-tauri/target/release/comparecraft`
(the application) and `src-tauri/target/release/ccomp` (the [console version](#console-version)).

### Linux packages

The `.deb`, `.rpm` and AppImage bundles include `comparecraft`, `ccomp` and `comparecraft-backend`
in `usr/bin` inside each package. After `npm run app:build:linux`, run `bash tests/linux-bundles.sh`
with `bsdtar` installed to verify all three executables and smoke-test the console and backend.

- **Arch / Omarchy:**

  ```sh
  npm run package:arch               # or: cd packaging/arch && makepkg -sfi
  ```

  This rebuilds the package from the current checkout, even when an archive with the same version already exists.
  Close any running CompareCraft instances before launching the newly installed version. The package version comes
  from the latest release tag (`0.5.0` on the tag itself, `0.5.0.r3.g1234abc` three commits later), and `makepkg`
  updates the `pkgver=` line in the PKGBUILD to match.

- **Desktop entry:** the Arch package installs [`packaging/linux/comparecraft.desktop`](packaging/linux/comparecraft.desktop);
  the `.deb`, `.rpm` and AppImage bundles generate their own.

### Continuous integration

[`.github/workflows/build.yml`](.github/workflows/build.yml) runs the type check and Rust tests on every push
and pull request. Pushing a `v*` tag builds installers for Linux, Windows and macOS (Intel and Apple Silicon)
and attaches them to a draft release.

### Versions

The release tag is the version: tag `v1.2.3` names the installers `CompareCraft_1.2.3_…` and Help > About
shows `CompareCraft 1.2.3`. CI passes it to the build through `COMPARECRAFT_VERSION` and
[`scripts/version.mjs`](scripts/version.mjs); the versions in `package.json`, `Cargo.toml` and `tauri.conf.json` are
not changed. Other builds show the checked-in version with `-dev` (for example `0.1.0-dev`).

Tags must be `vN.N.N` or a pre-release such as `v1.2.3-beta.1`. For a pre-release, the MSI and macOS bundle
versions use `1.2.3` (Windows and macOS only accept numbers there), and no `.rpm` is built because RPM versions
cannot contain `-`. The VS Code extension gets the same version. Creating a GitHub release builds and tests it and
attaches its VSIX packages and helper-only Linux archives to the release; only `vN.N.N` releases also publish it to
the Visual Studio Marketplace and Open VSX, which don't accept pre-release versions. See the extension's
[development guide](extensions/vscode/DEVELOPMENT.md#publish-to-the-visual-studio-marketplace).

## Command line

```
comparecraft [options] [left] [right] [center] [output]

comparecraft a.txt b.txt                 # text compare (viewer chosen by file type)
comparecraft dirA dirB                   # folder compare      (-sync for folder sync)
comparecraft mine.txt theirs.txt base.txt out.txt   # 3-way merge
comparecraft -fv="Hex Compare" a.bin b.bin
comparecraft -qc a.txt b.txt; echo $?    # quick compare, no GUI
comparecraft -qc=binary|crc|size a b
comparecraft -automerge [-force] [-iu] [-reviewconflicts] mine theirs base -mergeoutput=out
comparecraft -filters="*.rs;-target/" -expandall dirA dirB
comparecraft "My saved session"
comparecraft @nightly.txt dirA dirB -silent   # run a script without the GUI
comparecraft -cc-select-left a.txt             # stage a file for a later context-menu comparison
comparecraft -cc-compare-staged b.txt           # compare b.txt to the staged left file
comparecraft -cc-compare a.txt b.txt            # compare two selected files
```

Switches use `-name[=value]`; on Windows `/name[=value]` also works. Run `comparecraft -h` for the full list.

### File-manager context menus

On Windows, Linux and macOS, **Tools → Options → Startup → File manager integration** adds or removes CompareCraft
actions for the current user. This does not require administrator privileges. Windows registrations are stored in
the current user's Explorer classes; Linux actions are installed for Nautilus (Files), Dolphin and Thunar.
The app installer migrates existing registrations to the current command format and removes them when
uninstalled. A fresh Windows NSIS install enables the actions by default; existing choices are preserved during
upgrades, and the actions can be enabled or removed in Options. Linux actions remain opt-in.
On Windows, if the installer cannot refresh the registrations, it writes the failure exit code to
`shell-integration-install-error.txt` in the installation directory. The Options checkboxes reflect
enabled preferences, even when an action is temporarily hidden for the current selection.

Enable the file and folder actions separately. **Select Left File for Compare** remembers a file;
**Select Left Folder for Compare** remembers a folder independently. Selecting Left again replaces only
that kind of selection. **Compare to Selected Left File/Folder** appears only for one matching right item
and a valid, different left path. Select Left stays available after staging. **Clear Selected Left File/Folder**
clears only that kind of selection. A successful staged comparison consumes its own selection; direct
two-item actions leave both selections intact. Deleted or invalid left paths are treated as unstaged.

| Selection | Enabled actions offered |
| --- | --- |
| One file | Select Left File; matching Compare to Selected Left and Clear when staged |
| One folder | Select Left Folder; matching Compare to Selected Left and Clear when staged |
| Two files | Compare, Merge |
| Two folders | Compare, Sync |
| Nothing, mixed types, or more than two items | None |

Sync opens the existing synchronization interface, not an immediate copy operation. Folder Merge requires
a base folder and is not offered for two folders. Direct comparisons preserve the file manager's supplied
order; use Swap Sides when necessary. Staged comparisons explicitly preserve left/right order.

Linux uses native providers: GNOME Files needs `nautilus-python`; Thunar and Dolphin need their packaged
Thunarx/KIO providers. The Arch package builds and installs all three. Ubuntu 22.04 CI bundles include
Thunar (built with `libthunarx-3-dev` and `pkg-config`), but omit the Dolphin plugin because that runner
does not provide KDE Frameworks 6. The CI job applies
[the Ubuntu bundle override](src-tauri/tauri.ubuntu-22.04.conf.json); use
`npm run app:build:linux -- --config src-tauri/tauri.ubuntu-22.04.conf.json` for the same bundle configuration
on Ubuntu 22.04 after installing those development packages. The default Linux configuration still bundles
the Dolphin plugin and requires Qt 6/KDE Frameworks 6 development packages to build it.

Rebuild/reinstall the package, enable
the desired actions in Options, and restart each file manager after installing or updating its native provider.
For Thunar, finish any file operations, run `thunar --quit`, then reopen it with `thunar`.
This closes all Thunar windows and its background daemon; closing a window alone may leave the old daemon
running without the new provider. No rebuild is needed if the updated package is already installed.
See [missing context-menu commands](docs/manual/troubleshooting.md#file-manager-context-menu-commands-are-missing).
Files actions now appear in the normal context menu, not Scripts. Applying Options removes the old
CompareCraft scripts, service menus and custom-action block without touching unrelated actions.
Native menus re-evaluate selection and staged state when opened. Action icons are supplied where the host
supports them; appearance depends on the installed icon theme and file-manager version. On Windows 11,
Explorer may place the commands under Show more options. macOS now includes an **experimental Finder Sync
extension**; native activation, signing, sandbox access and launch behavior still need testing on real Macs.

Run `npm run test:menus` on Linux to build and test native menu callbacks. The native Windows provider
also needs validation in Explorer on Windows; a Linux type-check is not a Windows runtime test.

If an older installer has already been removed, its uninstaller cannot remove the registry entries because that
older build did not include a cleanup hook. Installing this build migrates the entries; uninstalling this build
removes them. To remove them immediately without reinstalling, run this PowerShell command as the same Windows
user:

```powershell
$root = 'Registry::HKEY_CURRENT_USER\Software\Classes\*\shell'
Get-ChildItem -LiteralPath $root -ErrorAction SilentlyContinue |
  Where-Object { $_.PSChildName -like 'CompareCraft.*' } |
  Remove-Item -Recurse -Force
Remove-Item -LiteralPath 'Registry::HKEY_CURRENT_USER\Software\Classes\Directory\shell\CompareCraft.sync' -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath 'Registry::HKEY_CURRENT_USER\Software\Classes\CLSID\{5E8A1F31-92B3-4B16-A421-724E3F8C1001}' -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath 'Registry::HKEY_CURRENT_USER\Software\Classes\CLSID\{5E8A1F32-92B3-4B16-A421-724E3F8C1002}' -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath 'Registry::HKEY_CURRENT_USER\Software\Classes\CLSID\{5E8A1F33-92B3-4B16-A421-724E3F8C1003}' -Recurse -Force -ErrorAction SilentlyContinue
```

#### macOS Finder Sync (Experimental)

The macOS build embeds `CompareCraftFinder.appex` in the application bundle for both Apple Silicon and Intel.
Finder Sync requires macOS 12 or later and a complete `.app` installation, not a bare binary or `tauri dev`.
Move CompareCraft to `/Applications`, open it, enable the desired actions in Options, and enable **CompareCraft**
in System Settings under **Extensions / Finder Extensions**. On recent versions this is under **General > Login
Items & Extensions**; the exact location varies. Options registers the extension but does not enable it without
your consent. The default scope is your home directory and mounted volumes under `/Volumes`, not every system
directory. Files and folders share the same selection rules as the other native integrations. Menu icons use
SF Symbols where available. Finder activation does not require restarting after each staged selection.

The sandboxed extension and host share the `group.dev.comparecraft.app` App Group. Local builds are ad-hoc
signed for compilation checks; this does **not** guarantee macOS will allow extension activation or App Group
access. Properly authorized signing identities and provisioning profiles may be necessary. Do not disable SIP,
Gatekeeper, or the sandbox to work around signing errors.

Developers/testers: see [macOS Finder setup and test checklist](packaging/macos/README.md). Run
`npm run test:finder` on a Mac with Xcode; PR macOS build jobs compile the universal extension and run native
menu-model tests, but they cannot verify interactive Finder behavior. Linux checks validate the portable Rust
snapshot and plist contracts only. Build and CI success are not a claim of native runtime verification.

#### macOS Quick Actions (Fallback)

Manual Quick Actions remain available if Finder Sync cannot be activated. They are not registered by Options
and do not provide dynamic type/count/staged-state filtering. They can be created per-user in
Automator without administrator privileges:

1. Create a **Quick Action** that receives files in Finder and add **Run Shell Script** with “Pass input: as
   arguments”.
2. For a **Select Left File for Compare** action, use
   `"/Applications/CompareCraft.app/Contents/MacOS/comparecraft" -cc-select-left "$1"`.
3. For a **Compare to Selected Left File** action, use
   `"/Applications/CompareCraft.app/Contents/MacOS/comparecraft" -cc-compare-staged "$1"`.
4. For a **Compare** action that accepts multiple files, use
   `"/Applications/CompareCraft.app/Contents/MacOS/comparecraft" -cc-compare "$@"`.

Adjust the executable path if CompareCraft is installed outside `/Applications`. The staged-left action is
shared across platforms and survives separate Finder invocations. To remove a Quick Action, delete its workflow
from `~/Library/Services`. Quick Action titles are static; macOS does not dynamically include the staged file's
name in the menu item.

### Console version

`comparecraft` is a single-instance GUI program. When CompareCraft is already running, a new comparison opens
as a tab in that window and the command returns immediately. On Windows it has no console, so script and
quick-compare output is not shown.

`ccomp` (`ccomp.exe` on Windows) is the console version and is installed next to `comparecraft`. It takes the
same arguments:

- Scripts (`@script.txt`), `-qc`, `-automerge` and `-h` run inside `ccomp` and print to the console. The exit
  code is the result.
- Any other request opens a new CompareCraft window, and `ccomp` waits until that window is closed. This
  makes it the command to use in batch files, build scripts and version control tools.

```sh
ccomp @nightly.txt dirA dirB              # script output in the console, exit code = result
ccomp -qc a.txt b.txt                     # quick compare
ccomp a.txt b.txt && echo "closed"        # waits for the compare window to close
```

`ccomp` looks for `comparecraft` in its own folder, then on the `PATH`. Set `COMPARECRAFT_GUI` to the
application's path to override this.

Exit codes for quick compare and automerge:

| Code | Meaning |
|---|---|
| 0 | Success |
| 1 | Binary same |
| 2 | Rules-based same (only encoding, BOM or line-ending differences) |
| 11 | Binary differences |
| 12 | Similar (only unimportant differences) |
| 13 | Rules-based differences |
| 14 | Conflicts detected (`-force` output written) |
| 100 | Error (missing or invalid arguments) |
| 101 | Conflicts detected, merge output not written |
| 102 | `ccomp` could not wait for the CompareCraft window to close |
| 103 | `ccomp` could not find or start the CompareCraft application |

## Scripting

A script is a text file with one command per line. Run it with `ccomp @script.txt [params] [-silent]` (or
`comparecraft @script.txt ...`). The GUI does not open, the log is echoed to the console unless `-silent` is
given, and the exit code reports the result.
Commands are case-insensitive, `#` starts a comment and a trailing `&` continues a line. Quote paths that contain
spaces. `%1`..`%9` are the script parameters, and `%date%`, `%time%` and `%fn_time%` expand to the current date
and time. Any other `%NAME%` is replaced by that environment variable.

```text
# nightly.txt: compare two folders, sync newer files and write reports
log verbose "logs/%date%_%fn_time%.txt"
option confirm:yes-to-all
criteria timestamp:2sec size
filter "*.rs;*.toml;-target/" cutoff:<30days
load "%1" "%2"
expand all
folder-report layout:side-by-side options:display-mismatches,column-size output-to:report.html output-options:html-color
select left.newer.files left.orphan.files
copy left->right
sync update:left->right
text-report layout:patch options:patch-unified output-to:changes.diff "%1/README.md" "%2/README.md"
```

| Command | Purpose |
|---|---|
| `log [none\|normal\|verbose] [[append:]file]` | Write a time-stamped log of every command and file operation |
| `load <left> <right>` / `load <session>` / `load <default>` | Load a folder or file comparison (`create:left\|right\|all` creates missing folders) |
| `criteria`, `filter`, `option` | Comparison criteria (`timestamp[:Nsec][;IgnoreDST]`, `size`, `crc`, `binary`, `rules-based`), name masks, `cutoff:`/`size:` filters, `stop-on-error`, `confirm:` |
| `expand`, `collapse`, `select` | Choose folders and items, e.g. `select left.orphan.files`, `select all.diff.files`, `select empty.folders` |
| `compare [crc\|binary\|rules-based]` | Re-compare the selected files |
| `copy`, `move`, `copyto`, `moveto`, `delete`, `rename`, `touch`, `sync`, `snapshot` | File operations on the selection (`rename` accepts masks like `*.bak` or `regexpr <old> <new>`) |
| `folder-report`, `file-report`, `text-report`, `hex-report`, `data-report`, `table-report`, `picture-report` | Plain-text, HTML or XML reports with `layout:`, `options:`, `title:`, `output-to:` (a file, `printer` or `clipboard`) and `output-options:` |

A script name without a folder is also looked up in the `Scripts` folder of the data location.

| Code | Meaning |
|---|---|
| 0 | Script completed |
| 100 | An error occurred and `option stop-on-error` was set |
| 105 | The script file could not be loaded |
| 106 | Unknown command or invalid arguments |
| 107 | A comparison could not be loaded |

## Using CompareCraft with git

```sh
git config --global diff.tool comparecraft
git config --global difftool.comparecraft.cmd 'ccomp "$LOCAL" "$REMOTE"'
git config --global merge.tool comparecraft
git config --global mergetool.comparecraft.cmd 'ccomp "$LOCAL" "$REMOTE" "$BASE" "$MERGED"'
git config --global mergetool.comparecraft.trustExitCode true
```

Then use `git difftool` and `git mergetool` as usual. In VS Code, **CompareCraft: Configure as Git Merge/Diff Tool…**
writes this configuration for you (for one repository or globally), and **Remove Git Tool Configuration…** undoes it.

## Keyboard shortcuts

Every view has a menu bar (Session / File / Edit / Search / View / Tools / Help; Folder Compare has **Actions** instead
of File). Right-click, the Menu key or Shift+F10 opens the context menu for the selection. Press **F1** for help
on the current view, **Shift+F1** for the full list of shortcuts in the current view, or **F10** to work the menus from the keyboard. On macOS, Ctrl
means ⌘. Shortcuts can be changed in **Tools › Options › Toolbars, Shortcuts**.

| Key | Action |
|---|---|
| Ctrl+T / Ctrl+W / Ctrl+Tab | New tab / close tab / next tab (Shift+Ctrl+Tab: previous tab) |
| Alt+Home, Ctrl+Q | Home view, exit |
| Ctrl+N / Ctrl+P | Next / previous difference (all views) |
| Alt+N / Alt+P | Next / previous conflict (Text Merge) |
| Ctrl+L / Ctrl+R | Copy to left / right (Text and Folder Compare); take left / right (Merge) |
| Shift+Ctrl+L / Shift+Ctrl+R | Copy line (Text Compare); mirror to left / right (Folder Compare) |
| Ctrl+B / Shift+Ctrl+B | Take left then right / right then left (Merge) |
| Ctrl+F, F3, Shift+F3 | Find, find next, find previous |
| Ctrl+G | Go to line (Text) / go to offset (Hex) |
| Alt+↑ / Alt+↓ / Alt+← / Alt+→ | Previous / next existing line, go left / right (Text Compare) |
| F2, Ctrl+Enter, Del | Edit line, insert line, delete line (Text Compare) |
| F7, Ctrl+D, Shift+↑ / Shift+↓ | Align with, select section, extend line selection (Text Compare) |
| Shift+Ctrl+I / Shift+Ctrl+U | Increase / decrease indent (Text Compare) |
| Shift+Ctrl+V, F12 | Open clipboard, save file as (Text Compare) |
| Ctrl+S, Shift+Ctrl+S | Save file, save session |
| Ctrl+Z, Ctrl+Y | Undo, redo |
| F5, Ctrl+F5 | Refresh / reload, full refresh / recompare |
| Enter (Folder Compare) | Open the selected pair, or open/close a single folder |
| F2, Ins, Del, Shift+Del (Folder Compare) | Rename, new folder, delete (to trash), delete permanently |
| F6, F7, Shift+F5 (Folder Compare) | Align with, compare to, refresh selection |
| Alt+← / Alt+→ (Folder Compare) | Back / forward through base-folder history |
| Ctrl+← / Ctrl+→ (Folder Compare) | Act on the left / right side of the selected rows |
| ↑ ↓ PgUp PgDn Home End, ← → (Folder Compare) | Move selection (add Shift to extend it), collapse / expand folder |
| Ctrl+A, Shift+Ctrl+A (Folder Compare) | Select all, select all files |
| Ctrl+Alt+L (Folder Compare) | Legend |
| Ctrl+1 / Ctrl+2 / Ctrl+3 (Folder Compare) | Show all / differences / same |
| Ctrl+1 / Ctrl+2 / Ctrl+3 (Picture Compare) | Tolerance / mismatch range / blend mode |
| F8, Ctrl++ / Ctrl+− / Ctrl+0 (Picture Compare) | Blend toggle, zoom in / out / actual size |

## Data locations

Sessions are stored in `sessions.json` and options in `settings.json` in:

- Linux: `~/.config/comparecraft/`
- macOS: `~/Library/Application Support/comparecraft/`
- Windows: `%APPDATA%\comparecraft\`

Set `COMPARECRAFT_CONFIG_DIR` to use a different folder. The VS Code extension keeps its own settings and sessions
in VS Code; see [Settings and Data Locations](docs/manual/settings-and-data.md#vs-code-extension).

## Project layout

```
index.html           frontend entry point (Vite)
src/                 SolidJS UI: app shell, store, menus, views/*
src-tauri/src/
  fileio.rs          encoding/BOM/EOL detection, safe saves with backups
  align.rs           alignment engine: Standard, Patience, Myers, Unaligned
  diff.rs            importance rules, line status, in-line highlighting
  merge.rs           3-way merge
  quick.rs           -qc quick compare and exit codes
  folder.rs          folder scan, compare criteria, masks, file operations, sync plan/execute
  folder_merge.rs    3-way folder merge classification
  hex.rs             hex compare with byte alignment
  pix.rs             picture decoding, statistics and difference rendering
  table.rs           table compare
  sessions.rs        session persistence
  settings.rs        options file, settings export/import
  snapshot.rs        folder snapshots (.ccsnap)
  shell.rs           native file-manager integration and preferences
  shell/finder.rs    experimental Finder Sync registration and shared menu state
  cli.rs             argument parsing, automerge
  script.rs          @script runner: commands, selection, file operations, logging
  report.rs          folder, file, text, hex, table and picture reports (text, HTML, XML), used by scripts and the GUI
  lib.rs             engine modules, enabled by Cargo features (desktop, native, folders, reports)
  desktop.rs         Tauri commands, single-instance forwarding, GUI entry
  main.rs            application entry point (comparecraft)
  console.rs         console version (ccomp): headless requests in the console, waits for GUI windows
  backend.rs         comparecraft-backend: read-only helper for the VS Code extension (backend_main.rs)
  protocol.rs        requests shared by the helper and the WebAssembly engine
  wasm.rs            WebAssembly engine for the VS Code extension without the helper
src/help/            in-app help: renders and searches docs/manual
src/webview/         the shared views in a VS Code tab
extensions/vscode/   VS Code extension (README, DEVELOPMENT guide, tests)
docs/vscode-extension/  extension design notes, helper protocol and handoffs
docs/manual/         user manual (Markdown) and its images, also used by this README
mkdocs.yml           manual website configuration and navigation
packaging/           Arch PKGBUILD, Linux .desktop file
scripts/parity.sh    command-line exit-code and merge-output checks
tests/fixtures/      quick-compare and merge test files
src-tauri/tests/     golden cases for the engines, reports and scripts (fixtures/engine, hex, pix, script)
```

## Status and roadmap

CompareCraft is **early but usable** (version 0.1). Text, merge, folder, sync, hex, table and picture comparison all
work, scripts can run comparisons, file operations and reports without the GUI, and the command-line exit codes are
covered by `scripts/parity.sh`.

Not implemented yet:

- source-control integration in the desktop app (the VS Code extension compares Git versions and resolves conflicts)
- media, registry and version-information compare; picture metadata compare
- archives as folders; FTP/SFTP and cloud locations

Bug reports and pull requests are welcome in [GitHub issues](https://github.com/Antebios/comparecraft/issues).

## License

[MIT](LICENSE) © 2026 CompareCraft contributors

## Trademarks

CompareCraft is an independent project and is not affiliated with, sponsored by, or endorsed by Scooter Software,
Inc. Beyond Compare is a trademark of Scooter Software, Inc.
