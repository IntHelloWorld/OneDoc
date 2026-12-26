use super::numbering_xml::{build_footer_xml_with_opts, build_header_xml_with_text};
use super::ooxml_patch::{
    float_diff, patch_sect_pr_xml, set_settings_even_odd_headers, split_direct_children,
    upsert_child_slot, ContainerSplit, OdIdAllocator,
};
use super::sections::{SectionGeometry, SectionHeaderFooterRefs};
use crate::common::xml::{attr_val, escape_xml_attr, local_name_str};
use crate::common::zip_guard::resolve_ooxml_target;
use crate::models::{PageSetup, StyleProfile};
use crate::ooxml::color::clean_hex;
use crate::ooxml::spec::{pt_to_twips, REL_FOOTER, REL_HEADER};
use crate::template_pkg::{SanitizedDotxShell, SanitizedRel};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::{HashMap, HashSet};

fn ct_tblpr_base_order(local: &str) -> usize {
    match local {
        "tblStyle" => 1,
        "tblpPr" => 2,
        "tblOverlap" => 3,
        "bidiVisual" => 4,
        "tblStyleRowBandSize" => 5,
        "tblStyleColBandSize" => 6,
        "tblW" => 7,
        "jc" => 8,
        "tblCellSpacing" => 9,
        "tblInd" => 10,
        "tblBorders" => 11,
        "shd" => 12,
        "tblLayout" => 13,
        "tblCellMar" => 14,
        "tblLook" => 15,
        "tblCaption" => 16,
        "tblDescription" => 17,
        "tblPrChange" => 18,
        _ => 100,
    }
}

fn ct_tbl_border_order(local: &str) -> usize {
    match local {
        "top" => 1,
        "left" => 2,
        "bottom" => 3,
        "right" => 4,
        "insideH" => 5,
        "insideV" => 6,
        _ => 100,
    }
}

fn rewrite_border_edge_color(edge_xml: &str, color_hex: &str) -> String {
    let mut reader = Reader::from_str(edge_xml);
    let mut buf = Vec::new();
    let Ok(ev) = reader.read_event_into(&mut buf) else {
        return edge_xml.to_string();
    };
    let (Event::Start(ref e) | Event::Empty(ref e)) = ev else {
        return edge_xml.to_string();
    };
    let val = attr_val(e, "w:val")
        .unwrap_or_default()
        .to_ascii_lowercase();
    if val.is_empty() || val == "none" || val == "nil" {
        return edge_xml.to_string();
    }
    let tag = String::from_utf8_lossy(e.name().as_ref()).to_string();
    let mut attrs: Vec<(String, String)> = Vec::new();
    let mut wrote_color = false;
    for a in e.attributes().flatten() {
        let k = String::from_utf8_lossy(a.key.as_ref()).to_string();
        if matches!(k.as_str(), "w:themeColor" | "w:themeShade" | "w:themeTint") {
            continue;
        }
        if k == "w:color" {
            attrs.push((k, color_hex.to_string()));
            wrote_color = true;
        } else {
            attrs.push((k, String::from_utf8_lossy(&a.value).to_string()));
        }
    }
    if !wrote_color {
        attrs.push(("w:color".to_string(), color_hex.to_string()));
    }
    let attr_str: String = attrs
        .into_iter()
        .map(|(k, v)| format!(" {k}=\"{}\"", escape_xml_attr(&v)))
        .collect();
    format!("<{tag}{attr_str}/>")
}

fn patch_tbl_borders(existing: Option<&str>, border_color: &str) -> Result<String, String> {
    let hex = clean_hex(border_color, "CBD5E1");
    let mut split = match existing {
        Some(raw) => split_direct_children(raw)?,
        None => ContainerSplit {
            open_tag: "<w:tblBorders>".to_string(),
            children: Vec::new(),
            close_tag: "</w:tblBorders>".to_string(),
        },
    };
    if split.children.is_empty() {
        for side in ["top", "bottom", "insideH"] {
            split.children.push((
                side.to_string(),
                format!("<w:{side} w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"{hex}\"/>"),
            ));
        }
    } else {
        for (_, child_xml) in &mut split.children {
            *child_xml = rewrite_border_edge_color(child_xml, &hex);
        }
    }
    split
        .children
        .sort_by_key(|(name, _)| ct_tbl_border_order(name));
    let body: String = split.children.into_iter().map(|(_, s)| s).collect();
    Ok(format!("{}{body}{}", split.open_tag, split.close_tag))
}

