use crate::models::{
    DocBlock, DocDocument, HeadingNumbering, StyleProfile, TextRun, TextStyleSpec,
};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use quick_xml::events::{BytesDecl, BytesEnd, BytesStart, BytesText, Event};
use quick_xml::Writer;
use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File};
use std::io::{Cursor, Write};
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

const W_NS: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R_NS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const WP_NS: &str = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
const A_NS: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const PIC_NS: &str = "http://schemas.openxmlformats.org/drawingml/2006/picture";

const REL_STYLES: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles";
const REL_NUMBERING: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering";
const REL_HEADER: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/header";
const REL_FOOTER: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer";
const REL_SETTINGS: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings";
const REL_IMAGE: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image";

const CT_DOCUMENT: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
const CT_STYLES: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml";
const CT_NUMBERING: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml";
const CT_HEADER: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml";
const CT_FOOTER: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml";
const CT_SETTINGS: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml";

fn mm_to_twips(mm: f64) -> i64 {
    (mm * 56.6929133858).round() as i64
}

fn pt_to_twips(pt: f64) -> i64 {
    (pt * 20.0).round() as i64
}

fn pt_to_half_pt(pt: f64) -> i64 {
    (pt * 2.0).round() as i64
}

fn pt_to_eighth_pt(pt: f64) -> i64 {
    (pt * 8.0).round() as i64
}

fn clean_hex(hex: &str, fallback: &str) -> String {
    let trimmed = hex.trim().trim_start_matches('#');
    if trimmed.len() == 6 && trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
        trimmed.to_uppercase()
    } else if trimmed.len() == 3 && trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
        trimmed
            .chars()
            .flat_map(|c| [c, c])
            .collect::<String>()
            .to_uppercase()
    } else {
        fallback.to_string()
    }
}

fn has_visible_color(hex: &str) -> bool {
    let t = hex.trim();
    !t.is_empty() && !t.eq_ignore_ascii_case("transparent") && !t.eq_ignore_ascii_case("none")
}

fn map_align(align: &str) -> &'static str {
    match align.to_lowercase().as_str() {
        "center" => "center",
        "right" => "right",
        "justify" | "both" => "both",
        _ => "left",
    }
}

pub fn to_chinese_numeral(num: usize) -> String {
    if num == 0 {
        return "零".to_string();
    }
    const DIGITS: [&str; 10] = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
    if num <= 9 {
        return DIGITS[num].to_string();
    }
    if num < 20 {
        return format!("十{}", DIGITS[num - 10]);
    }
    if num < 100 {
        let tens = num / 10;
        let ones = num % 10;
        return format!("{}十{}", DIGITS[tens], DIGITS[ones]);
    }
    if num < 1000 {
        let hundreds = num / 100;
        let rem = num % 100;
        if rem == 0 {
            return format!("{}百", DIGITS[hundreds]);
        }
        let tens = rem / 10;
        let ones = rem % 10;
        if tens == 0 {
            return format!("{}百零{}", DIGITS[hundreds], DIGITS[ones]);
        }
        return format!("{}百{}十{}", DIGITS[hundreds], DIGITS[tens], DIGITS[ones]);
    }
    num.to_string()
}

pub fn format_heading_number(
    level: u8,
    counters: &[usize; 4],
    numbering: &HeadingNumbering,
) -> String {
    if !numbering.enabled {
        return String::new();
    }
    let pattern = match level {
        1 => &numbering.h1_pattern,
        2 => &numbering.h2_pattern,
        3 => &numbering.h3_pattern,
        _ => &numbering.h4_pattern,
    };
    if pattern.trim().is_empty() {
        return String::new();
    }
    let out = pattern
        .replace("{n1}", &counters[0].to_string())
        .replace("{n2}", &counters[1].to_string())
        .replace("{n3}", &counters[2].to_string())
        .replace("{n4}", &counters[3].to_string())
        .replace("{zh1}", &to_chinese_numeral(counters[0]))
        .replace("{zh2}", &to_chinese_numeral(counters[1]))
        .replace("{zh3}", &to_chinese_numeral(counters[2]))
        .replace("{zh4}", &to_chinese_numeral(counters[3]));
    out
}

fn new_writer() -> Writer<Cursor<Vec<u8>>> {
    Writer::new(Cursor::new(Vec::new()))
}

fn finish_writer(writer: Writer<Cursor<Vec<u8>>>) -> Result<Vec<u8>, String> {
    Ok(writer.into_inner().into_inner())
}

fn write_xml_decl(w: &mut Writer<Cursor<Vec<u8>>>) -> Result<(), String> {
    w.write_event(Event::Decl(BytesDecl::new(
        "1.0",
        Some("UTF-8"),
        Some("yes"),
    )))
    .map_err(|e| e.to_string())
}

fn write_empty(
    w: &mut Writer<Cursor<Vec<u8>>>,
    tag: &str,
    attrs: &[(&str, &str)],
) -> Result<(), String> {
    let mut el = BytesStart::new(tag);
    for (k, v) in attrs {
        el.push_attribute((*k, *v));
    }
    w.write_event(Event::Empty(el)).map_err(|e| e.to_string())
}

fn write_text_el(
    w: &mut Writer<Cursor<Vec<u8>>>,
    tag: &str,
    attrs: &[(&str, &str)],
    text: &str,
) -> Result<(), String> {
    let mut el = BytesStart::new(tag);
    for (k, v) in attrs {
        el.push_attribute((*k, *v));
    }
    w.write_event(Event::Start(el)).map_err(|e| e.to_string())?;
    w.write_event(Event::Text(BytesText::new(text)))
        .map_err(|e| e.to_string())?;
    w.write_event(Event::End(BytesEnd::new(tag)))
        .map_err(|e| e.to_string())
}

fn start_el(
    w: &mut Writer<Cursor<Vec<u8>>>,
    tag: &str,
    attrs: &[(&str, &str)],
) -> Result<(), String> {
    let mut el = BytesStart::new(tag);
    for (k, v) in attrs {
        el.push_attribute((*k, *v));
    }
    w.write_event(Event::Start(el)).map_err(|e| e.to_string())
}

fn end_el(w: &mut Writer<Cursor<Vec<u8>>>, tag: &str) -> Result<(), String> {
    w.write_event(Event::End(BytesEnd::new(tag)))
        .map_err(|e| e.to_string())
}

fn write_rpr_from_spec(
    w: &mut Writer<Cursor<Vec<u8>>>,
    spec: &TextStyleSpec,
    override_bold: Option<bool>,
    override_italic: Option<bool>,
    override_underline: Option<bool>,
    override_color: Option<&str>,
    is_code: bool,
) -> Result<(), String> {
    start_el(w, "w:rPr", &[])?;
    let font_en = if is_code { "Consolas" } else { &spec.font_en };
    let font_zh = if is_code {
        &spec.font_zh
    } else {
        &spec.font_zh
    };
    write_empty(
        w,
        "w:rFonts",
        &[
            ("w:ascii", font_en),
            ("w:hAnsi", font_en),
            ("w:eastAsia", font_zh),
            ("w:cs", font_en),
        ],
    )?;

    let bold = override_bold.unwrap_or(spec.bold);
    if bold {
        write_empty(w, "w:b", &[])?;
        write_empty(w, "w:bCs", &[])?;
    } else if override_bold == Some(false) {
        write_empty(w, "w:b", &[("w:val", "0")])?;
    }

    let italic = override_italic.unwrap_or(spec.italic);
    if italic {
        write_empty(w, "w:i", &[])?;
        write_empty(w, "w:iCs", &[])?;
    }

    if override_underline == Some(true) {
        write_empty(w, "w:u", &[("w:val", "single")])?;
    }

    let color_hex = override_color
        .map(|c| clean_hex(c, "1E293B"))
        .unwrap_or_else(|| clean_hex(&spec.color, "1E293B"));
    write_empty(w, "w:color", &[("w:val", &color_hex)])?;

    let sz_pt = if is_code {
        (spec.size_pt - 1.0).max(8.5)
    } else {
        spec.size_pt
    };
    let half_pt = pt_to_half_pt(sz_pt).to_string();
    write_empty(w, "w:sz", &[("w:val", &half_pt)])?;
    write_empty(w, "w:szCs", &[("w:val", &half_pt)])?;

    if is_code {
        write_empty(
            w,
            "w:shd",
            &[
                ("w:val", "clear"),
                ("w:color", "auto"),
                ("w:fill", "F1F5F9"),
            ],
        )?;
    }
    end_el(w, "w:rPr")
}

fn write_ppr_from_spec(
    w: &mut Writer<Cursor<Vec<u8>>>,
    spec: &TextStyleSpec,
    style_id: Option<&str>,
    override_indent: Option<bool>,
    override_align: Option<&str>,
) -> Result<(), String> {
    start_el(w, "w:pPr", &[])?;
    if let Some(sid) = style_id {
        write_empty(w, "w:pStyle", &[("w:val", sid)])?;
    }
    if spec.keep_with_next.unwrap_or(false) {
        write_empty(w, "w:keepNext", &[])?;
        write_empty(w, "w:keepLines", &[])?;
    }

    if spec.border_bottom.unwrap_or(false) {
        start_el(w, "w:pBdr", &[])?;
        write_empty(
            w,
            "w:bottom",
            &[
                ("w:val", "single"),
                ("w:sz", "6"),
                ("w:space", "4"),
                ("w:color", "CBD5E1"),
            ],
        )?;
        end_el(w, "w:pBdr")?;
    }

    if let Some(bg) = &spec.background_color {
        if has_visible_color(bg) {
            let fill = clean_hex(bg, "F8FAFC");
            write_empty(
                w,
                "w:shd",
                &[("w:val", "clear"), ("w:color", "auto"), ("w:fill", &fill)],
            )?;
        }
    }

    let before = pt_to_twips(spec.space_before_pt).to_string();
    let after = pt_to_twips(spec.space_after_pt).to_string();
    if spec.line_spacing_rule == "exact" {
        let line = pt_to_twips(spec.line_spacing_value).to_string();
        write_empty(
            w,
            "w:spacing",
            &[
                ("w:before", &before),
                ("w:after", &after),
                ("w:line", &line),
                ("w:lineRule", "exact"),
            ],
        )?;
    } else {
        let line = (spec.line_spacing_value * 240.0).round() as i64;
        let line_str = line.max(240).to_string();
        write_empty(
            w,
            "w:spacing",
            &[
                ("w:before", &before),
                ("w:after", &after),
                ("w:line", &line_str),
                ("w:lineRule", "auto"),
            ],
        )?;
    }

    let effective_indent = match override_indent {
        Some(false) => 0.0,
        Some(true) => {
            if spec.first_line_indent_chars > 0.0 {
                spec.first_line_indent_chars
            } else {
                2.0
            }
        }
        None => spec.first_line_indent_chars,
    };
    if effective_indent > 0.0 {
        let chars_val = (effective_indent * 100.0).round() as i64;
        let twips_val = pt_to_twips(effective_indent * spec.size_pt);
        let chars_s = chars_val.to_string();
        let twips_s = twips_val.to_string();
        write_empty(
            w,
            "w:ind",
            &[("w:firstLineChars", &chars_s), ("w:firstLine", &twips_s)],
        )?;
    } else if override_indent == Some(false) {
        write_empty(
            w,
            "w:ind",
            &[("w:firstLineChars", "0"), ("w:firstLine", "0")],
        )?;
    }

    let jc = map_align(override_align.unwrap_or(&spec.align));
    write_empty(w, "w:jc", &[("w:val", jc)])?;
    end_el(w, "w:pPr")
}

fn write_run(
    w: &mut Writer<Cursor<Vec<u8>>>,
    spec: &TextStyleSpec,
    run: &TextRun,
) -> Result<(), String> {
    start_el(w, "w:r", &[])?;
    write_rpr_from_spec(
        w,
        spec,
        run.bold,
        run.italic,
        run.underline,
        run.color.as_deref(),
        run.code.unwrap_or(false),
    )?;
    // Handle embedded newlines cleanly as <w:br/>
    let parts: Vec<&str> = run.text.split('\n').collect();
    for (idx, part) in parts.iter().enumerate() {
        if idx > 0 {
            write_empty(w, "w:br", &[])?;
        }
        write_text_el(w, "w:t", &[("xml:space", "preserve")], part)?;
    }
    end_el(w, "w:r")
}

struct PackageManifest {
    rels: Vec<(String, String, String)>,
    part_overrides: Vec<(String, String)>,
    image_exts: BTreeMap<String, String>,
    extra_entries: Vec<(String, Vec<u8>)>,
    header_cache: HashMap<Vec<u8>, String>,
    footer_cache: HashMap<Vec<u8>, String>,
    next_rid: usize,
    next_header_num: usize,
    next_footer_num: usize,
    next_image_num: usize,
}

impl PackageManifest {
    fn new() -> Self {
        Self {
            rels: vec![
                (
                    "rId1".to_string(),
                    REL_STYLES.to_string(),
                    "styles.xml".to_string(),
                ),
                (
                    "rId2".to_string(),
                    REL_NUMBERING.to_string(),
                    "numbering.xml".to_string(),
                ),
            ],
            part_overrides: vec![
                ("/word/document.xml".to_string(), CT_DOCUMENT.to_string()),
                ("/word/styles.xml".to_string(), CT_STYLES.to_string()),
                ("/word/numbering.xml".to_string(), CT_NUMBERING.to_string()),
            ],
            image_exts: BTreeMap::new(),
            extra_entries: Vec::new(),
            header_cache: HashMap::new(),
            footer_cache: HashMap::new(),
            next_rid: 3,
            next_header_num: 1,
            next_footer_num: 1,
            next_image_num: 1,
        }
    }

    fn alloc_rid(&mut self) -> String {
        let rid = format!("rId{}", self.next_rid);
        self.next_rid += 1;
        rid
    }

    fn add_header(&mut self, xml: Vec<u8>) -> String {
        if let Some(existing_rid) = self.header_cache.get(&xml) {
            return existing_rid.clone();
        }
        let num = self.next_header_num;
        self.next_header_num += 1;
        let filename = format!("header{}.xml", num);
        let part_name = format!("/word/{}", filename);
        let zip_path = format!("word/{}", filename);
        let rid = self.alloc_rid();
        self.rels
            .push((rid.clone(), REL_HEADER.to_string(), filename));
        self.part_overrides.push((part_name, CT_HEADER.to_string()));
        self.extra_entries.push((zip_path, xml.clone()));
        self.header_cache.insert(xml, rid.clone());
        rid
    }

    fn add_footer(&mut self, xml: Vec<u8>) -> String {
        if let Some(existing_rid) = self.footer_cache.get(&xml) {
            return existing_rid.clone();
        }
        let num = self.next_footer_num;
        self.next_footer_num += 1;
        let filename = format!("footer{}.xml", num);
        let part_name = format!("/word/{}", filename);
        let zip_path = format!("word/{}", filename);
        let rid = self.alloc_rid();
        self.rels
            .push((rid.clone(), REL_FOOTER.to_string(), filename));
        self.part_overrides.push((part_name, CT_FOOTER.to_string()));
        self.extra_entries.push((zip_path, xml.clone()));
        self.footer_cache.insert(xml, rid.clone());
        rid
    }

