use super::ooxml_patch::{float_diff, split_direct_children, upsert_child_slot};
use super::styles_patch::{ct_ppr_order, patch_single_style_xml, style_role_diffs_present};
use super::template_bake::{
    get_role_style_id, get_typography_spec, get_typography_spec_mut, set_role_style_id,
    SharedStyleConflictStrategy, ROLE_DEFS,
};
use crate::common::xml::{attr_val, escape_xml_attr, local_name_str};
use crate::models::{DotxRoleMap, SharedStyleSplitInfo, StyleProfile, TextStyleSpec};
use crate::ooxml::color::has_visible_color;
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Default)]
struct RawStyleMeta {
    based_on: Option<String>,
    has_rfonts: bool,
    has_sz: bool,
    has_b: bool,
    has_i: bool,
    has_color: bool,
    has_jc: bool,
    has_spacing_before: bool,
    has_spacing_after: bool,
    has_spacing_line: bool,
    has_ind: bool,
    has_keep_next: bool,
    has_pbdr_bottom: bool,
    has_shd: bool,
}

fn parse_styles_meta(styles_xml: &str) -> (HashSet<String>, HashMap<String, RawStyleMeta>) {
    let mut all_ids_lower = HashSet::new();
    let mut para_meta = HashMap::new();
    let mut reader = Reader::from_str(styles_xml);
    let mut buf = Vec::new();
    let mut depth = 0usize;
    let mut cur_id: Option<String> = None;
    let mut cur_meta = RawStyleMeta::default();
    let mut in_ppr = false;
    let mut in_rpr = false;
    let mut in_pbdr = false;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Eof) | Err(_) => break,
            Ok(ref ev @ (Event::Start(ref e) | Event::Empty(ref e))) => {
                let is_start = matches!(ev, Event::Start(_));
                let local = local_name_str(e.name().as_ref());
                if depth == 1 && local == "style" {
                    if let Some(sid) = attr_val(e, "w:styleId") {
                        all_ids_lower.insert(sid.to_ascii_lowercase());
                        let stype = attr_val(e, "w:type").unwrap_or_default();
                        if is_start && (stype == "paragraph" || stype.is_empty()) {
                            cur_id = Some(sid);
                            cur_meta = RawStyleMeta::default();
                            in_ppr = false;
                            in_rpr = false;
                            in_pbdr = false;
                        }
                    }
                } else if cur_id.is_some() {
                    match local.as_str() {
                        "basedOn" => cur_meta.based_on = attr_val(e, "w:val"),
                        "pPr" if is_start => in_ppr = true,
                        "rPr" if is_start => in_rpr = true,
                        "pBdr" if is_start && in_ppr => in_pbdr = true,
                        "bottom" if in_pbdr => cur_meta.has_pbdr_bottom = true,
                        "shd" if in_ppr && !in_rpr => cur_meta.has_shd = true,
                        "jc" if in_ppr => cur_meta.has_jc = true,
                        "ind" if in_ppr => cur_meta.has_ind = true,
                        "keepNext" if in_ppr => cur_meta.has_keep_next = true,
                        "spacing" if in_ppr => {
                            if attr_val(e, "w:before").is_some()
                                || attr_val(e, "w:beforeLines").is_some()
                            {
                                cur_meta.has_spacing_before = true;
                            }
                            if attr_val(e, "w:after").is_some()
                                || attr_val(e, "w:afterLines").is_some()
                            {
                                cur_meta.has_spacing_after = true;
                            }
                            if attr_val(e, "w:line").is_some() {
                                cur_meta.has_spacing_line = true;
                            }
                        }
                        "rFonts" if in_rpr => cur_meta.has_rfonts = true,
                        "sz" if in_rpr => cur_meta.has_sz = true,
                        "b" if in_rpr => cur_meta.has_b = true,
                        "i" if in_rpr => cur_meta.has_i = true,
                        "color" if in_rpr => cur_meta.has_color = true,
                        _ => {}
                    }
                }
                if is_start {
                    depth += 1;
                }
            }
            Ok(Event::End(ref e)) => {
                let local = local_name_str(e.name().as_ref());
                depth = depth.saturating_sub(1);
                if depth == 1 && local == "style" {
                    if let Some(sid) = cur_id.take() {
                        para_meta.insert(sid, std::mem::take(&mut cur_meta));
                    }
                    in_ppr = false;
                    in_rpr = false;
                    in_pbdr = false;
                } else if cur_id.is_some() {
                    match local.as_str() {
                        "pBdr" => in_pbdr = false,
                        "pPr" => {
                            in_ppr = false;
                            in_pbdr = false;
                        }
                        "rPr" => in_rpr = false,
                        _ => {}
                    }
                }
            }
            _ => {}
        }
        buf.clear();
    }

    (all_ids_lower, para_meta)
}

