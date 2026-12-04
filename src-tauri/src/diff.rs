//! Line-based text comparison with "important" vs "unimportant" difference rules
//! and intra-line (token level) highlighting.

use serde::{Deserialize, Serialize};
use similar::{capture_diff_slices, Algorithm, DiffTag};
use std::collections::HashMap;
use std::sync::OnceLock;

use crate::align;

fn default_enabled() -> bool {
    true
}

/// A "replacement" rule: text on either side that matches `from` is treated
/// as `to` when lines are aligned, so such differences become unimportant.
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct Replacement {
    pub from: String,
    pub to: String,
    pub regex: bool,
}

#[derive(Debug, Clone, Copy, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum TokenMatchMode {
    #[default]
    WholeToken,
    Substring,
}

/// A reusable comparison-only rule. These rules never rewrite source files.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum TextRule {
    Tokens {
        id: String,
        name: String,
        #[serde(default = "default_enabled")]
        enabled: bool,
        values: Vec<String>,
        #[serde(default)]
        mode: TokenMatchMode,
        #[serde(default)]
        ignore_case: bool,
    },
    Regex {
        id: String,
        name: String,
        #[serde(default = "default_enabled")]
        enabled: bool,
        pattern: String,
        #[serde(default)]
        ignore_case: bool,
    },
    Lines {
        id: String,
        name: String,
        #[serde(default = "default_enabled")]
        enabled: bool,
        pattern: String,
        #[serde(default)]
        ignore_case: bool,
    },
    Blocks {
        id: String,
        name: String,
        #[serde(default = "default_enabled")]
        enabled: bool,
        start_pattern: String,
        end_pattern: String,
        #[serde(default)]
        ignore_case: bool,
    },
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Rules {
    pub ignore_case: bool,
    pub ignore_leading_ws: bool,
    pub ignore_trailing_ws: bool,
    pub ignore_embedded_ws: bool,
    pub ignore_blank_lines: bool,
    /// Line alignment: "standard", "none" (unaligned), "patience" or "myers".
    pub algorithm: String,
    /// How many lines ahead the standard alignment looks for matching runs.
    pub skew_tolerance: i32,
    /// Pair unmatched lines by character similarity.
    pub use_closeness: bool,
    /// Never pair differing lines; show them as orphans instead.
    pub never_align_diffs: bool,
    pub replacements: Vec<Replacement>,
    pub text_rules: Vec<TextRule>,
    #[serde(skip)]
    pub(crate) compiled: OnceLock<Vec<(regex::Regex, String)>>,
}

impl Default for Rules {
    fn default() -> Self {
        Rules {
            ignore_case: true,
            ignore_leading_ws: true,
            ignore_trailing_ws: true,
            ignore_embedded_ws: true,
            ignore_blank_lines: true,
            algorithm: "standard".into(),
            skew_tolerance: 2000,
            use_closeness: true,
            never_align_diffs: false,
            replacements: Vec::new(),
            text_rules: Vec::new(),
            compiled: OnceLock::new(),
        }
    }
}

const MAX_TEXT_RULES: usize = 256;
const MAX_RULE_PATTERN_BYTES: usize = 4096;
const MAX_TOKEN_VALUES: usize = 128;
const REGEX_SIZE_LIMIT: usize = 10 * 1024 * 1024;

#[derive(Clone)]
enum CompiledKind {
    Tokens(Vec<(regex::Regex, TokenMatchMode)>),
    Regex(regex::Regex),
    Lines(regex::Regex),
    Blocks { start: regex::Regex, end: regex::Regex },
}

#[derive(Clone)]
struct CompiledRule {
    name: String,
    kind: CompiledKind,
}

fn compile_regex(pattern: &str, ignore_case: bool) -> Result<regex::Regex, String> {
    regex::RegexBuilder::new(pattern)
        .case_insensitive(ignore_case)
        .size_limit(REGEX_SIZE_LIMIT)
        .build()
        .map_err(|error| error.to_string())
}