    fn add_image(&mut self, bytes: Vec<u8>, ext: &str, mime: &str) -> (String, String) {
        let num = self.next_image_num;
        self.next_image_num += 1;
        let filename = format!("image{}.{}", num, ext);
        let target = format!("media/{}", filename);
        let zip_path = format!("word/{}", target);
        let rid = self.alloc_rid();
        self.image_exts
            .entry(ext.to_string())
            .or_insert_with(|| mime.to_string());
        self.rels.push((rid.clone(), REL_IMAGE.to_string(), target));
        self.extra_entries.push((zip_path, bytes));
        (rid, filename)
    }

    fn add_settings(&mut self, xml: Vec<u8>) {
        let rid = self.alloc_rid();
        self.rels
            .push((rid, REL_SETTINGS.to_string(), "settings.xml".to_string()));
        self.part_overrides
            .push(("/word/settings.xml".to_string(), CT_SETTINGS.to_string()));
        self.extra_entries
            .push(("word/settings.xml".to_string(), xml));
    }
}

fn build_content_types(manifest: &PackageManifest) -> Result<Vec<u8>, String> {
    let mut w = new_writer();
    write_xml_decl(&mut w)?;
    start_el(
        &mut w,
        "Types",
        &[(
            "xmlns",
            "http://schemas.openxmlformats.org/package/2006/content-types",
        )],
    )?;
    write_empty(
        &mut w,
        "Default",
        &[
            ("Extension", "rels"),
            (
                "ContentType",
                "application/vnd.openxmlformats-package.relationships+xml",
            ),
        ],
    )?;
    write_empty(
        &mut w,
        "Default",
        &[("Extension", "xml"), ("ContentType", "application/xml")],
    )?;
    for (ext, mime) in &manifest.image_exts {
        write_empty(
            &mut w,
            "Default",
            &[("Extension", ext.as_str()), ("ContentType", mime.as_str())],
        )?;
    }
    for (part_name, content_type) in &manifest.part_overrides {
        write_empty(
            &mut w,
            "Override",
            &[
                ("PartName", part_name.as_str()),
                ("ContentType", content_type.as_str()),
            ],
        )?;
    }
    end_el(&mut w, "Types")?;
    finish_writer(w)
}

fn build_root_rels() -> Result<Vec<u8>, String> {
    let mut w = new_writer();
    write_xml_decl(&mut w)?;
    start_el(
        &mut w,
        "Relationships",
        &[(
            "xmlns",
            "http://schemas.openxmlformats.org/package/2006/relationships",
        )],
    )?;
    write_empty(
        &mut w,
        "Relationship",
        &[
            ("Id", "rId1"),
            (
                "Type",
                "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument",
            ),
            ("Target", "word/document.xml"),
        ],
    )?;
    end_el(&mut w, "Relationships")?;
    finish_writer(w)
}

fn build_document_rels(manifest: &PackageManifest) -> Result<Vec<u8>, String> {
    let mut w = new_writer();
    write_xml_decl(&mut w)?;
    start_el(
        &mut w,
        "Relationships",
        &[(
            "xmlns",
            "http://schemas.openxmlformats.org/package/2006/relationships",
        )],
    )?;
    for (id, rel_type, target) in &manifest.rels {
        write_empty(
            &mut w,
            "Relationship",
            &[
                ("Id", id.as_str()),
                ("Type", rel_type.as_str()),
                ("Target", target.as_str()),
            ],
        )?;
    }
    end_el(&mut w, "Relationships")?;
    finish_writer(w)
}

fn build_settings_xml(update_fields: bool, even_and_odd_headers: bool) -> Result<Vec<u8>, String> {
    let mut w = new_writer();
    write_xml_decl(&mut w)?;
    start_el(&mut w, "w:settings", &[("xmlns:w", W_NS)])?;
    if even_and_odd_headers {
        write_empty(&mut w, "w:evenAndOddHeaders", &[])?;
    }
    if update_fields {
        write_empty(&mut w, "w:updateFields", &[("w:val", "true")])?;
    }
    end_el(&mut w, "w:settings")?;
    finish_writer(w)
}

fn write_style_definition(
    w: &mut Writer<Cursor<Vec<u8>>>,
    style_id: &str,
    name: &str,
    is_default: bool,
    based_on: Option<&str>,
    outline_lvl: Option<u8>,
    spec: &TextStyleSpec,
) -> Result<(), String> {
    let mut attrs = vec![("w:type", "paragraph"), ("w:styleId", style_id)];
    if is_default {
        attrs.push(("w:default", "1"));
    }
    start_el(w, "w:style", &attrs)?;
    write_empty(w, "w:name", &[("w:val", name)])?;
    if let Some(base) = based_on {
        write_empty(w, "w:basedOn", &[("w:val", base)])?;
    }
    if outline_lvl.is_some() {
        write_empty(w, "w:next", &[("w:val", "Normal")])?;
    }
    write_empty(w, "w:qFormat", &[])?;

    start_el(w, "w:pPr", &[])?;
    if let Some(lvl) = outline_lvl {
        let lvl_str = lvl.to_string();
        write_empty(w, "w:outlineLvl", &[("w:val", &lvl_str)])?;
    }
    if spec.keep_with_next.unwrap_or(false) {
        write_empty(w, "w:keepNext", &[])?;
        write_empty(w, "w:keepLines", &[])?;
    }
    let before = pt_to_twips(spec.space_before_pt).to_string();
    let after = pt_to_twips(spec.space_after_pt).to_string();
    if spec.line_spacing_rule == "exact" {
        let line = pt_to_twips(spec.line_spacing_value).to_string();
        write_empty(
            w,
            "w:spacing",
            &[
                ("w:before", &before),
                ("w:after", &after),
                ("w:line", &line),
                ("w:lineRule", "exact"),
            ],
        )?;
    } else {
        let line = ((spec.line_spacing_value * 240.0).round() as i64)
            .max(240)
            .to_string();
        write_empty(
            w,
            "w:spacing",
            &[
                ("w:before", &before),
                ("w:after", &after),
                ("w:line", &line),
                ("w:lineRule", "auto"),
            ],
        )?;
    }
    if spec.first_line_indent_chars > 0.0 {
        let chars_val = ((spec.first_line_indent_chars * 100.0).round() as i64).to_string();
        let twips_val = pt_to_twips(spec.first_line_indent_chars * spec.size_pt).to_string();
        write_empty(
            w,
            "w:ind",
            &[
                ("w:firstLineChars", &chars_val),
                ("w:firstLine", &twips_val),
            ],
        )?;
    }
    write_empty(w, "w:jc", &[("w:val", map_align(&spec.align))])?;
    end_el(w, "w:pPr")?;

    write_rpr_from_spec(w, spec, None, None, None, None, false)?;
    end_el(w, "w:style")
}

fn build_styles_xml(style: &StyleProfile) -> Result<Vec<u8>, String> {
    let mut w = new_writer();
    write_xml_decl(&mut w)?;
    start_el(&mut w, "w:styles", &[("xmlns:w", W_NS)])?;

    // DocDefaults
    start_el(&mut w, "w:docDefaults", &[])?;
    start_el(&mut w, "w:rPrDefault", &[])?;
    write_rpr_from_spec(
        &mut w,
        &style.typography.body,
        None,
        None,
        None,
        None,
        false,
    )?;
    end_el(&mut w, "w:rPrDefault")?;
    start_el(&mut w, "w:pPrDefault", &[])?;
    start_el(&mut w, "w:pPr", &[])?;
    write_empty(
        &mut w,
        "w:spacing",
        &[("w:after", "0"), ("w:line", "240"), ("w:lineRule", "auto")],
    )?;
    end_el(&mut w, "w:pPr")?;
    end_el(&mut w, "w:pPrDefault")?;
    end_el(&mut w, "w:docDefaults")?;

    write_style_definition(
        &mut w,
        "Normal",
        "Normal",
        true,
        None,
        None,
        &style.typography.body,
    )?;
    write_style_definition(
        &mut w,
        "OneDocTitle",
        "Title",
        false,
        Some("Normal"),
        None,
        &style.typography.title,
    )?;
    write_style_definition(
        &mut w,
        "OneDocSubtitle",
        "Subtitle",
        false,
        Some("Normal"),
        None,
        &style.typography.subtitle,
    )?;
    write_style_definition(
        &mut w,
        "Heading1",
        "heading 1",
        false,
        Some("Normal"),
        Some(0),
        &style.typography.h1,
    )?;
    write_style_definition(
        &mut w,
        "Heading2",
        "heading 2",
        false,
        Some("Normal"),
        Some(1),
        &style.typography.h2,
    )?;
    write_style_definition(
        &mut w,
        "Heading3",
        "heading 3",
        false,
        Some("Normal"),
        Some(2),
        &style.typography.h3,
    )?;
    write_style_definition(
        &mut w,
        "Heading4",
        "heading 4",
        false,
        Some("Normal"),
        Some(3),
        &style.typography.h4,
    )?;
    write_style_definition(
        &mut w,
        "OneDocQuote",
        "Quote",
        false,
        Some("Normal"),
        None,
        &style.typography.quote,
    )?;
    write_style_definition(
        &mut w,
        "OneDocCaption",
        "Caption",
        false,
        Some("Normal"),
        None,
        &style.typography.caption,
    )?;

    end_el(&mut w, "w:styles")?;
    finish_writer(w)
}

fn build_numbering_xml(body: &TextStyleSpec, ordered_list_count: usize) -> Result<Vec<u8>, String> {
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

fn build_header_xml_with_text(style: &StyleProfile, text: Option<&str>) -> Result<Vec<u8>, String> {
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

fn build_footer_xml_with_opts(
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

fn parse_inline_markdown_runs(input: &str) -> Vec<TextRun> {
    if input.is_empty() {
        return vec![TextRun::plain("")];
    }
    let mut runs = Vec::new();
    let mut plain_buf = String::new();
    let mut i = 0usize;

    let flush_plain = |buf: &mut String, out: &mut Vec<TextRun>| {
        if !buf.is_empty() {
            out.push(TextRun::plain(std::mem::take(buf)));
        }
    };

    while i < input.len() {
        let rest = &input[i..];
        if rest.starts_with("***") {
            if let Some(end) = rest[3..].find("***") {
                if end > 0 {
                    flush_plain(&mut plain_buf, &mut runs);
                    runs.push(TextRun {
                        text: rest[3..3 + end].to_string(),
                        bold: Some(true),
                        italic: Some(true),
                        underline: None,
                        code: None,
                        color: None,
                    });
                    i += 3 + end + 3;
                    continue;
                }
            }
        }
        if rest.starts_with("**") {
            if let Some(end) = rest[2..].find("**") {
                if end > 0 {
                    flush_plain(&mut plain_buf, &mut runs);
                    runs.push(TextRun {
                        text: rest[2..2 + end].to_string(),
                        bold: Some(true),
                        italic: None,
                        underline: None,
                        code: None,
                        color: None,
                    });
                    i += 2 + end + 2;
                    continue;
                }
            }
        }
        if rest.starts_with('*') {
            if let Some(end) = rest[1..].find('*') {
                if end > 0 {
                    flush_plain(&mut plain_buf, &mut runs);
                    runs.push(TextRun {
                        text: rest[1..1 + end].to_string(),
                        bold: None,
                        italic: Some(true),
                        underline: None,
                        code: None,
                        color: None,
                    });
                    i += 1 + end + 1;
                    continue;
                }
            }
        }
        if rest.starts_with('`') {
            if let Some(end) = rest[1..].find('`') {
                if end > 0 {
                    flush_plain(&mut plain_buf, &mut runs);
                    runs.push(TextRun {
                        text: rest[1..1 + end].to_string(),
                        bold: None,
                        italic: None,
                        underline: None,
                        code: Some(true),
                        color: None,
                    });
                    i += 1 + end + 1;
                    continue;
                }
            }
        }
        if rest.starts_with("<u>") {
            if let Some(end) = rest[3..].find("</u>") {
                if end > 0 {
                    flush_plain(&mut plain_buf, &mut runs);
                    runs.push(TextRun {
                        text: rest[3..3 + end].to_string(),
                        bold: None,
                        italic: None,
                        underline: Some(true),
                        code: None,
                        color: None,
                    });
                    i += 3 + end + 4;
                    continue;
                }
            }
        }

        if let Some(ch) = rest.chars().next() {
            plain_buf.push(ch);
            i += ch.len_utf8();
        } else {
            break;
        }
    }

    flush_plain(&mut plain_buf, &mut runs);
    if runs.is_empty() {
        runs.push(TextRun::plain(input));
    }
    runs
}

fn compute_col_twips(content_twips: i64, col_count: usize, col_widths: Option<&[f64]>) -> Vec<i64> {
    if col_count <= 1 {
        return vec![content_twips.max(400)];
    }

    if let Some(raw_weights) = col_widths {
        let positives: Vec<f64> = raw_weights
            .iter()
            .copied()
            .filter(|w| w.is_finite() && *w > 0.0)
            .collect();
        if !positives.is_empty() {
            let avg = positives.iter().sum::<f64>() / positives.len() as f64;
            let weights: Vec<f64> = (0..col_count)
                .map(|c| {
                    raw_weights
                        .get(c)
                        .copied()
                        .filter(|w| w.is_finite() && *w > 0.0)
                        .unwrap_or(avg)
                })
                .collect();
            let total_w = weights.iter().sum::<f64>().max(1e-6);
            let min_col = 300i64.min(content_twips / col_count as i64).max(1);
            let mut widths = Vec::with_capacity(col_count);
            let mut remaining = content_twips;
            for (idx, w) in weights.iter().enumerate() {
                if idx + 1 == col_count {
                    widths.push(remaining.max(min_col));
                } else {
                    let cols_left = (col_count - 1 - idx) as i64;
                    let max_allowed = (remaining - min_col * cols_left).max(min_col);
                    let ideal = ((content_twips as f64) * (*w / total_w)).round() as i64;
                    let chosen = ideal.clamp(min_col, max_allowed);
                    widths.push(chosen);
                    remaining -= chosen;
                }
            }
            return widths;
        }
    }

    let base = content_twips / col_count as i64;
    let rem = content_twips % col_count as i64;
    (0..col_count)
        .map(|i| base + if (i as i64) < rem { 1 } else { 0 })
        .collect()
}

fn sniff_image_format(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    if bytes.len() >= 8 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n" {
        return Some(("png", "image/png"));
    }
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return Some(("jpg", "image/jpeg"));
    }
    if bytes.len() >= 6 && (&bytes[0..6] == b"GIF87a" || &bytes[0..6] == b"GIF89a") {
        return Some(("gif", "image/gif"));
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some(("webp", "image/webp"));
    }
    if bytes.len() >= 2 && &bytes[0..2] == b"BM" {
        return Some(("bmp", "image/bmp"));
    }
    None
}

fn parse_image_dimensions(bytes: &[u8]) -> (u32, u32) {
    // PNG IHDR
    if bytes.len() >= 24 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n" && &bytes[12..16] == b"IHDR" {
        let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        if w > 0 && h > 0 {
            return (w, h);
        }
    }

    // GIF logical screen descriptor
    if bytes.len() >= 10 && (&bytes[0..6] == b"GIF87a" || &bytes[0..6] == b"GIF89a") {
        let w = u16::from_le_bytes([bytes[6], bytes[7]]) as u32;
        let h = u16::from_le_bytes([bytes[8], bytes[9]]) as u32;
        if w > 0 && h > 0 {
            return (w, h);
        }
    }

    // JPEG SOF markers
    if bytes.len() >= 4 && bytes[0] == 0xFF && bytes[1] == 0xD8 {
        let mut pos = 2usize;
        while pos < bytes.len() {
            if bytes[pos] != 0xFF {
                pos += 1;
                continue;
            }
            while pos < bytes.len() && bytes[pos] == 0xFF {
                pos += 1;
            }
            if pos >= bytes.len() {
                break;
            }
            let marker = bytes[pos];
            pos += 1;
            if marker == 0xD8 || marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
                continue;
            }
            if marker == 0xD9 || marker == 0xDA {
                break;
            }
            if pos + 2 > bytes.len() {
                break;
            }
            let seg_len = u16::from_be_bytes([bytes[pos], bytes[pos + 1]]) as usize;
            if seg_len < 2 || pos + seg_len > bytes.len() {
                break;
            }
            if matches!(marker, 0xC0..=0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF)
                && seg_len >= 7
            {
                let h = u16::from_be_bytes([bytes[pos + 3], bytes[pos + 4]]) as u32;
                let w = u16::from_be_bytes([bytes[pos + 5], bytes[pos + 6]]) as u32;
                if w > 0 && h > 0 {
                    return (w, h);
                }
            }
            pos += seg_len;
        }
    }

    // WebP (VP8 / VP8L / VP8X)
    if bytes.len() >= 16 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        let mut pos = 12usize;
        while pos + 8 <= bytes.len() {
            let fourcc = &bytes[pos..pos + 4];
            let chunk_size = u32::from_le_bytes([
                bytes[pos + 4],
                bytes[pos + 5],
                bytes[pos + 6],
                bytes[pos + 7],
            ]) as usize;
            let data_start = pos + 8;
            let data_end = data_start.saturating_add(chunk_size).min(bytes.len());
            let chunk = &bytes[data_start..data_end];
            if fourcc == b"VP8X" && chunk.len() >= 10 {
                let w =
                    1 + (chunk[4] as u32 | ((chunk[5] as u32) << 8) | ((chunk[6] as u32) << 16));
                let h =
                    1 + (chunk[7] as u32 | ((chunk[8] as u32) << 8) | ((chunk[9] as u32) << 16));
                if w > 0 && h > 0 {
                    return (w, h);
                }
            } else if fourcc == b"VP8 "
                && chunk.len() >= 10
                && chunk[3] == 0x9D
                && chunk[4] == 0x01
                && chunk[5] == 0x2A
            {
                let w = (u16::from_le_bytes([chunk[6], chunk[7]]) & 0x3FFF) as u32;
                let h = (u16::from_le_bytes([chunk[8], chunk[9]]) & 0x3FFF) as u32;
                if w > 0 && h > 0 {
                    return (w, h);
                }
            } else if fourcc == b"VP8L" && chunk.len() >= 5 && chunk[0] == 0x2F {
                let bits = u32::from_le_bytes([chunk[1], chunk[2], chunk[3], chunk[4]]);
                let w = (bits & 0x3FFF) + 1;
                let h = ((bits >> 14) & 0x3FFF) + 1;
                if w > 0 && h > 0 {
                    return (w, h);
                }
            }
            let padded = chunk_size.saturating_add(chunk_size & 1);
            let next = data_start.saturating_add(padded);
            if next <= pos {
                break;
            }
            pos = next;
        }
    }

    // BMP (BITMAPCOREHEADER 12-byte or BITMAPINFOHEADER+ >= 40-byte DIB header)
    if bytes.len() >= 22 && &bytes[0..2] == b"BM" {
        let dib_size = u32::from_le_bytes([bytes[14], bytes[15], bytes[16], bytes[17]]);
        if dib_size == 12 {
            let w = u16::from_le_bytes([bytes[18], bytes[19]]) as u32;
            let h = u16::from_le_bytes([bytes[20], bytes[21]]) as u32;
            if w > 0 && h > 0 {
                return (w, h);
            }
        } else if dib_size >= 40 && bytes.len() >= 26 {
            let w_raw = i32::from_le_bytes([bytes[18], bytes[19], bytes[20], bytes[21]]);
            let h_raw = i32::from_le_bytes([bytes[22], bytes[23], bytes[24], bytes[25]]);
            if w_raw > 0 && h_raw != 0 {
                return (w_raw as u32, h_raw.unsigned_abs());
            }
        }
    }

    (640, 400)
}