fn alloc_derived_style_id(base: &str, used_lower: &mut HashSet<String>) -> String {
    if used_lower.insert(base.to_ascii_lowercase()) {
        return base.to_string();
    }
    let mut n = 2usize;
    loop {
        let cand = format!("{base}_{n}");
        if used_lower.insert(cand.to_ascii_lowercase()) {
            return cand;
        }
        n += 1;
    }
}

fn build_derived_style_xml(
    derived_id: &str,
    orig_sid: &str,
    outline_lvl: Option<u8>,
    primary_eff: &TextStyleSpec,
    sec_eff: &TextStyleSpec,
) -> Result<String, String> {
    let stub = format!(
        "<w:style w:type=\"paragraph\" w:styleId=\"{}\"><w:name w:val=\"{}\"/><w:basedOn w:val=\"{}\"/><w:qFormat/></w:style>",
        escape_xml_attr(derived_id),
        escape_xml_attr(derived_id),
        escape_xml_attr(orig_sid),
    );
    let sec_bg_visible = sec_eff
        .background_color
        .as_deref()
        .is_some_and(has_visible_color);
    let prim_bg_visible = primary_eff
        .background_color
        .as_deref()
        .is_some_and(has_visible_color);
    let anti_snap = TextStyleSpec {
        font_zh: String::new(),
        font_en: String::new(),
        size_pt: -1.0,
        bold: !sec_eff.bold,
        italic: !sec_eff.italic,
        color: String::new(),
        align: String::new(),
        line_spacing_rule: String::new(),
        line_spacing_value: -1.0,
        space_before_pt: -1.0,
        space_after_pt: -1.0,
        first_line_indent_chars: if sec_eff.first_line_indent_chars > 0.0 {
            0.0
        } else {
            1.0
        },
        keep_with_next: if sec_eff.keep_with_next.unwrap_or(false) {
            None
        } else if primary_eff.keep_with_next.unwrap_or(false)
            || sec_eff.keep_with_next == Some(false)
        {
            Some(true)
        } else {
            None
        },
        border_bottom: if sec_eff.border_bottom.unwrap_or(false) {
            None
        } else if primary_eff.border_bottom.unwrap_or(false) || sec_eff.border_bottom == Some(false)
        {
            Some(true)
        } else {
            None
        },
        background_color: if sec_bg_visible {
            None
        } else if prim_bg_visible {
            Some("#010203".to_string())
        } else {
            None
        },
    };
    let mut patched = patch_single_style_xml(&stub, &anti_snap, sec_eff, false)?;
    if outline_lvl.is_some() || (prim_bg_visible && !sec_bg_visible) {
        let mut style_split = split_direct_children(&patched)?;
        if let Some((_, ppr_xml)) = style_split.children.iter_mut().find(|(n, _)| n == "pPr") {
            let mut ppr_split = split_direct_children(ppr_xml)?;
            if let Some(lvl) = outline_lvl {
                upsert_child_slot(
                    &mut ppr_split.children,
                    "outlineLvl",
                    Some(format!("<w:outlineLvl w:val=\"{lvl}\"/>")),
                );
            }
            if prim_bg_visible && !sec_bg_visible {
                upsert_child_slot(
                    &mut ppr_split.children,
                    "shd",
                    Some("<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"auto\"/>".to_string()),
                );
            }
            ppr_split
                .children
                .sort_by_key(|(name, _)| ct_ppr_order(name));
            let inner: String = ppr_split.children.into_iter().map(|(_, s)| s).collect();
            *ppr_xml = format!("{}{inner}{}", ppr_split.open_tag, ppr_split.close_tag);
        }
        let s_body: String = style_split.children.into_iter().map(|(_, s)| s).collect();
        patched = format!("{}{s_body}{}", style_split.open_tag, style_split.close_tag);
    }
    Ok(patched)
}

