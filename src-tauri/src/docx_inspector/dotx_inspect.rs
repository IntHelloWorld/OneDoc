use super::double_numbering::detect_double_heading_numbering;
use super::header_footer::{parse_header_footer_xml, parse_settings_even_odd};
use super::numbering_parse::{parse_numbering_xml, ParsedNumberingDef};
use super::style_profile::finalize_heading_colors_and_primary;
use super::style_resolve::{
    parsed_props_to_spec, resolve_style_by_name_and_id, resolve_table_normal_style,
};
use super::styles_xml::{parse_styles_xml, ParsedStylesSheet};
use super::theme::{parse_theme_xml, ThemeInfo};
use crate::common::xml::{attr_val, local_name_str as local_name};
use crate::common::zip_guard::resolve_ooxml_target;
use crate::models::{DotxRoleMap, DoubleNumberingReport, StyleProfile, TextStyleSpec};
use crate::ooxml::spec::{infer_page_size_name, round1, twips_to_mm, twips_to_pt};
use crate::template_pkg::SanitizedDotxShell;
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::{HashMap, HashSet};

#[derive(Default)]
struct RawSectMeta {
    pg_w_mm: Option<f64>,
    pg_h_mm: Option<f64>,
    margin_top_mm: Option<f64>,
    margin_bottom_mm: Option<f64>,
    margin_left_mm: Option<f64>,
    margin_right_mm: Option<f64>,
    header_distance_mm: Option<f64>,
    footer_distance_mm: Option<f64>,
    gutter_mm: Option<f64>,
    title_pg: bool,
    doc_grid_type: Option<String>,
    doc_grid_line_pitch_pt: Option<f64>,
    doc_grid_char_space_pt: Option<f64>,
    header_refs: HashMap<String, String>,
    footer_refs: HashMap<String, String>,
}

