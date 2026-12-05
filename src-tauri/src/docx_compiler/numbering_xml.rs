use crate::models::{StyleProfile, TextStyleSpec};
use crate::ooxml::color::clean_hex;
use crate::ooxml::spec::{map_align, W_NS};
use crate::ooxml::xml_writer::{
    end_el, finish_writer, new_writer, start_el, write_empty, write_text_el, write_xml_decl,
};
use quick_xml::Writer;
use std::io::Cursor;

pub(super) fn build_numbering_xml(
    body: &TextStyleSpec,
    ordered_list_count: usize,
) -> Result<Vec<u8>, String> {
    let mut w = new_writer();
    write_xml_decl(&mut w)?;
    start_el(&mut w, "w:numbering", &[("xmlns:w", W_NS)])?;

    // abstractNum 0: bullet list
    start_el(&mut w, "w:abstractNum", &[("w:abstractNumId", "0")])?;
    write_empty(&mut w, "w:multiLevelType", &[("w:val", "singleLevel")])?;
    start_el(&mut w, "w:lvl", &[("w:ilvl", "0")])?;
    write_empty(&mut w, "w:start", &[("w:val", "1")])?;
    write_empty(&mut w, "w:numFmt", &[("w:val", "bullet")])?;
    write_empty(&mut w, "w:lvlText", &[("w:val", "•")])?;
    write_empty(&mut w, "w:lvlJc", &[("w:val", "left")])?;
    start_el(&mut w, "w:pPr", &[])?;
    write_empty(&mut w, "w:ind", &[("w:left", "420"), ("w:hanging", "260")])?;
    end_el(&mut w, "w:pPr")?;
    start_el(&mut w, "w:rPr", &[])?;
    write_empty(
        &mut w,
        "w:rFonts",
        &[
            ("w:ascii", &body.font_en),
            ("w:hAnsi", &body.font_en),
            ("w:eastAsia", &body.font_zh),
            ("w:hint", "default"),
        ],
    )?;
    end_el(&mut w, "w:rPr")?;
    end_el(&mut w, "w:lvl")?;
    end_el(&mut w, "w:abstractNum")?;

    // abstractNum 1: decimal list
    start_el(&mut w, "w:abstractNum", &[("w:abstractNumId", "1")])?;
    write_empty(&mut w, "w:multiLevelType", &[("w:val", "singleLevel")])?;
    start_el(&mut w, "w:lvl", &[("w:ilvl", "0")])?;
    write_empty(&mut w, "w:start", &[("w:val", "1")])?;
    write_empty(&mut w, "w:numFmt", &[("w:val", "decimal")])?;
    write_empty(&mut w, "w:lvlText", &[("w:val", "%1.")])?;
    write_empty(&mut w, "w:lvlJc", &[("w:val", "left")])?;
    start_el(&mut w, "w:pPr", &[])?;
    write_empty(&mut w, "w:ind", &[("w:left", "420"), ("w:hanging", "280")])?;
    end_el(&mut w, "w:pPr")?;
    end_el(&mut w, "w:lvl")?;
    end_el(&mut w, "w:abstractNum")?;

    // Concrete bullet num instance (numId="1")
    start_el(&mut w, "w:num", &[("w:numId", "1")])?;
    write_empty(&mut w, "w:abstractNumId", &[("w:val", "0")])?;
    end_el(&mut w, "w:num")?;

    // Concrete ordered num instances (numId="2", "3", ...), each explicitly restarting at 1
    let ordered_instances = ordered_list_count.max(1);
    for idx in 0..ordered_instances {
        let num_id = (2 + idx).to_string();
        start_el(&mut w, "w:num", &[("w:numId", &num_id)])?;
        write_empty(&mut w, "w:abstractNumId", &[("w:val", "1")])?;
        start_el(&mut w, "w:lvlOverride", &[("w:ilvl", "0")])?;
        write_empty(&mut w, "w:startOverride", &[("w:val", "1")])?;
        end_el(&mut w, "w:lvlOverride")?;
        end_el(&mut w, "w:num")?;
    }

    end_el(&mut w, "w:numbering")?;
    finish_writer(w)
}

pub(super) fn build_header_xml_with_text(
    style: &StyleProfile,
    text: Option<&str>,
) -> Result<Vec<u8>, String> {
    let mut w = new_writer();
    write_xml_decl(&mut w)?;
    start_el(&mut w, "w:hdr", &[("xmlns:w", W_NS)])?;

    let hf = &style.header_footer;
    let effective_text = text.map(str::trim).filter(|s| !s.is_empty());
    if let Some(hdr_text) = effective_text {
        start_el(&mut w, "w:p", &[])?;
        start_el(&mut w, "w:pPr", &[])?;
        if hf.header_border_bottom {
            start_el(&mut w, "w:pBdr", &[])?;
            let b_color = clean_hex(&style.colors.border, "CBD5E1");
            write_empty(
                &mut w,
                "w:bottom",
                &[
                    ("w:val", "single"),
                    ("w:sz", "4"),
                    ("w:space", "4"),
                    ("w:color", &b_color),
                ],
            )?;
            end_el(&mut w, "w:pBdr")?;
        }
        write_empty(&mut w, "w:jc", &[("w:val", "right")])?;
        end_el(&mut w, "w:pPr")?;

        start_el(&mut w, "w:r", &[])?;
        start_el(&mut w, "w:rPr", &[])?;
        write_empty(
            &mut w,
            "w:rFonts",
            &[
                ("w:ascii", &style.typography.body.font_en),
                ("w:hAnsi", &style.typography.body.font_en),
                ("w:eastAsia", &style.typography.body.font_zh),
            ],
        )?;
        let color = clean_hex(&style.colors.muted, "64748B");
        write_empty(&mut w, "w:color", &[("w:val", &color)])?;
        write_empty(&mut w, "w:sz", &[("w:val", "18")])?;
        write_empty(&mut w, "w:szCs", &[("w:val", "18")])?;
        end_el(&mut w, "w:rPr")?;
        write_text_el(&mut w, "w:t", &[("xml:space", "preserve")], hdr_text)?;
        end_el(&mut w, "w:r")?;
        end_el(&mut w, "w:p")?;
    } else {
        start_el(&mut w, "w:p", &[])?;
        end_el(&mut w, "w:p")?;
    }

    end_el(&mut w, "w:hdr")?;
    finish_writer(w)
}