fn compile_text_rules(rules: &Rules) -> Result<Vec<CompiledRule>, String> {
    if rules.text_rules.len() > MAX_TEXT_RULES {
        return Err(format!("There are {} text rules; the limit is {MAX_TEXT_RULES}.", rules.text_rules.len()));
    }

    let mut compiled = Vec::new();
    let mut ids = std::collections::HashSet::new();
    for rule in &rules.text_rules {
        let (id, name) = match rule {
            TextRule::Tokens { id, name, .. } | TextRule::Regex { id, name, .. }
            | TextRule::Lines { id, name, .. } | TextRule::Blocks { id, name, .. } => (id, name),
        };
        if id.is_empty() || id.len() > 128 || !ids.insert(id) {
            return Err("Text rules need unique non-empty IDs of at most 128 bytes.".into());
        }
        if name.trim().is_empty() || name.len() > 128 {
            return Err("Text rules need non-empty names of at most 128 bytes.".into());
        }
        let result = match rule {
            TextRule::Tokens { name, enabled, values, mode, ignore_case, .. } if *enabled => {
                if values.is_empty() || values.len() > MAX_TOKEN_VALUES {
                    return Err(format!("Rule \"{name}\" needs 1 to {MAX_TOKEN_VALUES} token values."));
                }
                let mut patterns = Vec::new();
                for value in values {
                    if value.is_empty() {
                        return Err(format!("Rule \"{name}\" contains an empty token."));
                    }
                    if value.len() > MAX_RULE_PATTERN_BYTES {
                        return Err(format!("A token in rule \"{name}\" exceeds {MAX_RULE_PATTERN_BYTES} bytes."));
                    }
                        patterns.push((compile_regex(&regex::escape(value), *ignore_case).map_err(|e| format!("Rule \"{name}\": {e}"))?, *mode));
                }
                Some(CompiledKind::Tokens(patterns))
            }
            TextRule::Regex { name, enabled, pattern, ignore_case, .. } if *enabled => {
                if pattern.is_empty() || pattern.len() > MAX_RULE_PATTERN_BYTES {
                    return Err(format!("Rule \"{name}\" must have a pattern of at most {MAX_RULE_PATTERN_BYTES} bytes."));
                }
                Some(CompiledKind::Regex(compile_regex(pattern, *ignore_case).map_err(|e| format!("Rule \"{name}\": {e}"))?))
            }
            TextRule::Lines { name, enabled, pattern, ignore_case, .. } if *enabled => {
                if pattern.is_empty() || pattern.len() > MAX_RULE_PATTERN_BYTES {
                    return Err(format!("Rule \"{name}\" must have a pattern of at most {MAX_RULE_PATTERN_BYTES} bytes."));
                }
                Some(CompiledKind::Lines(compile_regex(pattern, *ignore_case).map_err(|e| format!("Rule \"{name}\": {e}"))?))
            }
            TextRule::Blocks { name, enabled, start_pattern, end_pattern, ignore_case, .. } if *enabled => {
                if start_pattern.is_empty() || end_pattern.is_empty()
                    || start_pattern.len() > MAX_RULE_PATTERN_BYTES || end_pattern.len() > MAX_RULE_PATTERN_BYTES
                {
                    return Err(format!("Rule \"{name}\" needs start and end patterns of at most {MAX_RULE_PATTERN_BYTES} bytes."));
                }
                let start = compile_regex(start_pattern, *ignore_case).map_err(|e| format!("Rule \"{name}\" start marker: {e}"))?;
                let end = compile_regex(end_pattern, *ignore_case).map_err(|e| format!("Rule \"{name}\" end marker: {e}"))?;
                Some(CompiledKind::Blocks { start, end })
            }
            _ => None,
        };
        if let Some(kind) = result {
            let name = match rule {
                TextRule::Tokens { name, .. } | TextRule::Regex { name, .. }
                | TextRule::Lines { name, .. } | TextRule::Blocks { name, .. } => name.clone(),
            };
            compiled.push(CompiledRule { name, kind });
        }
    }

    for replacement in rules.replacements.iter().filter(|replacement| replacement.regex && !replacement.from.is_empty()) {
        compile_regex(&replacement.from, rules.ignore_case)
            .map_err(|error| format!("Invalid replacement pattern “{}”: {error}", replacement.from))?;
    }
    Ok(compiled)
}

/// Validates every active custom rule and legacy regex replacement using Rust's regex syntax.
pub fn validate_rules(rules: &Rules) -> Result<(), String> {
    compile_text_rules(rules).map(|_| ())
}

fn is_token_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

fn token_ranges(text: &str, pattern: &regex::Regex, mode: TokenMatchMode) -> Vec<(usize, usize)> {
    pattern
        .find_iter(text)
        .filter(|m| {
            mode == TokenMatchMode::Substring
                || (text[..m.start()].chars().next_back().map_or(true, |c| !is_token_char(c))
                && text[m.end()..].chars().next().map_or(true, |c| !is_token_char(c)))
        })
        .map(|m| (m.start(), m.end()))
        .collect()
}