fn parse_raw_sect_pr(sect_xml: &str) -> RawSectMeta {
    let mut meta = RawSectMeta::default();
    let mut reader = Reader::from_str(sect_xml);
    let mut buf = Vec::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                let local = local_name(e.name().as_ref());
                match local.as_str() {
                    "pgSz" => {
                        if let Some(w) = attr_val(e, "w:w").and_then(|v| v.parse::<f64>().ok()) {
                            meta.pg_w_mm = Some(twips_to_mm(w));
                        }
                        if let Some(h) = attr_val(e, "w:h").and_then(|v| v.parse::<f64>().ok()) {
                            meta.pg_h_mm = Some(twips_to_mm(h));
                        }
                    }
                    "pgMar" => {
                        if let Some(v) = attr_val(e, "w:top").and_then(|x| x.parse::<f64>().ok()) {
                            meta.margin_top_mm = Some(twips_to_mm(v));
                        }
                        if let Some(v) = attr_val(e, "w:bottom").and_then(|x| x.parse::<f64>().ok())
                        {
                            meta.margin_bottom_mm = Some(twips_to_mm(v));
                        }
                        if let Some(v) = attr_val(e, "w:left").and_then(|x| x.parse::<f64>().ok()) {
                            meta.margin_left_mm = Some(twips_to_mm(v));
                        }
                        if let Some(v) = attr_val(e, "w:right").and_then(|x| x.parse::<f64>().ok())
                        {
                            meta.margin_right_mm = Some(twips_to_mm(v));
                        }
                        if let Some(v) = attr_val(e, "w:header").and_then(|x| x.parse::<f64>().ok())
                        {
                            meta.header_distance_mm = Some(twips_to_mm(v));
                        }
                        if let Some(v) = attr_val(e, "w:footer").and_then(|x| x.parse::<f64>().ok())
                        {
                            meta.footer_distance_mm = Some(twips_to_mm(v));
                        }
                        if let Some(v) = attr_val(e, "w:gutter").and_then(|x| x.parse::<f64>().ok())
                        {
                            meta.gutter_mm = Some(twips_to_mm(v));
                        }
                    }
                    "titlePg" => meta.title_pg = super::theme::parse_on_off_attr(e),
                    "docGrid" => {
                        if let Some(gt) = attr_val(e, "w:type") {
                            let mapped = match gt.as_str() {
                                "default" | "none" => "none",
                                "lines" => "lines",
                                "linesAndChars" | "snapToChars" => "linesAndChars",
                                other => other,
                            };
                            meta.doc_grid_type = Some(mapped.to_string());
                        }
                        if let Some(lp) =
                            attr_val(e, "w:linePitch").and_then(|x| x.parse::<f64>().ok())
                        {
                            let pt = twips_to_pt(lp);
                            if pt > 0.0 {
                                meta.doc_grid_line_pitch_pt = Some(pt);
                            }
                        }
                        if let Some(cs) =
                            attr_val(e, "w:charSpace").and_then(|x| x.parse::<f64>().ok())
                        {
                            let pt = round1(cs / 4096.0);
                            if pt >= 0.0 {
                                meta.doc_grid_char_space_pt = Some(pt);
                            }
                        }
                    }
                    "headerReference" => {
                        if let (Some(kind), Some(rid)) =
                            (attr_val(e, "w:type"), attr_val(e, "r:id"))
                        {
                            meta.header_refs.insert(kind, rid);
                        }
                    }
                    "footerReference" => {
                        if let (Some(kind), Some(rid)) =
                            (attr_val(e, "w:type"), attr_val(e, "r:id"))
                        {
                            meta.footer_refs.insert(kind, rid);
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    meta
}

pub(super) fn build_role_map_from_styles(styles: &ParsedStylesSheet) -> DotxRoleMap {
    let mut role_map = DotxRoleMap::default();
    if let Some(ref def_id) = styles.default_para_style_id {
        role_map.body = resolve_style_by_name_and_id(
            &styles.para_styles,
            &["normal", "正文", "standard"],
            &[def_id.as_str(), "Normal", "a", "正文"],
        )
        .map(|s| s.style_id);
    } else {
        role_map.body = resolve_style_by_name_and_id(
            &styles.para_styles,
            &["normal", "正文", "standard"],
            &["Normal", "a", "正文"],
        )
        .map(|s| s.style_id);
    }
    role_map.title = resolve_style_by_name_and_id(
        &styles.para_styles,
        &["title", "onedoctitle", "主标题", "标题"],
        &["OneDocTitle", "Title", "标题"],
    )
    .map(|s| s.style_id);
    role_map.subtitle = resolve_style_by_name_and_id(
        &styles.para_styles,
        &["subtitle", "onedocsubtitle", "副标题"],
        &["OneDocSubtitle", "Subtitle", "副标题"],
    )
    .map(|s| s.style_id);
    role_map.h1 = resolve_style_by_name_and_id(
        &styles.para_styles,
        &["heading 1", "heading1", "onedocheading1", "标题 1", "标题1"],
        &["Heading1", "heading 1", "标题 1"],
    )
    .map(|s| s.style_id);
    role_map.h2 = resolve_style_by_name_and_id(
        &styles.para_styles,
        &["heading 2", "heading2", "onedocheading2", "标题 2", "标题2"],
        &["Heading2", "heading 2", "标题 2"],
    )
    .map(|s| s.style_id);
    role_map.h3 = resolve_style_by_name_and_id(
        &styles.para_styles,
        &["heading 3", "heading3", "onedocheading3", "标题 3", "标题3"],
        &["Heading3", "heading 3", "标题 3"],
    )
    .map(|s| s.style_id);
    role_map.h4 = resolve_style_by_name_and_id(
        &styles.para_styles,
        &["heading 4", "heading4", "onedocheading4", "标题 4", "标题4"],
        &["Heading4", "heading 4", "标题 4"],
    )
    .map(|s| s.style_id);
    role_map.quote = resolve_style_by_name_and_id(
        &styles.para_styles,
        &[
            "quote",
            "onedocquote",
            "block quote",
            "intense quote",
            "引文",
            "引用",
        ],
        &["OneDocQuote", "Quote", "引文", "引用"],
    )
    .map(|s| s.style_id);
    role_map.caption = resolve_style_by_name_and_id(
        &styles.para_styles,
        &["caption", "onedoccaption", "题注"],
        &["OneDocCaption", "Caption", "题注"],
    )
    .map(|s| s.style_id);
    role_map.table = resolve_table_normal_style(styles).map(|t| t.style_id);
    role_map
}

fn merge_fonts(shell_fonts: &[String], theme: &ThemeInfo, profile: &StyleProfile) -> Vec<String> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut out = Vec::new();
    let mut push_font = |name: &str| {
        let trimmed = name.trim();
        if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
            out.push(trimmed.to_string());
        }
    };
    for f in shell_fonts {
        push_font(f);
    }
    if let Some(f) = theme.major_zh() {
        push_font(f);
    }
    if let Some(f) = theme.minor_zh() {
        push_font(f);
    }
    if let Some(f) = theme.major_en() {
        push_font(f);
    }
    if let Some(f) = theme.minor_en() {
        push_font(f);
    }
    let t = &profile.typography;
    for s in [
        &t.title,
        &t.subtitle,
        &t.h1,
        &t.h2,
        &t.h3,
        &t.h4,
        &t.body,
        &t.quote,
        &t.caption,
        &t.table_header,
        &t.table_cell,
    ] {
        push_font(&s.font_zh);
        push_font(&s.font_en);
    }
    out
}

fn parse_shell_styles(
    shell: &SanitizedDotxShell,
) -> (ThemeInfo, ParsedStylesSheet, ParsedNumberingDef, bool) {
    let theme = shell
        .theme_entries
        .iter()
        .find(|(k, _)| k.ends_with(".xml"))
        .and_then(|(_, bytes)| std::str::from_utf8(bytes).ok())
        .map(parse_theme_xml)
        .unwrap_or_default();

    let mut referenced_theme = false;
    let styles = match shell.styles_xml.as_deref() {
        Some(xml) => parse_styles_xml(xml, &theme, &mut referenced_theme),
        None => ParsedStylesSheet {
            para_styles: HashMap::new(),
            default_para_style_id: None,
            table_styles: HashMap::new(),
            default_table_style_id: None,
        },
    };
    let missing_theme = referenced_theme && !theme.loaded;
    let numbering = shell
        .numbering_xml
        .as_deref()
        .map(parse_numbering_xml)
        .unwrap_or_default();
    (theme, styles, numbering, missing_theme)
}

/// Studio saves only need safety diagnostics and fonts. Role ownership stays explicit.
pub(crate) fn inspect_studio_shell_safety(
    shell: &SanitizedDotxShell,
    profile: &StyleProfile,
    role_map: &DotxRoleMap,
) -> (DoubleNumberingReport, Vec<String>) {
    let (theme, styles, numbering, _) = parse_shell_styles(shell);
    (
        detect_double_heading_numbering(&styles, &numbering, role_map),
        merge_fonts(&shell.fonts, &theme, profile),
    )
}

pub struct InspectedDotxResult {
    pub profile: StyleProfile,
    pub role_map: DotxRoleMap,
    pub double_numbering: DoubleNumberingReport,
    pub fonts: Vec<String>,
    pub warnings: Vec<String>,
}

/// Inspects a `SanitizedDotxShell` purely in memory (supporting Word/WPS `w:styleId` remapping
/// via normalized `w:name` resolution from E02-T03) to produce `StyleProfile`, `DotxRoleMap`,
/// `DoubleNumberingReport`, normalized `fonts[]`, and warnings.
pub fn inspect_sanitized_dotx_shell(
    shell: &SanitizedDotxShell,
    base_fallback: &StyleProfile,
    name_hint: &str,
) -> Result<InspectedDotxResult, String> {
    let mut profile = base_fallback.clone();
    profile.name = name_hint.to_string();
    profile.category = "custom".to_string();
    profile.numbering.enabled = false;
    let mut warnings = shell.warnings.clone();

    let (theme, styles, numbering, missing_theme) = parse_shell_styles(shell);
    if missing_theme {
        warnings.push("模板引用了主题字体但缺少 theme.xml，已回退默认字体".to_string());
    }
    let mut role_map = build_role_map_from_styles(&styles);
    if let Some(existing_rm) = shell.existing_meta.as_ref().map(|m| &m.role_map) {
        // A split preserves the original style for fixed stories. Prefer the
        // authored binding when it still resolves, even if Normal exists.
        let preserve_para = |cur: &mut Option<String>, prev: Option<&String>| {
            if let Some(sid) = prev.filter(|sid| styles.para_styles.contains_key(sid.as_str())) {
                *cur = Some(sid.clone());
            }
        };
        preserve_para(&mut role_map.title, existing_rm.title.as_ref());
        preserve_para(&mut role_map.subtitle, existing_rm.subtitle.as_ref());
        preserve_para(&mut role_map.h1, existing_rm.h1.as_ref());
        preserve_para(&mut role_map.h2, existing_rm.h2.as_ref());
        preserve_para(&mut role_map.h3, existing_rm.h3.as_ref());
        preserve_para(&mut role_map.h4, existing_rm.h4.as_ref());
        preserve_para(&mut role_map.body, existing_rm.body.as_ref());
        preserve_para(&mut role_map.quote, existing_rm.quote.as_ref());
        preserve_para(&mut role_map.caption, existing_rm.caption.as_ref());
        if role_map.table.is_none() {
            if let Some(ref sid) = existing_rm.table {
                if styles.table_styles.contains_key(sid.as_str()) {
                    role_map.table = Some(sid.clone());
                }
            }
        }
    }
    let mut observed_heading_colors: HashSet<&'static str> = HashSet::new();

    let mut apply_role = |sid_opt: Option<&str>,
                          target: &mut TextStyleSpec,
                          prefer_major: bool,
                          heading_role: Option<&'static str>| {
        if let Some(sid) = sid_opt {
            if let Some(raw) = styles.para_styles.get(sid) {
                let resolved =
                    super::style_resolve::resolve_style_from_start(&styles.para_styles, raw);
                if let Some(hr) = heading_role {
                    if resolved.color.is_set() {
                        observed_heading_colors.insert(hr);
                    }
                }
                *target = parsed_props_to_spec(&resolved, &theme, target, prefer_major);
            }
        }
    };

    apply_role(
        role_map.body.as_deref(),
        &mut profile.typography.body,
        false,
        None,
    );
    profile.colors.text = profile.typography.body.color.clone();
    apply_role(
        role_map.title.as_deref(),
        &mut profile.typography.title,
        true,
        None,
    );
    apply_role(
        role_map.subtitle.as_deref(),
        &mut profile.typography.subtitle,
        false,
        None,
    );
    apply_role(
        role_map.h1.as_deref(),
        &mut profile.typography.h1,
        true,
        Some("h1"),
    );
    apply_role(
        role_map.h2.as_deref(),
        &mut profile.typography.h2,
        true,
        Some("h2"),
    );
    apply_role(
        role_map.h3.as_deref(),
        &mut profile.typography.h3,
        true,
        Some("h3"),
    );
    apply_role(
        role_map.h4.as_deref(),
        &mut profile.typography.h4,
        true,
        Some("h4"),
    );
    apply_role(
        role_map.quote.as_deref(),
        &mut profile.typography.quote,
        false,
        None,
    );
    if let Some(ref bg) = profile.typography.quote.background_color {
        profile.colors.callout_bg = bg.clone();
    }
    apply_role(
        role_map.caption.as_deref(),
        &mut profile.typography.caption,
        false,
        None,
    );
    let _ = finalize_heading_colors_and_primary(&mut profile, &observed_heading_colors);

    // Table normal priors if present
    let table_def = role_map
        .table
        .as_deref()
        .and_then(|sid| super::style_resolve::resolve_table_style_by_id(&styles, sid))
        .or_else(|| resolve_table_normal_style(&styles));
    if let Some(tdef) = table_def {
        if let Some(top) = tdef.borders.top.as_ref().or(tdef.borders.inside_h.as_ref()) {
            if let Some(ref col) = top.color {
                profile.table.border_color = col.clone();
                profile.colors.border = col.clone();
            }
        }
        if let Some(pad) = tdef.cell_mar.left_pt.or(tdef.cell_mar.top_pt) {
            profile.table.cell_padding_pt = pad;
        }
    }

    apply_page(shell, &mut profile, &styles, &theme, false);
    let double_numbering = detect_double_heading_numbering(&styles, &numbering, &role_map);
    let fonts = merge_fonts(&shell.fonts, &theme, &profile);

    Ok(InspectedDotxResult {
        profile,
        role_map,
        double_numbering,
        fonts,
        warnings,
    })
}