fn resolve_image_source(
    src: &str,
    _base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
) -> Result<(Vec<u8>, &'static str, &'static str), String> {
    use crate::od_format::{classify_safe_img_src, ImageSrcKind};

    match classify_safe_img_src(src)? {
        ImageSrcKind::Empty => Err("图片源路径为空".to_string()),
        ImageSrcKind::HttpUrl(_) => Err("暂不支持直接嵌入远程 HTTP 图片".to_string()),
        ImageSrcKind::Asset(norm_key) | ImageSrcKind::LegacyAsset(norm_key) => {
            let assets = extra_assets
                .ok_or_else(|| format!("未提供 .od 内嵌资源映射，无法加载: {norm_key}"))?;
            let bytes = assets
                .get(&norm_key)
                .ok_or_else(|| format!("未在 .od 内嵌资源中找到图片: {norm_key}"))?;
            let (ext, mime) = sniff_image_format(bytes)
                .ok_or_else(|| format!("无法识别内嵌资源图片格式: {norm_key}"))?;
            Ok((bytes.clone(), ext, mime))
        }
        ImageSrcKind::RasterDataUri(uri) => {
            let lower = uri.to_ascii_lowercase();
            let marker = ";base64,";
            let idx = lower
                .find(marker)
                .ok_or_else(|| "仅支持 base64 编码的 data URI 图片".to_string())?;
            let subtype = lower["data:image/".len()..idx]
                .split(';')
                .next()
                .unwrap_or("png")
                .trim();
            let payload: String = uri[idx + marker.len()..]
                .chars()
                .filter(|c| !c.is_ascii_whitespace())
                .collect();
            let bytes = STANDARD
                .decode(payload)
                .map_err(|e| format!("图片 Base64 解码失败: {e}"))?;
            if bytes.len() > 20 * 1024 * 1024 {
                return Err("单张图片大小超过 20MB 限制".to_string());
            }
            let (ext, mime) = match subtype {
                "png" => ("png", "image/png"),
                "jpeg" | "jpg" => ("jpg", "image/jpeg"),
                "gif" => ("gif", "image/gif"),
                "webp" => ("webp", "image/webp"),
                "bmp" => ("bmp", "image/bmp"),
                _ => sniff_image_format(&bytes)
                    .ok_or_else(|| format!("不支持的 data URI 图片格式: {subtype}"))?,
            };
            Ok((bytes, ext, mime))
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn write_image_block(
    w: &mut Writer<Cursor<Vec<u8>>>,
    style: &StyleProfile,
    manifest: &mut PackageManifest,
    next_doc_pr_id: &mut usize,
    base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
    content_w_mm: f64,
    content_h_mm: f64,
    src: &str,
    alt: Option<&str>,
    caption: Option<&str>,
    width_mm: Option<f64>,
    align: Option<&str>,
) -> Result<(), String> {
    let align_val = map_align(align.unwrap_or("center"));

    match resolve_image_source(src, base_dir, extra_assets) {
        Ok((bytes, ext, mime)) => {
            let (px_w, px_h) = parse_image_dimensions(&bytes);
            let max_w_emu = (content_w_mm.max(20.0) * 36000.0).round() as i64;
            let max_h_emu = (content_h_mm.max(20.0) * 36000.0).round() as i64;

            let desired_cx = match width_mm {
                Some(mm) if mm.is_finite() && mm > 0.0 => (mm * 36000.0).round() as i64,
                _ => ((px_w as f64) * 9525.0).round() as i64,
            };
            let mut cx = desired_cx.max(36000).min(max_w_emu);
            let mut cy = ((cx as f64) * (px_h.max(1) as f64) / (px_w.max(1) as f64)).round() as i64;
            cy = cy.max(36000);
            if cy > max_h_emu && max_h_emu > 36000 {
                let scale = (max_h_emu as f64) / (cy as f64);
                cy = max_h_emu;
                cx = ((cx as f64) * scale).round() as i64;
                cx = cx.max(36000);
            }

            let doc_pr_id = *next_doc_pr_id;
            *next_doc_pr_id += 1;
            let (rid, filename) = manifest.add_image(bytes, ext, mime);
            let doc_pr_id_s = doc_pr_id.to_string();
            let cx_s = cx.to_string();
            let cy_s = cy.to_string();
            let descr = alt.unwrap_or("");
            let shape_name = format!("Image {}", doc_pr_id);

            start_el(w, "w:p", &[])?;
            start_el(w, "w:pPr", &[])?;
            write_empty(w, "w:pStyle", &[("w:val", "Normal")])?;
            write_empty(
                w,
                "w:spacing",
                &[
                    ("w:before", "120"),
                    ("w:after", "120"),
                    ("w:line", "240"),
                    ("w:lineRule", "auto"),
                ],
            )?;
            write_empty(
                w,
                "w:ind",
                &[("w:firstLineChars", "0"), ("w:firstLine", "0")],
            )?;
            write_empty(w, "w:jc", &[("w:val", align_val)])?;
            end_el(w, "w:pPr")?;

            start_el(w, "w:r", &[])?;
            start_el(w, "w:drawing", &[])?;
            start_el(
                w,
                "wp:inline",
                &[
                    ("distT", "0"),
                    ("distB", "0"),
                    ("distL", "0"),
                    ("distR", "0"),
                ],
            )?;
            write_empty(w, "wp:extent", &[("cx", &cx_s), ("cy", &cy_s)])?;
            write_empty(
                w,
                "wp:effectExtent",
                &[("l", "0"), ("t", "0"), ("r", "0"), ("b", "0")],
            )?;
            write_empty(
                w,
                "wp:docPr",
                &[
                    ("id", &doc_pr_id_s),
                    ("name", &shape_name),
                    ("descr", descr),
                ],
            )?;
            start_el(w, "wp:cNvGraphicFramePr", &[])?;
            write_empty(
                w,
                "a:graphicFrameLocks",
                &[("xmlns:a", A_NS), ("noChangeAspect", "1")],
            )?;
            end_el(w, "wp:cNvGraphicFramePr")?;

            start_el(w, "a:graphic", &[("xmlns:a", A_NS)])?;
            start_el(
                w,
                "a:graphicData",
                &[(
                    "uri",
                    "http://schemas.openxmlformats.org/drawingml/2006/picture",
                )],
            )?;
            start_el(w, "pic:pic", &[("xmlns:pic", PIC_NS)])?;
            start_el(w, "pic:nvPicPr", &[])?;
            write_empty(
                w,
                "pic:cNvPr",
                &[("id", &doc_pr_id_s), ("name", &filename), ("descr", descr)],
            )?;
            write_empty(w, "pic:cNvPicPr", &[])?;
            end_el(w, "pic:nvPicPr")?;

            start_el(w, "pic:blipFill", &[])?;
            write_empty(w, "a:blip", &[("r:embed", &rid)])?;
            start_el(w, "a:stretch", &[])?;
            write_empty(w, "a:fillRect", &[])?;
            end_el(w, "a:stretch")?;
            end_el(w, "pic:blipFill")?;

            start_el(w, "pic:spPr", &[])?;
            start_el(w, "a:xfrm", &[])?;
            write_empty(w, "a:off", &[("x", "0"), ("y", "0")])?;
            write_empty(w, "a:ext", &[("cx", &cx_s), ("cy", &cy_s)])?;
            end_el(w, "a:xfrm")?;
            start_el(w, "a:prstGeom", &[("prst", "rect")])?;
            write_empty(w, "a:avLst", &[])?;
            end_el(w, "a:prstGeom")?;
            end_el(w, "pic:spPr")?;

            end_el(w, "pic:pic")?;
            end_el(w, "a:graphicData")?;
            end_el(w, "a:graphic")?;
            end_el(w, "wp:inline")?;
            end_el(w, "w:drawing")?;
            end_el(w, "w:r")?;
            end_el(w, "w:p")?;
        }
        Err(reason) => {
            let label = alt.filter(|s| !s.trim().is_empty()).unwrap_or(src);
            start_el(w, "w:p", &[])?;
            write_ppr_from_spec(
                w,
                &style.typography.caption,
                Some("Normal"),
                Some(false),
                Some(align_val),
            )?;
            let mut run = TextRun::plain(format!("[图片未加载: {} ({})]", label, reason));
            run.color = Some(style.colors.muted.clone());
            write_run(w, &style.typography.caption, &run)?;
            end_el(w, "w:p")?;
        }
    }

    if let Some(cap) = caption {
        if !cap.trim().is_empty() {
            start_el(w, "w:p", &[])?;
            write_ppr_from_spec(
                w,
                &style.typography.caption,
                Some("OneDocCaption"),
                Some(false),
                None,
            )?;
            write_run(w, &style.typography.caption, &TextRun::plain(cap))?;
            end_el(w, "w:p")?;
        }
    }

    Ok(())
}

fn resolve_heading_display_text(text: &str, num_prefix: Option<&str>) -> String {
    // 编译期永不自动注入标题编号；`style.numbering.enabled` 仅作为 AI/Lint/重排的规范管理开关。
    match num_prefix {
        Some(prefix) if !prefix.is_empty() => format!("{}{}", prefix, text),
        _ => text.to_string(),
    }
}

struct HeadingPreview {
    level: u8,
    display_text: String,
    approx_page: usize,
}

fn scan_document_outline(doc: &DocDocument) -> (Vec<HeadingPreview>, usize, bool) {
    let mut previews = Vec::new();
    let mut ordered_list_count = 0usize;
    let mut has_toc = false;
    let mut approx_page = 1usize;
    let mut line_budget = 0usize;

    for block in &doc.blocks {
        match block {
            DocBlock::Heading {
                level,
                text,
                num_prefix,
                ..
            } => {
                let lvl = (*level).clamp(1, 4);
                let display_text = resolve_heading_display_text(text, num_prefix.as_deref());
                previews.push(HeadingPreview {
                    level: lvl,
                    display_text,
                    approx_page,
                });
                line_budget += 2;
            }
            DocBlock::List { ordered, items, .. } => {
                if *ordered {
                    ordered_list_count += 1;
                }
                line_budget += items.len().max(1);
            }
            DocBlock::Toc { .. } => {
                has_toc = true;
                line_budget += 4;
            }
            DocBlock::PageBreak { .. } | DocBlock::SectionBreak { .. } => {
                approx_page += 1;
                line_budget = 0;
            }
            DocBlock::Table { rows, .. } => {
                line_budget += rows.len() + 3;
            }
            DocBlock::Paragraph { runs, .. } => {
                let chars: usize = runs.iter().map(|r| r.text.chars().count()).sum();
                line_budget += (chars / 36).max(1);
            }
            DocBlock::Image { .. } => {
                line_budget += 10;
            }
            DocBlock::CodeBlock { code, .. } => {
                line_budget += code.lines().count().max(2);
            }
            _ => {
                line_budget += 2;
            }
        }
        if line_budget >= 32 {
            approx_page += line_budget / 32;
            line_budget %= 32;
        }
    }

    (previews, ordered_list_count, has_toc)
}

fn write_toc_block(
    w: &mut Writer<Cursor<Vec<u8>>>,
    style: &StyleProfile,
    content_twips: i64,
    title: Option<&str>,
    max_level: Option<u8>,
    heading_previews: &[HeadingPreview],
) -> Result<(), String> {
    let max_lvl = max_level.unwrap_or(3).clamp(1, 4);
    let toc_title = title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("目录");

    // TOC heading paragraph (styled cleanly using Normal so it isn't included inside TOC itself)
    let mut title_spec = style.typography.h1.clone();
    title_spec.first_line_indent_chars = 0.0;
    title_spec.space_before_pt = 12.0;
    title_spec.space_after_pt = 8.0;
    start_el(w, "w:p", &[])?;
    write_ppr_from_spec(w, &title_spec, Some("Normal"), Some(false), None)?;
    write_run(w, &title_spec, &TextRun::plain(toc_title))?;
    end_el(w, "w:p")?;

    // Field begin + instruction + separate
    let instr = format!(" TOC \\o \"1-{}\" \\h \\z \\u ", max_lvl);
    start_el(w, "w:p", &[])?;
    start_el(w, "w:pPr", &[])?;
    write_empty(w, "w:pStyle", &[("w:val", "Normal")])?;
    write_empty(
        w,
        "w:ind",
        &[("w:firstLineChars", "0"), ("w:firstLine", "0")],
    )?;
    write_empty(
        w,
        "w:spacing",
        &[("w:before", "0"), ("w:after", "0"), ("w:line", "240")],
    )?;
    end_el(w, "w:pPr")?;
    start_el(w, "w:r", &[])?;
    write_empty(
        w,
        "w:fldChar",
        &[("w:fldCharType", "begin"), ("w:dirty", "true")],
    )?;
    end_el(w, "w:r")?;
    start_el(w, "w:r", &[])?;
    {
        let mut el = BytesStart::new("w:instrText");
        el.push_attribute(("xml:space", "preserve"));
        w.write_event(Event::Start(el)).map_err(|e| e.to_string())?;
        w.write_event(Event::Text(BytesText::from_escaped(&instr)))
            .map_err(|e| e.to_string())?;
        w.write_event(Event::End(BytesEnd::new("w:instrText")))
            .map_err(|e| e.to_string())?;
    }
    end_el(w, "w:r")?;
    start_el(w, "w:r", &[])?;
    write_empty(w, "w:fldChar", &[("w:fldCharType", "separate")])?;
    end_el(w, "w:r")?;
    end_el(w, "w:p")?;

    // Pre-populated static heading preview lines
    let filtered: Vec<&HeadingPreview> = heading_previews
        .iter()
        .filter(|h| h.level <= max_lvl)
        .collect();
    let tab_pos = content_twips.max(2000).to_string();
    let mut toc_item_spec = style.typography.body.clone();
    toc_item_spec.first_line_indent_chars = 0.0;
    toc_item_spec.size_pt = toc_item_spec.size_pt.min(11.5);

    if filtered.is_empty() {
        start_el(w, "w:p", &[])?;
        write_ppr_from_spec(w, &toc_item_spec, Some("Normal"), Some(false), Some("left"))?;
        let mut r = TextRun::plain("（在 Word 中更新域即可刷新目录页码）");
        r.color = Some(style.colors.muted.clone());
        write_run(w, &toc_item_spec, &r)?;
        end_el(w, "w:p")?;
    } else {
        for h in filtered {
            let left_ind = ((h.level.saturating_sub(1)) as i64 * 320).to_string();
            start_el(w, "w:p", &[])?;
            start_el(w, "w:pPr", &[])?;
            write_empty(w, "w:pStyle", &[("w:val", "Normal")])?;
            start_el(w, "w:tabs", &[])?;
            write_empty(
                w,
                "w:tab",
                &[("w:val", "right"), ("w:leader", "dot"), ("w:pos", &tab_pos)],
            )?;
            end_el(w, "w:tabs")?;
            write_empty(
                w,
                "w:spacing",
                &[
                    ("w:before", "40"),
                    ("w:after", "60"),
                    ("w:line", "280"),
                    ("w:lineRule", "auto"),
                ],
            )?;
            write_empty(
                w,
                "w:ind",
                &[
                    ("w:left", &left_ind),
                    ("w:firstLineChars", "0"),
                    ("w:firstLine", "0"),
                ],
            )?;
            write_empty(w, "w:jc", &[("w:val", "left")])?;
            end_el(w, "w:pPr")?;

            let mut title_run = TextRun::plain(&h.display_text);
            if h.level == 1 {
                title_run.bold = Some(true);
            }
            write_run(w, &toc_item_spec, &title_run)?;

            start_el(w, "w:r", &[])?;
            write_rpr_from_spec(w, &toc_item_spec, None, None, None, None, false)?;
            write_empty(w, "w:tab", &[])?;
            end_el(w, "w:r")?;

            let page_str = h.approx_page.to_string();
            write_run(w, &toc_item_spec, &TextRun::plain(&page_str))?;
            end_el(w, "w:p")?;
        }
    }

    // Field end paragraph
    start_el(w, "w:p", &[])?;
    start_el(w, "w:pPr", &[])?;
    write_empty(
        w,
        "w:spacing",
        &[("w:before", "0"), ("w:after", "140"), ("w:line", "240")],
    )?;
    end_el(w, "w:pPr")?;
    start_el(w, "w:r", &[])?;
    write_empty(w, "w:fldChar", &[("w:fldCharType", "end")])?;
    end_el(w, "w:r")?;
    end_el(w, "w:p")
}

#[allow(clippy::too_many_arguments)]
fn write_table_block(
    w: &mut Writer<Cursor<Vec<u8>>>,
    style: &StyleProfile,
    content_twips: i64,
    caption: Option<&str>,
    headers: &[String],
    rows: &[Vec<String>],
    col_widths: Option<&[f64]>,
    col_aligns: Option<&[String]>,
    header_runs: Option<&[Vec<TextRun>]>,
    row_runs: Option<&[Vec<Vec<TextRun>>]>,
) -> Result<(), String> {
    if let Some(cap) = caption {
        if !cap.trim().is_empty() {
            start_el(w, "w:p", &[])?;
            write_ppr_from_spec(
                w,
                &style.typography.caption,
                Some("OneDocCaption"),
                None,
                None,
            )?;
            write_run(w, &style.typography.caption, &TextRun::plain(cap))?;
            end_el(w, "w:p")?;
        }
    }

    let hr_cols = header_runs.map(|hr| hr.len()).unwrap_or(0);
    let r_cols = rows.iter().map(|r| r.len()).max().unwrap_or(0);
    let rr_cols = row_runs
        .map(|rr| rr.iter().map(|r| r.len()).max().unwrap_or(0))
        .unwrap_or(0);
    let col_count = headers.len().max(hr_cols).max(r_cols).max(rr_cols).max(1);

    let effective_content_twips = content_twips.max(2000);
    let col_twips = compute_col_twips(effective_content_twips, col_count, col_widths);
    let total_w_str = effective_content_twips.to_string();

    let tbl_spec = &style.table;
    let border_hex = clean_hex(&tbl_spec.border_color, "CBD5E1");
    let mode = tbl_spec.style.as_str();

    start_el(w, "w:tbl", &[])?;
    start_el(w, "w:tblPr", &[])?;
    write_empty(w, "w:tblW", &[("w:w", &total_w_str), ("w:type", "dxa")])?;
    write_empty(w, "w:jc", &[("w:val", "center")])?;

    // Table borders
    start_el(w, "w:tblBorders", &[])?;
    match mode {
        "three_line" => {
            write_empty(
                w,
                "w:top",
                &[
                    ("w:val", "single"),
                    ("w:sz", "12"),
                    ("w:space", "0"),
                    ("w:color", &border_hex),
                ],
            )?;
            write_empty(w, "w:left", &[("w:val", "none")])?;
            write_empty(
                w,
                "w:bottom",
                &[
                    ("w:val", "single"),
                    ("w:sz", "12"),
                    ("w:space", "0"),
                    ("w:color", &border_hex),
                ],
            )?;
            write_empty(w, "w:right", &[("w:val", "none")])?;
            write_empty(w, "w:insideH", &[("w:val", "none")])?;
            write_empty(w, "w:insideV", &[("w:val", "none")])?;
        }
        "zebra" => {
            write_empty(
                w,
                "w:top",
                &[
                    ("w:val", "single"),
                    ("w:sz", "6"),
                    ("w:space", "0"),
                    ("w:color", &border_hex),
                ],
            )?;
            write_empty(w, "w:left", &[("w:val", "none")])?;
            write_empty(
                w,
                "w:bottom",
                &[
                    ("w:val", "single"),
                    ("w:sz", "6"),
                    ("w:space", "0"),
                    ("w:color", &border_hex),
                ],
            )?;
            write_empty(w, "w:right", &[("w:val", "none")])?;
            write_empty(
                w,
                "w:insideH",
                &[
                    ("w:val", "single"),
                    ("w:sz", "4"),
                    ("w:space", "0"),
                    ("w:color", &border_hex),
                ],
            )?;
            write_empty(w, "w:insideV", &[("w:val", "none")])?;
        }
        _ => {
            for edge in [
                "w:top",
                "w:left",
                "w:bottom",
                "w:right",
                "w:insideH",
                "w:insideV",
            ] {
                write_empty(
                    w,
                    edge,
                    &[
                        ("w:val", "single"),
                        ("w:sz", "4"),
                        ("w:space", "0"),
                        ("w:color", &border_hex),
                    ],
                )?;
            }
        }
    }
    end_el(w, "w:tblBorders")?;

    // Cell padding
    let pad_v = pt_to_twips(tbl_spec.cell_padding_pt.max(2.0)).to_string();
    let pad_h = pt_to_twips((tbl_spec.cell_padding_pt * 1.4).max(5.0)).to_string();
    start_el(w, "w:tblCellMar", &[])?;
    write_empty(w, "w:top", &[("w:w", &pad_v), ("w:type", "dxa")])?;
    write_empty(w, "w:left", &[("w:w", &pad_h), ("w:type", "dxa")])?;
    write_empty(w, "w:bottom", &[("w:w", &pad_v), ("w:type", "dxa")])?;
    write_empty(w, "w:right", &[("w:w", &pad_h), ("w:type", "dxa")])?;
    end_el(w, "w:tblCellMar")?;
    end_el(w, "w:tblPr")?;

    // tblGrid
    start_el(w, "w:tblGrid", &[])?;
    for cw in &col_twips {
        let cw_str = cw.to_string();
        write_empty(w, "w:gridCol", &[("w:w", &cw_str)])?;
    }
    end_el(w, "w:tblGrid")?;

    // Header row
    let has_header = !headers.is_empty() || header_runs.map(|hr| !hr.is_empty()).unwrap_or(false);
    if has_header {
        start_el(w, "w:tr", &[])?;
        start_el(w, "w:trPr", &[])?;
        write_empty(w, "w:cantSplit", &[])?;
        if tbl_spec.repeat_header {
            write_empty(w, "w:tblHeader", &[])?;
        }
        end_el(w, "w:trPr")?;

        let header_spec = &style.typography.table_header;
        for (c, cw) in col_twips.iter().enumerate() {
            let cw_str = cw.to_string();
            let col_align = col_aligns
                .and_then(|a| a.get(c))
                .map(|s| s.as_str())
                .filter(|s| !s.trim().is_empty());

            start_el(w, "w:tc", &[])?;
            start_el(w, "w:tcPr", &[])?;
            write_empty(w, "w:tcW", &[("w:w", &cw_str), ("w:type", "dxa")])?;
            if mode == "three_line" {
                start_el(w, "w:tcBorders", &[])?;
                write_empty(
                    w,
                    "w:bottom",
                    &[
                        ("w:val", "single"),
                        ("w:sz", "6"),
                        ("w:space", "0"),
                        ("w:color", &border_hex),
                    ],
                )?;
                end_el(w, "w:tcBorders")?;
            }
            if has_visible_color(&tbl_spec.header_bg) && mode != "three_line" {
                let fill = clean_hex(&tbl_spec.header_bg, "1E3A8A");
                write_empty(
                    w,
                    "w:shd",
                    &[("w:val", "clear"), ("w:color", "auto"), ("w:fill", &fill)],
                )?;
            }
            write_empty(w, "w:vAlign", &[("w:val", "center")])?;
            end_el(w, "w:tcPr")?;

            start_el(w, "w:p", &[])?;
            write_ppr_from_spec(w, header_spec, None, Some(false), col_align)?;
            let runs: Vec<TextRun> = header_runs
                .and_then(|hr| hr.get(c))
                .filter(|r| !r.is_empty())
                .cloned()
                .unwrap_or_else(|| {
                    let cell_text = headers.get(c).map(|s| s.as_str()).unwrap_or("");
                    parse_inline_markdown_runs(cell_text)
                });
            for mut run in runs {
                if mode != "three_line"
                    && has_visible_color(&tbl_spec.header_text_color)
                    && run.color.is_none()
                {
                    run.color = Some(tbl_spec.header_text_color.clone());
                }
                write_run(w, header_spec, &run)?;
            }
            end_el(w, "w:p")?;
            end_el(w, "w:tc")?;
        }
        end_el(w, "w:tr")?;
    }

    // Body rows
    let row_count = rows.len().max(row_runs.map(|rr| rr.len()).unwrap_or(0));
    let cell_spec = &style.typography.table_cell;
    for row_idx in 0..row_count {
        start_el(w, "w:tr", &[])?;
        start_el(w, "w:trPr", &[])?;
        write_empty(w, "w:cantSplit", &[])?;
        end_el(w, "w:trPr")?;

        let apply_zebra =
            mode == "zebra" && row_idx % 2 == 1 && has_visible_color(&tbl_spec.zebra_bg);
        for (c, cw) in col_twips.iter().enumerate() {
            let cw_str = cw.to_string();
            let col_align = col_aligns
                .and_then(|a| a.get(c))
                .map(|s| s.as_str())
                .filter(|s| !s.trim().is_empty());

            start_el(w, "w:tc", &[])?;
            start_el(w, "w:tcPr", &[])?;
            write_empty(w, "w:tcW", &[("w:w", &cw_str), ("w:type", "dxa")])?;
            if apply_zebra {
                let fill = clean_hex(&tbl_spec.zebra_bg, "F8FAFC");
                write_empty(
                    w,
                    "w:shd",
                    &[("w:val", "clear"), ("w:color", "auto"), ("w:fill", &fill)],
                )?;
            }
            write_empty(w, "w:vAlign", &[("w:val", "center")])?;
            end_el(w, "w:tcPr")?;

            start_el(w, "w:p", &[])?;
            write_ppr_from_spec(w, cell_spec, None, Some(false), col_align)?;
            let runs: Vec<TextRun> = row_runs
                .and_then(|rr| rr.get(row_idx))
                .and_then(|r| r.get(c))
                .filter(|r| !r.is_empty())
                .cloned()
                .unwrap_or_else(|| {
                    let cell_text = rows
                        .get(row_idx)
                        .and_then(|r| r.get(c))
                        .map(|s| s.as_str())
                        .unwrap_or("");
                    parse_inline_markdown_runs(cell_text)
                });
            for run in runs {
                write_run(w, cell_spec, &run)?;
            }
            end_el(w, "w:p")?;
            end_el(w, "w:tc")?;
        }
        end_el(w, "w:tr")?;
    }

    end_el(w, "w:tbl")?;
    // Spacing paragraph after table so consecutive tables never merge
    start_el(w, "w:p", &[])?;
    start_el(w, "w:pPr", &[])?;
    write_empty(
        w,
        "w:spacing",
        &[("w:before", "0"), ("w:after", "120"), ("w:line", "240")],
    )?;
    end_el(w, "w:pPr")?;
    end_el(w, "w:p")
}

#[derive(Clone, Default)]
struct SectionConfig {
    break_type: Option<String>,
    orientation: Option<String>,
    page_number_style: Option<String>,
    page_number_start: Option<u32>,
    different_first_page: Option<bool>,
    header_text: Option<String>,
    footer_text: Option<String>,
}

struct SectionPlan<'a> {
    cfg: SectionConfig,
    blocks: Vec<&'a DocBlock>,
}

fn split_into_sections(blocks: &[DocBlock]) -> Vec<SectionPlan<'_>> {
    let mut sections = vec![SectionPlan {
        cfg: SectionConfig::default(),
        blocks: Vec::new(),
    }];

    for block in blocks {
        if let DocBlock::SectionBreak {
            break_type,
            orientation,
            page_number_style,
            page_number_start,
            different_first_page,
            header_text,
            footer_text,
            ..
        } = block
        {
            let cfg = SectionConfig {
                break_type: break_type.clone(),
                orientation: orientation.clone(),
                page_number_style: page_number_style.clone(),
                page_number_start: *page_number_start,
                different_first_page: *different_first_page,
                header_text: header_text.clone(),
                footer_text: footer_text.clone(),
            };
            if sections.len() == 1 && sections[0].blocks.is_empty() {
                sections[0].cfg = cfg;
                sections[0].cfg.break_type = None;
            } else {
                sections.push(SectionPlan {
                    cfg,
                    blocks: Vec::new(),
                });
            }
        } else if let Some(last) = sections.last_mut() {
            last.blocks.push(block);
        }
    }

    sections
}

struct SectionGeometry {
    pg_w_mm: f64,
    pg_h_mm: f64,
    is_landscape: bool,
    content_twips: i64,
    content_w_mm: f64,
    content_h_mm: f64,
}

fn compute_section_geometry(style: &StyleProfile, orientation: Option<&str>) -> SectionGeometry {
    let base_w = style.page.width_mm;
    let base_h = style.page.height_mm;
    let (pg_w_mm, pg_h_mm, is_landscape) =
        match orientation.map(|s| s.to_ascii_lowercase()).as_deref() {
            Some("landscape") => (base_w.max(base_h), base_w.min(base_h), true),
            Some("portrait") => (base_w.min(base_h), base_w.max(base_h), false),
            _ => (base_w, base_h, base_w > base_h),
        };
    let content_twips = (mm_to_twips(pg_w_mm)
        - mm_to_twips(style.page.margin_left_mm)
        - mm_to_twips(style.page.margin_right_mm))
    .max(2000);
    let content_w_mm = (pg_w_mm - style.page.margin_left_mm - style.page.margin_right_mm).max(20.0);
    let content_h_mm = (pg_h_mm - style.page.margin_top_mm - style.page.margin_bottom_mm).max(20.0);
    SectionGeometry {
        pg_w_mm,
        pg_h_mm,
        is_landscape,
        content_twips,
        content_w_mm,
        content_h_mm,
    }
}

struct SectionHeaderFooterRefs {
    default_hdr_rid: String,
    default_ftr_rid: String,
    first_hdr_rid: Option<String>,
    first_ftr_rid: Option<String>,
    even_hdr_rid: Option<String>,
    even_ftr_rid: Option<String>,
    different_first_page: bool,
}

fn prepare_section_headers_footers(
    style: &StyleProfile,
    manifest: &mut PackageManifest,
    cfg: &SectionConfig,
    section_idx: usize,
) -> Result<SectionHeaderFooterRefs, String> {
    let hf = &style.header_footer;
    let different_first_page = if section_idx == 0 {
        cfg.different_first_page
            .unwrap_or_else(|| hf.different_first_page.unwrap_or(false))
    } else {
        cfg.different_first_page.unwrap_or(false)
    };
    let different_odd_even = hf.different_odd_even.unwrap_or(false);

    let default_hdr_text: Option<&str> = match cfg.header_text.as_deref() {
        Some(t) => Some(t),
        None if hf.show_header => Some(hf.header_text.as_str()),
        None => None,
    };
    let default_ftr_text: Option<&str> = match cfg.footer_text.as_deref() {
        Some(t) => Some(t),
        None if hf.show_footer => Some(hf.footer_text.as_str()),
        None => None,
    };
    let show_page_num = match cfg
        .page_number_style
        .as_deref()
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("none") => false,
        Some("decimal") | Some("lowerroman") | Some("upperroman") | Some("lower_roman")
        | Some("upper_roman") => true,
        _ => hf.show_footer && hf.show_page_number,
    };

    let default_hdr_rid = manifest.add_header(build_header_xml_with_text(style, default_hdr_text)?);
    let default_ftr_rid = manifest.add_footer(build_footer_xml_with_opts(
        style,
        default_ftr_text,
        show_page_num,
    )?);

    let (first_hdr_rid, first_ftr_rid) = if different_first_page {
        let f_hdr = manifest.add_header(build_header_xml_with_text(
            style,
            hf.first_page_header_text.as_deref(),
        )?);
        let f_ftr = manifest.add_footer(build_footer_xml_with_opts(
            style,
            hf.first_page_footer_text.as_deref(),
            false,
        )?);
        (Some(f_hdr), Some(f_ftr))
    } else {
        (None, None)
    };

    let (even_hdr_rid, even_ftr_rid) = if different_odd_even {
        let even_text = hf
            .even_header_text
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or(default_hdr_text);
        let e_hdr = manifest.add_header(build_header_xml_with_text(style, even_text)?);
        let e_ftr = default_ftr_rid.clone();
        (Some(e_hdr), Some(e_ftr))
    } else {
        (None, None)
    };

    Ok(SectionHeaderFooterRefs {
        default_hdr_rid,
        default_ftr_rid,
        first_hdr_rid,
        first_ftr_rid,
        even_hdr_rid,
        even_ftr_rid,
        different_first_page,
    })
}