/// Surgically updates `<w:tblBorders>` / `<w:tblCellMar>` inside the mapped `<w:style w:type="table">`.
pub(super) fn patch_table_style_xml(
    styles_xml: &str,
    tbl_style_id: &str,
    base_profile: &StyleProfile,
    eff_profile: &StyleProfile,
) -> Result<String, String> {
    let border_changed = base_profile.table.border_color != eff_profile.table.border_color;
    let pad_changed = float_diff(
        base_profile.table.cell_padding_pt,
        eff_profile.table.cell_padding_pt,
    );
    if !border_changed && !pad_changed {
        return Ok(styles_xml.to_string());
    }

    let mut reader = Reader::from_str(styles_xml);
    let mut buf = Vec::new();
    let mut out = String::with_capacity(styles_xml.len());
    let mut last_copied = 0usize;
    let mut depth = 0usize;
    let mut active_start: Option<usize> = None;

    let patch_single_tbl = |raw_style: &str| -> Result<String, String> {
        let mut style_split = split_direct_children(raw_style)?;
        let existing_tbl_pr = style_split
            .children
            .iter()
            .find(|(n, _)| n == "tblPr")
            .map(|(_, s)| s.clone());
        let mut tbl_split = match existing_tbl_pr.as_deref() {
            Some(raw) => split_direct_children(raw)?,
            None => ContainerSplit {
                open_tag: "<w:tblPr>".to_string(),
                children: Vec::new(),
                close_tag: "</w:tblPr>".to_string(),
            },
        };
        if border_changed {
            let existing_bdr = tbl_split
                .children
                .iter()
                .find(|(n, _)| n == "tblBorders")
                .map(|(_, s)| s.clone());
            let next_bdr =
                patch_tbl_borders(existing_bdr.as_deref(), &eff_profile.table.border_color)?;
            upsert_child_slot(&mut tbl_split.children, "tblBorders", Some(next_bdr));
        }
        if pad_changed {
            let pad = pt_to_twips(eff_profile.table.cell_padding_pt.max(0.0));
            let mar_xml = format!(
                "<w:tblCellMar><w:top w:w=\"{pad}\" w:type=\"dxa\"/><w:left w:w=\"{pad}\" w:type=\"dxa\"/><w:bottom w:w=\"{pad}\" w:type=\"dxa\"/><w:right w:w=\"{pad}\" w:type=\"dxa\"/></w:tblCellMar>"
            );
            upsert_child_slot(&mut tbl_split.children, "tblCellMar", Some(mar_xml));
        }
        tbl_split
            .children
            .sort_by_key(|(name, _)| ct_tblpr_base_order(name));
        let tbl_body: String = tbl_split.children.into_iter().map(|(_, s)| s).collect();
        let next_tbl_pr = format!("{}{tbl_body}{}", tbl_split.open_tag, tbl_split.close_tag);
        if !style_split.children.iter().any(|(n, _)| n == "tblPr") {
            let insert_at = style_split
                .children
                .iter()
                .position(|(n, _)| matches!(n.as_str(), "trPr" | "tcPr" | "tblStylePr"))
                .unwrap_or(style_split.children.len());
            style_split
                .children
                .insert(insert_at, ("tblPr".to_string(), next_tbl_pr));
        } else {
            for (n, s) in &mut style_split.children {
                if n == "tblPr" {
                    *s = next_tbl_pr.clone();
                }
            }
        }
        let s_body: String = style_split.children.into_iter().map(|(_, s)| s).collect();
        Ok(format!(
            "{}{s_body}{}",
            style_split.open_tag, style_split.close_tag
        ))
    };

    loop {
        let pos_before = reader.buffer_position() as usize;
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) => {
                let local = local_name_str(e.name().as_ref());
                if depth == 1
                    && local == "style"
                    && attr_val(e, "w:type").as_deref() == Some("table")
                    && attr_val(e, "w:styleId").as_deref() == Some(tbl_style_id)
                {
                    out.push_str(&styles_xml[last_copied..pos_before]);
                    active_start = Some(pos_before);
                }
                depth += 1;
            }
            Ok(Event::Empty(ref e)) => {
                let pos_after = reader.buffer_position() as usize;
                let local = local_name_str(e.name().as_ref());
                if depth == 1
                    && local == "style"
                    && attr_val(e, "w:type").as_deref() == Some("table")
                    && attr_val(e, "w:styleId").as_deref() == Some(tbl_style_id)
                {
                    out.push_str(&styles_xml[last_copied..pos_before]);
                    let raw_open = styles_xml[pos_before..pos_after]
                        .trim_end()
                        .strip_suffix("/>")
                        .map(|s| format!("{s}></w:style>"))
                        .unwrap_or_else(|| styles_xml[pos_before..pos_after].to_string());
                    out.push_str(&patch_single_tbl(&raw_open)?);
                    last_copied = pos_after;
                }
            }
            Ok(Event::End(_)) => {
                let pos_after = reader.buffer_position() as usize;
                depth = depth.saturating_sub(1);
                if depth == 1 {
                    if let Some(start_idx) = active_start.take() {
                        out.push_str(&patch_single_tbl(&styles_xml[start_idx..pos_after])?);
                        last_copied = pos_after;
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("解析表格样式 XML 失败: {e}")),
            _ => {}
        }
        buf.clear();
    }
    out.push_str(&styles_xml[last_copied..]);
    Ok(out)
}

