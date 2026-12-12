use std::collections::{BTreeMap, HashMap, HashSet};

use crate::models::{
    DotxTemplateEntry, TemplateFieldDef, TemplateFieldModification, TemplateFieldSchemaDiff,
    TemplateReloadDiff, TemplateSlotKind, TextStyleSpec,
};
use crate::template_pkg::{
    classify_fixed_zone_reload_fields, compute_template_revision, sanitize_dotx_bytes,
    SanitizedDotxShell,
};

fn strip_volatile_xml_attrs(xml: &str) -> String {
    let mut out = String::with_capacity(xml.len());
    let bytes = xml.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let rest = &xml[i..];
        let is_volatile = rest.starts_with(" w:rsid")
            || rest.starts_with(" w14:paraId=")
            || rest.starts_with(" w14:textId=");
        if is_volatile {
            if let Some(eq_idx) = rest.find('=') {
                let after_eq = &rest[eq_idx + 1..];
                if let Some(quote) = after_eq.chars().next().filter(|c| *c == '"' || *c == '\'') {
                    if let Some(end_q) = after_eq[1..].find(quote) {
                        i += eq_idx + 1 + 1 + end_q + 1;
                        continue;
                    }
                }
            }
        }
        let Some(ch) = rest.chars().next() else {
            break;
        };
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn normalized_map_eq(left: &BTreeMap<String, String>, right: &BTreeMap<String, String>) -> bool {
    if left.len() != right.len() {
        return false;
    }
    left.iter().all(|(k, lv)| {
        right
            .get(k)
            .is_some_and(|rv| strip_volatile_xml_attrs(lv) == strip_volatile_xml_attrs(rv))
    })
}

fn zone_referenced_media<'a>(
    shell: &'a SanitizedDotxShell,
    xml_slices: &[&str],
) -> BTreeMap<&'a str, &'a [u8]> {
    let mut referenced = BTreeMap::new();
    for rel in &shell.doc_rels {
        let mentioned = xml_slices.iter().any(|x| x.contains(&rel.id));
        if mentioned {
            if let Some(bytes) = shell.media.get(&rel.target) {
                referenced.insert(rel.target.as_str(), bytes.as_slice());
            }
        }
    }
    for (part_path, rels) in &shell.part_rels {
        let part_mentioned = xml_slices.iter().any(|x| x.contains(part_path));
        if !part_mentioned {
            for r in rels {
                if xml_slices.iter().any(|x| x.contains(&r.id)) {
                    if let Some(bytes) = shell.media.get(&r.target) {
                        referenced.insert(r.target.as_str(), bytes.as_slice());
                    }
                }
            }
        }
    }
    referenced
}

fn text_spec_changed(a: &TextStyleSpec, b: &TextStyleSpec) -> bool {
    serde_json::to_value(a).ok() != serde_json::to_value(b).ok()
}

fn summarize_style_diff(before: &DotxTemplateEntry, after: &DotxTemplateEntry) -> Vec<String> {
    let mut summary = Vec::new();
    let bp = &before.profile;
    let ap = &after.profile;

    if serde_json::to_value(&bp.page).ok() != serde_json::to_value(&ap.page).ok() {
        summary.push("页面尺寸或页边距设置已变更".to_string());
    }
    if serde_json::to_value(&bp.header_footer).ok() != serde_json::to_value(&ap.header_footer).ok()
    {
        summary.push("页眉页脚或页码配置已变更".to_string());
    }
    if serde_json::to_value(&bp.colors).ok() != serde_json::to_value(&ap.colors).ok() {
        summary.push("主题配色方案已变更".to_string());
    }

    let typo_checks: [(&str, &TextStyleSpec, &TextStyleSpec); 9] = [
        ("文档标题", &bp.typography.title, &ap.typography.title),
        (
            "文档副标题",
            &bp.typography.subtitle,
            &ap.typography.subtitle,
        ),
        ("一级标题", &bp.typography.h1, &ap.typography.h1),
        ("二级标题", &bp.typography.h2, &ap.typography.h2),
        ("三级标题", &bp.typography.h3, &ap.typography.h3),
        ("四级标题", &bp.typography.h4, &ap.typography.h4),
        ("正文", &bp.typography.body, &ap.typography.body),
        ("引用", &bp.typography.quote, &ap.typography.quote),
        ("题注", &bp.typography.caption, &ap.typography.caption),
    ];
    for (label, b_spec, a_spec) in typo_checks {
        if text_spec_changed(b_spec, a_spec) {
            summary.push(format!("「{label}」段落或字体样式已变更"));
        }
    }

    if serde_json::to_value(&bp.numbering).ok() != serde_json::to_value(&ap.numbering).ok() {
        summary.push("多级标题编号规则已变更".to_string());
    }
    if serde_json::to_value(&bp.table).ok() != serde_json::to_value(&ap.table).ok() {
        summary.push("表格样式配置已变更".to_string());
    }
    if before.role_map.title != after.role_map.title
        || before.role_map.subtitle != after.role_map.subtitle
        || before.role_map.h1 != after.role_map.h1
        || before.role_map.h2 != after.role_map.h2
        || before.role_map.h3 != after.role_map.h3
        || before.role_map.h4 != after.role_map.h4
        || before.role_map.body != after.role_map.body
        || before.role_map.quote != after.role_map.quote
        || before.role_map.caption != after.role_map.caption
        || before.role_map.table != after.role_map.table
    {
        summary.push("Word 样式角色映射已变更".to_string());
    }
    if summary.is_empty() && serde_json::to_value(bp).ok() != serde_json::to_value(ap).ok() {
        summary.push("样式参数细节已变更".to_string());
    }
    summary
}