fn map_break_type(bt: Option<&str>) -> &'static str {
    match bt.map(|s| s.to_ascii_lowercase()).as_deref() {
        Some("continuous") => "continuous",
        Some("evenpage") | Some("even_page") => "evenPage",
        Some("oddpage") | Some("odd_page") => "oddPage",
        _ => "nextPage",
    }
}

fn map_page_num_fmt(style: Option<&str>) -> Option<&'static str> {
    match style.map(|s| s.to_ascii_lowercase()).as_deref() {
        Some("decimal") => Some("decimal"),
        Some("lowerroman") | Some("lower_roman") => Some("lowerRoman"),
        Some("upperroman") | Some("upper_roman") => Some("upperRoman"),
        _ => None,
    }
}

fn write_sect_pr(
    w: &mut Writer<Cursor<Vec<u8>>>,
    style: &StyleProfile,
    cfg: &SectionConfig,
    geom: &SectionGeometry,
    hf_refs: &SectionHeaderFooterRefs,
    is_first_section: bool,
) -> Result<(), String> {
    start_el(w, "w:sectPr", &[])?;

    // 1. headerReference
    write_empty(
        w,
        "w:headerReference",
        &[("w:type", "default"), ("r:id", &hf_refs.default_hdr_rid)],
    )?;
    if let Some(ref rid) = hf_refs.first_hdr_rid {
        write_empty(
            w,
            "w:headerReference",
            &[("w:type", "first"), ("r:id", rid)],
        )?;
    }
    if let Some(ref rid) = hf_refs.even_hdr_rid {
        write_empty(w, "w:headerReference", &[("w:type", "even"), ("r:id", rid)])?;
    }

    // 2. footerReference
    write_empty(
        w,
        "w:footerReference",
        &[("w:type", "default"), ("r:id", &hf_refs.default_ftr_rid)],
    )?;
    if let Some(ref rid) = hf_refs.first_ftr_rid {
        write_empty(
            w,
            "w:footerReference",
            &[("w:type", "first"), ("r:id", rid)],
        )?;
    }
    if let Some(ref rid) = hf_refs.even_ftr_rid {
        write_empty(w, "w:footerReference", &[("w:type", "even"), ("r:id", rid)])?;
    }

    // 3. type (for sections after the first, or if explicitly set)
    if !is_first_section {
        let bt = map_break_type(cfg.break_type.as_deref());
        write_empty(w, "w:type", &[("w:val", bt)])?;
    }

    // 4. pgSz
    let pg_w = mm_to_twips(geom.pg_w_mm).to_string();
    let pg_h = mm_to_twips(geom.pg_h_mm).to_string();
    if geom.is_landscape {
        write_empty(
            w,
            "w:pgSz",
            &[("w:w", &pg_w), ("w:h", &pg_h), ("w:orient", "landscape")],
        )?;
    } else {
        write_empty(w, "w:pgSz", &[("w:w", &pg_w), ("w:h", &pg_h)])?;
    }

    // 5. pgMar
    let m_top = mm_to_twips(style.page.margin_top_mm).to_string();
    let m_bottom = mm_to_twips(style.page.margin_bottom_mm).to_string();
    let m_left = mm_to_twips(style.page.margin_left_mm).to_string();
    let m_right = mm_to_twips(style.page.margin_right_mm).to_string();
    write_empty(
        w,
        "w:pgMar",
        &[
            ("w:top", &m_top),
            ("w:right", &m_right),
            ("w:bottom", &m_bottom),
            ("w:left", &m_left),
            ("w:header", "851"),
            ("w:footer", "992"),
            ("w:gutter", "0"),
        ],
    )?;

    // 6. pgNumType
    let fmt = map_page_num_fmt(cfg.page_number_style.as_deref());
    let start_str = cfg.page_number_start.map(|s| s.to_string());
    if fmt.is_some() || start_str.is_some() {
        let mut attrs: Vec<(&str, &str)> = Vec::new();
        if let Some(f) = fmt {
            attrs.push(("w:fmt", f));
        }
        if let Some(ref st) = start_str {
            attrs.push(("w:start", st.as_str()));
        }
        write_empty(w, "w:pgNumType", &attrs)?;
    }

    // 7. titlePg
    if hf_refs.different_first_page {
        write_empty(w, "w:titlePg", &[])?;
    }

    end_el(w, "w:sectPr")
}