fn insert_styles_into_xml(styles_xml: &str, additions: &[String]) -> Result<String, String> {
    if additions.is_empty() {
        return Ok(styles_xml.to_string());
    }
    let idx = styles_xml
        .rfind("</w:styles>")
        .ok_or_else(|| "word/styles.xml 缺少 </w:styles> 结束标签".to_string())?;
    let mut out =
        String::with_capacity(styles_xml.len() + additions.iter().map(String::len).sum::<usize>());
    out.push_str(&styles_xml[..idx]);
    for item in additions {
        out.push_str(item);
    }
    out.push_str(&styles_xml[idx..]);
    Ok(out)
}

pub(super) fn resolve_shared_style_conflicts(
    styles_xml: &str,
    base_profile: &StyleProfile,
    effective_profile: &StyleProfile,
    role_map: &DotxRoleMap,
    strategy: SharedStyleConflictStrategy,
) -> Result<
    (
        String,
        DotxRoleMap,
        Vec<SharedStyleSplitInfo>,
        HashSet<String>,
    ),
    String,
> {
    let mut groups: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    for (idx, def) in ROLE_DEFS.iter().enumerate() {
        if let Some(sid) = get_role_style_id(role_map, def.key) {
            groups.entry(sid.to_string()).or_default().push(idx);
        }
    }

    let mut updated_rm = role_map.clone();
    let mut splits = Vec::new();
    let mut new_style_xmls = Vec::new();
    let mut newly_created_sids = HashSet::new();
    let (mut used_ids_lower, _) = parse_styles_meta(styles_xml);

    for (orig_sid, indices) in groups {
        if indices.len() < 2 {
            continue;
        }
        let primary_idx = indices[0];
        let primary_eff =
            get_typography_spec(&effective_profile.typography, ROLE_DEFS[primary_idx].key);
        let mut conflicting_indices = Vec::new();
        for &sec_idx in &indices[1..] {
            let sec_eff =
                get_typography_spec(&effective_profile.typography, ROLE_DEFS[sec_idx].key);
            let (p_diff, r_diff) = style_role_diffs_present(primary_eff, sec_eff, false);
            if p_diff || r_diff {
                conflicting_indices.push(sec_idx);
            }
        }
        if conflicting_indices.is_empty() {
            continue;
        }
        if strategy == SharedStyleConflictStrategy::Reject {
            let names: Vec<&str> = indices.iter().map(|&i| ROLE_DEFS[i].key).collect();
            return Err(format!(
                "[SHARED_STYLE_CONFLICT] 原生样式 \"{orig_sid}\" 被多个语义角色共享（{}）且排版参数存在冲突，请拆分为独立派生样式后再保存",
                names.join("、")
            ));
        }
        for sec_idx in conflicting_indices {
            let def = &ROLE_DEFS[sec_idx];
            let sec_eff = get_typography_spec(&effective_profile.typography, def.key);
            let derived_id = alloc_derived_style_id(def.derived_base_id, &mut used_ids_lower);
            let xml = build_derived_style_xml(
                &derived_id,
                &orig_sid,
                def.outline_lvl,
                primary_eff,
                sec_eff,
            )?;
            new_style_xmls.push(xml);
            newly_created_sids.insert(derived_id.clone());
            set_role_style_id(&mut updated_rm, def.key, derived_id.clone());
            splits.push(SharedStyleSplitInfo {
                role: def.key.to_string(),
                original_style_id: orig_sid.clone(),
                derived_style_id: derived_id,
            });
        }
    }

    let _ = base_profile;
    let next_xml = insert_styles_into_xml(styles_xml, &new_style_xmls)?;
    Ok((next_xml, updated_rm, splits, newly_created_sids))
}