fn collect_sect_hf_rids(xml: &str, out: &mut HashSet<String>) {
    if xml.trim().is_empty() {
        return;
    }
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                let local = local_name_str(e.name().as_ref());
                if local == "headerReference" || local == "footerReference" {
                    if let Some(rid) = attr_val(e, "r:id").filter(|s| !s.trim().is_empty()) {
                        out.insert(rid);
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
}

fn extract_sect_hf_ref_map(sect_xml: &str) -> (HashMap<String, String>, HashMap<String, String>) {
    let mut hdrs = HashMap::new();
    let mut ftrs = HashMap::new();
    let mut reader = Reader::from_str(sect_xml);
    let mut buf = Vec::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                let local = local_name_str(e.name().as_ref());
                if local == "headerReference" {
                    if let (Some(tp), Some(rid)) = (attr_val(e, "w:type"), attr_val(e, "r:id")) {
                        hdrs.insert(tp.to_ascii_lowercase(), rid);
                    }
                } else if local == "footerReference" {
                    if let (Some(tp), Some(rid)) = (attr_val(e, "w:type"), attr_val(e, "r:id")) {
                        ftrs.insert(tp.to_ascii_lowercase(), rid);
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    (hdrs, ftrs)
}

/// Patches body-slot `slot_sect_pr_xml` (and trailing `sect_pr_xml` only when body owns it),
/// keeping cover `prefix_xml` and non-body sections untouched.
pub(super) fn patch_body_slot_sect_pr(
    shell: &mut SanitizedDotxShell,
    snap_page: Option<&PageSetup>,
    geom: &SectionGeometry,
    hf_refs: Option<&SectionHeaderFooterRefs>,
    different_first_page: Option<bool>,
) -> Result<(), String> {
    shell.slot_sect_pr_xml = patch_sect_pr_xml(
        &shell.slot_sect_pr_xml,
        snap_page,
        geom,
        hf_refs,
        different_first_page,
        None,
    )?;
    if !shell.slot_had_inline_sect_pr || shell.suffix_xml.is_empty() {
        shell.sect_pr_xml = patch_sect_pr_xml(
            &shell.sect_pr_xml,
            snap_page,
            geom,
            hf_refs,
            different_first_page,
            None,
        )?;
    }
    Ok(())
}

/// Updates simple headers/footers on unlocked shells while protecting rIds referenced by prefix/suffix.
pub(super) fn update_simple_headers_footers(
    shell: &mut SanitizedDotxShell,
    effective: &StyleProfile,
    base: &StyleProfile,
    stories: super::template_bake::StoryUpdate,
    geom: &SectionGeometry,
    page_changed: bool,
) -> Result<(), String> {
    let (original, independent_even) = match stories {
        super::template_bake::StoryUpdate::Rebuild => (None, false),
        super::template_bake::StoryUpdate::Direct {
            independent_even_footer,
        } => (Some(&base.header_footer), independent_even_footer),
    };
    let hf = &effective.header_footer;
    let different_first_page = hf.different_first_page.unwrap_or(false);
    let different_odd_even = hf.different_odd_even.unwrap_or(false);
    let default_hdr_text = if hf.show_header {
        Some(hf.header_text.as_str())
    } else {
        None
    };
    let default_ftr_text = if hf.show_footer {
        Some(hf.footer_text.as_str())
    } else {
        None
    };
    let show_page_num = hf.show_footer && hf.show_page_number;

    let mut protected_rids = HashSet::new();
    collect_sect_hf_rids(&shell.prefix_xml, &mut protected_rids);
    if shell.slot_had_inline_sect_pr && !shell.suffix_xml.is_empty() {
        collect_sect_hf_rids(&shell.suffix_xml, &mut protected_rids);
        collect_sect_hf_rids(&shell.sect_pr_xml, &mut protected_rids);
    }

    let (old_hdr_refs, old_ftr_refs) = extract_sect_hf_ref_map(&shell.slot_sect_pr_xml);
    // A linked first/even story can share either the relationship or its
    // target with the default. A changed slot must then get a fresh part.
    if original.is_some() {
        let mut owners = HashMap::new();
        for rid in old_hdr_refs.values().chain(old_ftr_refs.values()) {
            let path = shell
                .doc_rels
                .iter()
                .find(|r| r.id == *rid)
                .and_then(|r| resolve_ooxml_target("word", &r.target))
                .ok_or("页眉或页脚引用缺失")?;
            if let Some(owner) = owners.insert(path, rid) {
                protected_rids.insert(owner.clone());
                protected_rids.insert(rid.clone());
            }
        }
    }
    let mut existing_paths: Vec<String> = Vec::new();
    existing_paths.extend(shell.headers.keys().cloned());
    existing_paths.extend(shell.footers.keys().cloned());
    existing_paths.extend(shell.media.keys().cloned());
    existing_paths.extend(shell.theme_entries.keys().cloned());
    existing_paths.extend(shell.part_rels.keys().cloned());

    let mut alloc = OdIdAllocator::from_existing(&shell.doc_rels, &existing_paths);

    let mut upsert_part =
        |is_header: bool, kind: &str, xml_bytes: Vec<u8>| -> Result<String, String> {
            let xml_str = String::from_utf8(xml_bytes).map_err(|e| e.to_string())?;
            let old_map = if is_header {
                &old_hdr_refs
            } else {
                &old_ftr_refs
            };
            if let Some(old_rid) = old_map.get(kind) {
                if !protected_rids.contains(old_rid) {
                    if let Some(rel) = shell.doc_rels.iter().find(|r| r.id == *old_rid) {
                        if let Some(zip_path) = resolve_ooxml_target("word", &rel.target) {
                            if is_header {
                                shell.headers.insert(zip_path, xml_str);
                            } else {
                                shell.footers.insert(zip_path, xml_str);
                            }
                            return Ok(old_rid.clone());
                        }
                    }
                }
            }
            let filename = if is_header {
                alloc.alloc_header_filename()
            } else {
                alloc.alloc_footer_filename()
            };
            let rid = alloc.alloc_rid();
            shell.doc_rels.push(SanitizedRel {
                id: rid.clone(),
                rel_type: if is_header { REL_HEADER } else { REL_FOOTER }.to_string(),
                target: filename.clone(),
            });
            let zip_path = format!("word/{filename}");
            if is_header {
                shell.headers.insert(zip_path, xml_str);
            } else {
                shell.footers.insert(zip_path, xml_str);
            }
            Ok(rid)
        };

    // Direct imports retain source XML that a profile cannot express (for
    // example a distinct even footer or a PAGE field on the first page).
    // Compare the controls for each story before touching its relationship.
    let header_changed = original.is_none_or(|o| {
        o.show_header != hf.show_header
            || o.header_text != hf.header_text
            || o.header_border_bottom != hf.header_border_bottom
    });
    let footer_changed = original.is_none_or(|o| {
        o.show_footer != hf.show_footer
            || o.footer_text != hf.footer_text
            || o.show_page_number != hf.show_page_number
            || o.page_number_format != hf.page_number_format
            || o.page_number_align != hf.page_number_align
            || o.page_number_size_pt != hf.page_number_size_pt
            || o.page_number_font != hf.page_number_font
    });
    let default_hdr_rid = match old_hdr_refs.get("default") {
        Some(id) if !header_changed => id.clone(),
        _ => upsert_part(
            true,
            "default",
            build_header_xml_with_text(effective, default_hdr_text)?,
        )?,
    };
    let default_ftr_rid = match old_ftr_refs.get("default") {
        Some(id) if !footer_changed => id.clone(),
        _ => upsert_part(
            false,
            "default",
            build_footer_xml_with_opts(effective, default_ftr_text, show_page_num, false)?,
        )?,
    };

    let first_was_active = original.is_some_and(|o| o.different_first_page == Some(true));
    let even_was_active = original.is_some_and(|o| o.different_odd_even == Some(true));
    let mut variant = |is_header: bool,
                       kind: &str,
                       active: bool,
                       was_active: bool,
                       changed: bool,
                       xml: Vec<u8>|
     -> Result<Option<String>, String> {
        let old = if is_header {
            &old_hdr_refs
        } else {
            &old_ftr_refs
        }
        .get(kind);
        if !active {
            // Inactive source stories may still be referenced by a section.
            return Ok(if original.is_some() && !was_active {
                old.cloned()
            } else {
                None
            });
        }
        if !changed && (was_active || old.is_some()) {
            return Ok(old.cloned());
        }
        upsert_part(is_header, kind, xml).map(Some)
    };
    let first_hdr_rid = variant(
        true,
        "first",
        different_first_page,
        first_was_active,
        original.is_none_or(|o| o.first_page_header_text != hf.first_page_header_text),
        build_header_xml_with_text(effective, hf.first_page_header_text.as_deref())?,
    )?;
    let first_ftr_rid = variant(
        false,
        "first",
        different_first_page,
        first_was_active,
        original.is_none_or(|o| o.first_page_footer_text != hf.first_page_footer_text),
        build_footer_xml_with_opts(
            effective,
            hf.first_page_footer_text.as_deref(),
            false,
            false,
        )?,
    )?;
    let even_text = hf
        .even_header_text
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .or(default_hdr_text);
    let even_hdr_rid = variant(
        true,
        "even",
        different_odd_even,
        even_was_active,
        original.is_none_or(|o| o.even_header_text != hf.even_header_text),
        build_header_xml_with_text(effective, even_text)?,
    )?;
    let even_ftr_rid = variant(
        false,
        "even",
        different_odd_even,
        even_was_active,
        !independent_even
            && (footer_changed
                || original.is_none_or(|o| {
                    o.even_footer_align != hf.even_footer_align
                        || o.even_page_number_align != hf.even_page_number_align
                })),
        build_footer_xml_with_opts(effective, default_ftr_text, show_page_num, true)?,
    )?;

    let hf_refs = SectionHeaderFooterRefs {
        default_hdr_rid,
        default_ftr_rid,
        first_hdr_rid,
        first_ftr_rid,
        even_hdr_rid,
        even_ftr_rid,
        different_first_page,
    };

    let snap_page = page_changed.then_some(&base.page);
    patch_body_slot_sect_pr(
        shell,
        snap_page,
        geom,
        Some(&hf_refs),
        Some(different_first_page),
    )?;

    let mut active_rids = HashSet::new();
    collect_sect_hf_rids(&shell.prefix_xml, &mut active_rids);
    collect_sect_hf_rids(&shell.suffix_xml, &mut active_rids);
    collect_sect_hf_rids(&shell.slot_sect_pr_xml, &mut active_rids);
    collect_sect_hf_rids(&shell.sect_pr_xml, &mut active_rids);

    let mut removed_targets = Vec::new();
    shell.doc_rels.retain(|r| {
        let is_hf_rel = r.rel_type.to_ascii_lowercase().ends_with("/header")
            || r.rel_type.to_ascii_lowercase().ends_with("/footer");
        if is_hf_rel && !active_rids.contains(&r.id) {
            removed_targets.push(r.target.clone());
            false
        } else {
            true
        }
    });
    for target in removed_targets {
        if let Some(zip_path) = resolve_ooxml_target("word", &target) {
            if !shell
                .doc_rels
                .iter()
                .any(|r| resolve_ooxml_target("word", &r.target).as_ref() == Some(&zip_path))
            {
                shell.headers.remove(&zip_path);
                shell.footers.remove(&zip_path);
            }
        }
    }

    shell.settings_xml = Some(set_settings_even_odd_headers(
        shell.settings_xml.as_deref(),
        different_odd_even,
    )?);
    Ok(())
}