fn transformed_line(line: &str, rules: &Rules, compiled: &[CompiledRule]) -> String {
    let mut base = rules.apply_replacements(line);
    let mut spans: Vec<(usize, usize, usize)> = Vec::new();
    for (rule_index, rule) in compiled.iter().enumerate() {
        match &rule.kind {
            CompiledKind::Tokens(patterns) => {
                for (pattern, mode) in patterns {
                    spans.extend(token_ranges(&base, pattern, *mode).into_iter().map(|(start, end)| (start, end, rule_index)));
                }
            }
            CompiledKind::Regex(pattern) => {
                spans.extend(pattern.find_iter(&base).map(|m| (m.start(), m.end(), rule_index)));
            }
            CompiledKind::Lines(_) | CompiledKind::Blocks { .. } => {}
        }
    }
    spans.sort_by_key(|(start, end, rule)| (*start, *rule, std::cmp::Reverse(*end)));

    let mut out = String::with_capacity(base.len());
    let mut cursor = 0;
    for (start, end, rule) in spans {
        if start < cursor || start == end {
            continue;
        }
        push_escaped_nuls(&mut out, &base[cursor..start]);
        out.push_str(&format!("\0CC_RULE:{rule}\0"));
        cursor = end;
    }
    push_escaped_nuls(&mut out, &base[cursor..]);
    base.clear();
    out
}

fn push_escaped_nuls(out: &mut String, text: &str) {
    for c in text.chars() {
        out.push(c);
        if c == '\0' {
            out.push('\0');
        }
    }
}

#[derive(Clone)]
struct VirtualLine {
    text: String,
    compare: String,
    start: usize,
    end: usize,
    ignored: bool,
}

fn exclusion_owners(lines: &[String], side: &str, compiled: &[CompiledRule]) -> Result<Vec<Vec<usize>>, String> {
    let mut owners = vec![Vec::new(); lines.len()];
    for (rule_index, rule) in compiled.iter().enumerate() {
        match &rule.kind {
            CompiledKind::Lines(pattern) => {
                for (line_index, line) in lines.iter().enumerate() {
                    if pattern.is_match(line) {
                        owners[line_index].push(rule_index);
                    }
                }
            }
            CompiledKind::Blocks { start, end } => {
                let mut open: Option<usize> = None;
                for (line_index, line) in lines.iter().enumerate() {
                    let is_start = start.is_match(line);
                    let is_end = end.is_match(line);
                    match open {
                        None if is_start && is_end => owners[line_index].push(rule_index),
                        None if is_start => open = Some(line_index),
                        Some(_first) if is_start => {
                                            return Err(format!("Rule \"{}\" has a nested start marker at line {} before its end marker.", rule.name, line_index + 1));
                        }
                        Some(first) if is_end => {
                            for owner in owners.iter_mut().take(line_index + 1).skip(first) {
                                owner.push(rule_index);
                            }
                            open = None;
                        }
                        _ => {}
                    }
                }
                if let Some(first) = open {
                    return Err(format!("Rule \"{}\" has an unmatched start marker on the {side} input at line {}.", rule.name, first + 1));
                }
            }
            CompiledKind::Tokens(_) | CompiledKind::Regex(_) => {}
        }
    }
    for (line_index, line_owners) in owners.iter_mut().enumerate() {
        line_owners.sort_unstable();
        line_owners.dedup();
        if line_owners.len() > 1 {
            return Err(format!("Multiple line or block rules overlap at line {}.", line_index + 1));
        }
    }
    Ok(owners)
}

fn virtual_lines(lines: &[String], owners: &[Vec<usize>], rules: &Rules, compiled: &[CompiledRule]) -> Vec<VirtualLine> {
    let mut result = Vec::with_capacity(lines.len());
    let mut occurrences: HashMap<Vec<usize>, usize> = HashMap::new();
    let mut index = 0;
    while index < lines.len() {
        if owners[index].is_empty() {
            let line = &lines[index];
            result.push(VirtualLine {
                text: line.clone(),
                compare: transformed_line(line, rules, compiled),
                start: index,
                end: index + 1,
                ignored: false,
            });
            index += 1;
            continue;
        }

        let key = owners[index].clone();
        let start = index;
        while index < lines.len() && owners[index] == key {
            index += 1;
        }
        let occurrence = occurrences.entry(key.clone()).or_default();
        let marker = format!("\0CC_IGNORED:{key:?}:{}\0", *occurrence);
        *occurrence += 1;
        result.push(VirtualLine { text: marker.clone(), compare: marker, start, end: index, ignored: true });
    }
    result
}