fn build_document_xml_and_manifest(
    doc: &DocDocument,
    style: &StyleProfile,
    base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
) -> Result<(Vec<u8>, PackageManifest, usize), String> {
    let (heading_previews, ordered_list_count, has_toc) = scan_document_outline(doc);
    let sections = split_into_sections(&doc.blocks);
    let mut manifest = PackageManifest::new();

    // Prepare section header/footer parts upfront so Section 0 gets header1.xml (rId3) and footer1.xml (rId4)
    let mut section_hf_refs = Vec::with_capacity(sections.len());
    let mut section_geoms = Vec::with_capacity(sections.len());
    for (s_idx, sec) in sections.iter().enumerate() {
        section_hf_refs.push(prepare_section_headers_footers(
            style,
            &mut manifest,
            &sec.cfg,
            s_idx,
        )?);
        section_geoms.push(compute_section_geometry(
            style,
            sec.cfg.orientation.as_deref(),
        ));
    }

    let has_even_odd = style.header_footer.different_odd_even.unwrap_or(false);
    if has_toc || has_even_odd {
        manifest.add_settings(build_settings_xml(has_toc, has_even_odd)?);
    }

    let mut w = new_writer();
    write_xml_decl(&mut w)?;
    start_el(
        &mut w,
        "w:document",
        &[
            ("xmlns:w", W_NS),
            ("xmlns:r", R_NS),
            ("xmlns:wp", WP_NS),
            ("xmlns:a", A_NS),
            ("xmlns:pic", PIC_NS),
        ],
    )?;
    start_el(&mut w, "w:body", &[])?;

    let mut next_ordered_num_id = 2usize;
    let mut next_doc_pr_id = 1usize;

    for (s_idx, sec) in sections.iter().enumerate() {
        let geom = &section_geoms[s_idx];

        for block in &sec.blocks {
            match block {
                DocBlock::Title { text, .. } => {
                    start_el(&mut w, "w:p", &[])?;
                    write_ppr_from_spec(
                        &mut w,
                        &style.typography.title,
                        Some("OneDocTitle"),
                        Some(false),
                        None,
                    )?;
                    write_run(&mut w, &style.typography.title, &TextRun::plain(text))?;
                    end_el(&mut w, "w:p")?;
                }
                DocBlock::Subtitle { text, .. } => {
                    start_el(&mut w, "w:p", &[])?;
                    write_ppr_from_spec(
                        &mut w,
                        &style.typography.subtitle,
                        Some("OneDocSubtitle"),
                        Some(false),
                        None,
                    )?;
                    write_run(&mut w, &style.typography.subtitle, &TextRun::plain(text))?;
                    end_el(&mut w, "w:p")?;
                }
                DocBlock::Heading {
                    level,
                    text,
                    num_prefix,
                    ..
                } => {
                    let lvl = (*level).clamp(1, 4);
                    let display_text = resolve_heading_display_text(text, num_prefix.as_deref());

                    let (style_id, spec) = match lvl {
                        1 => ("Heading1", &style.typography.h1),
                        2 => ("Heading2", &style.typography.h2),
                        3 => ("Heading3", &style.typography.h3),
                        _ => ("Heading4", &style.typography.h4),
                    };

                    start_el(&mut w, "w:p", &[])?;
                    write_ppr_from_spec(&mut w, spec, Some(style_id), Some(false), None)?;
                    write_run(&mut w, spec, &TextRun::plain(&display_text))?;
                    end_el(&mut w, "w:p")?;
                }
                DocBlock::Paragraph {
                    runs,
                    indent,
                    align,
                    ..
                } => {
                    start_el(&mut w, "w:p", &[])?;
                    write_ppr_from_spec(
                        &mut w,
                        &style.typography.body,
                        Some("Normal"),
                        *indent,
                        align.as_deref(),
                    )?;
                    if runs.is_empty() {
                        write_run(&mut w, &style.typography.body, &TextRun::plain(""))?;
                    } else {
                        for r in runs {
                            write_run(&mut w, &style.typography.body, r)?;
                        }
                    }
                    end_el(&mut w, "w:p")?;
                }
                DocBlock::List { ordered, items, .. } => {
                    let num_id = if *ordered {
                        let id = next_ordered_num_id;
                        next_ordered_num_id += 1;
                        id.to_string()
                    } else {
                        "1".to_string()
                    };
                    for item_runs in items {
                        start_el(&mut w, "w:p", &[])?;
                        start_el(&mut w, "w:pPr", &[])?;
                        write_empty(&mut w, "w:pStyle", &[("w:val", "Normal")])?;
                        start_el(&mut w, "w:numPr", &[])?;
                        write_empty(&mut w, "w:ilvl", &[("w:val", "0")])?;
                        write_empty(&mut w, "w:numId", &[("w:val", &num_id)])?;
                        end_el(&mut w, "w:numPr")?;
                        write_empty(
                            &mut w,
                            "w:spacing",
                            &[("w:before", "40"), ("w:after", "80"), ("w:line", "320")],
                        )?;
                        end_el(&mut w, "w:pPr")?;

                        for r in item_runs {
                            write_run(&mut w, &style.typography.body, r)?;
                        }
                        end_el(&mut w, "w:p")?;
                    }
                }
                DocBlock::Quote { title, text, .. } => {
                    let qspec = &style.typography.quote;
                    let border_hex = clean_hex(&style.colors.primary, "2563EB");
                    let fill_hex = qspec
                        .background_color
                        .as_deref()
                        .filter(|c| has_visible_color(c))
                        .map(|c| clean_hex(c, "EFF6FF"))
                        .unwrap_or_else(|| clean_hex(&style.colors.callout_bg, "F1F5F9"));

                    start_el(&mut w, "w:p", &[])?;
                    start_el(&mut w, "w:pPr", &[])?;
                    write_empty(&mut w, "w:pStyle", &[("w:val", "OneDocQuote")])?;
                    start_el(&mut w, "w:pBdr", &[])?;
                    write_empty(
                        &mut w,
                        "w:left",
                        &[
                            ("w:val", "single"),
                            ("w:sz", "24"),
                            ("w:space", "10"),
                            ("w:color", &border_hex),
                        ],
                    )?;
                    end_el(&mut w, "w:pBdr")?;
                    write_empty(
                        &mut w,
                        "w:shd",
                        &[
                            ("w:val", "clear"),
                            ("w:color", "auto"),
                            ("w:fill", &fill_hex),
                        ],
                    )?;
                    write_empty(&mut w, "w:ind", &[("w:left", "280"), ("w:right", "180")])?;
                    write_empty(
                        &mut w,
                        "w:spacing",
                        &[("w:before", "120"), ("w:after", "140"), ("w:line", "320")],
                    )?;
                    end_el(&mut w, "w:pPr")?;

                    if let Some(t) = title {
                        if !t.trim().is_empty() {
                            let mut title_run = TextRun::plain(format!("{}\n", t));
                            title_run.bold = Some(true);
                            title_run.color = Some(style.colors.primary.clone());
                            write_run(&mut w, qspec, &title_run)?;
                        }
                    }
                    write_run(&mut w, qspec, &TextRun::plain(text))?;
                    end_el(&mut w, "w:p")?;
                }
                DocBlock::CodeBlock { code, .. } => {
                    start_el(&mut w, "w:p", &[])?;
                    start_el(&mut w, "w:pPr", &[])?;
                    start_el(&mut w, "w:pBdr", &[])?;
                    for edge in ["w:top", "w:left", "w:bottom", "w:right"] {
                        write_empty(
                            &mut w,
                            edge,
                            &[
                                ("w:val", "single"),
                                ("w:sz", "4"),
                                ("w:space", "6"),
                                ("w:color", "E2E8F0"),
                            ],
                        )?;
                    }
                    end_el(&mut w, "w:pBdr")?;
                    write_empty(
                        &mut w,
                        "w:shd",
                        &[
                            ("w:val", "clear"),
                            ("w:color", "auto"),
                            ("w:fill", "F8FAFC"),
                        ],
                    )?;
                    write_empty(&mut w, "w:ind", &[("w:left", "180"), ("w:right", "180")])?;
                    write_empty(
                        &mut w,
                        "w:spacing",
                        &[("w:before", "100"), ("w:after", "140"), ("w:line", "270")],
                    )?;
                    end_el(&mut w, "w:pPr")?;

                    let mut code_spec = style.typography.body.clone();
                    code_spec.font_en = "Consolas".to_string();
                    code_spec.size_pt = 9.5;
                    code_spec.color = "#1E293B".to_string();
                    code_spec.bold = false;
                    write_run(&mut w, &code_spec, &TextRun::plain(code))?;
                    end_el(&mut w, "w:p")?;
                }
                DocBlock::Table {
                    caption,
                    headers,
                    rows,
                    col_widths,
                    col_aligns,
                    header_runs,
                    row_runs,
                    ..
                } => {
                    write_table_block(
                        &mut w,
                        style,
                        geom.content_twips,
                        caption.as_deref(),
                        headers,
                        rows,
                        col_widths.as_deref(),
                        col_aligns.as_deref(),
                        header_runs.as_deref(),
                        row_runs.as_deref(),
                    )?;
                }
                DocBlock::Divider {
                    style: div_style, ..
                } => {
                    let is_red = div_style.as_deref() == Some("double_red");
                    start_el(&mut w, "w:p", &[])?;
                    start_el(&mut w, "w:pPr", &[])?;
                    start_el(&mut w, "w:pBdr", &[])?;
                    if is_red {
                        write_empty(
                            &mut w,
                            "w:bottom",
                            &[
                                ("w:val", "thickThinSmallGap"),
                                ("w:sz", "18"),
                                ("w:space", "4"),
                                ("w:color", "CC0000"),
                            ],
                        )?;
                    } else {
                        let b_hex = clean_hex(&style.colors.border, "CBD5E1");
                        let sz = pt_to_eighth_pt(0.75).to_string();
                        write_empty(
                            &mut w,
                            "w:bottom",
                            &[
                                ("w:val", "single"),
                                ("w:sz", &sz),
                                ("w:space", "4"),
                                ("w:color", &b_hex),
                            ],
                        )?;
                    }
                    end_el(&mut w, "w:pBdr")?;
                    write_empty(
                        &mut w,
                        "w:spacing",
                        &[("w:before", "100"), ("w:after", "160"), ("w:line", "120")],
                    )?;
                    end_el(&mut w, "w:pPr")?;
                    end_el(&mut w, "w:p")?;
                }
                DocBlock::PageBreak { .. } => {
                    start_el(&mut w, "w:p", &[])?;
                    start_el(&mut w, "w:r", &[])?;
                    write_empty(&mut w, "w:br", &[("w:type", "page")])?;
                    end_el(&mut w, "w:r")?;
                    end_el(&mut w, "w:p")?;
                }
                DocBlock::Image {
                    src,
                    alt,
                    caption,
                    width_mm,
                    align,
                    ..
                } => {
                    write_image_block(
                        &mut w,
                        style,
                        &mut manifest,
                        &mut next_doc_pr_id,
                        base_dir,
                        extra_assets,
                        geom.content_w_mm,
                        geom.content_h_mm,
                        src,
                        alt.as_deref(),
                        caption.as_deref(),
                        *width_mm,
                        align.as_deref(),
                    )?;
                }
                DocBlock::Toc {
                    title, max_level, ..
                } => {
                    write_toc_block(
                        &mut w,
                        style,
                        geom.content_twips,
                        title.as_deref(),
                        *max_level,
                        &heading_previews,
                    )?;
                }
                DocBlock::SectionBreak { .. } => {}
            }
        }

        // Section properties: inline paragraph sectPr for non-final sections, body-level for last section
        if s_idx + 1 < sections.len() {
            start_el(&mut w, "w:p", &[])?;
            start_el(&mut w, "w:pPr", &[])?;
            write_sect_pr(
                &mut w,
                style,
                &sec.cfg,
                geom,
                &section_hf_refs[s_idx],
                s_idx == 0,
            )?;
            end_el(&mut w, "w:pPr")?;
            end_el(&mut w, "w:p")?;
        } else {
            write_sect_pr(
                &mut w,
                style,
                &sec.cfg,
                geom,
                &section_hf_refs[s_idx],
                s_idx == 0,
            )?;
        }
    }

    end_el(&mut w, "w:body")?;
    end_el(&mut w, "w:document")?;
    let doc_xml = finish_writer(w)?;
    Ok((doc_xml, manifest, ordered_list_count))
}

