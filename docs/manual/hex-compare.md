# Hex Compare

Hex Compare compares two files byte by byte. It is used for binary files, such as programs, archives and data files, where a text comparison makes no sense.

![Hex Compare showing two binary files with differing bytes highlighted](images/hex-compare.jpg)

## Start a hex comparison

- On the Home view, click the **Hex Compare** card or choose **Session > New Hex Compare**, then type a file path in each path bar and press `Enter` (or click **…** to browse).
- Files that contain binary data open in Hex Compare automatically, from Quick compare, a folder comparison or the command line. See [File Formats](options.md#file-formats).
- In a [Text Compare](text-compare.md), choose **Session > Compare Files Using Hex Compare**, or click **Open in Hex Compare** in the "One of the files looks binary." banner.
- In a [Folder Compare](folder-compare.md), right-click a file and choose **Open With > Hex Compare**.

## The window

- The **toolbar** with the filter, layout, navigation, copy, undo, save, swap and reload controls.
- The **path bars**, each with the size of the file. A path bar is marked when its file has unsaved changes.
- The **two hex panes**, side by side (or one above the other, see [Layout](#layout)). Each row shows the byte address, the bytes in hexadecimal, and the same bytes as characters. Bytes that are not printable characters are shown as `·`.
- The **status bar**, which shows either "Files are binary identical" or the number of different bytes, left orphan bytes and right orphan bytes, followed by the number of same bytes. On the right it shows the number of selected bytes, the kind and offsets of the byte at the cursor, and **INS** or **OVR** (insert or overwrite mode).

## Read the differences

- Bytes that differ are highlighted as differences.
- Bytes that exist in one file only (orphan bytes, for example because bytes were inserted) are highlighted in the orphan color, and the other side shows a gap.
- Click a byte to put the cursor on it and see its details in the status bar: whether it is **Same**, **Different**, **Left orphan** or **Right orphan**, and its offset and value in the left (L) and right (R) file.

## Show all, differences or same

| Button | View menu | Shows |
| --- | --- | --- |
| All | Show All | All bytes |
| ≠ Diffs | Show Differences | Only the differences |
| = Same | Show Same | Only the matching bytes |

## Layout

Choose **8**, **16** (default) or **32** in the **Bytes/row** box on the toolbar, or use **View > 8 Bytes per Line**, **16 Bytes per Line** or **32 Bytes per Line**.

**View > Layout…** sets more options. Changes apply at once and are kept with the session:

| Option | Effect |
| --- | --- |
| Bytes per line | Any number from 1 to 64. |
| Bytes per group | 1, 2, 4 or 8. A wider gap separates each group of bytes. |
| Show byte addresses | Shows the address column (also **View > Byte Addresses**). |
| Address format | **Hexadecimal** (8 digits) or **Decimal** (10 digits). |
| Panes | **Side-by-side** (left and right) or **Over-under** (the left row above the right row). Also **View > Side-by-Side Layout** and **View > Over-Under Layout**. |

## Alignment

The **Alignment** box on the toolbar (or **View > Alignment: None**, **Alignment: Fast**, **Alignment: Complete**) chooses how the bytes of the two files are matched:

- **None** compares byte N of the left file with byte N of the right file. Use it for files that have the same layout, where bytes were changed but not inserted or removed.
- **Fast** anchors the comparison on matching runs of 50 bytes.
- **Complete** (default) also aligns the bytes between those anchors, so inserted and removed bytes are shown as orphans.

Files larger than 256 MB are always compared by position. In that case a banner says "Files are too large to align in memory; showing a positional comparison."

## Move between differences

- **▼ Next Diff** (`Ctrl+N` or `Alt+Down`, **Search > Next Difference**) and **▲ Prev Diff** (`Ctrl+P` or `Alt+Up`, **Search > Previous Difference**) go to the next or previous difference.
- **Search > Go To Offset…** (`Ctrl+G`) jumps to an offset in the file the cursor is in (the left file when there is no cursor). Enter it as a decimal number, or as a hexadecimal number with the `0x` prefix (for example `0x1F00`).

## Move the cursor and select bytes

| Key | Moves the cursor |
| --- | --- |
| `Left` / `Right` | One byte |
| `Up` / `Down` | One row |
| `Page Up` / `Page Down` | One screen |
| `Home` / `End` | To the start or end of the row |
| `Ctrl+Home` / `Ctrl+End` | To the start or end of the file |
| `Tab` | Between the hex column and the character column |

Hold `Shift` with these keys, `Shift`-click, or drag to select bytes. **Edit > Select All** (`Ctrl+A`) selects the whole file on the side of the cursor. `Esc` clears the selection.

## Edit bytes

Click a byte and type. Changes stay in memory until you save; both files are then held in memory, so files up to 16 MB can be edited.

- In the **hex column**, type hex digits (`0`–`9`, `A`–`F`). The first digit sets the high half of the byte and the second the low half; then the cursor moves on.
- In the **character column**, type characters. Each character becomes one byte.
- `Insert` (**Edit > Insert Mode**) switches between overwriting bytes (**OVR**) and inserting new ones (**INS**). Typing in a gap (where the other file has bytes this file doesn't) always inserts.
- `Delete` deletes the byte at the cursor and `Backspace` the byte before it. With a selection, both delete the selection, and typing replaces it.
- **Edit > Cut**, **Copy** and **Paste** (`Ctrl+X`, `Ctrl+C`, `Ctrl+V`) use the clipboard. In the hex column bytes are copied as hex digits (`DE AD BE EF`) and pasted from hex digits; in the character column they are copied and pasted as text.
- **Copy to Right** (`Ctrl+R`) and **Copy to Left** (`Ctrl+L`) copy the selected bytes, or the whole difference at the cursor, over the matching bytes of the other file.
- **Undo** (`Ctrl+Z`) and **Redo** (`Ctrl+Y` or `Shift+Ctrl+Z`) step through the changes.

The comparison is updated as you type.

### Save

- **Save** (`Ctrl+S`, **File > Save**) saves both changed files; **File > Save Left** and **Save Right** save one.
- **File > Save As…** (`F12`) saves the file the cursor is in under another name.
- When **Before saving in file views** is on in the [Backups page of the Options](options.md#backups), the old file is kept as a backup first.

**Reload**, **Swap Sides** and opening another file ask before discarding unsaved changes. Read-only files can't be edited, and in the VS Code extension Hex Compare is view-only.

## Find and replace

**Search > Find…** (`Ctrl+F`) opens the find bar; **Search > Replace…** (`Ctrl+H`) opens it with a **Replace with** box.

- Choose **Hex** to search for bytes, typed as hex digits (`DE AD BE EF`, `deadbeef` or `0xDE,0xAD`), or **Text** to search for text (as UTF-8). **Match case** applies to text.
- `Enter` or **Find Next** (`F3`) finds the next match in the file the cursor is in; `Shift+Enter` or **Find Previous** (`Shift+F3`) the previous one. The search wraps around the end of the file. The match is selected.
- **Replace** replaces the selected match and finds the next one. **Replace All** replaces every match in the file. Leave **Replace with** empty to delete the matches.

## Little and big endian values

**View > Little Endian Values** or **View > Big Endian Values** shows a panel below the panes with the numbers that start at the cursor, in both files: signed and unsigned 8-, 16-, 32- and 64-bit integers, and 32- and 64-bit floating-point numbers. A value that runs past the end of the file is shown as `—`. Choose the same command again, or click **✕**, to close the panel.

## Other commands

- **⇄ Swap** (**Session > Swap Sides**) exchanges the two files.
- **⟳ Reload** (`F5`, **Session > Reload**) reads the files again.
- **File > Open with Default Application** and **File > Show in File Manager** (on macOS: **Reveal in Finder**) act on a file.

Right-click a pane for a context menu with the editing, copy, navigation, find, filter, values, layout and alignment commands, **Reload**, **Swap Sides**, **Open with Default Application** and **Show in File Manager**. The file commands act on the side you right-clicked.