fn write_field_code(
    w: &mut Writer<Cursor<Vec<u8>>>,
    instr: &str,
    placeholder: &str,
    font_zh: &str,
    font_en: &str,
    color: &str,
) -> Result<(), String> {
    let write_rpr = |w: &mut Writer<Cursor<Vec<u8>>>| -> Result<(), String> {
        start_el(w, "w:rPr", &[])?;
        write_empty(
            w,
            "w:rFonts",
            &[
                ("w:ascii", font_en),
                ("w:hAnsi", font_en),
                ("w:eastAsia", font_zh),
            ],
        )?;
        write_empty(w, "w:color", &[("w:val", color)])?;
        write_empty(w, "w:sz", &[("w:val", "18")])?;
        write_empty(w, "w:szCs", &[("w:val", "18")])?;
        end_el(w, "w:rPr")
    };

    start_el(w, "w:r", &[])?;
    write_rpr(w)?;
    write_empty(w, "w:fldChar", &[("w:fldCharType", "begin")])?;
    end_el(w, "w:r")?;

    start_el(w, "w:r", &[])?;
    write_rpr(w)?;
    write_text_el(w, "w:instrText", &[("xml:space", "preserve")], instr)?;
    end_el(w, "w:r")?;

    start_el(w, "w:r", &[])?;
    write_rpr(w)?;
    write_empty(w, "w:fldChar", &[("w:fldCharType", "separate")])?;
    end_el(w, "w:r")?;

    start_el(w, "w:r", &[])?;
    write_rpr(w)?;
    write_text_el(w, "w:t", &[], placeholder)?;
    end_el(w, "w:r")?;

    start_el(w, "w:r", &[])?;
    write_rpr(w)?;
    write_empty(w, "w:fldChar", &[("w:fldCharType", "end")])?;
    end_el(w, "w:r")
}

fn write_footer_text_run(
    w: &mut Writer<Cursor<Vec<u8>>>,
    text: &str,
    font_zh: &str,
    font_en: &str,
    color: &str,
) -> Result<(), String> {
    start_el(w, "w:r", &[])?;
    start_el(w, "w:rPr", &[])?;
    write_empty(
        w,
        "w:rFonts",
        &[
            ("w:ascii", font_en),
            ("w:hAnsi", font_en),
            ("w:eastAsia", font_zh),
        ],
    )?;
    write_empty(w, "w:color", &[("w:val", color)])?;
    write_empty(w, "w:sz", &[("w:val", "18")])?;
    write_empty(w, "w:szCs", &[("w:val", "18")])?;
    end_el(w, "w:rPr")?;
    write_text_el(w, "w:t", &[("xml:space", "preserve")], text)?;
    end_el(w, "w:r")
}

pub(super) fn build_footer_xml_with_opts(
    style: &StyleProfile,
    text: Option<&str>,
    show_page_number: bool,
) -> Result<Vec<u8>, String> {
    let mut w = new_writer();
    write_xml_decl(&mut w)?;
    start_el(&mut w, "w:ftr", &[("xmlns:w", W_NS)])?;

    let hf = &style.header_footer;
    let font_zh = &style.typography.body.font_zh;
    let font_en = &style.typography.body.font_en;
    let color = clean_hex(&style.colors.muted, "64748B");
    let effective_text = text.map(str::trim).filter(|s| !s.is_empty());

    if show_page_number || effective_text.is_some() {
        start_el(&mut w, "w:p", &[])?;
        start_el(&mut w, "w:pPr", &[])?;
        write_empty(
            &mut w,
            "w:jc",
            &[("w:val", map_align(&hf.page_number_align))],
        )?;
        end_el(&mut w, "w:pPr")?;

        if let Some(ftr_text) = effective_text {
            write_footer_text_run(&mut w, ftr_text, font_zh, font_en, &color)?;
            if show_page_number {
                write_footer_text_run(&mut w, "    ", font_zh, font_en, &color)?;
            }
        }

        if show_page_number {
            match hf.page_number_format.as_str() {
                "dash" => {
                    write_footer_text_run(&mut w, "— ", font_zh, font_en, &color)?;
                    write_field_code(&mut w, " PAGE ", "1", font_zh, font_en, &color)?;
                    write_footer_text_run(&mut w, " —", font_zh, font_en, &color)?;
                }
                "of_total" => {
                    write_field_code(&mut w, " PAGE ", "1", font_zh, font_en, &color)?;
                    write_footer_text_run(&mut w, " / ", font_zh, font_en, &color)?;
                    write_field_code(&mut w, " NUMPAGES ", "1", font_zh, font_en, &color)?;
                }
                _ => {
                    write_field_code(&mut w, " PAGE ", "1", font_zh, font_en, &color)?;
                }
            }
        }
        end_el(&mut w, "w:p")?;
    } else {
        start_el(&mut w, "w:p", &[])?;
        end_el(&mut w, "w:p")?;
    }

    end_el(&mut w, "w:ftr")?;
    finish_writer(w)
}