pub fn compile_docx_bytes_with_assets(
    doc: &DocDocument,
    style: &StyleProfile,
    base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
) -> Result<Vec<u8>, String> {
    compile_docx_bytes_with_assets_with_compression(
        doc,
        style,
        base_dir,
        extra_assets,
        CompressionMethod::Deflated,
    )
}

pub fn compile_docx_bytes_with_assets_with_compression(
    doc: &DocDocument,
    style: &StyleProfile,
    base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
    compression: CompressionMethod,
) -> Result<Vec<u8>, String> {
    let (doc_xml, manifest, ordered_list_count) =
        build_document_xml_and_manifest(doc, style, base_dir, extra_assets)?;

    let buf = Cursor::new(Vec::new());
    let mut zip = ZipWriter::new(buf);
    let options = SimpleFileOptions::default().compression_method(compression);

    let fixed_entries: [(&str, Vec<u8>); 5] = [
        ("[Content_Types].xml", build_content_types(&manifest)?),
        ("_rels/.rels", build_root_rels()?),
        (
            "word/_rels/document.xml.rels",
            build_document_rels(&manifest)?,
        ),
        ("word/styles.xml", build_styles_xml(style)?),
        (
            "word/numbering.xml",
            build_numbering_xml(&style.typography.body, ordered_list_count)?,
        ),
    ];

    for (name, bytes) in fixed_entries {
        zip.start_file(name, options).map_err(|e| e.to_string())?;
        zip.write_all(&bytes).map_err(|e| e.to_string())?;
    }

    for (name, bytes) in &manifest.extra_entries {
        zip.start_file(name, options).map_err(|e| e.to_string())?;
        zip.write_all(bytes).map_err(|e| e.to_string())?;
    }

    zip.start_file("word/document.xml", options)
        .map_err(|e| e.to_string())?;
    zip.write_all(&doc_xml).map_err(|e| e.to_string())?;

    let cursor = zip.finish().map_err(|e| e.to_string())?;
    Ok(cursor.into_inner())
}

pub fn compile_docx_to_file_with_assets(
    doc: &DocDocument,
    style: &StyleProfile,
    output_path: &str,
    base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
) -> Result<String, String> {
    let bytes = compile_docx_bytes_with_assets(doc, style, base_dir, extra_assets)?;
    let path = Path::new(output_path);
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("Failed to create directory: {e}"))?;
        }
    }
    let mut file = File::create(path).map_err(|e| format!("Failed to create docx file: {e}"))?;
    file.write_all(&bytes)
        .map_err(|e| format!("Failed to write docx bytes: {e}"))?;
    Ok(output_path.to_string())
}

pub fn compile_docx_bytes_with_base(
    doc: &DocDocument,
    style: &StyleProfile,
    base_dir: Option<&Path>,
) -> Result<Vec<u8>, String> {
    compile_docx_bytes_with_assets(doc, style, base_dir, None)
}

pub fn compile_docx_to_file_with_base(
    doc: &DocDocument,
    style: &StyleProfile,
    output_path: &str,
    base_dir: Option<&Path>,
) -> Result<String, String> {
    compile_docx_to_file_with_assets(doc, style, output_path, base_dir, None)
}

pub fn compile_docx_bytes(doc: &DocDocument, style: &StyleProfile) -> Result<Vec<u8>, String> {
    compile_docx_bytes_with_base(doc, style, None)
}

pub fn compile_docx_to_file(
    doc: &DocDocument,
    style: &StyleProfile,
    output_path: &str,
) -> Result<String, String> {
    compile_docx_to_file_with_base(doc, style, output_path, None)
}

