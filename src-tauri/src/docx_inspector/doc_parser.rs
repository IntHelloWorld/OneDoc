use super::doc_parser_para::DocParaParser;
use super::doc_parser_table::DocTableParser;
use super::header_footer::ParsedSectPr;
use super::numbering_parse::ParsedNumberingDef;
use super::office_math;
use super::outline::{default_fallback_spec, ParsedBodyElement, ParsedDocument};
use super::styles_xml::ParsedStylesSheet;
use super::theme::{parse_on_off_attr, ThemeInfo};
use crate::common::xml::{attr_val, local_name_str as local_name};
use crate::ooxml::spec::twips_to_mm;
use quick_xml::events::Event;
use quick_xml::NsReader;

pub(super) fn parse_document_xml(
    doc_xml: &str,
    styles: &ParsedStylesSheet,
    numbering: &ParsedNumberingDef,
    theme: &ThemeInfo,
    referenced_theme: &mut bool,
    equations: &mut super::equation_import::EquationImport<'_>,
    preserve_empty: bool,
) -> Result<ParsedDocument, String> {
    let mut reader = NsReader::from_str(doc_xml);
    let mut depth = 0usize;
    let mut math_boundary = office_math::Boundary::default();
    let mut inline_losses = super::inline_loss::InlineLosses::default();
    let mut buf = Vec::new();

    let mut elements: Vec<ParsedBodyElement> = Vec::new();
    let mut sections: Vec<ParsedSectPr> = Vec::new();
    let mut paras_in_current_section: usize = 0;
    let mut next_para_index: usize = 0;

    let mut del_depth: usize = 0;
    let mut txbx_depth: usize = 0;
    let mut fallback_depth: usize = 0;

    let mut in_sect_pr = false;
    let mut cur_sect = ParsedSectPr::default();

    let mut table_parser = DocTableParser::default();
    let mut para_parser = DocParaParser::new(preserve_empty);
    let fallback_spec = default_fallback_spec();

    loop {
        let xml_start = reader.buffer_position();
        match reader.read_event_into(&mut buf) {
            Ok(ref ev @ (Event::Start(ref e) | Event::Empty(ref e))) => {
                let is_start = matches!(ev, Event::Start(_));
                let local = local_name(e.name().as_ref());

                math_boundary.observe(&reader, e, depth)?;
                inline_losses.enter(depth, &local);
                equations.enter(&reader, e, depth, &local);
                depth += usize::from(is_start);
                if local == "del" && is_start {
                    del_depth += 1;
                    buf.clear();
                    continue;
                }
                if del_depth > 0 {
                    buf.clear();
                    continue;
                }
                if local == "txbxContent" && is_start {
                    txbx_depth += 1;
                    buf.clear();
                    continue;
                }
                if txbx_depth > 0 {
                    buf.clear();
                    continue;
                }
                if local == "Fallback" && is_start {
                    fallback_depth += 1;
                    buf.clear();
                    continue;
                }
                if fallback_depth > 0 {
                    buf.clear();
                    continue;
                }

                if local == "object"
                    && reader.resolve_element(e.name()).0
                        == quick_xml::name::ResolveResult::Bound(quick_xml::name::Namespace(
                            crate::ooxml::spec::W_NS.as_bytes(),
                        ))
                {
                    use super::inline_loss::Kind;
                    table_parser.unsupported_content();
                    depth -= usize::from(is_start);
                    let outcome = if is_start {
                        equations.read(
                            &mut reader,
                            xml_start,
                            e,
                            depth == 4 && para_parser.accepts_embedded_equation(),
                        )?
                    } else {
                        Err(Kind::EmbeddedObject)
                    };
                    match outcome {
                        Ok(run) => {
                            inline_losses.pending_legacy = true;
                            para_parser.push_equation(run);
                        }
                        Err(kind) => inline_losses.record(kind),
                    }
                    buf.clear();
                    continue;
                }

                if office_math::is_math(&reader, e, &local) {
                    table_parser.unsupported_content();
                    // The equation reader consumes the closing tag too. Its
                    // descendants must never enter the plain-text handlers.
                    depth -= usize::from(is_start);
                    let eligible = local == "oMath"
                        && math_boundary.accepts(depth)
                        && table_parser.tbl_depth == 0
                        && para_parser.accepts_equation();
                    let equation = if is_start {
                        office_math::read_equation(&mut reader, xml_start, eligible)?
                    } else {
                        None
                    };
                    match equation {
                        Some(run) => {
                            inline_losses.pending_native = true;
                            para_parser.push_equation(run);
                        }
                        None => inline_losses.omitted_math(),
                    }
                    buf.clear();
                    continue;
                }
                inline_losses.observe(&reader, e, &local)?;
                let tbl_depth = table_parser.tbl_depth;
                if local == "sectPr" && is_start && tbl_depth == 0 {
                    in_sect_pr = true;
                    cur_sect = ParsedSectPr {
                        para_count: paras_in_current_section,
                        ..Default::default()
                    };
                    buf.clear();
                    continue;
                }
                if in_sect_pr {
                    match local.as_str() {
                        "pgSz" => {
                            if let Some(w) = attr_val(e, "w:w").and_then(|v| v.parse::<f64>().ok())
                            {
                                if w > 0.0 {
                                    cur_sect.pg_w_mm = Some(twips_to_mm(w));
                                }
                            }
                            if let Some(h) = attr_val(e, "w:h").and_then(|v| v.parse::<f64>().ok())
                            {
                                if h > 0.0 {
                                    cur_sect.pg_h_mm = Some(twips_to_mm(h));
                                }
                            }
                        }
                        "pgMar" => {
                            if let Some(v) =
                                attr_val(e, "w:top").and_then(|v| v.parse::<f64>().ok())
                            {
                                cur_sect.margin_top_mm = Some(twips_to_mm(v));
                            }
                            if let Some(v) =
                                attr_val(e, "w:bottom").and_then(|v| v.parse::<f64>().ok())
                            {
                                cur_sect.margin_bottom_mm = Some(twips_to_mm(v));
                            }
                            if let Some(v) =
                                attr_val(e, "w:left").and_then(|v| v.parse::<f64>().ok())
                            {
                                cur_sect.margin_left_mm = Some(twips_to_mm(v));
                            }
                            if let Some(v) =
                                attr_val(e, "w:right").and_then(|v| v.parse::<f64>().ok())
                            {
                                cur_sect.margin_right_mm = Some(twips_to_mm(v));
                            }
                        }
                        "titlePg" => {
                            cur_sect.title_pg = parse_on_off_attr(e);
                        }
                        "headerReference" => {
                            let htype = attr_val(e, "w:type")
                                .unwrap_or_else(|| "default".to_string())
                                .to_ascii_lowercase();
                            if let Some(rid) = attr_val(e, "r:id").or_else(|| attr_val(e, "id")) {
                                cur_sect.header_refs.insert(htype, rid);
                            }
                        }
                        "footerReference" => {
                            let ftype = attr_val(e, "w:type")
                                .unwrap_or_else(|| "default".to_string())
                                .to_ascii_lowercase();
                            if let Some(rid) = attr_val(e, "r:id").or_else(|| attr_val(e, "id")) {
                                cur_sect.footer_refs.insert(ftype, rid);
                            }
                        }
                        _ => {}
                    }
                    buf.clear();
                    continue;
                }

                if local == "tbl" && is_start {
                    table_parser.enter_table();
                    buf.clear();
                    continue;
                }
                if table_parser.tbl_depth > 0 {
                    table_parser.handle_start_or_empty(
                        &local,
                        is_start,
                        e,
                        theme,
                        referenced_theme,
                        &mut inline_losses,
                    );
                    buf.clear();
                    continue;
                }

                para_parser.handle_start_or_empty(
                    &local,
                    is_start,
                    e,
                    theme,
                    referenced_theme,
                    &mut inline_losses,
                );
            }
            Ok(Event::Text(ref e)) => {
                if del_depth > 0 || txbx_depth > 0 || fallback_depth > 0 {
                    buf.clear();
                    continue;
                }
                if table_parser.tbl_depth > 0 {
                    let text = e
                        .unescape()
                        .map_err(|err| format!("表格文字转义无效：{err}"))?;
                    table_parser.handle_text(&text);
                } else if let Ok(txt) = e.unescape() {
                    para_parser.handle_text(&txt);
                }
            }
            Ok(Event::CData(ref e))
                if table_parser.tbl_depth > 0
                    && del_depth == 0
                    && txbx_depth == 0
                    && fallback_depth == 0 =>
            {
                let text = std::str::from_utf8(e.as_ref())
                    .map_err(|err| format!("表格文字无效：{err}"))?;
                table_parser.handle_text(text);
            }
            Ok(Event::End(ref e)) => {
                depth -= 1;
                let local = local_name(e.name().as_ref());
                if local == "del" && del_depth > 0 {
                    del_depth -= 1;
                    buf.clear();
                    continue;
                }
                if del_depth > 0 {
                    buf.clear();
                    continue;
                }
                if local == "txbxContent" && txbx_depth > 0 {
                    txbx_depth -= 1;
                    buf.clear();
                    continue;
                }
                if txbx_depth > 0 {
                    buf.clear();
                    continue;
                }
                if local == "Fallback" && fallback_depth > 0 {
                    fallback_depth -= 1;
                    buf.clear();
                    continue;
                }
                if fallback_depth > 0 {
                    buf.clear();
                    continue;
                }

                if in_sect_pr && local == "sectPr" {
                    in_sect_pr = false;
                    sections.push(std::mem::take(&mut cur_sect));
                    paras_in_current_section = 0;
                    buf.clear();
                    continue;
                }
                if in_sect_pr {
                    buf.clear();
                    continue;
                }

                if table_parser.tbl_depth > 0 {
                    let index = elements.len();
                    table_parser.handle_end(&local, &mut elements);
                    if depth == 2 && elements.len() > index {
                        inline_losses.record_anchor(index);
                    }
                    buf.clear();
                    continue;
                }

                let element_index = elements.len();
                para_parser.handle_end(
                    &local,
                    styles,
                    numbering,
                    theme,
                    &fallback_spec,
                    &mut elements,
                    &mut paras_in_current_section,
                    &mut next_para_index,
                );
                if local == "p" {
                    inline_losses.finish_paragraph(element_index, elements.get(element_index));
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("解析文档 XML 出错: {e}")),
            _ => {}
        }
        buf.clear();
    }

    Ok(ParsedDocument {
        elements,
        sections,
        inline_losses,
    })
}
