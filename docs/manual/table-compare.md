# Table Compare

Table Compare compares two files of delimited data, such as CSV and TSV files, cell by cell. Rows are matched by key columns (column 1 by default) or by content, and differing cells are highlighted.

![Table Compare of two CSV files with differing cells highlighted](images/table-compare.jpg)

## Start a table comparison

- On the Home view, click the **Table Compare** card or choose **Session > New Table Compare**, then type a file path in each path bar and press `Enter` (or click **…** to browse).
- Files with the extensions `.csv`, `.tsv` and `.tab` open in Table Compare automatically, from Quick compare, a folder comparison or the command line. The list is shown in [File Formats](options.md#file-formats).
- In a [Folder Compare](folder-compare.md), right-click a file and choose **Open With > Table Compare**.

## The window

- The **toolbar** with filter, rules, format, copy, navigation, swap and reload buttons.
- The **path bars** for the two files.
- The **two tables**, side by side. Each side scrolls left and right on its own, and both sides scroll up and down together. Drag the bar between them to resize the sides. The columns are numbered "Col 1", "Col 2" and so on, or take their names from the first line of the file when **First Line Contains Column Names** is on.
- The **details pane**, which shows every cell of the selected row on the side you clicked.
- The **status bar**, with the number of rows, how many are same, changed, unimportant, left-only and right-only, and the delimiter in use.

Use **View > Row Numbers** and **View > Details** to show or hide the row numbers and the details pane.

## Read the differences

- Rows are colored like lines in [Text Compare](text-compare.md): red for important differences, blue for unimportant differences, and purple for rows that exist in one file only.
- In changed rows, the cells that differ are highlighted.
- Numbers are compared by value, so `0.10` and `0.1` are the same.

## Show all, differences or same

| Button | View menu | Shows |
| --- | --- | --- |
| All | Show All | All rows |
| ≠ Diffs | Show Differences | Only rows that differ |
| = Same | Show Same | Only matching rows |

**≈ Minor** (**View > Ignore Unimportant Differences**) treats unimportant differences as same.

## Move between differences

- **▼ Next Diff** (`Ctrl+N` or `Alt+Down`) and **▲ Prev Diff** (`Ctrl+P` or `Alt+Up`) go to the next or previous difference.
- `Up` and `Down` move between rows. `Shift+Up`, `Shift+Down` or `Shift`+click extends the selection.

## Spreadsheets, HTML tables and sheets

Besides delimited text (CSV, TSV and similar), Table Compare reads Excel workbooks (`.xlsx`, `.xlsm`, `.xls`, `.xlsb`), OpenDocument spreadsheets (`.ods`) and the tables of HTML files (`.html`, `.htm`; each `<table>` is a sheet). Dates in workbooks are shown as `yyyy-mm-dd`. Workbooks and HTML tables are read-only.

When either side has more than one sheet, the sheets appear as tabs above the table. Each tab has a dot: green when the sheets are the same, red when they differ, purple when the sheet exists on one side only. Click a tab to compare that pair. **Search > Next Difference Sheet** (`Ctrl+PgDn`) and **Previous Difference Sheet** (`Ctrl+PgUp`) go to the next sheet that differs.

## Choose the format

Click **▦ Format ▾** to set how the files are read:

- The delimiter: **Auto-detect** (default), **Comma**, **Tab**, **Semicolon**, **Pipe** or **Space**.
- **First Line Contains Column Names** (off by default): use the first line as the column headers instead of comparing it as data.
- **Type…** opens **Format › Type**: **Fixed widths** (column widths in characters, for fixed-width files; this replaces the delimiter), the **Text qualifier** (double quote, single quote or none), **Treat consecutive delimiters as one** and **Remove surrounding whitespace**.
- **Regional…** opens **Format › Regional**: the **Decimal separator** and **Thousands separator** used to read numbers (so `1.234,50` can equal `1234.5`), and the **Date order** (year-month-day, month-day-year or day-month-year). With a date order, cells that both read as dates compare by date (`03/04/2024` equals `2024-04-03` for day-month-year); ISO dates always read as year-month-day.

## Key columns

By default, column 1 is the key column: rows with the same value in column 1 are compared with each other, wherever they are in the file, and rows are listed in key order. Rows whose key exists in one file only are shown as left-only or right-only.

- Click a column header to make it a key column (it shows 🔑). Click it again to remove the key.
- Or right-click a column header and choose **Key Column**.
- Or enter the column numbers in **Key columns:** in the rules panel.
- Remove every key to align rows by their content instead.

## Session settings

Click **⚖ Rules** (or **Session > Session Settings…**) to open the settings. Changes take effect immediately.

**Columns**

- **Align columns:** **By position** (default), **By column name** (matches columns with the same header text, so reordered columns line up; needs **First Line Contains Column Names**) or **Custom**, where you pick the left and right column of each displayed column. **Add Column** adds a row, **Tidy** removes empty ones and **Reset** goes back to automatic alignment.
- For each column: **Key**, **Unimportant** (differences in it are unimportant; key columns are always important) and **Compare as**: **Default** (numbers by value, dates by date when a date order is set, otherwise text), **Text**, **Number** or **Date**. Right-click a column header for the same choices.
- **Default handling:** **Case differences are unimportant** (off by default), **Whitespace differences are unimportant** (on by default) and the **Numeric tolerance**: numbers that differ by no more than this are unimportant differences (0 means exact), **absolute** or **relative (%)**.

**Rows**

- **Key columns:** the columns used to match rows, as a comma-separated list of column numbers starting at 1 (default `1`). With keys, rows are listed in key order.
- **Row alignment** (without key columns): **Patience Diff** (default), **Standard**, **Myers O(ND)** or **Unaligned** (row by row).
- **Sort rows before alignment:** sorts both sides (by content) before aligning them, so the order of rows doesn't matter.

**Sheets**

- **Align sheets:** **By name** (default; case-insensitive), **By order** or **Custom**, where you pair the sheets yourself and reorder the pairs.

## Edit the tables

Delimited text tables (not fixed-width ones, workbooks or HTML) can be edited; the changes are compared right away and saved with **File > Save** (`Ctrl+S`), **Save Left**, **Save Right** or **Save As…** (`F12`). Saving keeps the file's encoding and line endings and quotes cells that need it. A side with unsaved edits is marked in its path bar, and closing or reloading asks first.

- **Edit > Modify Cell** (`F2`, or double-click a cell) edits the selected cell. `Enter` keeps the change, `Esc` cancels it.
- **Copy Cell to Other Side** (`Ctrl+R`) and **Copy Row to Other Side** (`Shift+Ctrl+R`).
- **Insert Row** (`Ctrl+Enter`, below), **Insert Row Above** (`Shift+Ctrl+Enter`) and **Delete Row** (`Del`).
- **Insert Column** (after the selected cell's column) and **Delete Column**.
- **Sort Ascending** and **Sort Descending** sort the rows of the selected side by the selected column (numbers by value); the header row stays first.
- **Undo** (`Ctrl+Z`) and **Redo** (`Ctrl+Y`).

## Find, go to and columns

- **Search > Find…** (`Ctrl+F`) and **Replace…** (`Ctrl+H`) search the cells of both sides, with **Match case** and **Regular expression**. **Replace All** works on the selected side.
- **Search > Go To…** (`Ctrl+G`) jumps to a row of the selected side, and optionally a column (`12, 3`).
- **Search > Next Difference Cell** (`Alt+Right`) and **Previous Difference Cell** (`Alt+Left`) select the next or previous differing cell. `Left` and `Right` move the cell selection.
- **View > Hide Same Columns** hides columns that have no differences (key columns stay).
- **View > Resize Columns to Fit** sizes each column to its longest value.

## Copy rows

**Edit > Select All** (`Ctrl+A`) selects every visible row. Select rows on one side, then click **⎘ Copy** (`Ctrl+C` or `Ctrl+Insert`, **Edit > Copy**). The selected rows from the focused table side are copied to the clipboard as delimited text. With a single cell selected, only that cell's text is copied.

## Other commands

- **⇄ Swap** (**Session > Swap Sides**) exchanges the two files.
- **⟳ Reload** (`F5`, **Session > Reload**) reads the files again.
- **File > Open with Default Application** and **File > Show in File Manager** (on macOS: **Reveal in Finder**) act on the file of the current side.
- **Session > Save Session** (`Shift+Ctrl+S`) saves the comparison with its rules and key columns. See [Sessions](sessions.md).

Right-click the table for a context menu with **Select All**, **Copy**, the navigation and filter commands, **Reload**, **Swap Sides**, **Open with Default Application** and **Show in File Manager**.
