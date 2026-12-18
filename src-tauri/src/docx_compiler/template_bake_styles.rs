use super::ooxml_patch::float_diff;
use super::styles_patch::{
    append_styles_xml_entries, patch_single_style_xml, style_role_diffs_present,
};
use super::template_bake::{
    get_role_style_id, get_typography_spec, get_typography_spec_mut, set_role_style_id,
    SharedStyleConflictStrategy, TemplateBakeRequest, ROLE_DEFS,
};
use crate::common::xml::{attr_val, escape_xml_attr, local_name_str};
use crate::models::{DotxRoleMap, SharedStyleSplitInfo, StyleProfile, TextStyleSpec};
use crate::template_pkg::SanitizedDotxShell;
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Default)]
struct RawStyleMeta {
    is_default: bool,
    based_on: Option<String>,
    has_font_zh: bool,
    has_font_en: bool,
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
                            cur_meta = RawStyleMeta {
                                is_default: matches!(
                                    attr_val(e, "w:default").as_deref(),
                                    Some("1" | "true" | "on")
                                ),
                                ..Default::default()
                            };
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
                        "ind" if in_ppr => {
                            cur_meta.has_ind = [
                                "w:firstLine",
                                "w:firstLineChars",
                                "w:hanging",
                                "w:hangingChars",
                            ]
                            .iter()
                            .any(|a| attr_val(e, a).is_some())
                        }
                        "keepNext" if in_ppr => cur_meta.has_keep_next = true,
                        "spacing" if in_ppr => {
                            if attr_val(e, "w:before").is_some()
                                || attr_val(e, "w:beforeLines").is_some()
                                || attr_val(e, "w:beforeAutospacing").is_some()
                            {
                                cur_meta.has_spacing_before = true;
                            }
                            if attr_val(e, "w:after").is_some()
                                || attr_val(e, "w:afterLines").is_some()
                                || attr_val(e, "w:afterAutospacing").is_some()
                            {
                                cur_meta.has_spacing_after = true;
                            }
                            if attr_val(e, "w:line").is_some() {
                                cur_meta.has_spacing_line = true;
                            }
                        }
                        "rFonts" if in_rpr => {
                            cur_meta.has_font_zh = attr_val(e, "w:eastAsia").is_some()
                                || attr_val(e, "w:eastAsiaTheme").is_some();
                            cur_meta.has_font_en =
                                ["w:ascii", "w:asciiTheme", "w:hAnsi", "w:hAnsiTheme"]
                                    .iter()
                                    .any(|a| attr_val(e, a).is_some());
                        }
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
    inherited: &TextStyleSpec,
    edited: &TextStyleSpec,
) -> Result<String, String> {
    // Keep native inheritance for properties this edit does not own. Level 9
    // prevents a derived body role inheriting a shared heading's outline level.
    let stub = format!(
        r#"<w:style w:type="paragraph" w:styleId="{id}"><w:name w:val="{id}"/><w:basedOn w:val="{base}"/><w:qFormat/><w:pPr><w:outlineLvl w:val="{level}"/></w:pPr></w:style>"#,
        id = escape_xml_attr(derived_id),
        base = escape_xml_attr(orig_sid),
        level = outline_lvl.unwrap_or(9),
    );
    patch_single_style_xml(&stub, inherited, edited, false)
}

/// If every editable owner changes, the original can still be needed by a
/// cover, signature, header or footer, including through a basedOn chain.
fn fixed_paragraph_styles(
    shell: &SanitizedDotxShell,
    meta: &HashMap<String, RawStyleMeta>,
) -> Result<HashSet<String>, String> {
    let mut ids = HashSet::new();
    let mut has_paragraphs = false;
    for xml in [&shell.prefix_xml, &shell.suffix_xml]
        .into_iter()
        .chain(shell.headers.values())
        .chain(shell.footers.values())
    {
        let mut reader = Reader::from_str(xml);
        loop {
            match reader
                .read_event()
                .map_err(|e| format!("读取固定区样式失败: {e}"))?
            {
                Event::Eof => break,
                Event::Start(e) | Event::Empty(e) => {
                    match local_name_str(e.name().as_ref()).as_str() {
                        "p" => has_paragraphs = true,
                        "pStyle" => {
                            if let Some(id) = attr_val(&e, "w:val") {
                                ids.insert(id);
                            }
                        }
                        _ => {}
                    }
                }
                _ => {}
            }
        }
    }
    if has_paragraphs {
        ids.extend(
            meta.iter()
                .filter(|(_, m)| m.is_default)
                .map(|(id, _)| id.clone()),
        );
    }
    let mut pending: Vec<_> = ids.iter().cloned().collect();
    while let Some(id) = pending.pop() {
        if let Some(parent) = meta.get(&id).and_then(|m| m.based_on.as_ref()) {
            if ids.insert(parent.clone()) {
                pending.push(parent.clone());
            }
        }
    }
    Ok(ids)
}