/// The default footer controls cannot describe different text or fields on even pages.
pub(crate) fn independent_even_footer(shell: &SanitizedDotxShell) -> Result<bool, String> {
    let section = parse_raw_sect_pr(&shell.slot_sect_pr_xml);
    let Some(even) = section.footer_refs.get("even") else {
        return Ok(false);
    };
    let Some(default) = section.footer_refs.get("default") else {
        return Ok(true);
    };
    let (theme, styles, _, _) = parse_shell_styles(shell);
    let read = |rid: &str| {
        let part = shell
            .doc_rels
            .iter()
            .find(|rel| rel.id == rid)
            .and_then(|rel| resolve_ooxml_target("word", &rel.target))
            .and_then(|path| shell.footers.get(&path))
            .ok_or("无法读取原页脚")?;
        let parsed = parse_header_footer_xml(part, &styles, &theme);
        Ok::<_, String>((
            parsed.text,
            parsed.has_page_field,
            parsed.has_numpages_field,
        ))
    };
    Ok(read(even)? != read(default)?)
}

/// Read the page owned by this source. A preset supplies missing paper
/// dimensions, never sample text, page numbers or enabled story variants.
pub(crate) fn direct_page(shell: &SanitizedDotxShell, profile: &mut StyleProfile) {
    let (theme, styles, _, _) = parse_shell_styles(shell);
    let hf = &mut profile.header_footer;
    hf.header_text.clear();
    hf.footer_text.clear();
    hf.show_header = false;
    hf.header_border_bottom = false;
    hf.show_footer = false;
    hf.show_page_number = false;
    hf.different_first_page = None;
    hf.first_page_header_text = None;
    hf.first_page_footer_text = None;
    hf.different_odd_even = None;
    hf.even_header_text = None;
    apply_page(shell, profile, &styles, &theme, true);
}

