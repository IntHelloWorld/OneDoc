use crate::common::xml::{attr_val, escape_xml_attr, local_name_str};
use quick_xml::events::{BytesText, Event};
use quick_xml::{Reader, Writer};
use std::collections::HashSet;
use std::io::Cursor;

/// Sanitizes `word/fontTable.xml`, stripping `<w:embedRegular/Bold/Italic/BoldItalic>` `.odttf`
/// references while extracting all declared font names into `fonts`.
pub fn sanitize_font_table_xml(xml: &str) -> Result<(String, Vec<String>), String> {
    let mut reader = Reader::from_str(xml);
    let mut writer = Writer::new(Cursor::new(Vec::new()));
    let mut buf = Vec::new();
    let mut fonts = Vec::new();
    let mut seen = HashSet::new();
    let mut skip_depth = 0usize;

    loop {
        match reader
            .read_event_into(&mut buf)
            .map_err(|e| format!("fontTable.xml 解析失败: {e}"))?
        {
            Event::Eof => break,
            Event::Start(ref e) => {
                if skip_depth > 0 {
                    skip_depth += 1;
                    buf.clear();
                    continue;
                }
                let local = local_name_str(e.name().as_ref());
                if matches!(
                    local.as_str(),
                    "embedRegular" | "embedBold" | "embedItalic" | "embedBoldItalic"
                ) {
                    skip_depth = 1;
                    buf.clear();
                    continue;
                }
                if local == "font" {
                    if let Some(name) = attr_val(e, "w:name") {
                        let clean = name.trim().to_string();
                        if !clean.is_empty() && seen.insert(clean.clone()) {
                            fonts.push(clean);
                        }
                    }
                }
                writer
                    .write_event(Event::Start(e.to_owned()))
                    .map_err(|err| err.to_string())?;
            }
            Event::Empty(ref e) => {
                if skip_depth > 0 {
                    buf.clear();
                    continue;
                }
                let local = local_name_str(e.name().as_ref());
                if matches!(
                    local.as_str(),
                    "embedRegular" | "embedBold" | "embedItalic" | "embedBoldItalic"
                ) {
                    buf.clear();
                    continue;
                }
                if local == "font" {
                    if let Some(name) = attr_val(e, "w:name") {
                        let clean = name.trim().to_string();
                        if !clean.is_empty() && seen.insert(clean.clone()) {
                            fonts.push(clean);
                        }
                    }
                }
                writer
                    .write_event(Event::Empty(e.to_owned()))
                    .map_err(|err| err.to_string())?;
            }
            Event::End(ref e) => {
                if skip_depth > 0 {
                    skip_depth -= 1;
                    buf.clear();
                    continue;
                }
                writer
                    .write_event(Event::End(e.to_owned()))
                    .map_err(|err| err.to_string())?;
            }
            Event::Decl(_) => {
                writer
                    .write_event(Event::Text(BytesText::from_escaped(
                        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>",
                    )))
                    .map_err(|err| err.to_string())?;
            }
            Event::Text(ref t) => {
                if skip_depth == 0 {
                    writer
                        .write_event(Event::Text(t.to_owned()))
                        .map_err(|err| err.to_string())?;
                }
            }
            other => {
                if skip_depth == 0 {
                    writer
                        .write_event(other.into_owned())
                        .map_err(|err| err.to_string())?;
                }
            }
        }
        buf.clear();
    }

    let out = String::from_utf8(writer.into_inner().into_inner())
        .map_err(|e| format!("fontTable.xml UTF-8 编码错误: {e}"))?;
    Ok((out, fonts))
}

pub fn format_open_tag(name: &str, attrs: &[(String, String)]) -> String {
    let mut s = String::with_capacity(name.len() + attrs.len() * 24 + 2);
    s.push('<');
    s.push_str(name);
    for (k, v) in attrs {
        s.push(' ');
        s.push_str(k);
        s.push_str("=\"");
        s.push_str(&escape_xml_attr(v));
        s.push('"');
    }
    s.push('>');
    s
}
