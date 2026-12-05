use super::xml_sanitize::collect_attrs;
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

/// Extracts root `<w:document>` attributes, `<w:body>` attributes, and final `<w:sectPr>` from `word/document.xml`.
pub struct ExtractedDocShellParts {
    pub doc_root_attrs: Vec<(String, String)>,
    pub body_attrs: Vec<(String, String)>,
    pub sect_pr_xml: String,
}

pub fn extract_document_shell_parts(doc_xml: &str) -> Result<ExtractedDocShellParts, String> {
    let mut reader = Reader::from_str(doc_xml);
    let mut buf = Vec::new();
    let mut doc_attrs = Vec::new();
    let mut body_attrs = Vec::new();
    let mut found_document = false;
    let mut in_body = false;
    let mut body_depth = 0usize;

    let mut capturing_sect = false;
    let mut sect_depth = 0usize;
    let mut sect_writer = Writer::new(Cursor::new(Vec::new()));
    let mut last_body_sect_pr: Option<String> = None;
    let mut last_ppr_sect_pr: Option<String> = None;

    loop {
        match reader
            .read_event_into(&mut buf)
            .map_err(|e| format!("word/document.xml 解析失败: {e}"))?
        {
            Event::Eof => break,
            Event::Start(ref e) => {
                let local = local_name_str(e.name().as_ref());
                if !found_document && local == "document" {
                    found_document = true;
                    doc_attrs = collect_attrs(e, true);
                } else if found_document && !in_body && local == "body" {
                    in_body = true;
                    body_depth = 0;
                    body_attrs = collect_attrs(e, true);
                } else if in_body {
                    if !capturing_sect && local == "sectPr" {
                        capturing_sect = true;
                        sect_depth = 1;
                        sect_writer = Writer::new(Cursor::new(Vec::new()));
                        sect_writer
                            .write_event(Event::Start(e.to_owned()))
                            .map_err(|err| err.to_string())?;
                    } else if capturing_sect {
                        sect_depth += 1;
                        sect_writer
                            .write_event(Event::Start(e.to_owned()))
                            .map_err(|err| err.to_string())?;
                    }
                    body_depth += 1;
                }
            }
            Event::Empty(ref e) => {
                if in_body {
                    let local = local_name_str(e.name().as_ref());
                    if !capturing_sect && local == "sectPr" {
                        let mut sw = Writer::new(Cursor::new(Vec::new()));
                        sw.write_event(Event::Empty(e.to_owned()))
                            .map_err(|err| err.to_string())?;
                        let raw =
                            String::from_utf8_lossy(&sw.into_inner().into_inner()).to_string();
                        if body_depth == 0 {
                            last_body_sect_pr = Some(raw);
                        } else {
                            last_ppr_sect_pr = Some(raw);
                        }
                    } else if capturing_sect {
                        sect_writer
                            .write_event(Event::Empty(e.to_owned()))
                            .map_err(|err| err.to_string())?;
                    }
                }
            }
            Event::End(ref e) => {
                let local = local_name_str(e.name().as_ref());
                if capturing_sect {
                    sect_writer
                        .write_event(Event::End(e.to_owned()))
                        .map_err(|err| err.to_string())?;
                    sect_depth = sect_depth.saturating_sub(1);
                    if sect_depth == 0 {
                        capturing_sect = false;
                        let raw =
                            String::from_utf8_lossy(sect_writer.get_ref().get_ref()).to_string();
                        if body_depth == 1 {
                            last_body_sect_pr = Some(raw);
                        } else {
                            last_ppr_sect_pr = Some(raw);
                        }
                    }
                }
                if in_body {
                    if body_depth == 0 && local == "body" {
                        in_body = false;
                    } else {
                        body_depth = body_depth.saturating_sub(1);
                    }
                }
            }
            Event::Text(ref t) if capturing_sect => {
                sect_writer
                    .write_event(Event::Text(t.to_owned()))
                    .map_err(|err| err.to_string())?;
            }
            _ => {}
        }
        buf.clear();
    }

    if !found_document {
        return Err("无效的 Word 模板：word/document.xml 缺少 <w:document> 根节点".to_string());
    }

    let sect_pr = last_body_sect_pr
        .or(last_ppr_sect_pr)
        .unwrap_or_else(|| {
            "<w:sectPr><w:pgSz w:w=\"11906\" w:h=\"16838\"/><w:pgMar w:top=\"1440\" w:right=\"1800\" w:bottom=\"1440\" w:left=\"1800\" w:header=\"851\" w:footer=\"992\" w:gutter=\"0\"/><w:docGrid w:linePitch=\"312\"/></w:sectPr>".to_string()
        });
    Ok(ExtractedDocShellParts {
        doc_root_attrs: doc_attrs,
        body_attrs,
        sect_pr_xml: sect_pr,
    })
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