impl Rules {
    /// Algorithm used by modules that rely on a plain sequence diff (merge).
    pub fn algo(&self) -> Algorithm {
        match self.algorithm.as_str() {
            "myers" => Algorithm::Myers,
            "lcs" => Algorithm::Lcs,
            _ => Algorithm::Patience,
        }
    }

    pub fn align_options(&self) -> align::Options {
        align::Options {
            kind: align::AlignKind::parse(&self.algorithm),
            skew_tolerance: self.skew_tolerance.max(1),
            use_closeness: self.use_closeness,
            never_align_diffs: self.never_align_diffs,
            orphans_always_sig: !self.ignore_blank_lines,
        }
    }

    fn apply_replacements(&self, line: &str) -> String {
        let mut t = line.to_string();
        for (re, to) in self.replacers() {
            t = re.replace_all(&t, to.as_str()).into_owned();
        }
        t
    }

    /// Replacement rules compiled once per comparison; invalid patterns are skipped.
    fn replacers(&self) -> &[(regex::Regex, String)] {
        self.compiled.get_or_init(|| {
            self.replacements
                .iter()
                .filter(|r| !r.from.is_empty())
                .filter_map(|r| {
                    let pat = if r.regex { r.from.clone() } else { regex::escape(&r.from) };
                    let to = if r.regex { r.to.clone() } else { r.to.replace('$', "$$") };
                    regex::RegexBuilder::new(&pat).case_insensitive(self.ignore_case).build().ok().map(|re| (re, to))
                })
                .collect()
        })
    }
}

pub fn normalize(line: &str, r: &Rules) -> String {
    let replaced;
    let mut s: &str = line;
    if !r.replacements.is_empty() {
        let mut t = line.to_string();
        for (re, to) in r.replacers() {
            t = re.replace_all(&t, to.as_str()).into_owned();
        }
        replaced = t;
        s = &replaced;
    }
    if r.ignore_leading_ws {
        s = s.trim_start();
    }
    if r.ignore_trailing_ws {
        s = s.trim_end();
    }
    let mut out = if r.ignore_embedded_ws {
        let mut o = String::with_capacity(s.len());
        let mut in_ws = false;
        for c in s.chars() {
            if c.is_whitespace() {
                if !in_ws {
                    o.push(' ');
                }
                in_ws = true;
            } else {
                o.push(c);
                in_ws = false;
            }
        }
        o
    } else {
        s.to_string()
    };
    if r.ignore_case {
        out = out.to_lowercase();
    }
    out
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Same,
    Unimportant,
    Changed,
    Left,
    Right,
}

