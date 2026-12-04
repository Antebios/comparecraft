# CompareCraft User Manual

CompareCraft compares, merges and synchronizes files and folders. It shows exactly what changed between two versions of a document, a data file, a binary file, a picture or a whole folder tree, and it lets you copy changes from one side to the other, edit files in place and bring folders into sync.

CompareCraft runs on Linux, Windows and macOS as a desktop app, and in VS Code as an extension that also works in remote windows, virtual workspaces and VS Code for the Web. Both show the same comparison views and find the same differences; see [Desktop App and VS Code](desktop-and-vscode.md) for what each one offers and how they work together.

![A Text Compare session with highlighted changes and a difference map showing the current viewport](images/text-compare-current.png)

## Comparison types

| Type | What it does |
| --- | --- |
| [Folder Compare](folder-compare.md) | Compare two folder trees and copy, move, delete, rename or touch items. |
| [Folder Sync](folder-sync.md) | Update or mirror one folder into another, with a preview of every action. |
| [Folder Merge](folder-merge.md) | Combine the changes of two folder trees against a common base into an output folder. |
| [Text Compare](text-compare.md) | Line-by-line text comparison with intraline highlights and editing. |
| [Text Merge](text-merge.md) | Three-way merge of left and right changes against a common base. |
| [Table Compare](table-compare.md) | Cell-by-cell comparison of CSV and TSV data with key columns. |
| [Hex Compare](hex-compare.md) | Byte-level comparison of binary files. |
| [Picture Compare](picture-compare.md) | Pixel comparison of images with tolerance, range and blend modes. |

CompareCraft also includes a plain text editor and a patch viewer, described in [Editing Files and Viewing Patches](editing-and-patches.md).

## Where to go next

- New to CompareCraft? Start with [Getting Started](getting-started.md).
- Use CompareCraft from your editor with the [VS Code Extension](vscode-extension.md), with or without the desktop app ([Desktop App and VS Code](desktop-and-vscode.md)).
- Save and reopen your comparisons with [Sessions](sessions.md).
- Limit a folder comparison to the files you care about with [Filters](filters.md).
- Adjust colors, fonts, confirmations, backups and more in [Options](options.md).
- Find out where CompareCraft keeps its settings in [Settings and Data Locations](settings-and-data.md).
- Learn the keys in the [Keyboard Shortcuts](shortcuts.md) reference.
- Something not working as expected? See [Troubleshooting and FAQ](troubleshooting.md).

## Command line and automation

The desktop app can also be started from a terminal and driven by scripts:

- [Command Line](command-line.md): start comparisons and open sessions from a terminal.
- [Console Version](console.md): the console program for terminals and scripts.
- [Scripting](scripting.md): automate comparisons and file operations with scripts.
- [Script Reference](script-reference.md): every script command and its options.
- [Reports](reports.md): create comparison reports.

!!! tip "Help inside the app"
    Press `F1` in any view to open this manual at the page for that view. Press `Shift+F1` for a list of the keyboard shortcuts available in the current view.