fn apply_page(
    shell: &SanitizedDotxShell,
    profile: &mut StyleProfile,
    styles: &ParsedStylesSheet,
    theme: &ThemeInfo,
    direct: bool,
) {
    let even_and_odd = shell
        .settings_xml
        .as_deref()
        .map(parse_settings_even_odd)
        .unwrap_or(false);

    // Extract page geometry & docGrid + headers/footers from body-slot sectPr (or trailing sectPr fallback)
    let active_sect_xml = if !shell.slot_sect_pr_xml.trim().is_empty() {
        &shell.slot_sect_pr_xml
    } else {
        &shell.sect_pr_xml
    };
    let sect = parse_raw_sect_pr(active_sect_xml);
    let new_w = sect.pg_w_mm.unwrap_or(profile.page.width_mm);
    let new_h = sect.pg_h_mm.unwrap_or(profile.page.height_mm);
    if new_w > 0.0 && new_h > 0.0 {
        profile.page.width_mm = new_w;
        profile.page.height_mm = new_h;
        profile.page.size = infer_page_size_name(new_w, new_h);
    }
    let mt = sect.margin_top_mm.unwrap_or(profile.page.margin_top_mm);
    let mb = sect
        .margin_bottom_mm
        .unwrap_or(profile.page.margin_bottom_mm);
    if mt >= 0.0 && mb >= 0.0 && mt + mb < profile.page.height_mm {
        profile.page.margin_top_mm = mt;
        profile.page.margin_bottom_mm = mb;
    }
    let ml = sect.margin_left_mm.unwrap_or(profile.page.margin_left_mm);
    let mr = sect.margin_right_mm.unwrap_or(profile.page.margin_right_mm);
    let gutter = sect
        .gutter_mm
        .unwrap_or(profile.page.gutter_mm.unwrap_or(0.0));
    if ml >= 0.0 && mr >= 0.0 && gutter >= 0.0 && ml + mr + gutter < profile.page.width_mm {
        profile.page.margin_left_mm = ml;
        profile.page.margin_right_mm = mr;
        if sect.gutter_mm.is_some() {
            profile.page.gutter_mm = Some(gutter);
        }
    }
    if let Some(hd) = sect
        .header_distance_mm
        .filter(|&v| v >= 0.0 && v < profile.page.height_mm)
    {
        profile.page.header_distance_mm = Some(hd);
    }
    if let Some(fd) = sect
        .footer_distance_mm
        .filter(|&v| v >= 0.0 && v < profile.page.height_mm)
    {
        profile.page.footer_distance_mm = Some(fd);
    }
    if sect.doc_grid_type.is_some() {
        profile.page.doc_grid_type = sect.doc_grid_type;
    }
    if sect.doc_grid_line_pitch_pt.is_some() {
        profile.page.doc_grid_line_pitch_pt = sect.doc_grid_line_pitch_pt;
    }
    if sect.doc_grid_char_space_pt.is_some() {
        profile.page.doc_grid_char_space_pt = sect.doc_grid_char_space_pt;
    }

    // Native stories remain in the checked package, including dormant first
    // and even stories. Never copy their text into editable profile fields.
    if direct && shell.slot_meta.kind == crate::models::TemplateSlotKind::BodyTag {
        return;
    }

    let rid_to_target: HashMap<&str, String> = shell
        .doc_rels
        .iter()
        .filter_map(|r| resolve_ooxml_target("word", &r.target).map(|p| (r.id.as_str(), p)))
        .collect();

    let parse_hf = |kind: &str, is_hdr: bool| {
        let rid = if is_hdr {
            sect.header_refs.get(kind)
        } else {
            sect.footer_refs.get(kind)
        }?;
        let path = rid_to_target.get(rid.as_str())?;
        let xml = if is_hdr {
            shell.headers.get(path)?
        } else {
            shell.footers.get(path)?
        };
        Some(parse_header_footer_xml(xml, styles, theme))
    };

    if let Some(hdr) = parse_hf("default", true) {
        if !hdr.text.is_empty() {
            profile.header_footer.show_header = true;
            profile.header_footer.header_text = hdr.text;
            profile.header_footer.header_border_bottom = hdr.has_bottom_border;
        }
    }
    if let Some(ftr) = parse_hf("default", false) {
        let has_pn = ftr.has_page_field || ftr.has_numpages_field;
        if has_pn || !ftr.text.is_empty() {
            profile.header_footer.show_footer = true;
            profile.header_footer.footer_text = ftr.text;
            profile.header_footer.show_page_number = has_pn;
            if let Some(fmt) = ftr.page_number_format {
                profile.header_footer.page_number_format = fmt;
            }
            if let Some(al) = ftr.page_number_align {
                profile.header_footer.page_number_align = al;
            }
        }
    }
    if sect.title_pg {
        profile.header_footer.different_first_page = Some(true);
    }
    if even_and_odd {
        profile.header_footer.different_odd_even = Some(true);
        if let Some(eh) = parse_hf("even", true) {
            if !eh.text.is_empty() {
                profile.header_footer.even_header_text = Some(eh.text);
            }
        }
    }
    if direct {
        profile.header_footer.first_page_header_text = parse_hf("first", true).map(|p| p.text);
        profile.header_footer.first_page_footer_text = parse_hf("first", false).map(|p| p.text);
    }
}