#[derive(Debug, Clone, Serialize)]
pub struct Row {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub l: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub r: Option<u32>,
    pub k: Kind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub h: Option<u32>,
    /// Highlighted UTF-16 ranges on the left line.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub ls: Vec<[u32; 2]>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub rs: Vec<[u32; 2]>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hunk {
    pub start: u32,
    pub end: u32,
    pub important: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffResult {
    pub rows: Vec<Row>,
    pub hunks: Vec<Hunk>,
    pub important: u32,
    pub unimportant: u32,
    pub same_lines: u32,
    pub identical: bool,
}

/// Important text of a line under `rules`.
///
/// Characters are classified as leading whitespace, embedded whitespace,
/// trailing whitespace or other text (only space and tab count as whitespace).
/// Returns `(key, text)`: `text` holds the important characters as written and
/// `key` is the same text case-folded when case is unimportant.
fn important_text(line: &str, rules: &Rules) -> (String, String) {
    let is_ws = |c: char| c == ' ' || c == '\t';
    let chars: Vec<char> = line.chars().collect();
    let mut text = String::with_capacity(line.len());
    let mut i = 0;
    while i < chars.len() {
        if !is_ws(chars[i]) {
            text.push(chars[i]);
            i += 1;
            continue;
        }
        let start = i;
        while i < chars.len() && is_ws(chars[i]) {
            i += 1;
        }
        let ignored = if start == 0 {
            rules.ignore_leading_ws
        } else if i < chars.len() {
            rules.ignore_embedded_ws
        } else {
            rules.ignore_trailing_ws
        };
        if !ignored {
            text.extend(&chars[start..i]);
        }
    }
    let key = if rules.ignore_case {
        text.chars()
            .map(|c| {
                let mut up = c.to_uppercase();
                match (up.next(), up.next()) {
                    (Some(u), None) => u,
                    _ => c,
                }
            })
            .collect()
    } else {
        text.clone()
    };
    (key, text)
}

/// Splits a line into word / whitespace-run / single punctuation tokens.
pub fn tokenize(s: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut start = 0;
    let mut prev: Option<u8> = None;
    for (i, c) in s.char_indices() {
        let class = if c.is_alphanumeric() || c == '_' {
            1
        } else if c.is_whitespace() {
            2
        } else {
            3
        };
        if let Some(p) = prev {
            if p != class || class == 3 {
                out.push(&s[start..i]);
                start = i;
            }
        }
        prev = Some(class);
    }
    if start < s.len() {
        out.push(&s[start..]);
    }
    out
}

fn utf16_len(s: &str) -> u32 {
    s.encode_utf16().count() as u32
}

/// Returns highlighted UTF-16 ranges for both lines.
pub fn intraline(a: &str, b: &str, rules: &Rules) -> (Vec<[u32; 2]>, Vec<[u32; 2]>) {
    if a.len() > 4000 || b.len() > 4000 {
        return (vec![[0, utf16_len(a)]], vec![[0, utf16_len(b)]]);
    }
    let ta = tokenize(a);
    let tb = tokenize(b);
    let key = |t: &&str| -> String {
        if t.trim().is_empty() && (rules.ignore_embedded_ws) {
            " ".into()
        } else if rules.ignore_case {
            t.to_lowercase()
        } else {
            t.to_string()
        }
    };
    let ka: Vec<String> = ta.iter().map(key).collect();
    let kb: Vec<String> = tb.iter().map(key).collect();
    let pa = prefix_offsets(&ta);
    let pb = prefix_offsets(&tb);
    let ops = capture_diff_slices(Algorithm::Myers, &ka, &kb);
    let (mut ls, mut rs) = (Vec::new(), Vec::new());
    for op in ops {
        let (tag, o, n) = op.as_tag_tuple();
        if tag == DiffTag::Equal {
            for (x, y) in o.clone().zip(n.clone()) {
                if ta[x] != tb[y] {
                    push_range(&mut ls, pa[x], pa[x + 1]);
                    push_range(&mut rs, pb[y], pb[y + 1]);
                }
            }
            continue;
        }
        if !o.is_empty() {
            push_range(&mut ls, pa[o.start], pa[o.end]);
        }
        if !n.is_empty() {
            push_range(&mut rs, pb[n.start], pb[n.end]);
        }
    }
    (ls, rs)
}

fn prefix_offsets(tokens: &[&str]) -> Vec<u32> {
    let mut v = Vec::with_capacity(tokens.len() + 1);
    let mut acc = 0u32;
    v.push(0);
    for t in tokens {
        acc += utf16_len(t);
        v.push(acc);
    }
    v
}

fn push_range(v: &mut Vec<[u32; 2]>, a: u32, b: u32) {
    if a >= b {
        return;
    }
    if let Some(last) = v.last_mut() {
        if last[1] == a {
            last[1] = b;
            return;
        }
    }
    v.push([a, b]);
}

struct LineInfo {
    key: String,
    align_key: String,
    text: String,
    sig: bool,
}

fn line_infos(lines: &[VirtualLine], original: &[String], rules: &Rules) -> Vec<LineInfo> {
    lines.iter().map(|line| {
        if line.ignored {
            return LineInfo { key: String::new(), align_key: line.text.clone(), text: String::new(), sig: true };
        }
        let source = &original[line.start];
        let (key, text) = important_text(source, rules);
        let align_key = important_text(&line.compare, rules).0;
        LineInfo { sig: !key.is_empty(), key, align_key, text }
    }).collect()
}

/// Aligns two texts line by line and classifies each row.
pub fn align_lines(left: &[String], right: &[String], rules: &Rules) -> Result<Vec<(Option<usize>, Option<usize>)>, String> {
    let compiled = compile_text_rules(rules)?;
    let left_owners = exclusion_owners(left, "left", &compiled)?;
    let right_owners = exclusion_owners(right, "right", &compiled)?;
    let left_virtual = virtual_lines(left, &left_owners, rules, &compiled);
    let right_virtual = virtual_lines(right, &right_owners, rules, &compiled);
    let li = line_infos(&left_virtual, left, rules);
    let ri = line_infos(&right_virtual, right, rules);
    Ok(align_infos(&left_virtual.iter().map(|l| l.text.clone()).collect::<Vec<_>>(),
        &right_virtual.iter().map(|l| l.text.clone()).collect::<Vec<_>>(), &li, &ri, rules))
}

fn align_infos(
    left: &[String],
    right: &[String],
    li: &[LineInfo],
    ri: &[LineInfo],
    rules: &Rules,
) -> Vec<(Option<usize>, Option<usize>)> {
    // Lines without important text match on their full text.
    let mut ids: HashMap<String, u32> = HashMap::new();
    ids.insert(String::new(), align::EMPTY_HASH);
    let mut side = |lines: &[String], infos: &[LineInfo]| {
        let mut hash = Vec::with_capacity(lines.len());
        let mut weight = Vec::with_capacity(lines.len());
        let mut full_len = Vec::with_capacity(lines.len());
        for (line, info) in lines.iter().zip(infos) {
            let key = if !info.sig {
                line.clone()
            } else {
                info.align_key.clone()
            };
            let n = ids.len() as u32 - 1;
            hash.push(*ids.entry(key).or_insert(n));
            weight.push(align::weight_of(line.is_empty(), info.sig));
            full_len.push(line.len());
        }
        (hash, weight, full_len)
    };
    let (ha, wa, fa) = side(left, li);
    let (hb, wb, fb) = side(right, ri);
    let ca: Vec<&[u8]> = left.iter().zip(li).map(|(l, i)| if i.text.is_empty() { l.as_bytes() } else { i.text.as_bytes() }).collect();
    let cb: Vec<&[u8]> = right.iter().zip(ri).map(|(l, i)| if i.text.is_empty() { l.as_bytes() } else { i.text.as_bytes() }).collect();
    let sa: Vec<bool> = li.iter().map(|i| i.sig).collect();
    let sb: Vec<bool> = ri.iter().map(|i| i.sig).collect();
    let a = align::Side { hash: &ha, sig: &sa, weight: &wa, close: &ca, full_len: &fa };
    let b = align::Side { hash: &hb, sig: &sb, weight: &wb, close: &cb, full_len: &fb };
    align::align(&a, &b, &rules.align_options())
}

pub fn diff_lines(left: &[String], right: &[String], rules: &Rules) -> Result<DiffResult, String> {
    let compiled = compile_text_rules(rules)?;
    let left_owners = exclusion_owners(left, "left", &compiled)?;
    let right_owners = exclusion_owners(right, "right", &compiled)?;
    let left_virtual = virtual_lines(left, &left_owners, rules, &compiled);
    let right_virtual = virtual_lines(right, &right_owners, rules, &compiled);
    let left_text: Vec<String> = left_virtual.iter().map(|line| line.text.clone()).collect();
    let right_text: Vec<String> = right_virtual.iter().map(|line| line.text.clone()).collect();
    let li = line_infos(&left_virtual, left, rules);
    let ri = line_infos(&right_virtual, right, rules);
    let pairs = align_infos(&left_text, &right_text, &li, &ri, rules);
    let oas = !rules.ignore_blank_lines;

    let mut rows: Vec<Row> = Vec::with_capacity(pairs.len());
    for (l, r) in pairs {
        let left_line = l.map(|index| &left_virtual[index]);
        let right_line = r.map(|index| &right_virtual[index]);
        let expanded = left_line.map_or(1, |line| line.end - line.start)
            .max(right_line.map_or(1, |line| line.end - line.start));
        for offset in 0..expanded {
            let left_index = left_line.and_then(|line| (line.start + offset < line.end).then_some(line.start + offset));
            let right_index = right_line.and_then(|line| (line.start + offset < line.end).then_some(line.start + offset));
            let is_ignored = left_line.is_some_and(|line| line.ignored) || right_line.is_some_and(|line| line.ignored);
            let kind = match (left_index, right_index) {
                (Some(a), Some(b)) if left[a] == right[b] => Kind::Same,
                (Some(_), Some(_)) if is_ignored || li[l.unwrap()].align_key == ri[r.unwrap()].align_key
                    || li[l.unwrap()].key == ri[r.unwrap()].key => Kind::Unimportant,
                (Some(_), Some(_)) => Kind::Changed,
                (Some(_), None) if is_ignored => Kind::Unimportant,
                (None, Some(_)) if is_ignored => Kind::Unimportant,
                (Some(_), None) if li[l.unwrap()].sig || oas => Kind::Left,
                (None, Some(_)) if ri[r.unwrap()].sig || oas => Kind::Right,
                (Some(_), None) | (None, Some(_)) => Kind::Unimportant,
                (None, None) => continue,
            };
            let (ls, rs) = match (left_index, right_index, kind) {
                (Some(a), Some(b), Kind::Changed | Kind::Unimportant) => intraline(&left[a], &right[b], rules),
                _ => (vec![], vec![]),
            };
            rows.push(Row { l: left_index.map(|v| v as u32), r: right_index.map(|v| v as u32), k: kind, h: None, ls, rs });
        }
    }

    // Group contiguous non-same rows into hunks.
    let mut hunks: Vec<Hunk> = Vec::new();
    let mut same_lines = 0u32;
    let mut idx = 0usize;
    while idx < rows.len() {
        if rows[idx].k == Kind::Same {
            same_lines += 1;
            idx += 1;
            continue;
        }
        let start = idx;
        let mut important = false;
        while idx < rows.len() && rows[idx].k != Kind::Same {
            important |= matches!(rows[idx].k, Kind::Changed | Kind::Left | Kind::Right);
            idx += 1;
        }
        let h = hunks.len() as u32;
        for row in rows.iter_mut().take(idx).skip(start) {
            row.h = Some(h);
        }
        hunks.push(Hunk { start: start as u32, end: idx as u32, important });
    }
    let important = hunks.iter().filter(|h| h.important).count() as u32;
    let unimportant = hunks.len() as u32 - important;
    Ok(DiffResult { identical: hunks.is_empty(), rows, hunks, important, unimportant, same_lines })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(s: &[&str]) -> Vec<String> {
        s.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn identical_inputs() {
        let r = diff_lines(&v(&["a", "b"]), &v(&["a", "b"]), &Rules::default()).unwrap();
        assert!(r.identical);
        assert_eq!(r.rows.len(), 2);
    }

    #[test]
    fn classifies_changes() {
        let r = diff_lines(&v(&["a", "b", "c"]), &v(&["a", "B x", "c", "d"]), &Rules::default()).unwrap();
        let kinds: Vec<Kind> = r.rows.iter().map(|r| r.k).collect();
        assert_eq!(kinds, vec![Kind::Same, Kind::Changed, Kind::Same, Kind::Right]);
        assert_eq!(r.important, 2);
    }

    #[test]
    fn whitespace_is_unimportant() {
        let r = diff_lines(&v(&["int  x;", "y"]), &v(&["  int x; ", "y"]), &Rules::default()).unwrap();
        assert_eq!(r.rows[0].k, Kind::Unimportant);
        assert_eq!(r.important, 0);
        assert_eq!(r.unimportant, 1);
    }

    #[test]
    fn blank_lines_unimportant() {
        let r = diff_lines(&v(&["a", "b"]), &v(&["a", "", "b"]), &Rules::default()).unwrap();
        let kinds: Vec<Kind> = r.rows.iter().map(|r| r.k).collect();
        assert_eq!(kinds, vec![Kind::Same, Kind::Unimportant, Kind::Same]);
        let strict = Rules { ignore_blank_lines: false, ..Rules::default() };
        let r = diff_lines(&v(&["a", "b"]), &v(&["a", "", "b"]), &strict).unwrap();
        assert_eq!(r.rows[1].k, Kind::Right);
        assert_eq!(r.important, 1);
    }

    #[test]
    fn aligns_similar_lines_in_block() {
        let r = diff_lines(
            &v(&["start", "let alpha = 1;", "end"]),
            &v(&["start", "// new comment", "let alpha = 2;", "end"]),
            &Rules::default(),
        ).unwrap();
        let kinds: Vec<Kind> = r.rows.iter().map(|r| r.k).collect();
        assert_eq!(kinds, vec![Kind::Same, Kind::Right, Kind::Changed, Kind::Same]);
    }

    #[test]
    fn intraline_highlights_token() {
        let (l, r) = intraline("let x = 1;", "let x = 22;", &Rules::default());
        assert_eq!(l, vec![[8, 9]]);
        assert_eq!(r, vec![[8, 10]]);
    }

    #[test]
    fn replacements_make_differences_unimportant() {
        let rules = Rules {
            replacements: vec![
                Replacement { from: "colour".into(), to: "color".into(), regex: false },
                Replacement { from: r"v\d+".into(), to: "vN".into(), regex: true },
            ],
            ..Rules::default()
        };
        let r = diff_lines(&v(&["the colour", "api v1"]), &v(&["the color", "api v2"]), &rules).unwrap();
        let kinds: Vec<Kind> = r.rows.iter().map(|r| r.k).collect();
        assert_eq!(kinds, vec![Kind::Unimportant, Kind::Unimportant]);
        assert_eq!(r.important, 0);
        let plain = diff_lines(&v(&["the colour"]), &v(&["the color"]), &Rules::default()).unwrap();
        assert_eq!(plain.important, 1);
    }

    fn text_rule(rule: TextRule) -> Rules {
        Rules { text_rules: vec![rule], ..Rules::default() }
    }

    #[test]
    fn equivalent_tokens_are_case_sensitive_whole_tokens_by_default() {
        let rules = text_rule(TextRule::Tokens {
            id: "environment".into(),
            name: "Environment".into(),
            enabled: true,
            values: vec!["DEV".into(), "QAT01".into()],
            mode: TokenMatchMode::WholeToken,
            ignore_case: false,
        });
        let same = diff_lines(&v(&["env=DEV host=api"]), &v(&["env=QAT01 host=api"]), &rules).unwrap();
        assert_eq!(same.rows[0].k, Kind::Unimportant);
        let case_diff = diff_lines(&v(&["env=dev"]), &v(&["env=QAT01"]), &rules).unwrap();
        assert_eq!(case_diff.rows[0].k, Kind::Changed);
        let substring = diff_lines(&v(&["xDEV"]), &v(&["xQAT01"]), &rules).unwrap();
        assert_eq!(substring.rows[0].k, Kind::Changed);
    }

    #[test]
    fn regex_spans_do_not_hide_other_text_on_the_line() {
        let rules = text_rule(TextRule::Regex {
            id: "ip".into(),
            name: "IP addresses".into(),
            enabled: true,
            pattern: r"\d{1,3}(?:\.\d{1,3}){3}".into(),
            ignore_case: false,
        });
        let ip_only = diff_lines(&v(&["server 10.1.0.1"]), &v(&["server 10.2.0.2"]), &rules).unwrap();
        assert_eq!(ip_only.rows[0].k, Kind::Unimportant);
        let mixed = diff_lines(&v(&["server 10.1.0.1; mode=old"]), &v(&["server 10.2.0.2; mode=new"]), &rules).unwrap();
        assert_eq!(mixed.rows[0].k, Kind::Changed);
    }

    #[test]
    fn whole_line_rules_ignore_one_sided_lines_without_losing_source_indices() {
        let rules = text_rule(TextRule::Lines {
            id: "generated".into(),
            name: "Generated lines".into(),
            enabled: true,
            pattern: r"^# generated".into(),
            ignore_case: false,
        });
        let result = diff_lines(&v(&["before", "# generated by left", "after"]), &v(&["before", "after"]), &rules).unwrap();
        assert!(result.rows.iter().any(|row| row.l == Some(1) && row.r.is_none() && row.k == Kind::Unimportant));
        assert!(result.rows.iter().any(|row| row.l == Some(2) && row.r == Some(1) && row.k == Kind::Same));
        assert_eq!(result.important, 0);
        assert!(!result.identical);
    }

    #[test]
    fn inclusive_blocks_with_different_lengths_do_not_hide_later_changes() {
        let rules = text_rule(TextRule::Blocks {
            id: "generated".into(),
            name: "Generated section".into(),
            enabled: true,
            start_pattern: r"^# generated".into(),
            end_pattern: r"^# end".into(),
            ignore_case: false,
        });
        let result = diff_lines(
            &v(&["before", "# generated", "old", "# end", "setting=old"]),
            &v(&["before", "# generated", "one", "two", "# end", "setting=new"]),
            &rules,
        ).unwrap();
        assert!(result.rows.iter().filter(|row| (1..=3).contains(&row.l.unwrap_or(u32::MAX))).all(|row| row.k != Kind::Changed));
        assert!(result.rows.iter().any(|row| row.l == Some(4) && row.r == Some(5) && row.k == Kind::Changed));
        assert_eq!(result.important, 1);
    }

    #[test]
    fn malformed_regex_and_unmatched_block_markers_are_errors() {
        let invalid = text_rule(TextRule::Regex {
            id: "bad".into(),
            name: "Bad pattern".into(),
            enabled: true,
            pattern: "(?=unsupported)".into(),
            ignore_case: false,
        });
        assert!(diff_lines(&v(&["a"]), &v(&["b"]), &invalid).unwrap_err().contains("Bad pattern"));
        let block = text_rule(TextRule::Blocks {
            id: "block".into(),
            name: "Section".into(),
            enabled: true,
            start_pattern: "^BEGIN$".into(),
            end_pattern: "^END$".into(),
            ignore_case: false,
        });
        assert!(diff_lines(&v(&["BEGIN", "x"]), &v(&[""]), &block).unwrap_err().contains("left input at line 1"));
    }
}
