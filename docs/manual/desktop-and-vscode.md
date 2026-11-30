# Desktop App and VS Code

CompareCraft comes in two forms:

- The **desktop app**, a program for Linux, Windows and macOS with its own window.
- The **VS Code extension**, which shows the same comparisons in VS Code tabs: in VS Code on
  your computer, in remote windows (Remote - SSH, WSL, Dev Containers), in virtual workspaces
  and in VS Code for the Web. See [CompareCraft for VS Code](vscode-extension.md).

Both use the same comparison engine, so they find the same differences in the same files with the
same options. You can use either one on its own, or both together.

## Which one to use

Use the **desktop app** to:

- compare any files and folders on your computer, starting from its Home view, your file manager's
  context menu or the [command line](command-line.md);
- automate comparisons, file operations and reports with the [console program](console.md) and
  [scripts](scripting.md);
- print reports, keep sets of tabs as [workspaces](sessions.md#workspaces), and choose colors,
  fonts and shortcuts in the [Options](options.md).

Use the **VS Code extension** to:

- compare files and folders without leaving VS Code, including unsaved editor text, selections,
  the clipboard and Git versions;
- resolve Git merge, rebase and cherry-pick conflicts in a three-way merge tab;
- compare files where VS Code reaches them but the desktop app can't: on a remote computer, in a
  container or WSL, in a virtual workspace or in VS Code for the Web.

## What each one offers

| Feature | Desktop app | VS Code extension |
| --- | --- | --- |
| [Text Compare](text-compare.md) | Yes | Yes, also of unsaved editor text and selections |
| [Text Merge](text-merge.md) | Yes | For Git conflicts, and for conflicting files in Folder Merge |
| [Hex](hex-compare.md), [Table](table-compare.md) and [Picture](picture-compare.md) Compare; Text Patch | Yes | Yes |
| [Folder Compare](folder-compare.md), [Folder Sync](folder-sync.md), [Folder Merge](folder-merge.md) | Yes | Yes |
| Copy, move, delete, rename, touch, attributes, new folder | Yes | Yes; Touch and Attributes need files on disk |
| [Reports](reports.md) | Yes, including printing | Yes, except printing |
| [Folder snapshots](options.md#save-snapshot) (`.ccsnap`) | Yes | Yes |
| [Sessions](sessions.md) | Yes | Yes, kept separately |
| [Workspaces](sessions.md#workspaces) (sets of tabs) | Yes | No; VS Code restores open tabs |
| Editing a single file | [Text Edit](editing-and-patches.md) | VS Code's editor |
| Your own applications under **Open With** | Yes | Yes, except in virtual workspaces and VS Code for the Web |
| Git | Opens from `git difftool` and `git mergetool` | Commands that compare with HEAD, the index or a revision, and resolve conflicts |
| Home view, quick compare | Yes | No |
| File manager context menus | Yes | No; use the **CompareCraft** commands of the Explorer |
| [Command line](command-line.md), [`ccomp`](console.md), [scripts](scripting.md) | Yes | No |
| [Options](options.md), profiles, settings export and import | Yes | No; colors and fonts follow VS Code's theme and editor font |
| Files on a remote computer, in a container or in WSL | Through network shares and mounted folders | Yes: CompareCraft runs on that computer |
| Virtual workspaces, VS Code for the Web | No | Yes |

What the extension can do in each kind of VS Code window is listed in
[Where CompareCraft works](vscode-extension.md#where-comparecraft-works).

## Use them together

With both installed, the extension can open comparisons in the desktop app:

- **Compare Selected in Desktop App** (Explorer), **Open Active Diff in Desktop App** (VS Code diff
  editors), **Resolve Conflict in Desktop App** (Git conflicts) and **Open Desktop App** always use
  the desktop app.
- In a folder comparison tab, **Open in Desktop App** (**Session > Open Folder Comparison in Desktop
  App**) opens the same two folders in the desktop app.
- With the `comparecraft.defaultMode` setting set to `desktop`, comparisons open in the desktop
  app, except those you start with a command named "in VS Code" and **Synchronize Folders…** and
  **Merge Folders…**, which always open VS Code tabs. Unsaved editor text opens in the desktop app
  as a read-only copy labeled *(unsaved buffer)*; save or revert unsaved files before comparing
  their folders there.
- **CompareCraft: Configure as Git Merge/Diff Tool…** sets up `git difftool` and `git mergetool`
  for one repository or for all of them, so that Git in a terminal opens the desktop app. It uses
  the desktop app's console program `ccomp`, which waits until you close the comparison. **Remove
  Git Tool Configuration…** restores your earlier Git settings. To set this up yourself, see
  [Using CompareCraft with git](command-line.md#using-comparecraft-with-git).

The extension finds standard desktop installations by itself. For a portable or custom
installation, run **CompareCraft: Locate Desktop Executable…**, which stores the path in the
`comparecraft.desktopPath` setting.

The desktop app runs on your computer and can only open files there. In remote windows, virtual
workspaces and VS Code for the Web, CompareCraft explains this and offers to compare in VS Code
instead. In a folder you haven't trusted (Restricted Mode), the desktop app waits until you trust
the folder.

### The comparison helper

In VS Code, CompareCraft compares files with `comparecraft-backend`, a helper program that only
reads files. The extension uses the first of these that it finds:

1. the helper set in the `comparecraft.backendPath` setting;
2. the helper included in the extension package for your platform;
3. the helper installed with the desktop app, for the universal extension package, which has none;
4. otherwise, CompareCraft's WebAssembly engine, which runs inside VS Code.

Run **CompareCraft: Check Embedded Backend** to see which one compares, and where.

The packages for Windows, macOS and Linux include their own helper, so they don't depend on the
desktop app or its version. If the extension uses the helper of an older desktop app, features
that need a newer helper say so: update CompareCraft. Before updating the desktop app, close the
CompareCraft tabs in VS Code, so that its helper isn't running.

## What they share

- **Results.** The same engine compares in both, with the same rules.
- **Views.** The comparison views look and work the same, with the same menus, toolbars and
  keyboard shortcuts, apart from commands that only the desktop app has. This manual describes
  both; notes such as "In the VS Code extension" point out the differences.
- **Reports.** VS Code makes the same HTML and plain-text reports as the desktop app and `ccomp`.
  In VS Code for the Web, folder reports leave out links to file reports, CRCs and attributes.
- **Snapshot files.** A `.ccsnap` snapshot saved by either one can be compared in the other, in
  place of a folder.
- **Version numbers.** Both are released together, from the same release, with the same version
  number.

## What they keep separately

Each one keeps its own settings and sessions. Changing one doesn't change the other, and
**Tools > Export Settings** in the desktop app doesn't include the extension's settings or
sessions. See [Settings and Data Locations](settings-and-data.md#vs-code-extension) for where the
extension keeps them.

| In the desktop app | In VS Code |
| --- | --- |
| [Theme, colors and fonts](options.md#colors-fonts) | VS Code's color theme and **Editor: Font Family** setting |
| **Word wrap long lines** ([Text Editing](options.md#text-editing)) | VS Code's **Editor: Word Wrap** setting |
| [Sessions](sessions.md) | Sessions saved in CompareCraft tabs, labeled with the machine they belong to |
| Comparison presets | Presets saved in CompareCraft tabs |
| [Open With](options.md#open-with) applications | The `comparecraft.externalTools` setting, with the same `%1`, `%2` and `%F` placeholders |
| [Backups](options.md#backups) before copy and move | The `comparecraft.backups.enabled`, `comparecraft.backups.kind` and `comparecraft.backups.folder` settings |
| [Backups](options.md#backups) before saving | VS Code's local history (the **Timeline** view) |
| [Keyboard shortcuts](options.md#toolbars-shortcuts) | The standard shortcuts in CompareCraft tabs; VS Code's **Keyboard Shortcuts** editor for the CompareCraft commands |
| [Profiles](options.md#profiles), [Export and Import Settings](options.md#export-and-import-settings) | VS Code's profiles and Settings Sync |

To continue a comparison in the other one, open the same files or folders there, or use **Open in
Desktop App** in VS Code.

## Differences in behavior

| Situation | Desktop app | VS Code extension |
| --- | --- | --- |
| An item can't go to the recycle bin, for example on some network drives or in VS Code for the Web | Deletes it permanently | Asks before deleting it permanently |
| Files with unsaved changes in an editor | Not applicable | Text comparisons include the unsaved text. Folder comparisons read the saved files, and file operations leave the file alone until you save or revert it. |
| **Associated Application** (**Open With**) | Opens the file in its default application | The same in VS Code on your computer; elsewhere opens the file in VS Code |
| **View in Browser** in the report dialog | Opens your browser | Opens your browser in VS Code on your computer; elsewhere opens a VS Code tab |
| Folder comparison progress | Shows scanning and file counts | Shows a progress indicator |
| A folder you haven't trusted (Restricted Mode) | Not applicable | Comparisons are read-only until you trust the folder |
| Drag and drop | From your file manager | Hold `Shift` and drag from the VS Code Explorer or an editor tab |

## Install and remove them separately

Neither one needs the other. The desktop app's installers are on the
[CompareCraft releases page](https://github.com/Antebios/comparecraft/releases) (see
[Install CompareCraft](getting-started.md#install-comparecraft)). Install the extension from
VS Code's **Extensions** view, which picks the package for your system, or from a VSIX file on the
same releases page (see [Install](vscode-extension.md#install)).

- Removing the extension leaves the desktop app, its settings and your files as they are. If you
  used **Configure as Git Merge/Diff Tool…**, run **Remove Git Tool Configuration…** first.
- Removing the desktop app leaves the extension working in VS Code tabs. Commands that open the
  desktop app then say that it isn't installed, and Git tools configured with the extension stop
  working: run **Remove Git Tool Configuration…**. If the extension used the desktop app's helper,
  it compares with its WebAssembly engine instead.
