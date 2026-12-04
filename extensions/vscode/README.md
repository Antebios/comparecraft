# CompareCraft for VS Code

Compare files, folders, selected text, and Git revisions side by side without leaving
VS Code. Edit text comparisons, explore CSV differences, and resolve three-way
merge conflicts in a CompareCraft tab that follows your VS Code theme.

CompareCraft works in VS Code on your computer, in remote windows (Remote - SSH,
WSL, Dev Containers), in Restricted Mode, in virtual workspaces and in VS Code for
the Web. See [Where CompareCraft works](#where-comparecraft-works).

Prefer a separate window? Open comparisons in the optional
[CompareCraft desktop app](https://github.com/Antebios/comparecraft/releases)
(see [Using it with the desktop app](#using-it-with-the-desktop-app)).
Folder panels inside VS Code offer the desktop app's folder operations: copy,
move, delete, rename, synchronize and merge folders, make reports and snapshots,
and open items with your own tools.

### Folder comparison roadmap

The
[folder comparison roadmap](../../docs/vscode-extension/folder-comparison-roadmap.md)
documents the folder panels and future full folder workflows.

## Screenshots

### Compare and edit files without leaving VS Code

![Embedded text comparison with highlighted changes and copy controls](media/screenshots/01-text-comparison.png)

### Resolve three-way conflicts in an embedded merge tab

![Three-way merge showing current, base, incoming, and the editable result](media/screenshots/02-three-way-merge.png)

### Compare CSV data side by side

![Read-only CSV comparison with keyed rows, highlighted cells, and selected-row details](media/screenshots/03-csv-comparison.png)

### Compare folders in a VS Code tab

![Embedded folder comparison with expanded trees, folders colored by their contents on each side, a moved file, presets and the saved-disk notice](media/screenshots/04-folder-comparison.png)

Folder results come from saved disk contents. Folders are colored separately on
each side by what they contain, files moved or renamed between the sides are
marked **⇌**, and items your `.gitignore` files ignore are left out.

### Copy, move and delete items between the sides

![Folder comparison in VS Code with the row menu of a left-only file open, offering Copy to Right, Move to Right, Copy to Folder, Delete, Rename, Attributes, Touch and other file operations, and Copy and Delete buttons on the toolbar](media/screenshots/10-folder-file-operations.png)

Right-click a row to copy items to the other side (**Copy to Right**, **Copy to
Left**, or **Copy ⇒** and **⇐ Copy** on the toolbar), move, delete or rename them,
or synchronize the folders, as in the desktop app. This works on your computer,
in remote windows, in virtual workspaces and in VS Code for the Web.

### Choose a comparison method and scope

![Comparison preset dropdown with All included files expanded to CRC, Binary and Rules-based choices](media/screenshots/05-comparison-presets.png)

Choosing a preset changes the main button; click that button to run it.

![Comparison Presets dialog editing Release check with Binary, All included files and Pin in this folder session selected](media/screenshots/06-manage-presets.png)

Named presets are shared across extension folder panels; pins belong to the
current folder session. Extra pins appear under **More**.

### Save and reopen a named folder session

![Save Session split-button menu offering Save Session and Save Session As](media/screenshots/07-save-session.png)

Use the main button to save, or its arrow to save a copy under another name.

![VS Code Open Saved Folder Session Quick Pick listing the named Release review comparison](media/screenshots/08-open-saved-folder-session.png)

Run **CompareCraft: Open Saved Folder Session...** from the Command Palette to
find your saved folder sessions.

### Locate text changes with the difference map

![Embedded text comparison scrolled to a changed line with four difference-map marks and a blue viewport highlight](media/screenshots/09-text-difference-map.png)

The map at the left shows changes throughout the file and highlights the
currently visible lines.

## Requirements

- VS Code 1.95 or newer.
- Nothing else for comparisons in VS Code: the extension package for your
  platform (Windows, macOS, Linux and Alpine Linux; x64 and Arm64) includes
  CompareCraft's comparison helper. VS Code installs the right package for you,
  in a remote window the one for the remote computer. On other platforms, and in
  VS Code for the Web, CompareCraft compares files and folders with its
  WebAssembly engine.
- Optional: the [CompareCraft desktop app](https://github.com/Antebios/comparecraft/releases)
  to open comparisons in their own window.
- Git, for Git comparisons and conflict resolution.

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

When something isn't available, the command explains why instead of failing.

## Get started

1. Select two files in Explorer, right-click, and choose **CompareCraft >
  Compare Selected...**.
2. Review the differences in a CompareCraft tab. Text files can be edited and
  saved directly; images, binary files, and tables open read-only.
3. Optional: install the CompareCraft desktop app to open comparisons in their
  own window. Standard installations are detected automatically. For a portable
  or custom installation, run **CompareCraft: Locate Desktop Executable...** from
  the Command Palette.

To compare folders, use **CompareCraft: Compare Folder With...**, or select two
folders and choose **Compare Selected in VS Code**. **CompareCraft: Synchronize
Folders...** and **CompareCraft: Merge Folders...** open Folder Sync and Folder
Merge directly.

## Compare files and folders

Right-click resources in Explorer, a text editor, or an editor tab and open the
**CompareCraft** submenu. All commands are also available in the Command Palette.

| Command | Behavior |
| --- | --- |
| Compare Selected... | Compares two selected files or folders. With one selected item, asks for the other. |
| Compare Selected in VS Code | Opens a file or folder comparison in a VS Code tab. |
| Compare Selected in Desktop App | Opens a comparison in the desktop app. |
| Select Left File or Folder | Remembers an item to compare later. |
| Compare with Selected Left... | Compares the current item with your remembered selection of the same type. |
| Clear Left Selections | Clears both remembered selections. |
| Compare File With... | Picks another file to compare with the selected or active file. |
| Compare Folder With... | Picks another folder to compare with the selected folder. |
| Compare Parent Folder With... | Compares the selected file's parent directory against a chosen folder. |
| Open Desktop App | Opens CompareCraft's home view directly. |
| Open Saved Folder Session... | Opens a named VS Code folder session from a Quick Pick. |
| Synchronize Folders... | Opens Folder Sync (Update and Mirror) for two folders. |
| Merge Folders... | Opens Folder Merge for two folders; choose the base and output folders in the tab. |
| Save Folder Snapshot... | Saves a folder's names, sizes, times and optionally CRCs in a `.ccsnap` file, which compares like the folder later. |
| Save Report As... | In a report tab, saves the report to a file. |

Compare two different files or two different folders, not a file against a
folder. Remembered selections last until cleared or VS Code restarts.

To replace a side of an open comparison, hold **Shift** and drag a file or
folder from the Explorer or an editor tab onto that side, or onto its path box.
Dropping two items replaces both sides. VS Code doesn't share the paths of files
dropped from the system file manager with extensions, so for those use the
**…** button or the Explorer commands above.

## Compare editor text

Right-click inside an editor (including untitled ones) and open **CompareCraft**:

| Command | Behavior |
| --- | --- |
| Compare with Saved | Compares your unsaved edits with the saved file. The saved side is read-only. |
| Select Text as Left | Remembers selected text, or the whole document when nothing is selected. |
| Compare Text with Left | Compares selected text or the whole document with the remembered text. |
| Compare Selection with Clipboard | Compares selected text or the whole document with your clipboard. |
| Open Active Diff in Desktop App | In a VS Code diff editor (including Git diffs), opens the same two sides in CompareCraft. Available from the diff editor's **...** menu. |

**Your unsaved edits are included and never saved automatically.** In desktop
mode, unsaved text opens as a read-only copy labeled *(unsaved buffer)*; edits
to that copy cannot be saved back to VS Code. Save or revert unsaved files
before comparing their folders in the desktop app.

## Folder comparisons inside VS Code

- Inspect the shared folder tree and gutter, select files, configure inclusion
  and display filters, use CRC/Binary/Rules-based comparison presets, and refresh.
- Folder names and icons are colored separately on each side by what the folder
  contains (newer, different or orphan files); hover over a folder for details, or
  choose **View > Legend**.
- **Respect .gitignore files** (Session Settings > Other Filters) leaves out items
  either side's `.gitignore` ignores, and `.git` folders. **Detect moved and
  renamed files** (Session Settings > Comparison) pairs identical left-only and
  right-only files and marks them **⇌**; toggle **⇌ Moved** on the toolbar to hide
  them. Both are on by default. With an older helper (from CompareCraft 0.5.0
  or earlier, or set in `comparecraft.backendPath`) and with the WebAssembly engine
  they are shown disabled, with a notice.
- Folder comparisons read **saved files on disk**. Unsaved editor buffers are
  shown in child text comparisons but never treated as saved-disk gutter results.
  No files are automatically saved.
- Open file rows in editable text comparisons or read-only binary/table/picture
  views. Saved changes and reloads re-evaluate the originating pair from disk;
  refreshing/changing the parent invalidates old child results.
- Save named folder sessions from the folder panel; reopen them with
  **CompareCraft: Open Saved Folder Session...**. Presets and sessions are stored
  separately from the desktop app. Window reload restores paths and options and
  recomputes the tree, rather than restoring stale comparison results.
- **File operations** work as in the desktop app, from the row menu, the
  **Actions** menu, the toolbar and the desktop shortcuts: **Copy to Right**,
  **Copy to Left** and **Copy to Side...** (Ctrl+R, Ctrl+L), **Move to Side...**,
  **Copy to Folder...**, **Move to Folder...**, **Delete...** (Delete;
  Shift+Delete deletes permanently), **Rename...** (F2), **New Folder...**
  (Insert), **Touch...** and **Attributes...**. A copied folder merges into an
  existing one, copies keep their modification times, and replacing a newer file
  asks first. Items with unsaved changes in VS Code aren't changed until you save
  or revert them. Copying or moving into a folder other than the compared ones
  asks once, unless you chose it in VS Code's folder dialog. Operations never
  write through symbolic links or replace a file with a folder or a folder with a
  file. With `comparecraft.backups.enabled`, files that copies and moves replace
  are backed up first.
- **Delete** moves items to the recycle bin or trash where there is one (see
  [Where CompareCraft works](#where-comparecraft-works)); otherwise CompareCraft
  asks before deleting permanently. Clearing **Use recycle bin if possible** in
  the Delete dialog deletes permanently without asking again, as in the desktop
  app.
- **Folder Sync** (**Session > Sync Base Folders** or **CompareCraft: Synchronize
  Folders...**) previews and runs Update and Mirror. **Folder Merge**
  (**Session > Merge Base Folders** or **CompareCraft: Merge Folders...**) copies
  each side's changes into an output folder; **Merge Files** opens conflicting
  files in a text merge.
- **Reports:** **Session > Folder Compare Report...** and **Actions > File Compare
  Report...** (in file views, **Session > Text Compare Report...** and the like)
  make the desktop app's reports.
  **View in Browser** opens your browser on your computer and a VS Code tab
  elsewhere; **Save As** writes the file you choose. VS Code can't print them.
- **Snapshots:** **Session > Save Snapshot...** saves a base folder's listing as a
  `.ccsnap` file; compare a snapshot with the folder later like another folder.
- **Open With** lists the other views, **Associated Application** (VS Code's
  editor where your computer's applications can't open the item) and your
  external tools (`comparecraft.externalTools`), which get the selected files.

Folders are compared by the helper when it supports folder comparisons
(protocol-v1 `folder.compare`, `folder.compareItems` and `file.quickCompare`).
Otherwise, and in VS Code for the Web, the WebAssembly engine compares folders
listed through VS Code. In remote windows, folders are compared on the remote
computer; in virtual workspaces, from temporary copies (see
[Where CompareCraft works](#where-comparecraft-works)).

## Git comparisons and conflicts

Git commands are in the **CompareCraft > Git** submenu for files (Explorer and
editor) and in the **CompareCraft** submenu of the Source Control view's context
menu for changed files:

| Command | Behavior |
| --- | --- |
| Compare with HEAD | Last commit vs working file (or its unsaved buffer). |
| Compare Index with Working Tree | Staged version vs working file. |
| Compare HEAD with Index | Last commit vs staged version. |
| Compare with Revision... | Pick a recent commit and compare it with the working file. |
| Resolve Conflict in VS Code | Opens Current, Base, Incoming, and an editable Result in a three-way merge tab. |
| Resolve Conflict in Desktop App | The same three-way merge in the desktop app. |
| Stage Resolved Conflict... | Stages the resolved file after confirmation. |
| Configure as Git Merge/Diff Tool... | Opt-in setup so `git mergetool` / `git difftool` in a terminal use CompareCraft. |
| Remove Git Tool Configuration... | Restores the Git settings changed by the command above. |

Only the **Result** is saved in a merge tab; Current, Base, and Incoming are
read-only. Save or revert unsaved edits in the file's normal editor before
resolving its conflict.

Conflict labels describe the actual operation instead of "ours/theirs". During a
**merge**, Current is your branch and Incoming is the branch being merged. During
a **rebase**, Current is the new base plus commits already replayed, and Incoming
is the commit being replayed. Cherry-pick, revert, and stash-apply conflicts are
also supported.

Safety rules:

- The extension **never** commits, continues, skips, or aborts a merge, rebase,
  or cherry-pick. After staging, continue from Source Control or the terminal.
- Staging always asks for confirmation, warns about leftover conflict markers,
  and is refused if the Git conflict state changed while you were resolving it.
- Binary, symbolic link, submodule, and modify/delete (or rename) conflicts are
  refused with an explanation. Resolve those with Git directly (`git add`/`git rm`).

Git settings change only when you run **Configure as Git Merge/Diff Tool...**
and confirm. To undo that setup, run **Remove Git Tool Configuration...** before
uninstalling the extension.

## Text comparisons

- Line numbers are shown by default in text comparisons and merges. Choose
  **View > Line Numbers** in the comparison tab to show or hide them for that
  tab; the choice is saved with the session.
- Long lines wrap by default when VS Code's **Editor: Word Wrap**
  (`editor.wordWrap`) setting is on (any value other than `off`). Turn wrapping
  on or off for one tab with **↵ Wrap**, **View > Word Wrap** or `Alt+Z`.
- Drag across text to select part of a line or several lines, then use **Copy to
  Left** / **Copy to Right** (`Ctrl+L` / `Ctrl+R`) to replace the matching text on
  the other side, or `Ctrl+C` to copy it. Dragging past the edge of a pane scrolls it.

## Keyboard shortcuts

While a CompareCraft tab has focus, its own shortcuts take precedence over
VS Code's: for example `Ctrl+R` copies to the right instead of opening a recent
folder, `F5` refreshes instead of starting debugging, and `Ctrl+N` / `Ctrl+P`
move between differences. Keys the current view doesn't use still reach VS Code,
and `Ctrl+Shift+P` always opens the Command Palette. On macOS, `Ctrl` in
CompareCraft shortcuts is `Cmd`.

## Editing and saving

- Text comparisons include your current VS Code edits. Save in the CompareCraft
  tab to save the corresponding file through VS Code. Saved versions, Git
  revisions, and clipboard text are read-only.
- If a file changes elsewhere, saving is refused to prevent overwriting newer
  work. Reload the side first. For merge tabs, save or revert edits in the normal
  editor, then click **Refresh** before saving the result.
- Switching tabs keeps your comparison and merge work intact.
- Closing an unsaved tab offers **Restore Comparison** or **Open as Untitled**
  so you can recover your edits. Reloading the window also restores open tabs.

## Using it with the desktop app

The extension and the [CompareCraft desktop app](https://github.com/Antebios/comparecraft/releases)
share their comparison engine and views: they find the same differences, make the
same reports and read each other's `.ccsnap` snapshots. Each works without the
other, and both are released together with the same version number.

- **Open comparisons in the desktop app:** **Compare Selected in Desktop App**,
  **Open Active Diff in Desktop App**, **Resolve Conflict in Desktop App**, and
  **Session > Open in Desktop App** in file comparison and merge tabs
  (**Open in Desktop App** in folder tabs). Save changes first; every side must
  have a file path, so clipboard and revision-only sides are not supported by
  this tab action. It opens the saved files with their titles and read-only flags;
  view settings and merge choices stay in VS Code. Set `comparecraft.defaultMode` to
  `desktop` to open every comparison there. This works in VS Code on your
  computer, in a trusted folder.
- **Git in a terminal:** **Configure as Git Merge/Diff Tool...** makes `git difftool`
  and `git mergetool` open the desktop app.
- **Separate settings:** the extension's sessions, presets and preferences are kept
  in VS Code, apart from the desktop app's. Open With applications and backups have
  their own settings (`comparecraft.externalTools`, `comparecraft.backups.*`), and
  fonts, theme and word wrap follow VS Code.
- **Desktop app only:** the Home view, file manager menus, the command line, `ccomp`
  and scripts, workspaces, printing reports, the Options dialog, profiles and
  settings export.

See [Desktop App and VS Code](../../docs/manual/desktop-and-vscode.md) in the
manual for the full comparison.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `comparecraft.defaultMode` | `embedded` | Open comparisons in a VS Code tab (`embedded`) or the desktop app (`desktop`). Commands named "in Desktop App" always use the desktop app. |
| `comparecraft.desktopPath` | empty | Path to the desktop executable for a custom installation. Usually set with **Locate Desktop Executable...**. |
| `comparecraft.backendPath` | empty | Advanced: a `comparecraft-backend` helper to use instead of the one bundled with the extension (or the desktop app's). Without any helper, CompareCraft compares with its WebAssembly engine. |
| `comparecraft.externalTools` | empty | Programs listed under **Open With** in text and folder comparisons, as `{ "name": "Meld", "command": "meld %1 %2" }` entries. `%1` and `%2` stand for the left and right file and `%F` for every selected file; quote arguments that contain spaces. Programs start without a shell on the computer the extension runs on (the remote host in a remote window), and not in Restricted Mode or VS Code for the Web. |
| `comparecraft.backups.enabled` | off | Back up files that Copy and Move in folder comparisons replace, as the desktop app's backup option does. |
| `comparecraft.backups.kind` | `nameExtBak` | How backups are named (for `abc.txt`: `abc.txt.bak`, `~abc.txt`, `abc.bak` and others), or `folder` to put them in `comparecraft.backups.folder`. |
| `comparecraft.backups.folder` | empty | The backup folder: relative to each replaced file, or an absolute folder for files on disk. |

Executable paths and external tools must be set in your **User** (or remote) settings, not workspace settings.
Comparison preferences inside VS Code are separate from the desktop app's settings.
Text comparisons wrap long lines when VS Code's `editor.wordWrap` setting is on.

## Troubleshooting

Open **View > Output** and pick **CompareCraft** for launch commands, helper
start-up, and errors.

| Symptom | What to do |
| --- | --- |
| "CompareCraft is not installed" | Only commands that open the desktop app need it. Install the desktop app, or run **Locate Desktop Executable...** for portable/AppImage/custom installs. |
| A comparison tab fails to open | Run **CompareCraft: Check Embedded Backend** from the Command Palette. It reports which engine compares here (the helper bundled with the extension, the desktop app's helper or the WebAssembly engine), where it runs, and any problem. |
| Deleting asks before deleting permanently | There's no recycle bin CompareCraft can use for that item: see [Where CompareCraft works](#where-comparecraft-works). Choose **Delete Permanently**, or cancel. |
| An external tool doesn't start | Check its `command` in your User (or remote) settings: the program must exist on the computer the extension runs on. Programs start without a shell, so on Windows name an `.exe` (batch files such as `code.cmd` can't start). The Output channel shows the command line. |
| A saved session is listed with another machine's name | It was saved in another window, such as an SSH or WSL window, whose paths are that machine's. Open it there, or save a copy here with new paths. |
| **Respect .gitignore files** or **Detect moved and renamed files** is disabled | The helper the extension uses is older than the extension: it comes from a desktop app from 0.5.0 or earlier, or is set in `comparecraft.backendPath`. Update CompareCraft. Otherwise folders are compared by the WebAssembly engine (VS Code for the Web, platforms without the helper), which doesn't offer them. |
| A CompareCraft shortcut runs a VS Code command too, or a VS Code shortcut does nothing in a CompareCraft tab | CompareCraft handles the keys its current view uses (see [Keyboard shortcuts](#keyboard-shortcuts)). Click outside the tab, or use the Command Palette (`Ctrl+Shift+P`). |
| A command says it isn't available here | See [Where CompareCraft works](#where-comparecraft-works). In Restricted Mode, trust the folder to save, change files, run external tools, use Git or open the desktop app. |
| Save in a CompareCraft tab is refused | The file changed in an editor or on disk after the tab loaded it, or (merge tabs) the result file has unsaved edits elsewhere. Save or revert, click **Refresh**, then save. |
| Resolve Conflict is refused | Binary, symbolic link, submodule, and modify/delete conflicts must be resolved with Git directly. |
| Git's terminal tools do not use CompareCraft | Run **Configure as Git Merge/Diff Tool...** for the repository, and rerun it if you move the desktop app. |

## Known limitations

- The desktop app can't be used from remote windows, virtual workspaces or
  VS Code for the Web; comparisons open in VS Code there. See
  [Where CompareCraft works](#where-comparecraft-works).
- Touch and Attributes need files on disk; they aren't available in virtual
  workspaces or VS Code for the Web, where copies don't keep modification times
  either.
- Reports can't be printed from VS Code; save them or view them in a browser.
- Binary (Hex), CSV/TSV (Table), Picture, and Patch views are read-only inside
  VS Code. Table and Picture views support files up to 64 MB.
- Unsaved files, Git revisions, and clipboard content are always compared as text.
- Drag and drop works with Shift+drag from the VS Code Explorer and editor tabs
  only. Some VS Code versions (1.140 and later) block Shift+drag into webviews
  ([microsoft/vscode#339278](https://github.com/microsoft/vscode/issues/339278));
  use the **…** button until that is fixed.
- The desktop app's settings export and import, Home view, shell integration and
  Text Edit view have no VS Code counterpart; files open in VS Code's editor.

## Feature locations

### Text Compare difference map

Open a Text Compare in a VS Code tab. The narrow **difference map** is at the far left of the text panes. It marks where differences occur; click a mark to jump to it, or click elsewhere in the strip to move both panes to that location. A viewport highlight tracks the visible area. See the [Text Compare manual](../../docs/manual/text-compare.md#the-window).

### Save and reopen sessions

In an embedded Text Compare tab, use **★ Save Session** on the toolbar. The first save asks for a name; later saves update that session. Use the adjacent **▾** arrow or **Session > Save Session As…** to save a copy under another name. If that name belongs to a different saved session, CompareCraft asks before replacing it. Use the toolbar's **Sessions** menu to reopen a saved Text Compare. Session data is stored in this VS Code installation's extension global state and is available across workspaces. See the [Sessions manual](../../docs/manual/sessions.md#save-a-session).

### Folder sorting and comparison progress

From VS Code, choose **CompareCraft > Compare Selected…** for two folders to open a comparison tab in embedded mode. Explicit desktop commands open the desktop app instead. Embedded folder comparisons show an indeterminate progress indicator; the desktop app also reports scanning and completed/total file counts while comparing.

To put dot-prefixed folders and files first for one comparison, choose **Session > Session Settings… > Handling > Sorting** and select **First**; **Use global default** follows the global option. In the desktop app, set **Tools > Options > Colors, Fonts > Folder views > Dot-prefixed names first** for the global default. VS Code comparison preferences are stored separately from desktop settings. See [Folder Compare: Name sorting](../../docs/manual/folder-compare.md#name-sorting).

## Saved sessions

The extension stores named and recent sessions in VS Code global state, with separate libraries for folder and file comparisons.
Recent entries are refreshed for matching paths and limited to 50 per library.
Automatic recent-session updates do not overwrite named sessions. Names are
matched case-insensitively, and locked sessions must be unlocked or saved under
a different name before changing their saved paths or settings.

VS Code shares the extension's storage between local and remote windows, whose
paths differ, so sessions remember the machine they were saved on. Lists show
this machine's sessions first and label the others ("SSH: build-box",
"WSL: Ubuntu", "Dev Container: api"). Names are unique per machine: saving never
replaces another machine's session.

## Support

Report problems or request features in the
[CompareCraft issue tracker](https://github.com/Antebios/comparecraft/issues).
Include your operating system, VS Code version, CompareCraft version, and the
relevant error from the **CompareCraft** Output channel. Review logs for private
file paths or content before sharing them.
