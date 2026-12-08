//! Table comparison: delimited and fixed-width text, spreadsheets (xlsx/xlsm/xls/xlsb/ods) and
//! HTML tables. Workbooks hold several sheets; the sheets of the two sides are paired and one pair
//! is compared at a time. Rows align by key columns or by content, columns by position or by name.

use crate::fileio::{decode, read_all};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::io;
use std::path::Path;

#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(default)]
pub struct SheetPair {
    pub left: Option<String>,
    pub right: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TableOptions {
    /// Delimiter; empty = auto-detect.
    pub delimiter: String,
    pub header: bool,
    /// Zero-based key columns (display columns); empty = align by row content.
    pub keys: Vec<usize>,
    /// Differences only in character case are unimportant.
    pub ignore_case: bool,
    /// Differences only in whitespace are unimportant.
    pub trim: bool,
    /// Zero-based columns whose differences are unimportant (keys excepted).
    pub unimportant: Vec<usize>,
    /// Numbers differing by at most this much are unimportant; 0 disables.
    pub num_tolerance: f64,
    /// `num_tolerance` is a percentage of the larger magnitude.
    pub num_relative: bool,
    // Format › Type
    /// Column widths of fixed-width data; non-empty replaces the delimiter.
    pub fixed_widths: Vec<usize>,
    /// Text qualifier (quote character); empty = none.
    pub quote: String,
    /// Consecutive delimiters count as one.
    pub merge_delimiters: bool,
    /// Whitespace around each field is removed when the file is read.
    pub trim_fields: bool,
    // Format › Regional
    pub decimal_sep: String,
    pub thousands_sep: String,
    /// Date order for date comparison: "" (no date comparison), "ymd", "mdy" or "dmy".
    pub date_order: String,
    // Session › Sheets
    /// Index of the compared sheet pair.
    pub sheet: usize,
    /// "name" (default) or "order".
    pub sheet_align: String,
    /// Custom sheet pairs; non-empty replaces `sheet_align`.
    pub sheet_pairs: Vec<SheetPair>,
    // Session › Columns
    /// "position" (default) or "name" (needs a header row).
    pub column_align: String,
    /// Custom column pairs `[left, right]` (original column indices); non-empty replaces `column_align`.
    pub column_pairs: Vec<[Option<usize>; 2]>,
    /// Per display column handling: "" / "auto", "text", "number" or "date".
    pub column_kinds: Vec<String>,
    // Session › Rows
    /// Row alignment without key columns: "patience" (default), "standard", "myers" or "none".
    pub row_align: String,
    /// Sort rows (by key columns, else by content) before aligning them.
    pub sort_rows: bool,
}

impl Default for TableOptions {
    fn default() -> Self {
        TableOptions {
            delimiter: String::new(),
            header: false,
            keys: vec![0],
            ignore_case: false,
            trim: true,
            unimportant: vec![],
            num_tolerance: 0.0,
            num_relative: false,
            fixed_widths: vec![],
            quote: "\"".into(),
            merge_delimiters: false,
            trim_fields: false,
            decimal_sep: ".".into(),
            thousands_sep: ",".into(),
            date_order: String::new(),
            sheet: 0,
            sheet_align: String::new(),
            sheet_pairs: vec![],
            column_align: String::new(),
            column_pairs: vec![],
            column_kinds: vec![],
            row_align: String::new(),
            sort_rows: false,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableRow {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub l: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub r: Option<u32>,
    /// "same" | "changed" | "unimportant" (only unimportant cells differ) | "left" | "right"
    pub k: String,
    /// Column indices whose values differ.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub cells: Vec<u32>,
    /// Subset of `cells` whose differences are unimportant.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub minor: Vec<u32>,
}

/// A sheet pair as listed in the sheet tabs.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SheetStatus {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub left: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub right: Option<String>,
    /// "same", "diff", "left", "right" or "" when not compared.
    pub status: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableResult {
    pub header: Vec<String>,
    /// Rows in display column order (see `left_cols` / `right_cols`).
    pub left: Vec<Vec<String>>,
    pub right: Vec<Vec<String>>,
    pub rows: Vec<TableRow>,
    pub delimiter: String,
    pub columns: usize,
    /// Original column of each display column, per side (None: the side has no such column).
    pub left_cols: Vec<Option<u32>>,
    pub right_cols: Vec<Option<u32>>,
    pub left_header: Vec<String>,
    pub right_header: Vec<String>,
    pub sheets: Vec<SheetStatus>,
    pub sheet: usize,
    /// Each side's rows as read (header row included), for editing.
    pub left_raw: Vec<Vec<String>>,
    pub right_raw: Vec<Vec<String>>,
    /// Whether each side can be saved (delimited or fixed-width text files).
    pub editable: [bool; 2],
}

/// One side as read: its sheets and whether it is a text table.
pub struct Book {
    pub sheets: Vec<(String, Vec<Vec<String>>)>,
    pub delimiter: char,
    pub text: bool,
}

pub fn detect_delimiter(path: &str, sample: &str) -> char {
    let ext = ext_of(path);
    if ext == "tsv" || ext == "tab" {
        return '\t';
    }
    let first: String = sample.lines().take(5).collect::<Vec<_>>().join("\n");
    let mut best = (',', 0usize);
    for c in [',', '\t', ';', '|'] {
        let n = first.matches(c).count();
        if n > best.1 {
            best = (c, n);
        }
    }
    best.0
}

fn ext_of(path: &str) -> String {
    Path::new(path).extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default()
}

/// RFC 4180-style parsing (quotes, doubled quotes, embedded newlines).
pub fn parse_csv(text: &str, delim: char) -> Vec<Vec<String>> {
    parse_delimited(text, delim, Some('"'), false)
}

/// Delimited parsing with an optional text qualifier; `merge` treats runs of delimiters as one.
pub fn parse_delimited(text: &str, delim: char, quote: Option<char>, merge: bool) -> Vec<Vec<String>> {
    let mut rows = Vec::new();
    let mut row = Vec::new();
    let mut field = String::new();
    let mut in_q = false;
    let mut chars = text.chars().peekable();
    let mut any = false;
    let mut after_delim = false;
    while let Some(c) = chars.next() {
        any = true;
        if in_q {
            if Some(c) == quote {
                if chars.peek() == quote.as_ref() {
                    field.push(c);
                    chars.next();
                } else {
                    in_q = false;
                }
            } else {
                field.push(c);
            }
            continue;
        }
        if Some(c) == quote && field.is_empty() {
            in_q = true;
            after_delim = false;
        } else if c == delim {
            if merge && after_delim {
                continue;
            }
            row.push(std::mem::take(&mut field));
            after_delim = true;
        } else if c == '\r' || c == '\n' {
            if c == '\r' && chars.peek() == Some(&'\n') {
                chars.next();
            }
            row.push(std::mem::take(&mut field));
            rows.push(std::mem::take(&mut row));
            any = false;
            after_delim = false;
        } else {
            field.push(c);
            after_delim = false;
        }
    }
    if any {
        row.push(field);
        rows.push(row);
    }
    rows
}

/// Splits each line at the given column widths; the last column takes the rest of the line.
pub fn parse_fixed(text: &str, widths: &[usize]) -> Vec<Vec<String>> {
    let (lines, _, _) = crate::fileio::split_lines(text);
    lines
        .iter()
        .map(|l| {
            let chars: Vec<char> = l.chars().collect();
            let mut out = Vec::new();
            let mut at = 0;
            for (i, w) in widths.iter().enumerate() {
                let end = if i + 1 == widths.len() { chars.len() } else { (at + w).min(chars.len()) };
                out.push(chars[at.min(chars.len())..end.max(at.min(chars.len()))].iter().collect::<String>().trim_end().to_string());
                at = end;
            }
            out
        })
        .collect()
}

/// Tables of an HTML document, one per `<table>` (nested tables are flattened into their cell).
pub fn parse_html_tables(html: &str) -> Vec<(String, Vec<Vec<String>>)> {
    let lower = html.to_ascii_lowercase();
    let mut out = Vec::new();
    let mut pos = 0;
    while let Some(t) = lower[pos..].find("<table").map(|i| i + pos) {
        let end = lower[t..].find("</table").map(|i| i + t).unwrap_or(lower.len());
        let body = &html[t..end];
        let lbody = &lower[t..end];
        let mut rows: Vec<Vec<String>> = Vec::new();
        let mut rp = 0;
        while let Some(r) = lbody[rp..].find("<tr").map(|i| i + rp) {
            let rend = lbody[r + 3..].find("<tr").map(|i| i + r + 3).unwrap_or(lbody.len());
            let rend = lbody[r..rend].find("</tr").map(|i| i + r).unwrap_or(rend);
            let mut cells = Vec::new();
            let mut cp = r;
            loop {
                let td = lbody[cp..rend].find("<td").map(|i| i + cp);
                let th = lbody[cp..rend].find("<th").map(|i| i + cp);
                let Some(c) = [td, th].into_iter().flatten().min() else { break };
                let Some(open_end) = lbody[c..rend].find('>').map(|i| i + c + 1) else { break };
                let next = [lbody[open_end..rend].find("<td"), lbody[open_end..rend].find("<th")].into_iter().flatten().min().map(|i| i + open_end).unwrap_or(rend);
                let close = [lbody[open_end..next].find("</td"), lbody[open_end..next].find("</th")].into_iter().flatten().min().map(|i| i + open_end).unwrap_or(next);
                cells.push(html_text(&body[open_end..close]));
                cp = next;
            }
            rows.push(cells);
            rp = rend.max(r + 3);
        }
        out.push((format!("Table {}", out.len() + 1), rows));
        pos = end.max(t + 6);
    }
    out
}

fn html_text(s: &str) -> String {
    let mut text = String::new();
    let mut in_tag = false;
    for c in s.chars() {
        match c {
            '<' => in_tag = true,
            '>' if in_tag => {
                in_tag = false;
                text.push(' ');
            }
            _ if !in_tag => text.push(c),
            _ => {}
        }
    }
    let text = text.replace("&nbsp;", " ").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'").replace("&amp;", "&");
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn cell_text(d: &calamine::Data) -> String {
    use calamine::Data;
    match d {
        Data::Float(f) if f.fract() == 0.0 && f.abs() < 1e15 => format!("{}", *f as i64),
        Data::DateTime(dt) => match dt.as_datetime() {
            Some(v) if v.time() == chrono::NaiveTime::MIN => v.date().format("%Y-%m-%d").to_string(),
            Some(v) => v.format("%Y-%m-%d %H:%M:%S").to_string(),
            None => d.to_string(),
        },
        Data::Bool(b) => if *b { "TRUE" } else { "FALSE" }.to_string(),
        Data::Error(e) => format!("#{e:?}"),
        _ => d.to_string(),
    }
}

const WORKBOOK_EXTS: [&str; 5] = ["xlsx", "xlsm", "xls", "xlsb", "ods"];

/// Reads every sheet of a table file.
pub fn load_book(path: &str, o: &TableOptions) -> io::Result<Book> {
    let real = std::path::PathBuf::from(path);
    let ext = ext_of(path);
    if WORKBOOK_EXTS.contains(&ext.as_str()) {
        use calamine::Reader;
        let mut wb = calamine::open_workbook_auto(&real).map_err(|e| io::Error::other(format!("{path}: {e}")))?;
        let mut sheets = Vec::new();
        for name in wb.sheet_names() {
            let range = wb.worksheet_range(&name).map_err(|e| io::Error::other(format!("{path}: {e}")))?;
            let (r0, c0) = range.start().map(|(r, c)| (r as usize, c as usize)).unwrap_or((0, 0));
            let mut rows: Vec<Vec<String>> = vec![vec![]; r0];
            for row in range.rows() {
                let mut cells = vec![String::new(); c0];
                cells.extend(row.iter().map(cell_text));
                while cells.last().is_some_and(|c| c.is_empty()) {
                    cells.pop();
                }
                rows.push(cells);
            }
            if o.trim_fields {
                trim_all(&mut rows);
            }
            sheets.push((name, rows));
        }
        return Ok(Book { sheets, delimiter: ',', text: false });
    }
    let (text, _, _) = decode(&read_all(&real)?);
    if ext == "html" || ext == "htm" || ext == "xhtml" {
        let mut sheets = parse_html_tables(&text);
        if o.trim_fields {
            sheets.iter_mut().for_each(|(_, r)| trim_all(r));
        }
        return Ok(Book { sheets, delimiter: ',', text: false });
    }
    let name = Path::new(path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    if !o.fixed_widths.is_empty() {
        let mut rows = parse_fixed(&text, &o.fixed_widths);
        if o.trim_fields {
            trim_all(&mut rows);
        }
        return Ok(Book { sheets: vec![(name, rows)], delimiter: ' ', text: true });
    }
    let d = o.delimiter.chars().next().unwrap_or_else(|| detect_delimiter(path, &text));
    let mut rows = parse_delimited(&text, d, o.quote.chars().next(), o.merge_delimiters);
    if o.trim_fields {
        trim_all(&mut rows);
    }
    Ok(Book { sheets: vec![(name, rows)], delimiter: d, text: true })
}

fn trim_all(rows: &mut [Vec<String>]) {
    for r in rows {
        for c in r.iter_mut() {
            let t = c.trim();
            if t.len() != c.len() {
                *c = t.to_string();
            }
        }
    }
}

/// Pairs the sheets of two books.
pub fn pair_sheets(l: &[String], r: &[String], o: &TableOptions) -> Vec<SheetPair> {
    if !o.sheet_pairs.is_empty() {
        return o.sheet_pairs.clone();
    }
    if l.len() == 1 && r.len() == 1 || o.sheet_align == "order" {
        return (0..l.len().max(r.len())).map(|i| SheetPair { left: l.get(i).cloned(), right: r.get(i).cloned() }).collect();
    }
    let mut out: Vec<SheetPair> = Vec::new();
    let mut used = vec![false; r.len()];
    for name in l {
        let m = r.iter().enumerate().position(|(i, x)| !used[i] && x.eq_ignore_ascii_case(name));
        if let Some(i) = m {
            used[i] = true;
        }
        out.push(SheetPair { left: Some(name.clone()), right: m.map(|i| r[i].clone()) });
    }
    for (i, name) in r.iter().enumerate() {
        if !used[i] {
            out.push(SheetPair { left: None, right: Some(name.clone()) });
        }
    }
    out
}

fn norm(s: &str, o: &TableOptions) -> String {
    let t = if o.trim { s.trim() } else { s };
    if o.ignore_case { t.to_lowercase() } else { t.to_string() }
}

/// Parses a plain decimal number ("-1,234.50", "+3", "1e3") with the given separators.
fn number_with(s: &str, dec: char, thou: Option<char>) -> Option<f64> {
    let t = s.trim();
    let ok = |b: char| b.is_ascii_digit() || b == '+' || b == '-' || b == 'e' || b == 'E' || b == dec || Some(b) == thou;
    if t.is_empty() || !t.chars().all(ok) || !t.chars().any(|b| b.is_ascii_digit()) {
        return None;
    }
    let t = match thou {
        Some(th) if t.contains(th) => {
            // Only thousands separators are accepted: groups of three digits before the decimal mark.
            let int = t.split([dec, 'e', 'E']).next().unwrap_or("").trim_start_matches(['+', '-']);
            let mut groups = int.split(th);
            let first = groups.next().unwrap_or("");
            if first.is_empty() || first.len() > 3 || !groups.all(|g| g.len() == 3) {
                return None;
            }
            t.replace(th, "")
        }
        _ => t.to_string(),
    };
    let t = if dec != '.' { t.replace(dec, ".") } else { t };
    t.parse::<f64>().ok().filter(|v| v.is_finite())
}

#[cfg(test)]
fn number(s: &str) -> Option<f64> {
    number_with(s, '.', Some(','))
}

impl TableOptions {
    fn num(&self, s: &str) -> Option<f64> {
        let dec = self.decimal_sep.chars().next().unwrap_or('.');
        let thou = self.thousands_sep.chars().next().filter(|c| *c != dec);
        number_with(s, dec, thou)
    }

    /// A date as (year, month, day, rest-of-value) under `date_order`.
    fn date(&self, s: &str) -> Option<(i32, u32, u32, String)> {
        if self.date_order.is_empty() {
            return None;
        }
        let t = s.trim();
        let (d, rest) = t.split_once([' ', 'T']).map(|(a, b)| (a, b.trim().to_string())).unwrap_or((t, String::new()));
        let parts: Vec<&str> = d.split(['-', '/', '.']).collect();
        if parts.len() != 3 || parts.iter().any(|p| p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit())) {
            return None;
        }
        let n: Vec<i64> = parts.iter().map(|p| p.parse().unwrap_or(0)).collect();
        // ISO dates (four-digit year first) read as year-month-day whatever the order.
        let (y, m, dd) = if parts[0].len() == 4 {
            (n[0], n[1], n[2])
        } else {
            match self.date_order.as_str() {
                "mdy" => (n[2], n[0], n[1]),
                "dmy" => (n[2], n[1], n[0]),
                _ => (n[0], n[1], n[2]),
            }
        };
        let y = if y < 100 { if y < 50 { 2000 + y } else { 1900 + y } } else { y };
        chrono::NaiveDate::from_ymd_opt(y as i32, m as u32, dd as u32).map(|_| (y as i32, m as u32, dd as u32, rest))
    }

    fn kind_of(&self, col: usize) -> &str {
        self.column_kinds.get(col).map(|s| s.as_str()).unwrap_or("")
    }
}

/// Classifies one cell pair: 0 = same, 1 = unimportant difference, 2 = important difference.
/// Values that both read as numbers (or dates) compare by value; otherwise text differences become
/// unimportant when they vanish after case folding / whitespace removal (if those are
/// unimportant), and any difference in an unimportant non-key column is unimportant.
fn cell_kind(a: &str, b: &str, col: usize, o: &TableOptions) -> u8 {
    if a == b {
        return 0;
    }
    let key = o.keys.contains(&col);
    let important = key || !o.unimportant.contains(&col);
    let base = if important { 2 } else { 1 };
    let kind = o.kind_of(col);
    if kind != "text" && kind != "number" {
        if let (Some(x), Some(y)) = (o.date(a), o.date(b)) {
            return if x == y { 0 } else { base };
        }
    }
    if kind != "text" && kind != "date" {
        if let (Some(x), Some(y)) = (o.num(a), o.num(b)) {
            if x == y {
                return 0;
            }
            if important && !key && o.num_tolerance > 0.0 {
                let tol = if o.num_relative { o.num_tolerance / 100.0 * x.abs().max(y.abs()) } else { o.num_tolerance };
                if (x - y).abs() <= tol {
                    return 1;
                }
            }
            return base;
        }
    }
    if important && (o.ignore_case || o.trim) {
        let f = |s: &str| {
            let s: String = if o.trim { s.chars().filter(|c| !c.is_whitespace()).collect() } else { s.to_string() };
            if o.ignore_case { s.to_lowercase() } else { s }
        };
        if f(a) == f(b) {
            return 1;
        }
    }
    base
}

fn mk(l: Option<usize>, r: Option<usize>, left: &[Vec<String>], right: &[Vec<String>], o: &TableOptions) -> TableRow {
    match (l, r) {
        (Some(a), Some(b)) => {
            let (ra, rb) = (&left[a], &right[b]);
            let (mut cells, mut minor) = (vec![], vec![]);
            for i in 0..ra.len().max(rb.len()) {
                let k = cell_kind(ra.get(i).map(|s| s.as_str()).unwrap_or(""), rb.get(i).map(|s| s.as_str()).unwrap_or(""), i, o);
                if k > 0 {
                    cells.push(i as u32);
                }
                if k == 1 {
                    minor.push(i as u32);
                }
            }
            let k = if cells.is_empty() {
                "same"
            } else if cells.len() == minor.len() {
                "unimportant"
            } else {
                "changed"
            };
            TableRow { l: Some(a as u32), r: Some(b as u32), k: k.into(), cells, minor }
        }
        (Some(a), None) => TableRow { l: Some(a as u32), r: None, k: "left".into(), cells: vec![], minor: vec![] },
        (None, Some(b)) => TableRow { l: None, r: Some(b as u32), k: "right".into(), cells: vec![], minor: vec![] },
        _ => unreachable!(),
    }
}

/// Display columns: pairs of original column indices.
fn column_pairs(lh: &[String], rh: &[String], ln: usize, rn: usize, o: &TableOptions) -> Vec<[Option<usize>; 2]> {
    if !o.column_pairs.is_empty() {
        return o.column_pairs.iter().map(|p| [p[0].filter(|c| *c < ln.max(lh.len())), p[1].filter(|c| *c < rn.max(rh.len()))]).collect();
    }
    if o.column_align == "name" && o.header && !lh.is_empty() && !rh.is_empty() {
        let key = |s: &str| s.trim().to_lowercase();
        let mut used = vec![false; rn.max(rh.len())];
        let mut out = Vec::new();
        for (i, h) in lh.iter().enumerate() {
            let m = rh.iter().enumerate().position(|(j, x)| !used[j] && key(x) == key(h) && !key(h).is_empty());
            if let Some(j) = m {
                used[j] = true;
            }
            out.push([Some(i), m]);
        }
        for i in lh.len()..ln {
            out.push([Some(i), None]);
        }
        for (j, u) in used.iter().enumerate() {
            if !*u {
                out.push([None, Some(j)]);
            }
        }
        return out;
    }
    (0..ln.max(rn)).map(|i| [Some(i), Some(i)]).collect()
}

fn remap(rows: &[Vec<String>], cols: &[[Option<usize>; 2]], side: usize) -> Vec<Vec<String>> {
    rows.iter()
        .map(|r| cols.iter().map(|p| p[side].and_then(|c| r.get(c).cloned()).unwrap_or_default()).collect::<Vec<_>>())
        .map(|mut r| {
            while r.last().is_some_and(|c: &String| c.is_empty()) {
                r.pop();
            }
            r
        })
        .collect()
}

/// Aligns rows without key columns.
fn align_rows(lk: &[String], rk: &[String], algo: &str) -> Vec<(Option<usize>, Option<usize>)> {
    use similar::{capture_diff_slices, Algorithm, DiffTag};
    let mut out = Vec::new();
    match algo {
        "none" => {
            for i in 0..lk.len().max(rk.len()) {
                out.push(((i < lk.len()).then_some(i), (i < rk.len()).then_some(i)));
            }
        }
        "standard" => {
            let mut ids: HashMap<String, u32> = HashMap::new();
            let mut hash = |v: &[String]| -> Vec<u32> {
                v.iter()
                    .map(|s| {
                        let n = ids.len() as u32;
                        *ids.entry(s.clone()).or_insert(n)
                    })
                    .collect()
            };
            let (ha, hb) = (hash(lk), hash(rk));
            let (sa, sb) = (vec![true; lk.len()], vec![true; rk.len()]);
            let (wa, wb) = (vec![70; lk.len()], vec![70; rk.len()]);
            let ca: Vec<&[u8]> = lk.iter().map(|s| s.as_bytes()).collect();
            let cb: Vec<&[u8]> = rk.iter().map(|s| s.as_bytes()).collect();
            let fa: Vec<usize> = lk.iter().map(|s| s.len()).collect();
            let fb: Vec<usize> = rk.iter().map(|s| s.len()).collect();
            let a = crate::align::Side { hash: &ha, sig: &sa, weight: &wa, close: &ca, full_len: &fa };
            let b = crate::align::Side { hash: &hb, sig: &sb, weight: &wb, close: &cb, full_len: &fb };
            return crate::align::align(&a, &b, &crate::align::Options::default());
        }
        _ => {
            let alg = if algo == "myers" { Algorithm::Myers } else { Algorithm::Patience };
            for op in capture_diff_slices(alg, lk, rk) {
                let (tag, a, b) = op.as_tag_tuple();
                if tag == DiffTag::Equal {
                    out.extend(a.zip(b).map(|(x, y)| (Some(x), Some(y))));
                } else {
                    let (al, bl) = (a.len(), b.len());
                    for k in 0..al.max(bl) {
                        out.push(((k < al).then(|| a.start + k), (k < bl).then(|| b.start + k)));
                    }
                }
            }
        }
    }
    out
}

/// Compares two sides' rows (as read, header row included).
pub fn compare_rows(left_raw: Vec<Vec<String>>, right_raw: Vec<Vec<String>>, o: &TableOptions) -> TableResult {
    let (mut left, mut right) = (left_raw.clone(), right_raw.clone());
    let (mut lh, mut rh) = (Vec::new(), Vec::new());
    if o.header {
        if !left.is_empty() {
            lh = left.remove(0);
        }
        if !right.is_empty() {
            rh = right.remove(0);
        }
    }
    let ln = left.iter().map(|r| r.len()).max().unwrap_or(0).max(lh.len());
    let rn = right.iter().map(|r| r.len()).max().unwrap_or(0).max(rh.len());
    let cols = column_pairs(&lh, &rh, ln, rn, o);
    let identity = cols.iter().enumerate().all(|(i, p)| p[0] == Some(i) && p[1] == Some(i));
    if !identity {
        left = remap(&left, &cols, 0);
        right = remap(&right, &cols, 1);
    }
    let header: Vec<String> = cols
        .iter()
        .map(|p| p[0].and_then(|c| lh.get(c).cloned()).filter(|s| !s.is_empty()).or_else(|| p[1].and_then(|c| rh.get(c).cloned())).unwrap_or_default())
        .collect();
    let header = if header.iter().all(|h| h.is_empty()) { Vec::new() } else { header };
    let columns = if identity { ln.max(rn).max(header.len()) } else { cols.len() };

    let row_key = |r: &Vec<String>| -> String {
        if o.keys.is_empty() {
            r.iter().map(|c| norm(c, o)).collect::<Vec<_>>().join("\u{1}")
        } else {
            o.keys.iter().map(|&k| norm(r.get(k).map(|s| s.as_str()).unwrap_or(""), o)).collect::<Vec<_>>().join("\u{1}")
        }
    };
    let mut rows = Vec::new();
    if o.keys.is_empty() {
        let mut li: Vec<usize> = (0..left.len()).collect();
        let mut ri: Vec<usize> = (0..right.len()).collect();
        if o.sort_rows {
            li.sort_by_key(|&i| row_key(&left[i]));
            ri.sort_by_key(|&i| row_key(&right[i]));
        }
        let lk: Vec<String> = li.iter().map(|&i| row_key(&left[i])).collect();
        let rk: Vec<String> = ri.iter().map(|&i| row_key(&right[i])).collect();
        for (x, y) in align_rows(&lk, &rk, &o.row_align) {
            rows.push(mk(x.map(|x| li[x]), y.map(|y| ri[y]), &left, &right, o));
        }
    } else {
        let mut map: BTreeMap<String, (Vec<usize>, Vec<usize>)> = BTreeMap::new();
        for (i, r) in left.iter().enumerate() {
            map.entry(row_key(r)).or_default().0.push(i);
        }
        for (i, r) in right.iter().enumerate() {
            map.entry(row_key(r)).or_default().1.push(i);
        }
        // Key alignment lists rows in key order.
        for (_, (ls, rs)) in map {
            for k in 0..ls.len().max(rs.len()) {
                rows.push(mk(ls.get(k).copied(), rs.get(k).copied(), &left, &right, o));
            }
        }
    }
    let side_cols = |s: usize| cols.iter().map(|p| p[s].map(|c| c as u32)).collect::<Vec<_>>();
    TableResult {
        header,
        left,
        right,
        rows,
        delimiter: ",".into(),
        columns,
        left_cols: if identity { (0..columns as u32).map(Some).collect() } else { side_cols(0) },
        right_cols: if identity { (0..columns as u32).map(Some).collect() } else { side_cols(1) },
        left_header: lh,
        right_header: rh,
        sheets: vec![],
        sheet: 0,
        left_raw,
        right_raw,
        editable: [false, false],
    }
}

fn sheet_status(r: &TableResult) -> &'static str {
    if r.rows.iter().all(|x| x.k == "same" || x.k == "unimportant") {
        "same"
    } else {
        "diff"
    }
}

pub fn compare_tables(left_path: &str, right_path: &str, o: &TableOptions) -> io::Result<TableResult> {
    let lb = load_book(left_path, o)?;
    let rb = load_book(right_path, o)?;
    let ln: Vec<String> = lb.sheets.iter().map(|s| s.0.clone()).collect();
    let rn: Vec<String> = rb.sheets.iter().map(|s| s.0.clone()).collect();
    let pairs = pair_sheets(&ln, &rn, o);
    let rows_of = |b: &Book, name: &Option<String>| -> Vec<Vec<String>> {
        name.as_ref().and_then(|n| b.sheets.iter().find(|s| &s.0 == n)).map(|s| s.1.clone()).unwrap_or_default()
    };
    let sel = o.sheet.min(pairs.len().saturating_sub(1));
    let mut sheets = Vec::new();
    let mut chosen = None;
    for (i, p) in pairs.iter().enumerate() {
        let status = match (&p.left, &p.right) {
            (Some(_), None) => "left".to_string(),
            (None, Some(_)) => "right".to_string(),
            _ if i == sel => String::new(),
            _ if pairs.len() > 1 => sheet_status(&compare_rows(rows_of(&lb, &p.left), rows_of(&rb, &p.right), o)).to_string(),
            _ => String::new(),
        };
        if i == sel {
            chosen = Some(compare_rows(rows_of(&lb, &p.left), rows_of(&rb, &p.right), o));
        }
        sheets.push(SheetStatus { left: p.left.clone(), right: p.right.clone(), status });
    }
    let mut res = chosen.unwrap_or_else(|| compare_rows(vec![], vec![], o));
    if let Some(s) = sheets.get_mut(sel) {
        if s.status.is_empty() {
            s.status = sheet_status(&res).to_string();
        }
    }
    res.sheets = sheets;
    res.sheet = sel;
    res.delimiter = if lb.text { lb.delimiter } else { rb.delimiter }.to_string();
    res.editable = [lb.text && o.fixed_widths.is_empty(), rb.text && o.fixed_widths.is_empty()];
    Ok(res)
}

/// Quotes a field for delimited output when it contains the delimiter, the quote or a line break.
fn quote_field(c: &str, d: char, q: Option<char>) -> String {
    match q {
        Some(q) if c.contains(d) || c.contains(q) || c.contains(['\r', '\n']) => {
            let doubled = c.replace(q, &format!("{q}{q}"));
            format!("{q}{doubled}{q}")
        }
        _ => c.to_string(),
    }
}

/// Writes edited rows back as delimited text, keeping the file's encoding and line endings.
pub fn save_table(path: &str, rows: &[Vec<String>], delimiter: &str, quote: &str, backup: Option<&crate::fileio::BackupSpec>) -> io::Result<()> {
    let d = delimiter.chars().next().unwrap_or(',');
    let q = quote.chars().next();
    let lines: Vec<String> = rows.iter().map(|r| r.iter().map(|c| quote_field(c, d, q)).collect::<Vec<_>>().join(&d.to_string())).collect();
    let (encoding, bom, eol, final_newline) = match crate::fileio::load_text(path) {
        Ok(f) => (f.encoding, f.bom, if f.eol == "Mixed" { "LF".to_string() } else { f.eol }, f.final_newline),
        Err(_) => ("UTF-8".to_string(), false, if cfg!(windows) { "CRLF".into() } else { "LF".into() }, true),
    };
    crate::fileio::save_text(path, &lines, &encoding, bom, &eol, final_newline, backup)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(rows: &[&[&str]]) -> Vec<Vec<String>> {
        rows.iter().map(|r| r.iter().map(|c| c.to_string()).collect()).collect()
    }

    #[test]
    fn parses_quotes() {
        let r = parse_csv("a,\"b,c\",\"d\"\"e\"\n1,2,3", ',');
        assert_eq!(r, vec![vec!["a", "b,c", "d\"e"], vec!["1", "2", "3"]]);
    }

    #[test]
    fn parses_type_options() {
        assert_eq!(parse_delimited("a  b   c\n", ' ', None, true), s(&[&["a", "b", "c"]]));
        assert_eq!(parse_delimited("'a;b';c\n", ';', Some('\''), false), s(&[&["a;b", "c"]]));
        assert_eq!(parse_delimited("\"a\";b\n", ';', None, false), s(&[&["\"a\"", "b"]]));
        assert_eq!(parse_fixed("abc12  x\nde 3", &[3, 4, 1]), s(&[&["abc", "12", "x"], &["de", "3", ""]]));
    }

    #[test]
    fn parses_html_tables() {
        let t = parse_html_tables("<p>x</p><TABLE><tr><th>id</th><th>name</th></tr><tr><td>1</td><td>A &amp; <b>B</b></td></tr></table><table><tr><td>z</td></tr></table>");
        assert_eq!(t.len(), 2);
        assert_eq!(t[0].1, s(&[&["id", "name"], &["1", "A & B"]]));
        assert_eq!(t[1].0, "Table 2");
    }

    #[test]
    fn keyed_compare() {
        let d = tempfile::tempdir().unwrap();
        let a = d.path().join("a.csv");
        let b = d.path().join("b.csv");
        std::fs::write(&a, "id,name,qty\n1,apple,3\n2,pear,5\n3,fig,1\n").unwrap();
        std::fs::write(&b, "id,name,qty\n2,pear,6\n1,apple,3\n4,kiwi,2\n").unwrap();
        let o = TableOptions { header: true, ..Default::default() };
        let r = compare_tables(a.to_str().unwrap(), b.to_str().unwrap(), &o).unwrap();
        let kinds: Vec<&str> = r.rows.iter().map(|r| r.k.as_str()).collect();
        assert_eq!(kinds, vec!["same", "changed", "left", "right"]);
        assert_eq!(r.rows[1].cells, vec![2]);
        assert_eq!(r.header, vec!["id", "name", "qty"]);
        assert_eq!(r.editable, [true, true]);
    }

    #[test]
    fn defaults_key_on_first_column_without_header() {
        let d = tempfile::tempdir().unwrap();
        let a = d.path().join("a.csv");
        let b = d.path().join("b.csv");
        std::fs::write(&a, "\\Title\nDate,Name\n2019-05-01,x\n2019-05-01,y\n").unwrap();
        std::fs::write(&b, "\\Title\nDate,Name\n2026-10-01,x\n").unwrap();
        let r = compare_tables(a.to_str().unwrap(), b.to_str().unwrap(), &TableOptions::default()).unwrap();
        assert!(r.header.is_empty());
        let got: Vec<(Option<u32>, Option<u32>, &str)> = r.rows.iter().map(|x| (x.l, x.r, x.k.as_str())).collect();
        assert_eq!(
            got,
            vec![(Some(2), None, "left"), (Some(3), None, "left"), (None, Some(2), "right"), (Some(1), Some(1), "same"), (Some(0), Some(0), "same")]
        );
    }

    #[test]
    fn unimportant_cells() {
        let o = TableOptions { keys: vec![], ignore_case: true, unimportant: vec![3], num_tolerance: 0.5, ..Default::default() };
        assert_eq!(cell_kind("1.0", "1", 0, &o), 0);
        assert_eq!(cell_kind("1,000", "1000", 0, &o), 0);
        assert_eq!(cell_kind("1.2", "1.6", 0, &o), 1);
        assert_eq!(cell_kind("1", "2", 0, &o), 2);
        assert_eq!(cell_kind("Apple ", "apple", 1, &o), 1);
        assert_eq!(cell_kind("apple", "pear", 1, &o), 2);
        assert_eq!(cell_kind("x", "y", 3, &o), 1);
        let keyed = TableOptions { keys: vec![0, 3], ..o.clone() };
        assert_eq!(cell_kind("1.2", "1.6", 0, &keyed), 2);
        assert_eq!(cell_kind("x", "y", 3, &keyed), 2);
        let rel = TableOptions { keys: vec![], num_tolerance: 10.0, num_relative: true, ..Default::default() };
        assert_eq!(cell_kind("100", "109", 0, &rel), 1);
        assert_eq!(cell_kind("100", "112", 0, &rel), 2);
        assert_eq!(number("1,23"), None);
        assert_eq!(number("abc"), None);
        assert_eq!(number("-"), None);
    }

    #[test]
    fn regional_numbers_and_dates() {
        let eu = TableOptions { keys: vec![], decimal_sep: ",".into(), thousands_sep: ".".into(), ..Default::default() };
        assert_eq!(cell_kind("1.234,50", "1234.5", 0, &TableOptions { keys: vec![], ..Default::default() }), 2);
        assert_eq!(cell_kind("1.234,50", "1234,5", 0, &eu), 0);
        let dates = TableOptions { keys: vec![], date_order: "dmy".into(), ..Default::default() };
        assert_eq!(cell_kind("03/04/2024", "2024-04-03", 0, &dates), 0);
        assert_eq!(cell_kind("3.4.24", "03/04/2024", 0, &dates), 0);
        assert_eq!(cell_kind("03/04/2024", "2024-03-04", 0, &dates), 2);
        let text = TableOptions { column_kinds: vec!["text".into()], ..dates.clone() };
        assert_eq!(cell_kind("1.0", "1", 0, &text), 2);
    }

    #[test]
    fn columns_align_by_name() {
        let o = TableOptions { header: true, keys: vec![0], column_align: "name".into(), ..Default::default() };
        let r = compare_rows(s(&[&["id", "a", "b"], &["1", "x", "y"]]), s(&[&["id", "b", "c"], &["1", "y", "z"]]), &o);
        assert_eq!(r.header, vec!["id", "a", "b", "c"]);
        assert_eq!(r.right_cols, vec![Some(0), None, Some(1), Some(2)]);
        assert_eq!(r.right[0], vec!["1", "", "y", "z"]);
        assert_eq!(r.rows[0].cells, vec![1, 3]);
        let custom = TableOptions { column_pairs: vec![[Some(1), Some(2)]], header: true, keys: vec![], ..Default::default() };
        let r = compare_rows(s(&[&["id", "a"], &["1", "x"]]), s(&[&["id", "b", "c"], &["1", "y", "x"]]), &custom);
        assert_eq!(r.columns, 1);
        assert_eq!(r.rows[0].k, "same");
    }

    #[test]
    fn rows_align_without_keys() {
        let l = s(&[&["a"], &["b"], &["c"]]);
        let r = s(&[&["b"], &["c"], &["d"]]);
        for algo in ["", "standard", "myers"] {
            let o = TableOptions { keys: vec![], row_align: algo.into(), ..Default::default() };
            let res = compare_rows(l.clone(), r.clone(), &o);
            let same = res.rows.iter().filter(|x| x.k == "same").count();
            assert_eq!(same, 2, "{algo}");
        }
        let o = TableOptions { keys: vec![], row_align: "none".into(), ..Default::default() };
        assert!(compare_rows(l, r, &o).rows.iter().all(|x| x.k == "changed"));
    }

    #[test]
    fn sheets_pair_by_name() {
        let o = TableOptions::default();
        let names = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        let p = pair_sheets(&names(&["Data", "Notes"]), &names(&["notes", "Extra"]), &o);
        assert_eq!(p.len(), 3);
        assert_eq!(p[1], SheetPair { left: Some("Notes".into()), right: Some("notes".into()) });
        assert_eq!(p[2], SheetPair { left: None, right: Some("Extra".into()) });
        let by_order = pair_sheets(&names(&["A", "B"]), &names(&["X"]), &TableOptions { sheet_align: "order".into(), ..o });
        assert_eq!(by_order[0], SheetPair { left: Some("A".into()), right: Some("X".into()) });
    }

    #[test]
    fn saves_edits() {
        let d = tempfile::tempdir().unwrap();
        let a = d.path().join("a.csv");
        std::fs::write(&a, "id;name\r\n1;x\r\n").unwrap();
        save_table(a.to_str().unwrap(), &s(&[&["id", "name"], &["1", "y;z"]]), ";", "\"", None).unwrap();
        assert_eq!(std::fs::read_to_string(&a).unwrap(), "id;name\r\n1;\"y;z\"\r\n");
    }

    #[test]
    fn html_file_is_read_as_sheets() {
        let d = tempfile::tempdir().unwrap();
        let a = d.path().join("a.html");
        let b = d.path().join("b.htm");
        std::fs::write(&a, "<table><tr><td>1</td><td>x</td></tr></table>").unwrap();
        std::fs::write(&b, "<table><tr><td>1</td><td>y</td></tr></table>").unwrap();
        let r = compare_tables(a.to_str().unwrap(), b.to_str().unwrap(), &TableOptions::default()).unwrap();
        assert_eq!(r.sheets.len(), 1);
        assert_eq!(r.rows[0].k, "changed");
        assert_eq!(r.editable, [false, false]);
    }
}