pub fn compute_field_schema_diff(
    before_fields: &[TemplateFieldDef],
    after_fields: &[TemplateFieldDef],
    current_doc_fields: Option<&HashMap<String, String>>,
) -> TemplateFieldSchemaDiff {
    let before_map: HashMap<&str, &TemplateFieldDef> =
        before_fields.iter().map(|f| (f.key.as_str(), f)).collect();
    let after_map: HashMap<&str, &TemplateFieldDef> =
        after_fields.iter().map(|f| (f.key.as_str(), f)).collect();

    let mut added = Vec::new();
    let mut modified = Vec::new();
    let mut removed = Vec::new();
    let mut affected_set = HashSet::new();

    for after_def in after_fields {
        match before_map.get(after_def.key.as_str()) {
            None => added.push(after_def.clone()),
            Some(before_def) if *before_def != after_def => {
                modified.push(TemplateFieldModification {
                    key: after_def.key.clone(),
                    before: (*before_def).clone(),
                    after: after_def.clone(),
                });
                affected_set.insert(after_def.key.clone());
            }
            Some(_) => {}
        }
    }

    for before_def in before_fields {
        if !after_map.contains_key(before_def.key.as_str()) {
            removed.push(before_def.clone());
            affected_set.insert(before_def.key.clone());
        }
    }

    let mut affected_filled_keys: Vec<String> = current_doc_fields
        .map(|filled| {
            filled
                .iter()
                .filter(|(k, v)| affected_set.contains(k.as_str()) && !v.trim().is_empty())
                .map(|(k, _)| k.clone())
                .collect()
        })
        .unwrap_or_default();
    affected_filled_keys.sort();

    TemplateFieldSchemaDiff {
        added,
        removed,
        modified,
        affected_filled_keys,
    }
}

