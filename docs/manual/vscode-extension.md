# CompareCraft for VS Code

The CompareCraft extension compares files, folders, editor text and Git
revisions in VS Code tabs, and resolves three-way Git conflicts. It works in
VS Code on your computer, in remote windows (Remote - SSH, WSL, Dev Containers),
in Restricted Mode, in virtual workspaces and in VS Code for the Web. The
CompareCraft desktop app is optional; the extension can also open comparisons
in it. See [Desktop App and VS Code](desktop-and-vscode.md) for what each one
offers and how they work together.

![Embedded text comparison with highlighted changes and copy controls](images/vscode-text-comparison.png)

## Requirements

- VS Code 1.95 or newer.
- The extension package for your platform (Windows, macOS, Linux and Alpine
  Linux; x64 and Arm64). It includes CompareCraft's comparison helper. On other
  platforms, the universal package compares files and folders with CompareCraft's
  WebAssembly engine. VS Code chooses the package for you when you install from
  the Marketplace.
- Optional: the CompareCraft desktop app, to open comparisons in its own window.
- Git, for Git comparisons and conflict resolution.

## Install

1. In VS Code, open **Extensions** (`Ctrl+Shift+X`), search for **CompareCraft**
   (publisher Macross Plus Inc) and click **Install**. You can also install it
   from its [Visual Studio Marketplace page](https://marketplace.visualstudio.com/items?itemName=MacrossPlusInc.comparecraft).
   VS Code installs the package for the computer the extension runs on, so you
   don't choose one:
    - in VS Code on your computer, the package for your system, for example
      Windows on Arm64 or Linux on x64;
    - in a remote window (Remote - SSH, WSL, Dev Containers), the package for the
      remote computer, where VS Code installs the extension;
    - in VS Code for the Web, and on systems without their own package (for
      example 32-bit Arm Linux), the universal package.
2. Optional: install the [CompareCraft desktop app](https://github.com/Antebios/comparecraft/releases).
   If it is installed in a non-standard location, run
   **CompareCraft: Locate Desktop Executable…** from the Command Palette
   (`Ctrl+Shift+P`).

Run **CompareCraft: Check Embedded Backend** to see which comparison engine is
used and where it runs.

### Install from a VSIX file

If you can't use the Marketplace, for example on a computer without internet
access or in a VS Code build that uses another extension registry (VSCodium,
code-server), download the package from the
[CompareCraft releases page](https://github.com/Antebios/comparecraft/releases).
Then you choose the package yourself:

| Where the extension runs | Package |
| --- | --- |
| Windows on x64 or Arm64 | `comparecraft-<version>-win32-x64.vsix` or `comparecraft-<version>-win32-arm64.vsix` |
| macOS on Intel or Apple silicon | `comparecraft-<version>-darwin-x64.vsix` or `comparecraft-<version>-darwin-arm64.vsix` |
| Linux on x64 or Arm64 | `comparecraft-<version>-linux-x64.vsix` or `comparecraft-<version>-linux-arm64.vsix` |
| Alpine Linux on x64 or Arm64 | `comparecraft-<version>-alpine-x64.vsix` or `comparecraft-<version>-alpine-arm64.vsix` |
| Any other system | `comparecraft-<version>.vsix` (universal) |

In **Extensions**, select **…**, choose **Install from VSIX…**, and select the
file. In a remote window, choose the package for the remote computer, not your
own: VS Code installs the extension there. VS Code refuses a package made for
another system. The universal package installs everywhere but has no helper: it
uses the desktop app's helper when the desktop app is installed, and otherwise the
WebAssembly engine, whose folder comparisons don't offer `.gitignore` handling or
moved-file detection.

## Where CompareCraft works

| Feature | VS Code on your computer | Remote windows: SSH, WSL, Dev Containers, Codespaces, tunnels, code-server | Virtual workspaces, for example a GitHub repository opened without cloning | VS Code for the Web: vscode.dev, github.dev |
| --- | --- | --- | --- | --- |
| Text, Hex, Table and Picture comparisons; text merges | Yes | Yes, on the remote computer | Yes; saved where the provider allows it | Yes, with the WebAssembly engine |
| Folder comparisons | Yes | Yes, on the remote computer | Yes, from temporary copies | Yes, with the WebAssembly engine |
| Copy, Move, Rename, New Folder | Yes | Yes | Yes; modification times aren't kept | Yes; modification times aren't kept |
| Delete | To the Recycle Bin or Trash | To the remote computer's recycle bin or trash where it has one | To the provider's trash where it has one | Asks, then deletes permanently |
| Touch, Attributes | Yes | Yes | No | No |
| Folder Sync, Folder Merge, snapshots | Yes | Yes | Yes | Yes |
| Reports | Yes; **View in Browser** opens your browser | Yes; **View in Browser** opens a VS Code tab | Yes | Yes |
| External tools (**Open With**) | Yes | Yes, on the remote computer | No | No |
| **Open with Default Application** | Yes | Opens the file in VS Code | Opens the file in VS Code | Opens the file in VS Code |
| Desktop app | Yes | No | No | No |
| Git commands | Yes | Yes, on the remote computer | No | No |

- **Restricted Mode** (a folder you haven't trusted): comparisons are read-only.
  Saving, changing files from folder comparisons, external tools, opening files
  in other applications, Git commands (a repository's Git configuration can run
  programs) and the desktop app wait until you trust the folder
  (**Workspaces: Manage Workspace Trust**); open CompareCraft tabs update when you do.
- **Remote windows:** CompareCraft runs on the remote computer, next to your files,
  with the helper for that computer's platform. Deleted items go to that computer's
  recycle bin: the Recycle Bin on Windows hosts; in WSL, the Windows Recycle Bin for
  items on Windows drives (`/mnt/c/...`) and the distribution's trash for others;
  on Linux hosts, the home folder's trash (`~/.local/share/Trash`) for items on its
  file system. Elsewhere, for example on macOS hosts or in folders mounted into a
  container from your computer, CompareCraft asks, then deletes permanently.
  External tools come from the remote's settings and run there. The desktop app
  runs on your local computer and can't open remote files, so comparisons always
  open in VS Code. **Show in File Manager** becomes **Reveal in Explorer View**.
- **Virtual workspaces:** files are read and saved through VS Code. To compare two
  folders, CompareCraft copies them to a temporary local folder (up to 20,000
  files and 512 MB in total) and compares the copies; file operations change the
  original folders through VS Code. Git commands need a working tree on disk:
  clone the repository.
- **VS Code for the Web:** comparisons run in your browser with CompareCraft's
  WebAssembly engine, on folders of up to 20,000 files. Folder comparisons there
  don't offer `.gitignore` handling or moved-file detection, and folder reports
  leave out links to file reports, CRCs and attributes. Browsers can't reach a
  recycle bin, so deleting asks first. Git commands, external tools and the
  desktop app need VS Code desktop.

When something isn't available, the command explains why.

## Compare files and folders

In the Explorer, select two files or two folders, right-click, and choose
**CompareCraft > Compare Selected…**. If you select only one item, the extension
asks you to choose the other side. You can also select a left item first with
**Select Left File or Folder**, then compare another item with
**Compare with Selected Left…**.

Other useful commands are available from the Explorer or Command Palette:

| Command | What it does |
| --- | --- |
| **Compare File With…** | Choose another file to compare with the selected or active file. |
| **Compare Folder With…** | Choose another folder to compare with the selected folder. |
| **Compare Parent Folder With…** | Compare a selected file's parent folder with a chosen folder. |
| **Compare Selected in VS Code** | Open the comparison in a VS Code tab. |
| **Compare Selected in Desktop App** | Open the comparison in the desktop app. |
| **Open Saved Folder Session…** | Reopen a named folder session saved from a VS Code folder tab. |

![Embedded folder comparison with expanded trees, folders colored by their contents on each side, a moved file, presets and the saved-disk notice](images/vscode-folder-compare.png)

Folder tabs in VS Code compare saved files on disk: open file pairs, filter,
choose comparison presets and save sessions there. Right-click items for the
desktop app's file operations: copy or move them to the other side or another
folder, delete, rename, touch, change attributes or create folders. **Session >
Sync Base Folders** and **Merge Base Folders** (or **CompareCraft: Synchronize
Folders…** and **Merge Folders…**) open [Folder Sync](folder-sync.md) and
[Folder Merge](folder-merge.md); **Folder Compare Report…** and **Save
Snapshot…** make [reports](reports.md) and snapshots. Changing files needs a
trusted folder. Deleted items go to the recycle bin or trash where there is one;
otherwise CompareCraft asks before deleting permanently. With
`comparecraft.backups.enabled`, files that copies and moves replace are backed up
first. See [Folder Compare](folder-compare.md) and [Sessions](sessions.md).

![Folder comparison in VS Code with the row menu of a left-only file open, offering Copy to Right, Move to Right, Copy to Folder, Delete, Rename, Attributes, Touch and other file operations, and Copy and Delete buttons on the toolbar](images/vscode-folder-operations.png)

*Right-click a row for the desktop app's file operations.*

**Open With** lists the other views, **Associated Application** (VS Code's editor
where your computer's applications can't open the item) and the programs in
`comparecraft.externalTools`. Reports open in your browser on your computer and
in a VS Code tab elsewhere; VS Code can't print them.

## Compare editor text

Right-click in an editor to compare the current selection or document:

- **Compare with Saved** compares the current editor contents with the saved
  file.
- **Select Text as Left**, followed by **Compare Text with Left**, compares
  editor text without first saving it.
- **Compare Selection with Clipboard** compares the selection, or the whole
  document if nothing is selected, with clipboard text.
- **Open Active Diff in Desktop App** opens both sides of a VS Code diff editor
  in the desktop app.

Your unsaved editor contents are included, but the extension never saves them
automatically. In desktop mode, unsaved text is opened as a read-only copy.

## Compare Git versions and resolve conflicts

The **CompareCraft > Git** commands let you compare a file with **HEAD**, compare
the Git index with the working tree, compare **HEAD** with the index, or choose
a recent revision. In a remote window, Git runs on the remote computer.

For a supported Git conflict, choose **Resolve Conflict in VS Code** to open a
three-way merge with Current, Base, Incoming and an editable Result. You can
instead choose **Resolve Conflict in Desktop App**.

![Three-way merge showing current, base, incoming, and the editable result](images/vscode-three-way-merge.png)

The extension does not commit, continue, skip or abort a merge, rebase or
cherry-pick. You can stage a resolved file with **Stage Resolved Conflict…**,
which asks for confirmation. Binary, symbolic-link, submodule and
modify/delete or rename conflicts must be resolved with Git directly.

## Embedded views and editing

Text comparisons are editable. Save from the CompareCraft tab to write changes
through VS Code; saved files, Git revisions and clipboard text are read-only.
If the file changed elsewhere after loading, saving is refused to avoid
overwriting newer work. Reload the side before saving again.

Table comparisons are read-only and support CSV/TSV files up to 64 MB:

![Read-only CSV comparison with keyed rows, highlighted cells, and selected-row details](images/vscode-csv-comparison.png)

Binary (Hex), Picture and Patch views are read-only in VS Code.

## Settings

Set these under **User** settings, not workspace settings:

| Setting | Default | Description |
| --- | --- | --- |
| `comparecraft.defaultMode` | `embedded` | Open comparisons in a VS Code tab (`embedded`) or the desktop app (`desktop`). Commands explicitly named “in Desktop App” always use the desktop app. |
| `comparecraft.desktopPath` | Empty | Executable path for a portable or custom desktop installation. Usually set with **Locate Desktop Executable…**. |
| `comparecraft.backendPath` | Empty | Advanced: a `comparecraft-backend` helper to use instead of the one included with the extension (or the desktop app's). Without any helper, CompareCraft compares with its WebAssembly engine. |
| `comparecraft.externalTools` | Empty | Programs listed under **Open With** in text and folder comparisons, as `{ "name": "Meld", "command": "meld %1 %2" }` entries. `%1` and `%2` stand for the left and right file and `%F` for every selected file; quote arguments that contain spaces. Programs start without a shell on the computer the extension runs on (the remote host in a remote window), and not in Restricted Mode or VS Code for the Web. |
| `comparecraft.backups.enabled` | Off | Back up files that Copy and Move in folder comparisons replace, as the desktop app's backup option does. |
| `comparecraft.backups.kind` | `nameExtBak` | How backups are named (for `abc.txt`: `abc.txt.bak`, `~abc.txt`, `abc.bak` and others), or `folder` to put them in `comparecraft.backups.folder`. |
| `comparecraft.backups.folder` | Empty | The backup folder: relative to each replaced file, or an absolute folder for files on disk. |

The extension's settings, sessions and comparison preferences are separate
from the desktop app's: see [What they keep separately](desktop-and-vscode.md#what-they-keep-separately)
and [where the extension keeps its data](settings-and-data.md#vs-code-extension).

## Troubleshooting

Open **View > Output** and choose **CompareCraft** to see launch messages and
errors.

| Problem | Try this |
| --- | --- |
| The desktop app is not detected | Only commands that open the desktop app need it. Install it, or run **CompareCraft: Locate Desktop Executable…**. |
| An embedded comparison fails to open | Run **CompareCraft: Check Embedded Backend** from the Command Palette. It reports which engine compares, where it runs, and any problem. |
| Deleting asks before deleting permanently | There's no recycle bin CompareCraft can use for that item; see [Where CompareCraft works](#where-comparecraft-works). |
| An external tool doesn't start | The program must exist on the computer the extension runs on; programs start without a shell, so on Windows name an `.exe`. The Output channel shows the command line. |
| A saved session is listed with another machine's name | It was saved in another window (for example an SSH or WSL window) whose paths are that machine's. |
| A command says it isn't available here | See [Where CompareCraft works](#where-comparecraft-works). In Restricted Mode, trust the folder to save, change files, run external tools, use Git or open the desktop app. |
| Saving is refused | Reload after external file changes. For a merge result, save or revert edits in the normal editor and refresh the merge tab. |
| Git commands do not use CompareCraft in a terminal | Run **Configure as Git Merge/Diff Tool…** and confirm the setup. Use **Remove Git Tool Configuration…** before uninstalling to restore prior Git settings. |

For help, report issues in the
[CompareCraft issue tracker](https://github.com/Antebios/comparecraft/issues).
Include your operating system and app and VS Code versions; review logs for
private paths or content before sharing them.