/// Adjusts `base_profile` per mapped child style when an ancestor style changed via `<w:basedOn>`
/// inheritance, ensuring untouched child properties serialize explicit overrides instead of drifting.
pub(super) fn build_cascade_aware_snapshot(
    styles_xml: &str,
    role_map: &DotxRoleMap,
    base_profile: &StyleProfile,
    effective_profile: &StyleProfile,
    newly_created_sids: &HashSet<String>,
) -> StyleProfile {
    let (_, para_meta) = parse_styles_meta(styles_xml);
    let mut sid_to_roles: HashMap<&str, Vec<&'static str>> = HashMap::new();
    for def in &ROLE_DEFS {
        if let Some(sid) = get_role_style_id(role_map, def.key) {
            sid_to_roles.entry(sid).or_default().push(def.key);
        }
    }

    let heading_or_body_color_changed = ["body", "h1", "h2", "h3", "h4"].iter().any(|k| {
        get_typography_spec(&base_profile.typography, k).color
            != get_typography_spec(&effective_profile.typography, k).color
    });

    let mut cascade_snap = base_profile.clone();

    for def in &ROLE_DEFS {
        let Some(sid) = get_role_style_id(role_map, def.key) else {
            continue;
        };
        if newly_created_sids.contains(sid) {
            continue;
        }
        let Some(meta) = para_meta.get(sid) else {
            continue;
        };

        let mut ancestors: Vec<&'static str> = Vec::new();
        let mut visited: HashSet<&str> = HashSet::new();
        visited.insert(sid);
        let mut cur = meta;
        for _ in 0..16 {
            let Some(ref parent_id) = cur.based_on else {
                break;
            };
            if !visited.insert(parent_id.as_str()) {
                break;
            }
            if let Some(roles) = sid_to_roles.get(parent_id.as_str()) {
                ancestors.extend(roles.iter().copied());
            }
            if let Some(parent_meta) = para_meta.get(parent_id.as_str()) {
                cur = parent_meta;
            } else {
                break;
            }
        }

        let target_snap = get_typography_spec_mut(&mut cascade_snap.typography, def.key);
        for anc_key in ancestors {
            let anc_base = get_typography_spec(&base_profile.typography, anc_key);
            let anc_eff = get_typography_spec(&effective_profile.typography, anc_key);
            if !meta.has_rfonts && anc_base.font_zh != anc_eff.font_zh {
                target_snap.font_zh = anc_eff.font_zh.clone();
            }
            if !meta.has_rfonts && anc_base.font_en != anc_eff.font_en {
                target_snap.font_en = anc_eff.font_en.clone();
            }
            if !meta.has_sz && float_diff(anc_base.size_pt, anc_eff.size_pt) {
                target_snap.size_pt = anc_eff.size_pt;
            }
            if !meta.has_b && anc_base.bold != anc_eff.bold {
                target_snap.bold = anc_eff.bold;
            }
            if !meta.has_i && anc_base.italic != anc_eff.italic {
                target_snap.italic = anc_eff.italic;
            }
            if !meta.has_color && anc_base.color != anc_eff.color {
                target_snap.color = anc_eff.color.clone();
            }
            if !meta.has_jc && anc_base.align != anc_eff.align {
                target_snap.align = anc_eff.align.clone();
            }
            if (!meta.has_spacing_line
                && (!anc_base
                    .line_spacing_rule
                    .eq_ignore_ascii_case(&anc_eff.line_spacing_rule)
                    || float_diff(anc_base.line_spacing_value, anc_eff.line_spacing_value)))
                || (!meta.has_spacing_before
                    && float_diff(anc_base.space_before_pt, anc_eff.space_before_pt))
                || (!meta.has_spacing_after
                    && float_diff(anc_base.space_after_pt, anc_eff.space_after_pt))
            {
                if !meta.has_spacing_line {
                    target_snap.line_spacing_rule = anc_eff.line_spacing_rule.clone();
                    target_snap.line_spacing_value = anc_eff.line_spacing_value;
                }
                if !meta.has_spacing_before {
                    target_snap.space_before_pt = anc_eff.space_before_pt;
                }
                if !meta.has_spacing_after {
                    target_snap.space_after_pt = anc_eff.space_after_pt;
                }
            }
            if !meta.has_ind
                && float_diff(
                    anc_base.first_line_indent_chars,
                    anc_eff.first_line_indent_chars,
                )
            {
                target_snap.first_line_indent_chars = anc_eff.first_line_indent_chars;
            }
            if !meta.has_keep_next
                && anc_base.keep_with_next.unwrap_or(false)
                    != anc_eff.keep_with_next.unwrap_or(false)
            {
                target_snap.keep_with_next = anc_eff.keep_with_next;
            }
            if !meta.has_pbdr_bottom
                && anc_base.border_bottom.unwrap_or(false) != anc_eff.border_bottom.unwrap_or(false)
            {
                target_snap.border_bottom = anc_eff.border_bottom;
            }
            if !meta.has_shd && anc_base.background_color != anc_eff.background_color {
                target_snap.background_color = anc_eff.background_color.clone();
            }
        }

        if matches!(def.key, "h1" | "h2" | "h3" | "h4")
            && !meta.has_color
            && heading_or_body_color_changed
        {
            target_snap.color.clear();
        }
    }

    cascade_snap
}