/// Computes a structured diff between the currently pinned base `.dotx` snapshot and a reloaded
/// candidate `.dotx` snapshot for interactive upgrade confirmation.
pub fn compute_template_reload_diff(
    session_id: &str,
    candidate_token: &str,
    base_bytes: &[u8],
    base_entry: &DotxTemplateEntry,
    candidate_bytes: &[u8],
    candidate_entry: &DotxTemplateEntry,
    current_doc_fields: Option<&HashMap<String, String>>,
) -> Result<TemplateReloadDiff, String> {
    let base_shell = sanitize_dotx_bytes(base_bytes)?;
    let cand_shell = sanitize_dotx_bytes(candidate_bytes)?;

    let mut prefix_slices_b = vec![base_shell.prefix_xml.as_str()];
    prefix_slices_b.extend(base_shell.headers.values().map(String::as_str));
    let mut prefix_slices_c = vec![cand_shell.prefix_xml.as_str()];
    prefix_slices_c.extend(cand_shell.headers.values().map(String::as_str));

    let prefix_changed = strip_volatile_xml_attrs(&base_shell.prefix_xml)
        != strip_volatile_xml_attrs(&cand_shell.prefix_xml)
        || !normalized_map_eq(&base_shell.headers, &cand_shell.headers)
        || base_shell.slot_meta.has_prefix != cand_shell.slot_meta.has_prefix
        || base_shell.slot_meta.prefix_flow != cand_shell.slot_meta.prefix_flow
        || zone_referenced_media(&base_shell, &prefix_slices_b)
            != zone_referenced_media(&cand_shell, &prefix_slices_c);

    let mut suffix_slices_b = vec![base_shell.suffix_xml.as_str()];
    suffix_slices_b.extend(base_shell.footers.values().map(String::as_str));
    let mut suffix_slices_c = vec![cand_shell.suffix_xml.as_str()];
    suffix_slices_c.extend(cand_shell.footers.values().map(String::as_str));

    let suffix_changed = strip_volatile_xml_attrs(&base_shell.suffix_xml)
        != strip_volatile_xml_attrs(&cand_shell.suffix_xml)
        || !normalized_map_eq(&base_shell.footers, &cand_shell.footers)
        || base_shell.slot_meta.has_suffix != cand_shell.slot_meta.has_suffix
        || base_shell.slot_meta.suffix_flow != cand_shell.slot_meta.suffix_flow
        || zone_referenced_media(&base_shell, &suffix_slices_b)
            != zone_referenced_media(&cand_shell, &suffix_slices_c);

    let style_diff_summary = summarize_style_diff(base_entry, candidate_entry);
    let style_changed = !style_diff_summary.is_empty();

    let field_diff = compute_field_schema_diff(
        base_entry.fields.as_deref().unwrap_or(&[]),
        candidate_entry.fields.as_deref().unwrap_or(&[]),
        current_doc_fields,
    );
    let fixed_zone_field_diff =
        classify_fixed_zone_reload_fields(&base_shell, &cand_shell, current_doc_fields)?;

    let skeleton_changed = base_entry.skeleton != candidate_entry.skeleton;
    let snippets_changed = base_entry.snippets != candidate_entry.snippets;

    let slot_kind_before = base_entry
        .slot_meta
        .as_ref()
        .map(|s| s.kind)
        .or(Some(base_shell.slot_meta.kind));
    let slot_kind_after = candidate_entry
        .slot_meta
        .as_ref()
        .map(|s| s.kind)
        .or(Some(cand_shell.slot_meta.kind));

    let mut warnings = candidate_entry.warnings.clone();
    if !field_diff.affected_filled_keys.is_empty() {
        warnings.push(format!(
            "{} 个已填写文档字段的定义发生变更或已移除，确认升级后请检查字段区：{}",
            field_diff.affected_filled_keys.len(),
            field_diff.affected_filled_keys.join("、")
        ));
    }
    if slot_kind_before == Some(TemplateSlotKind::BodyTag)
        && slot_kind_after != Some(TemplateSlotKind::BodyTag)
    {
        warnings
            .push("新版本未保留 OneDoc 可编辑正文控件边界，确认后固定区分区方式将变化".to_string());
    }

    Ok(TemplateReloadDiff {
        session_id: session_id.to_string(),
        candidate_token: candidate_token.to_string(),
        template_id: candidate_entry.id.clone(),
        base_shell_hash: base_entry.shell_hash.clone(),
        candidate_shell_hash: candidate_entry.shell_hash.clone(),
        base_template_revision: Some(compute_template_revision(base_bytes)),
        candidate_template_revision: Some(compute_template_revision(candidate_bytes)),
        prefix_changed,
        suffix_changed,
        slot_kind_before,
        slot_kind_after,
        prefix_flow_before: base_entry
            .slot_meta
            .as_ref()
            .and_then(|s| s.prefix_flow)
            .or(base_shell.slot_meta.prefix_flow),
        prefix_flow_after: candidate_entry
            .slot_meta
            .as_ref()
            .and_then(|s| s.prefix_flow)
            .or(cand_shell.slot_meta.prefix_flow),
        suffix_flow_before: base_entry
            .slot_meta
            .as_ref()
            .and_then(|s| s.suffix_flow)
            .or(base_shell.slot_meta.suffix_flow),
        suffix_flow_after: candidate_entry
            .slot_meta
            .as_ref()
            .and_then(|s| s.suffix_flow)
            .or(cand_shell.slot_meta.suffix_flow),
        style_changed,
        style_diff_summary,
        field_diff,
        fixed_zone_field_diff: Some(fixed_zone_field_diff),
        skeleton_changed,
        snippets_changed,
        warnings,
        candidate_entry: candidate_entry.clone(),
    })
}
