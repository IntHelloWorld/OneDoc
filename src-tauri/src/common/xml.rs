use quick_xml::events::BytesStart;

pub fn local_name_bytes(bytes: &[u8]) -> &[u8] {
    match bytes.iter().rposition(|&b| b == b':') {
        Some(pos) => &bytes[pos + 1..],
        None => bytes,
    }
}

pub fn local_name_str(name: &[u8]) -> String {
    let s = String::from_utf8_lossy(name);
    s.rsplit(':').next().unwrap_or(&s).to_string()
}

pub fn attr_val(e: &BytesStart<'_>, key: &str) -> Option<String> {
    let short_key = key.rsplit(':').next().unwrap_or(key);
    for attr in e.attributes().flatten() {
        let k = String::from_utf8_lossy(attr.key.as_ref());
        if k == key || k.rsplit(':').next() == Some(short_key) {
            return Some(String::from_utf8_lossy(&attr.value).to_string());
        }
    }
    None
}

fn is_valid_xml_char(ch: char) -> bool {
    matches!(
        ch as u32,
        0x09 | 0x0A | 0x0D | 0x20..=0xD7FF | 0xE000..=0xFFFD | 0x10000..=0x10FFFF
    )
}

pub fn escape_xml_text(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        if !is_valid_xml_char(ch) {
            continue;
        }
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            _ => out.push(ch),
        }
    }
    out
}

pub fn escape_xml_text_with_br(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        if !is_valid_xml_char(ch) {
            continue;
        }
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '\n' => out.push_str("<br/>"),
            '\r' => {}
            _ => out.push(ch),
        }
    }
    out
}

pub fn escape_xml_attr(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        if !is_valid_xml_char(ch) {
            continue;
        }
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

pub fn escape_cdata_content(s: &str) -> String {
    let filtered: String = s.chars().filter(|&c| is_valid_xml_char(c)).collect();
    filtered.replace("]]>", "]]]]><![CDATA[>")
}

pub fn escape_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

pub fn format_clean_f64(v: f64) -> String {
    if (v.fract()).abs() < 1e-6 {
        format!("{}", v.round() as i64)
    } else {
        let s = format!("{:.3}", v);
        s.trim_end_matches('0').trim_end_matches('.').to_string()
    }
}

/// Validates `<span color="...">` values aligned with TS `isSafeColorValue`:
/// `#RGB`, `#RRGGBB`, or 3-20 ASCII letter color names.
pub fn is_safe_color_value(raw: &str) -> bool {
    let c = raw.trim();
    if let Some(hex) = c.strip_prefix('#') {
        (hex.len() == 3 || hex.len() == 6) && hex.bytes().all(|b| b.is_ascii_hexdigit())
    } else {
        (3..=20).contains(&c.len()) && c.bytes().all(|b| b.is_ascii_alphabetic())
    }
}

pub use super::xml_runs::{
    advance_to_matching_end, emit_raw_seq_item, emit_unmatched_text_segment,
    extract_first_rpr_and_text, extract_single_attr, flatten_text_atoms, has_direct_block_child,
    parse_run_into_items_with, parse_seq_container_with, split_text_el,
    transform_paragraph_or_inline_branch_with, transform_xml_fragment_with, TextAtomSpan,
    XmlRunSeqItem,
};