pub(super) fn resolve_shared_style_conflicts(
    styles_xml: &str,
    shell: &SanitizedDotxShell,
    req: &TemplateBakeRequest<'_>,
    suppress_headings: bool,
) -> Result<
    (
        String,
        DotxRoleMap,
        Vec<SharedStyleSplitInfo>,
        HashSet<String>,
    ),
    String,
> {
    let role_map = req.role_map;
    let base_profile = req.base_profile;
    let effective_profile = req.effective_profile;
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
    if groups.is_empty() {
        return Ok((
            styles_xml.to_string(),
            updated_rm,
            splits,
            newly_created_sids,
        ));
    }
    let (mut used_ids_lower, para_meta) = parse_styles_meta(styles_xml);
    let fixed = fixed_paragraph_styles(shell, &para_meta)?;

    for (orig_sid, indices) in groups {
        if indices.len() < 2 && !fixed.contains(&orig_sid) {
            continue;
        }
        let suppressed = |idx: usize| suppress_headings && ROLE_DEFS[idx].outline_lvl.is_some();
        let edited = |idx: usize| {
            let key = ROLE_DEFS[idx].key;
            style_role_diffs_present(
                get_typography_spec(&base_profile.typography, key),
                get_typography_spec(&effective_profile.typography, key),
                suppressed(idx),
            ) != (false, false)
        };
        // Keep an untouched owner on the original ID. This also protects fixed
        // stories referencing it when only the higher-priority role was edited.
        let primary_idx = indices
            .iter()
            .copied()
            .find(|&idx| !edited(idx))
            .unwrap_or(indices[0]);
        let primary_eff =
            get_typography_spec(&effective_profile.typography, ROLE_DEFS[primary_idx].key);
        let mut conflicting_indices = Vec::new();
        for &sec_idx in &indices {
            if sec_idx == primary_idx {
                continue;
            }
            let sec_eff =
                get_typography_spec(&effective_profile.typography, ROLE_DEFS[sec_idx].key);
            let divergent = style_role_diffs_present(primary_eff, sec_eff, false) != (false, false);
            if divergent || suppressed(primary_idx) != suppressed(sec_idx) {
                conflicting_indices.push(sec_idx);
            }
        }
        if !conflicting_indices.is_empty()
            && req.conflict_strategy == SharedStyleConflictStrategy::Reject
        {
            let names: Vec<&str> = indices.iter().map(|&i| ROLE_DEFS[i].key).collect();
            return Err(format!(
                "[SHARED_STYLE_CONFLICT] 原生样式 \"{orig_sid}\" 被多个语义角色共享（{}）且排版参数存在冲突，请拆分为独立派生样式后再保存",
                names.join("、")
            ));
        }
        let keep_original = fixed.contains(&orig_sid);
        if keep_original {
            conflicting_indices = indices.iter().copied().filter(|&idx| edited(idx)).collect();
        }
        for sec_idx in conflicting_indices {
            let def = &ROLE_DEFS[sec_idx];
            let sec_eff = get_typography_spec(&effective_profile.typography, def.key);
            let derived_id = alloc_derived_style_id(def.derived_base_id, &mut used_ids_lower);
            let xml = build_derived_style_xml(
                &derived_id,
                &orig_sid,
                def.outline_lvl,
                if !keep_original && edited(primary_idx) {
                    primary_eff
                } else {
                    get_typography_spec(&base_profile.typography, def.key)
                },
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

    let next_xml = append_styles_xml_entries(styles_xml, &new_style_xmls)?;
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
            if !meta.has_font_zh && anc_base.font_zh != anc_eff.font_zh {
                target_snap.font_zh = anc_eff.font_zh.clone();
            }
            if !meta.has_font_en && anc_base.font_en != anc_eff.font_en {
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
            if !meta.has_spacing_line
                && (!anc_base
                    .line_spacing_rule
                    .eq_ignore_ascii_case(&anc_eff.line_spacing_rule)
                    || float_diff(anc_base.line_spacing_value, anc_eff.line_spacing_value))
            {
                target_snap.line_spacing_rule = anc_eff.line_spacing_rule.clone();
                target_snap.line_spacing_value = anc_eff.line_spacing_value;
            }
            if !meta.has_spacing_before
                && float_diff(anc_base.space_before_pt, anc_eff.space_before_pt)
            {
                target_snap.space_before_pt = anc_eff.space_before_pt;
            }
            if !meta.has_spacing_after
                && float_diff(anc_base.space_after_pt, anc_eff.space_after_pt)
            {
                target_snap.space_after_pt = anc_eff.space_after_pt;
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
    }

    cascade_snap
}