#[cfg(test)]
pub fn sample_gbt9704_style() -> StyleProfile {
    use crate::models::{
        ColorPalette, HeaderFooterConfig, PageSetup, TableStyleSpec, TypographySet,
    };
    let make_spec = |zh: &str,
                     en: &str,
                     size: f64,
                     bold: bool,
                     align: &str,
                     rule: &str,
                     val: f64,
                     indent: f64| TextStyleSpec {
        font_zh: zh.to_string(),
        font_en: en.to_string(),
        size_pt: size,
        bold,
        italic: false,
        color: "#000000".to_string(),
        align: align.to_string(),
        line_spacing_rule: rule.to_string(),
        line_spacing_value: val,
        space_before_pt: 0.0,
        space_after_pt: 0.0,
        first_line_indent_chars: indent,
        keep_with_next: None,
        border_bottom: None,
        background_color: None,
    };
    StyleProfile {
        id: "gov-gbt9704".to_string(),
        name: "党政机关公文 (GB/T 9704)".to_string(),
        description: "国标公文排版规范".to_string(),
        category: "gov".to_string(),
        schema_version: Some(1),
        page: PageSetup {
            size: "A4".to_string(),
            width_mm: 210.0,
            height_mm: 297.0,
            margin_top_mm: 37.0,
            margin_bottom_mm: 35.0,
            margin_left_mm: 28.0,
            margin_right_mm: 26.0,
        },
        header_footer: HeaderFooterConfig {
            show_header: false,
            header_text: String::new(),
            header_border_bottom: false,
            show_footer: true,
            footer_text: String::new(),
            show_page_number: true,
            page_number_format: "dash".to_string(),
            page_number_align: "center".to_string(),
            different_first_page: None,
            different_odd_even: None,
            even_header_text: None,
            first_page_header_text: None,
            first_page_footer_text: None,
        },
        colors: ColorPalette {
            primary: "#CC0000".to_string(),
            accent: "#CC0000".to_string(),
            text: "#000000".to_string(),
            muted: "#475569".to_string(),
            border: "#000000".to_string(),
            table_header_bg: "#F8FAFC".to_string(),
            table_zebra_bg: "#FFFFFF".to_string(),
            callout_bg: "#FEF2F2".to_string(),
        },
        typography: TypographySet {
            title: make_spec(
                "方正小标宋简体",
                "Times New Roman",
                22.0,
                false,
                "center",
                "exact",
                30.0,
                0.0,
            ),
            subtitle: make_spec(
                "仿宋_GB2312",
                "Times New Roman",
                16.0,
                false,
                "center",
                "exact",
                28.0,
                0.0,
            ),
            h1: make_spec(
                "黑体",
                "Times New Roman",
                16.0,
                false,
                "left",
                "exact",
                28.0,
                2.0,
            ),
            h2: make_spec(
                "楷体_GB2312",
                "Times New Roman",
                16.0,
                false,
                "left",
                "exact",
                28.0,
                2.0,
            ),
            h3: make_spec(
                "仿宋_GB2312",
                "Times New Roman",
                16.0,
                true,
                "left",
                "exact",
                28.0,
                2.0,
            ),
            h4: make_spec(
                "仿宋_GB2312",
                "Times New Roman",
                16.0,
                false,
                "left",
                "exact",
                28.0,
                2.0,
            ),
            body: make_spec(
                "仿宋_GB2312",
                "Times New Roman",
                16.0,
                false,
                "justify",
                "exact",
                28.0,
                2.0,
            ),
            quote: make_spec(
                "楷体_GB2312",
                "Times New Roman",
                14.0,
                false,
                "justify",
                "exact",
                24.0,
                0.0,
            ),
            caption: make_spec(
                "黑体",
                "Times New Roman",
                10.5,
                true,
                "center",
                "multiple",
                1.25,
                0.0,
            ),
            table_header: make_spec(
                "黑体",
                "Times New Roman",
                10.5,
                true,
                "center",
                "multiple",
                1.15,
                0.0,
            ),
            table_cell: make_spec(
                "仿宋_GB2312",
                "Times New Roman",
                10.5,
                false,
                "left",
                "multiple",
                1.15,
                0.0,
            ),
        },
        numbering: HeadingNumbering {
            enabled: false,
            h1_pattern: "{zh1}、".to_string(),
            h2_pattern: "（{zh2}）".to_string(),
            h3_pattern: "{n3}.".to_string(),
            h4_pattern: "（{n4}）".to_string(),
            scheme_id: None,
            suffix: None,
            unnumbered_titles: None,
            export_mode: None,
        },
        table: TableStyleSpec {
            style: "three_line".to_string(),
            border_color: "#000000".to_string(),
            header_bg: "transparent".to_string(),
            header_text_color: "#000000".to_string(),
            zebra_bg: "transparent".to_string(),
            repeat_header: true,
            cell_padding_pt: 4.0,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use quick_xml::Reader;
    use std::io::Read;
    use zip::ZipArchive;

    #[test]
    fn test_chinese_numeral_and_heading_format() {
        assert_eq!(to_chinese_numeral(1), "一");
        assert_eq!(to_chinese_numeral(10), "十");
        assert_eq!(to_chinese_numeral(11), "十一");
        assert_eq!(to_chinese_numeral(23), "二十三");

        let numbering = HeadingNumbering {
            enabled: true,
            h1_pattern: "{zh1}、".to_string(),
            h2_pattern: "（{zh2}）".to_string(),
            h3_pattern: "{n1}.{n2}.{n3} ".to_string(),
            h4_pattern: "({n4}) ".to_string(),
            scheme_id: None,
            suffix: None,
            unnumbered_titles: None,
            export_mode: None,
        };
        assert_eq!(format_heading_number(1, &[2, 0, 0, 0], &numbering), "二、");
        assert_eq!(
            format_heading_number(2, &[2, 3, 0, 0], &numbering),
            "（三）"
        );
        assert_eq!(
            format_heading_number(3, &[2, 3, 4, 0], &numbering),
            "2.3.4 "
        );
    }

    #[test]
    fn test_compile_docx_produces_valid_ooxml_parts() {
        let style = sample_gbt9704_style();
        let doc = DocDocument {
            id: "doc-1".to_string(),
            title: "关于推进数字化办公的通知".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-23T00:00:00Z".to_string(),
            blocks: vec![
                DocBlock::Title {
                    id: "b1".to_string(),
                    text: "关于推进全流程无纸化办公的通知".to_string(),
                },
                DocBlock::Divider {
                    id: "b2".to_string(),
                    style: Some("double_red".to_string()),
                },
                DocBlock::Heading {
                    id: "b3".to_string(),
                    level: 1,
                    text: "总体要求".to_string(),
                    num_prefix: Some("一、".to_string()),
                    numbered: None,
                },
                DocBlock::Paragraph {
                    id: "b4".to_string(),
                    runs: vec![
                        TextRun::plain("各部门应当坚持"),
                        TextRun {
                            text: "统一规范、安全高效".to_string(),
                            bold: Some(true),
                            italic: None,
                            underline: None,
                            code: None,
                            color: None,
                        },
                        TextRun::plain("的原则落实相关工作。"),
                    ],
                    indent: None,
                    align: None,
                },
                DocBlock::List {
                    id: "b5".to_string(),
                    ordered: true,
                    items: vec![
                        vec![TextRun::plain("完成基础设施升级")],
                        vec![TextRun::plain("统一文档排版模板")],
                    ],
                },
                DocBlock::Quote {
                    id: "b6".to_string(),
                    title: Some("工作提示".to_string()),
                    text: "请于本月底前报送实施台账。".to_string(),
                    variant: Some("note".to_string()),
                },
                DocBlock::CodeBlock {
                    id: "b7".to_string(),
                    language: Some("json".to_string()),
                    code: "{\"status\": \"ok\"}".to_string(),
                },
                DocBlock::Table {
                    id: "b8".to_string(),
                    caption: Some("表1 阶段任务安排".to_string()),
                    headers: vec![
                        "阶段".to_string(),
                        "负责人".to_string(),
                        "截止日期".to_string(),
                    ],
                    rows: vec![
                        vec![
                            "一期".to_string(),
                            "信息中心".to_string(),
                            "12月10日".to_string(),
                        ],
                        vec![
                            "二期".to_string(),
                            "办公室".to_string(),
                            "12月30日".to_string(),
                        ],
                    ],
                    col_widths: None,
                    col_aligns: None,
                    header_runs: None,
                    row_runs: None,
                },
                DocBlock::PageBreak {
                    id: "b9".to_string(),
                },
            ],
        };

        let bytes = compile_docx_bytes(&doc, &style).expect("compile_docx_bytes failed");
        assert!(bytes.len() > 1500);

        let mut archive = ZipArchive::new(Cursor::new(bytes)).expect("invalid zip");
        let expected_files = [
            "[Content_Types].xml",
            "_rels/.rels",
            "word/_rels/document.xml.rels",
            "word/styles.xml",
            "word/numbering.xml",
            "word/header1.xml",
            "word/footer1.xml",
            "word/document.xml",
        ];
        for name in expected_files {
            let mut file = archive.by_name(name).expect(name);
            let mut xml = String::new();
            file.read_to_string(&mut xml).expect("read xml");
            let mut reader = Reader::from_str(&xml);
            let mut buf = Vec::new();
            loop {
                match reader.read_event_into(&mut buf) {
                    Ok(Event::Eof) => break,
                    Ok(_) => {}
                    Err(e) => panic!("XML parse error in {}: {:?}", name, e),
                }
                buf.clear();
            }
            if name == "word/document.xml" {
                assert!(xml.contains("w:eastAsia=\"仿宋_GB2312\""));
                assert!(xml.contains("w:firstLineChars=\"200\""));
                assert!(xml.contains("w:lineRule=\"exact\""));
                assert!(xml.contains("w:tblHeader"));
                assert!(xml.contains("一、总体要求"));
                assert!(xml.contains("thickThinSmallGap"));
            }
        }
    }

    fn read_zip_string(archive: &mut ZipArchive<Cursor<Vec<u8>>>, name: &str) -> String {
        let mut file = archive.by_name(name).expect(name);
        let mut s = String::new();
        file.read_to_string(&mut s).expect("read xml string");
        s
    }

    fn assert_all_xml_valid(archive: &mut ZipArchive<Cursor<Vec<u8>>>) {
        let names: Vec<String> = (0..archive.len())
            .filter_map(|i| archive.by_index(i).ok().map(|f| f.name().to_string()))
            .collect();
        for name in names {
            if name.ends_with(".xml") || name.ends_with(".rels") {
                let xml = read_zip_string(archive, &name);
                let mut reader = Reader::from_str(&xml);
                let mut buf = Vec::new();
                loop {
                    match reader.read_event_into(&mut buf) {
                        Ok(Event::Eof) => break,
                        Ok(_) => {}
                        Err(e) => panic!("XML parse error in {}: {:?}", name, e),
                    }
                    buf.clear();
                }
            }
        }
    }

    #[test]
    fn test_ordered_lists_get_distinct_num_ids_with_restart() {
        let style = sample_gbt9704_style();
        let doc = DocDocument {
            id: "doc-lists".to_string(),
            title: "列表编号重启测试".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-26".to_string(),
            blocks: vec![
                DocBlock::List {
                    id: "l1".to_string(),
                    ordered: true,
                    items: vec![
                        vec![TextRun::plain("第一项")],
                        vec![TextRun::plain("第二项")],
                    ],
                },
                DocBlock::Paragraph {
                    id: "p1".to_string(),
                    runs: vec![TextRun::plain("中间分隔段落")],
                    indent: None,
                    align: None,
                },
                DocBlock::List {
                    id: "l2".to_string(),
                    ordered: true,
                    items: vec![
                        vec![TextRun::plain("新列表第一项")],
                        vec![TextRun::plain("新列表第二项")],
                    ],
                },
                DocBlock::List {
                    id: "l3".to_string(),
                    ordered: false,
                    items: vec![vec![TextRun::plain("无序项目")]],
                },
            ],
        };

        let bytes = compile_docx_bytes(&doc, &style).expect("compile failed");
        let mut archive = ZipArchive::new(Cursor::new(bytes)).expect("invalid zip");
        assert_all_xml_valid(&mut archive);

        let numbering = read_zip_string(&mut archive, "word/numbering.xml");
        assert!(numbering.contains("w:numId=\"1\""));
        assert!(numbering.contains("w:numId=\"2\""));
        assert!(numbering.contains("w:numId=\"3\""));
        assert_eq!(
            numbering.matches("<w:startOverride w:val=\"1\"/>").count(),
            2
        );

        let doc_xml = read_zip_string(&mut archive, "word/document.xml");
        assert!(doc_xml.contains("<w:numId w:val=\"2\"/>"));
        assert!(doc_xml.contains("<w:numId w:val=\"3\"/>"));
        assert!(doc_xml.contains("<w:numId w:val=\"1\"/>"));
    }

    #[test]
    fn test_image_dimensions_and_embedding() {
        // PNG header: 120x80
        let mut png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        png.extend_from_slice(&13u32.to_be_bytes());
        png.extend_from_slice(b"IHDR");
        png.extend_from_slice(&120u32.to_be_bytes());
        png.extend_from_slice(&80u32.to_be_bytes());
        png.extend_from_slice(&[8, 2, 0, 0, 0]);
        assert_eq!(parse_image_dimensions(&png), (120, 80));

        // GIF89a header: 320x240
        let mut gif = b"GIF89a".to_vec();
        gif.extend_from_slice(&320u16.to_le_bytes());
        gif.extend_from_slice(&240u16.to_le_bytes());
        assert_eq!(parse_image_dimensions(&gif), (320, 240));

        // JPEG SOF0 header: 800x600
        let jpg = vec![
            0xFF, 0xD8, 0xFF, 0xC0, 0x00, 0x0B, 0x08, 0x02, 0x58, 0x03, 0x20, 0x03, 0x01, 0x11,
            0x00, 0xFF, 0xD9,
        ];
        assert_eq!(parse_image_dimensions(&jpg), (800, 600));

        // WebP VP8L header: 64x32
        let bits: u32 = (64 - 1) | ((32 - 1) << 14);
        let mut webp = Vec::new();
        webp.extend_from_slice(b"RIFF");
        webp.extend_from_slice(&20u32.to_le_bytes());
        webp.extend_from_slice(b"WEBP");
        webp.extend_from_slice(b"VP8L");
        webp.extend_from_slice(&5u32.to_le_bytes());
        webp.push(0x2F);
        webp.extend_from_slice(&bits.to_le_bytes());
        assert_eq!(parse_image_dimensions(&webp), (64, 32));

        // Fallback
        assert_eq!(parse_image_dimensions(b"not-an-image"), (640, 400));

        let style = sample_gbt9704_style();
        let png_b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
        let mut extra_assets = HashMap::new();
        extra_assets.insert("assets/0123456789abcdef.gif".to_string(), gif.clone());

        let doc = DocDocument {
            id: "doc-img".to_string(),
            title: "图片测试".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-26".to_string(),
            blocks: vec![
                DocBlock::Image {
                    id: "img1".to_string(),
                    src: format!("data:image/png;base64,{}", png_b64),
                    alt: Some("架构示意图".to_string()),
                    caption: Some("图1 架构示意图".to_string()),
                    width_mm: Some(100.0),
                    align: Some("center".to_string()),
                },
                DocBlock::Image {
                    id: "img2".to_string(),
                    src: "assets/0123456789abcdef.gif".to_string(),
                    alt: Some("内嵌图表".to_string()),
                    caption: None,
                    width_mm: Some(400.0), // exceeds A4 content width 156mm -> clamped
                    align: Some("left".to_string()),
                },
                // Local / UNC / file:// paths MUST be rejected by compile-time security policy
                DocBlock::Image {
                    id: "img3".to_string(),
                    src: r"\\evil-host\share\leak.png".to_string(),
                    alt: Some("非法UNC".to_string()),
                    caption: None,
                    width_mm: Some(80.0),
                    align: Some("center".to_string()),
                },
            ],
        };

        let bytes = compile_docx_bytes_with_assets(&doc, &style, None, Some(&extra_assets))
            .expect("compile_docx_bytes_with_assets failed");
        let mut archive = ZipArchive::new(Cursor::new(bytes)).expect("invalid zip");
        assert_all_xml_valid(&mut archive);

        assert!(archive.by_name("word/media/image1.png").is_ok());
        assert!(archive.by_name("word/media/image2.gif").is_ok());
        assert!(archive.by_name("word/media/image3.png").is_err());

        let ct = read_zip_string(&mut archive, "[Content_Types].xml");
        assert!(ct.contains("Extension=\"png\" ContentType=\"image/png\""));
        assert!(ct.contains("Extension=\"gif\" ContentType=\"image/gif\""));

        let rels = read_zip_string(&mut archive, "word/_rels/document.xml.rels");
        assert!(rels.contains("relationships/image"));
        assert!(rels.contains("Target=\"media/image1.png\""));
        assert!(rels.contains("Target=\"media/image2.gif\""));

        let doc_xml = read_zip_string(&mut archive, "word/document.xml");
        assert!(doc_xml.contains("<w:drawing>"));
        assert!(doc_xml.contains("<wp:inline"));
        assert!(doc_xml.contains("cx=\"3600000\"")); // 100mm * 36000
        assert!(doc_xml.contains("cx=\"5616000\"")); // clamped 156mm * 36000
        assert!(doc_xml.contains("图1 架构示意图"));
        assert!(doc_xml.contains("安全拦截"));
    }

    #[test]
    fn test_toc_emits_settings_update_fields_and_toc_field() {
        let style = sample_gbt9704_style();
        let doc = DocDocument {
            id: "doc-toc".to_string(),
            title: "目录测试".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-26".to_string(),
            blocks: vec![
                DocBlock::Toc {
                    id: "toc1".to_string(),
                    title: Some("目 录".to_string()),
                    max_level: Some(2),
                },
                DocBlock::Heading {
                    id: "h1".to_string(),
                    level: 1,
                    text: "背景概述".to_string(),
                    num_prefix: Some("一、".to_string()),
                    numbered: None,
                },
                DocBlock::Heading {
                    id: "h2".to_string(),
                    level: 2,
                    text: "技术路径".to_string(),
                    num_prefix: Some("（一）".to_string()),
                    numbered: None,
                },
                DocBlock::Heading {
                    id: "h3".to_string(),
                    level: 3,
                    text: "三级细节".to_string(),
                    num_prefix: None,
                    numbered: None,
                },
            ],
        };

        let bytes = compile_docx_bytes(&doc, &style).expect("compile failed");
        let mut archive = ZipArchive::new(Cursor::new(bytes)).expect("invalid zip");
        assert_all_xml_valid(&mut archive);

        let settings = read_zip_string(&mut archive, "word/settings.xml");
        assert!(settings.contains("<w:updateFields w:val=\"true\"/>"));

        let ct = read_zip_string(&mut archive, "[Content_Types].xml");
        assert!(ct.contains("/word/settings.xml"));

        let rels = read_zip_string(&mut archive, "word/_rels/document.xml.rels");
        assert!(rels.contains("relationships/settings"));
        assert!(rels.contains("Target=\"settings.xml\""));

        let doc_xml = read_zip_string(&mut archive, "word/document.xml");
        assert!(doc_xml.contains("目 录"));
        assert!(doc_xml.contains("w:fldCharType=\"begin\" w:dirty=\"true\""));
        assert!(doc_xml.contains("TOC \\o \"1-2\" \\h \\z \\u"));
        assert!(doc_xml.contains("w:fldCharType=\"separate\""));
        assert!(doc_xml.contains("w:fldCharType=\"end\""));
        assert!(doc_xml.contains("一、背景概述"));
        assert!(doc_xml.contains("（一）技术路径"));
        // Level 3 heading must only appear in body, not twice (TOC max_level=2)
        assert_eq!(doc_xml.matches("三级细节").count(), 1);
    }

    #[test]
    fn test_table_weighted_col_widths_aligns_and_rich_runs() {
        let style = sample_gbt9704_style();
        let doc = DocDocument {
            id: "doc-tbl".to_string(),
            title: "表格测试".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-26".to_string(),
            blocks: vec![DocBlock::Table {
                id: "t1".to_string(),
                caption: Some("表1 权重表格".to_string()),
                headers: vec!["序号".to_string(), "内容".to_string(), "金额".to_string()],
                rows: vec![vec![
                    "1".to_string(),
                    "**核心**模块与`SDK`".to_string(),
                    "*100万*".to_string(),
                ]],
                col_widths: Some(vec![1.0, 3.0, 2.0]),
                col_aligns: Some(vec![
                    "center".to_string(),
                    "left".to_string(),
                    "right".to_string(),
                ]),
                header_runs: Some(vec![
                    vec![TextRun {
                        text: "序号".to_string(),
                        bold: Some(true),
                        italic: None,
                        underline: None,
                        code: None,
                        color: Some("#CC0000".to_string()),
                    }],
                    vec![TextRun::plain("内容")],
                    vec![TextRun::plain("金额")],
                ]),
                row_runs: None,
            }],
        };

        let bytes = compile_docx_bytes(&doc, &style).expect("compile failed");
        let mut archive = ZipArchive::new(Cursor::new(bytes)).expect("invalid zip");
        assert_all_xml_valid(&mut archive);

        let doc_xml = read_zip_string(&mut archive, "word/document.xml");
        let content_twips = mm_to_twips(210.0) - mm_to_twips(28.0) - mm_to_twips(26.0);
        assert_eq!(content_twips, 8845);
        // 1:3:2 weights of 8845 -> 1474, 4423, 2948
        assert!(doc_xml.contains("<w:gridCol w:w=\"1474\"/>"));
        assert!(doc_xml.contains("<w:gridCol w:w=\"4423\"/>"));
        assert!(doc_xml.contains("<w:gridCol w:w=\"2948\"/>"));
        assert!(doc_xml.contains("<w:tcW w:w=\"4423\" w:type=\"dxa\"/>"));
        assert!(doc_xml.contains("<w:jc w:val=\"right\"/>"));
        assert!(doc_xml.contains("w:val=\"CC0000\""));
        assert!(doc_xml.contains("Consolas"));
        assert!(doc_xml.contains("核心"));
        assert!(doc_xml.contains("100万"));
    }

    #[test]
    fn test_multi_section_cover_roman_arabic_and_landscape_table() {
        let mut style = sample_gbt9704_style();
        style.header_footer.show_header = true;
        style.header_footer.header_text = "标准页眉".to_string();
        style.header_footer.different_first_page = Some(true);
        style.header_footer.different_odd_even = Some(true);
        style.header_footer.even_header_text = Some("偶数页页眉".to_string());

        let doc = DocDocument {
            id: "doc-sec".to_string(),
            title: "多节排版方案".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-26".to_string(),
            blocks: vec![
                // Section 0: Cover with differentFirstPage
                DocBlock::Title {
                    id: "c1".to_string(),
                    text: "企业级文档工程白皮书".to_string(),
                },
                DocBlock::Subtitle {
                    id: "c2".to_string(),
                    text: "2026 年度版本".to_string(),
                },
                // Section 1: Roman front-matter
                DocBlock::SectionBreak {
                    id: "sb1".to_string(),
                    break_type: Some("nextPage".to_string()),
                    orientation: Some("portrait".to_string()),
                    page_number_style: Some("lowerRoman".to_string()),
                    page_number_start: Some(1),
                    different_first_page: Some(false),
                    header_text: Some("前置部分".to_string()),
                    footer_text: None,
                    label: Some("目录节".to_string()),
                },
                DocBlock::Toc {
                    id: "toc1".to_string(),
                    title: Some("目录".to_string()),
                    max_level: Some(2),
                },
                // Section 2: Arabic body
                DocBlock::SectionBreak {
                    id: "sb2".to_string(),
                    break_type: Some("nextPage".to_string()),
                    orientation: Some("portrait".to_string()),
                    page_number_style: Some("decimal".to_string()),
                    page_number_start: Some(1),
                    different_first_page: None,
                    header_text: None,
                    footer_text: None,
                    label: Some("正文节".to_string()),
                },
                DocBlock::Heading {
                    id: "h1".to_string(),
                    level: 1,
                    text: "系统架构".to_string(),
                    num_prefix: Some("一、".to_string()),
                    numbered: None,
                },
                DocBlock::Paragraph {
                    id: "p1".to_string(),
                    runs: vec![TextRun::plain("正文第一页采用阿拉伯数字连续页码。")],
                    indent: None,
                    align: None,
                },
                // Section 3: Landscape wide table
                DocBlock::SectionBreak {
                    id: "sb3".to_string(),
                    break_type: Some("nextPage".to_string()),
                    orientation: Some("landscape".to_string()),
                    page_number_style: None,
                    page_number_start: None,
                    different_first_page: None,
                    header_text: Some("附录：宽表".to_string()),
                    footer_text: None,
                    label: Some("横向宽表节".to_string()),
                },
                DocBlock::Table {
                    id: "wt1".to_string(),
                    caption: Some("表1 横向全宽对比矩阵".to_string()),
                    headers: vec!["维度".to_string(), "方案A".to_string(), "方案B".to_string()],
                    rows: vec![vec![
                        "吞吐".to_string(),
                        "10k/s".to_string(),
                        "50k/s".to_string(),
                    ]],
                    col_widths: Some(vec![1.0, 2.0, 3.0]),
                    col_aligns: None,
                    header_runs: None,
                    row_runs: None,
                },
            ],
        };

        let bytes = compile_docx_bytes(&doc, &style).expect("compile failed");
        let mut archive = ZipArchive::new(Cursor::new(bytes)).expect("invalid zip");
        assert_all_xml_valid(&mut archive);

        let settings = read_zip_string(&mut archive, "word/settings.xml");
        assert!(settings.contains("<w:evenAndOddHeaders/>"));
        assert!(settings.contains("<w:updateFields w:val=\"true\"/>"));

        let doc_xml = read_zip_string(&mut archive, "word/document.xml");
        // 4 sections => 4 <w:sectPr> (3 inline in <w:pPr>, 1 at body end)
        assert_eq!(doc_xml.matches("<w:sectPr>").count(), 4);
        assert!(doc_xml.contains("<w:titlePg/>"));
        assert!(doc_xml.contains("w:type=\"first\""));
        assert!(doc_xml.contains("w:type=\"even\""));
        assert!(doc_xml.contains("<w:pgNumType w:fmt=\"lowerRoman\" w:start=\"1\"/>"));
        assert!(doc_xml.contains("<w:pgNumType w:fmt=\"decimal\" w:start=\"1\"/>"));

        // Landscape A4: w=16838, h=11906, orient=landscape
        let land_w = mm_to_twips(297.0);
        let land_h = mm_to_twips(210.0);
        let land_sz_xml = format!(
            "<w:pgSz w:w=\"{}\" w:h=\"{}\" w:orient=\"landscape\"/>",
            land_w, land_h
        );
        assert!(doc_xml.contains(&land_sz_xml));

        // Wide table inside landscape section uses landscape content_twips!
        let land_content_twips = land_w - mm_to_twips(28.0) - mm_to_twips(26.0);
        assert!(land_content_twips > 13000);
        let land_tbl_w = format!("<w:tblW w:w=\"{}\" w:type=\"dxa\"/>", land_content_twips);
        assert!(doc_xml.contains(&land_tbl_w));
    }

    #[test]
    fn test_heading_never_auto_injects_numbering_even_when_enabled() {
        let mut style = sample_gbt9704_style();
        assert!(!style.numbering.enabled);

        let doc = DocDocument {
            id: "doc-num".to_string(),
            title: "编号策略测试".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-28".to_string(),
            blocks: vec![
                DocBlock::Heading {
                    id: "h0".to_string(),
                    level: 1,
                    text: "摘要".to_string(),
                    num_prefix: None,
                    numbered: Some(false),
                },
                DocBlock::Heading {
                    id: "h1".to_string(),
                    level: 1,
                    text: "显式前缀标题".to_string(),
                    num_prefix: Some("一、".to_string()),
                    numbered: None,
                },
                DocBlock::Heading {
                    id: "h2".to_string(),
                    level: 1,
                    text: "无前缀标题".to_string(),
                    num_prefix: None,
                    numbered: None,
                },
            ],
        };

        // 1. numbering.enabled == false: only explicit num_prefix renders prefix
        let bytes = compile_docx_bytes(&doc, &style).expect("compile failed");
        let mut archive = ZipArchive::new(Cursor::new(bytes)).unwrap();
        let xml = read_zip_string(&mut archive, "word/document.xml");
        assert!(xml.contains(">摘要<"));
        assert!(xml.contains(">一、显式前缀标题<"));
        assert!(xml.contains(">无前缀标题<"));
        assert!(!xml.contains("一、摘要"));
        assert!(!xml.contains("一、无前缀标题"));
        assert!(!xml.contains("二、无前缀标题"));

        // 2. numbering.enabled == true (AI/Lint/renumber governance switch): compile STILL never auto-injects!
        style.numbering.enabled = true;
        let bytes2 = compile_docx_bytes(&doc, &style).expect("compile with enabled failed");
        let mut archive2 = ZipArchive::new(Cursor::new(bytes2)).unwrap();
        let xml2 = read_zip_string(&mut archive2, "word/document.xml");
        assert!(xml2.contains(">摘要<"));
        assert!(xml2.contains(">一、显式前缀标题<"));
        assert!(xml2.contains(">无前缀标题<"));
        assert!(!xml2.contains("一、摘要"));
        assert!(!xml2.contains("一、无前缀标题"));
        assert!(!xml2.contains("二、无前缀标题"));
    }

    #[test]
    fn test_b6_bmp_magic_sniffing_dimensions_and_docx_compile() {
        // 1. Standard BITMAPINFOHEADER (40 bytes): 320 x 240
        let mut bmp_info = vec![0u8; 54];
        bmp_info[0..2].copy_from_slice(b"BM");
        bmp_info[14..18].copy_from_slice(&40u32.to_le_bytes());
        bmp_info[18..22].copy_from_slice(&320i32.to_le_bytes());
        bmp_info[22..26].copy_from_slice(&240i32.to_le_bytes());
        assert_eq!(sniff_image_format(&bmp_info), Some(("bmp", "image/bmp")));
        assert_eq!(parse_image_dimensions(&bmp_info), (320, 240));

        // 2. Top-down BITMAPINFOHEADER with negative height (-180)
        let mut bmp_topdown = bmp_info.clone();
        bmp_topdown[22..26].copy_from_slice(&(-180i32).to_le_bytes());
        assert_eq!(parse_image_dimensions(&bmp_topdown), (320, 180));

        // 3. OS/2 BITMAPCOREHEADER (12 bytes): 64 x 32
        let mut bmp_core = vec![0u8; 26];
        bmp_core[0..2].copy_from_slice(b"BM");
        bmp_core[14..18].copy_from_slice(&12u32.to_le_bytes());
        bmp_core[18..20].copy_from_slice(&64u16.to_le_bytes());
        bmp_core[20..22].copy_from_slice(&32u16.to_le_bytes());
        assert_eq!(sniff_image_format(&bmp_core), Some(("bmp", "image/bmp")));
        assert_eq!(parse_image_dimensions(&bmp_core), (64, 32));

        // 4. End-to-end DOCX compile with both BMP data URI and BMP .od asset
        let style = sample_gbt9704_style();
        let mut assets = HashMap::new();
        assets.insert("assets/sample_diagram.bmp".to_string(), bmp_info.clone());

        let doc = DocDocument {
            id: "doc-bmp".to_string(),
            title: "BMP 图片编译测试".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-29T00:00:00Z".to_string(),
            blocks: vec![
                DocBlock::Image {
                    id: "bmp1".to_string(),
                    src: format!("data:image/bmp;base64,{}", STANDARD.encode(&bmp_topdown)),
                    alt: Some("数据URI位图".to_string()),
                    caption: None,
                    width_mm: Some(100.0),
                    align: Some("center".to_string()),
                },
                DocBlock::Image {
                    id: "bmp2".to_string(),
                    src: "assets/sample_diagram.bmp".to_string(),
                    alt: Some("资产位图".to_string()),
                    caption: None,
                    width_mm: Some(80.0),
                    align: Some("left".to_string()),
                },
            ],
        };

        let bytes = compile_docx_bytes_with_assets(&doc, &style, None, Some(&assets))
            .expect("compile BMP docx failed");
        let mut archive = ZipArchive::new(Cursor::new(bytes)).unwrap();
        assert!(archive.by_name("word/media/image1.bmp").is_ok());
        assert!(archive.by_name("word/media/image2.bmp").is_ok());

        let ct = read_zip_string(&mut archive, "[Content_Types].xml");
        assert!(ct.contains("Extension=\"bmp\" ContentType=\"image/bmp\""));

        let doc_xml = read_zip_string(&mut archive, "word/document.xml");
        assert_eq!(doc_xml.matches("<w:drawing>").count(), 2);
        // 100mm x (180/320) = 56.25mm -> cx=3600000, cy=2025000
        assert!(doc_xml.contains("cx=\"3600000\" cy=\"2025000\""));
        // 80mm x (240/320) = 60mm -> cx=2880000, cy=2160000
        assert!(doc_xml.contains("cx=\"2880000\" cy=\"2160000\""));
    }
}
