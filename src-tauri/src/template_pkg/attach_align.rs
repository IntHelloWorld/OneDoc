use super::attach_anchors::{
    anchors_match, build_normalized_anchor, canonical_fixed_zones_equal,
    collect_shell_story_anchors, find_source_anchor_id, is_redundant_paired_fallback,
    read_source_body_child_anchors, NormalizedAnchor,
};
use super::body_structure::inspect_docx_body_structure_with_odp_bytes;
use super::fixed_zone_para::InternalParaRecord;
use super::sanitizer::{sanitize_source_word_bytes_with_mode, SanitizedDotxShell};
use super::shell_hash::compute_shell_hash;
use crate::models::{
    AttachAlignFieldItem, AttachAlignReviewItem, AttachExemplarAlignRequest,
    AttachExemplarAlignmentReport, StyleProfile, TemplateFieldDef, TemplateSlotKind,
};
use serde_json::Value;
use std::collections::{BTreeSet, HashMap};

/// Compare verified writing projections only. The new master may change
/// its display name, but cannot replace any part of the old document.
pub(crate) fn align_writing(
    old: &super::authoring::multi_body::OpenWriting,
    doc: &crate::models::DocDocument,
    assets: &std::collections::BTreeMap<String, Vec<u8>>,
    next: &super::authoring::multi_body::OpenWriting,
    initial: &crate::models::DocDocument,
) -> Result<(), String> {
    use super::attach_anchors::protected_hosts;
    use crate::models::MultiBodyOwner;
    const CONFLICT: &str = "[OD_PROTECTED] 区域顺序、固定内容、锚点、字段或版式不一致，不能升级";
    let canonical = |bytes: &[u8]| -> Result<Vec<u8>, String> {
        let (mut shell, _) = super::validate_managed_odtpl_bytes(bytes)?;
        let mut meta = shell.existing_meta.take().ok_or(CONFLICT)?;
        meta.profile.name.clone_from(&old.profile().name);
        shell.existing_item_id = None;
        super::write_sanitized_dotx_bytes(&shell, &meta)
    };
    let (before, after) = (old.policy(), next.policy());
    if canonical(next.shell_bytes())? != canonical(old.shell_bytes())?
        || before.owners.len() != after.owners.len()
        || before.editable_field_keys != after.editable_field_keys
    {
        return Err(CONFLICT.into());
    }
    let mut owners = HashMap::new();
    for (from, to) in before.owners.iter().zip(&after.owners) {
        let compatible = match (from, to) {
            (
                MultiBodyOwner::Fixed { lineage_key: a, .. },
                MultiBodyOwner::Fixed { lineage_key: b, .. },
            )
            | (
                MultiBodyOwner::Writable { lineage_key: a, .. },
                MultiBodyOwner::Writable { lineage_key: b, .. },
            ) => a == b,
            _ => false,
        };
        if !compatible {
            return Err(CONFLICT.into());
        }
        owners.insert(from.id(), to.id());
    }
    let source = protected_hosts(old, doc)?;
    let target = protected_hosts(next, initial)?;
    if source.len() != target.len() {
        return Err(CONFLICT.into());
    }
    let mut hosts = HashMap::new();
    for (from, to) in source.iter().zip(target) {
        if from.location != to.location {
            return Err(CONFLICT.into());
        }
        hosts.insert(from.id.to_owned(), to.id.to_owned());
    }

    // Replay the candidate's complete immutable binding check, including
    // fixed media and section carriers, on a disposable ID translation.
    let mut check = doc.clone();
    check.id.clone_from(&after.doc_id);
    for block in &mut check.blocks {
        let owner = before.block_owner_id(block.id())?;
        let id = owners.get(owner.as_str()).ok_or(CONFLICT)?;
        *block.id_mut() = match hosts.get(block.id()) {
            Some(mapped) => mapped.clone(),
            None => format!("b_{}_{}", &id[2..], uuid::Uuid::new_v4().simple()),
        };
    }
    match (&before.form, &after.form) {
        (Some(a), Some(b)) => a.clone().align_copy(&mut check.blocks, &hosts, b)?,
        (None, None) => (),
        _ => return Err(CONFLICT.into()),
    }
    next.verify(&check, assets).map_err(|_| CONFLICT.to_owned())
}

#[derive(Debug, Clone)]
struct SavedFieldAnchor {
    key: String,
    label: String,
    part: String,
    anchor: Option<NormalizedAnchor>,
}

fn collect_diff_pointers(prefix: &str, base: &Value, draft: &Value, out: &mut BTreeSet<String>) {
    match (base, draft) {
        (Value::Object(b_map), Value::Object(d_map)) => {
            let keys: BTreeSet<&str> = b_map
                .keys()
                .chain(d_map.keys())
                .map(String::as_str)
                .collect();
            for k in keys {
                let escaped = k.replace('~', "~0").replace('/', "~1");
                let child_ptr = format!("{prefix}/{escaped}");
                match (b_map.get(k), d_map.get(k)) {
                    (Some(bv), Some(dv)) => collect_diff_pointers(&child_ptr, bv, dv, out),
                    _ => {
                        out.insert(child_ptr);
                    }
                }
            }
        }
        _ => {
            if base != draft && !prefix.is_empty() {
                out.insert(prefix.to_string());
            }
        }
    }
}

fn compute_preserved_overrides(
    saved_profile: Option<&StyleProfile>,
    current_draft: Option<&StyleProfile>,
    manual_override_pointers: &[String],
) -> (Vec<String>, Option<StyleProfile>) {
    let mut ptrs: BTreeSet<String> = manual_override_pointers
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .collect();
    if let (Some(base), Some(draft)) = (saved_profile, current_draft) {
        if let (Ok(bv), Ok(dv)) = (serde_json::to_value(base), serde_json::to_value(draft)) {
            collect_diff_pointers("", &bv, &dv, &mut ptrs);
        }
    }
    let reconciled = current_draft.cloned().or_else(|| saved_profile.cloned());
    (ptrs.into_iter().collect(), reconciled)
}

fn ensure_saved_field_key<'a>(
    by_key: &'a mut HashMap<String, SavedFieldAnchor>,
    order: &mut Vec<String>,
    key: &str,
    label: &str,
) -> &'a mut SavedFieldAnchor {
    if !by_key.contains_key(key) {
        order.push(key.to_string());
        by_key.insert(
            key.to_string(),
            SavedFieldAnchor {
                key: key.to_string(),
                label: label.to_string(),
                part: "prefix".to_string(),
                anchor: None,
            },
        );
    }
    by_key.get_mut(key).expect("inserted saved field anchor")
}

fn collect_saved_field_anchors(
    saved_shell: &SanitizedDotxShell,
    records_by_part: &[(&str, Vec<InternalParaRecord>)],
    extra_keys: &[String],
) -> Vec<SavedFieldAnchor> {
    let mut by_key: HashMap<String, SavedFieldAnchor> = HashMap::new();
    let mut order: Vec<String> = Vec::new();
    for def in &saved_shell.fields {
        ensure_saved_field_key(&mut by_key, &mut order, &def.key, &def.label);
    }
    for (part, recs) in records_by_part {
        for rec in recs {
            if is_redundant_paired_fallback(rec) {
                continue;
            }
            for tok in &rec.existing_tokens {
                let entry =
                    ensure_saved_field_key(&mut by_key, &mut order, &tok.field_key, &tok.field_key);
                if entry.anchor.is_none() {
                    entry.part = (*part).to_string();
                    entry.anchor = build_normalized_anchor(&rec.text);
                }
            }
        }
    }
    for raw_key in extra_keys {
        let key = raw_key.trim();
        if !key.is_empty() {
            ensure_saved_field_key(&mut by_key, &mut order, key, key);
        }
    }
    order
        .into_iter()
        .filter_map(|k| by_key.remove(&k))
        .collect()
}

pub fn align_saved_template_with_source(
    saved_shell: &SanitizedDotxShell,
    saved_profile: Option<&StyleProfile>,
    source_bytes: &[u8],
    request: &AttachExemplarAlignRequest,
) -> Result<AttachExemplarAlignmentReport, String> {
    let (structure_report, child_odp_indices) =
        inspect_docx_body_structure_with_odp_bytes(source_bytes)?;
    let source_children = read_source_body_child_anchors(source_bytes, &child_odp_indices)?;

    let (saved_prefix_anchors, saved_prefix_recs) =
        collect_shell_story_anchors("prefix", "prefix", &saved_shell.prefix_xml)?;
    let (saved_suffix_anchors, saved_suffix_recs) =
        collect_shell_story_anchors("suffix", "suffix", &saved_shell.suffix_xml)?;

    let mut saved_hf_anchors = Vec::new();
    let mut part_records: Vec<(&str, Vec<InternalParaRecord>)> =
        vec![("prefix", saved_prefix_recs), ("suffix", saved_suffix_recs)];
    for (part, xml) in &saved_shell.headers {
        let (anchors, recs) = collect_shell_story_anchors(part, "header", xml)?;
        saved_hf_anchors.extend(anchors);
        part_records.push((part.as_str(), recs));
    }
    for (part, xml) in &saved_shell.footers {
        let (anchors, recs) = collect_shell_story_anchors(part, "footer", xml)?;
        saved_hf_anchors.extend(anchors);
        part_records.push((part.as_str(), recs));
    }

    // Anchors are evidence for review, never a way to choose or move a boundary.
    let matched_body_anchors = saved_prefix_anchors
        .iter()
        .chain(&saved_suffix_anchors)
        .filter(|sa| {
            source_children
                .iter()
                .any(|child| child.anchors.iter().any(|ca| anchors_match(sa, ca)))
        })
        .count();
    let aligned_shell = request
        .zone_selection
        .as_ref()
        .map(|zone| sanitize_source_word_bytes_with_mode(source_bytes, zone.into()))
        .transpose()?;
    let aligned_shell_hash = aligned_shell.as_ref().map(compute_shell_hash);
    let saved_shell_hash = request
        .expected_shell_hash
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .or_else(|| {
            saved_shell
                .existing_meta
                .as_ref()
                .map(|m| m.shell_hash.clone())
                .filter(|s| !s.trim().is_empty())
        })
        .unwrap_or_else(|| compute_shell_hash(saved_shell));

    let shell_hash_matched = aligned_shell_hash.as_ref() == Some(&saved_shell_hash);
    let fixed_zones_exact = aligned_shell
        .as_ref()
        .is_some_and(|s| canonical_fixed_zones_equal(saved_shell, s));

    let mut aligned_hf_anchors = Vec::new();
    if let Some(aligned_shell) = &aligned_shell {
        for (part, xml) in &aligned_shell.headers {
            aligned_hf_anchors.extend(collect_shell_story_anchors(part, "header", xml)?.0);
        }
        for (part, xml) in &aligned_shell.footers {
            aligned_hf_anchors.extend(collect_shell_story_anchors(part, "footer", xml)?.0);
        }
    }
    let matched_hf_anchors = saved_hf_anchors
        .iter()
        .filter(|sa| aligned_hf_anchors.iter().any(|ca| anchors_match(sa, ca)))
        .count();

    let total_anchors =
        saved_prefix_anchors.len() + saved_suffix_anchors.len() + saved_hf_anchors.len();
    let matched_anchors = matched_body_anchors + matched_hf_anchors;

    let saved_field_anchors =
        collect_saved_field_anchors(saved_shell, &part_records, &request.existing_field_keys);
    let aligned_field_keys: HashMap<&str, &TemplateFieldDef> = aligned_shell
        .as_ref()
        .into_iter()
        .flat_map(|s| &s.fields)
        .map(|f| (f.key.as_str(), f))
        .collect();
    let all_source_field_keys: HashMap<&str, &TemplateFieldDef> = structure_report
        .fields_summary
        .fields
        .iter()
        .map(|f| (f.key.as_str(), f))
        .collect();

    let mut preserved_field_keys = Vec::new();
    let mut unmatched_field_keys = Vec::new();
    let mut field_items = Vec::new();
    let mut review_items = Vec::new();

    for sf in saved_field_anchors {
        let source_anchor_id = find_source_anchor_id(sf.anchor.as_ref(), &source_children);
        if aligned_field_keys.contains_key(sf.key.as_str()) {
            preserved_field_keys.push(sf.key.clone());
            field_items.push(AttachAlignFieldItem {
                key: sf.key,
                label: sf.label,
                status: "matched".to_string(),
                saved_part: Some(sf.part),
                source_anchor_id,
                detail: "参考范文固定区中存在同名字段占位符，已自动保留".to_string(),
            });
        } else if all_source_field_keys.contains_key(sf.key.as_str()) {
            unmatched_field_keys.push(sf.key.clone());
            let (kind, label, detail) = if aligned_shell.is_none() {
                (
                    "zone_boundary_diff",
                    format!("字段 {{{{{}}}}} 待确认", sf.key),
                    "参考范文中存在同名字段，请先手动指定正文范围再核对固定区".to_string(),
                )
            } else {
                (
                    "field_in_body_zone",
                    format!("字段 {{{{{}}}}} 位于正文区", sf.key),
                    "该字段出现在参考范文当前正文范围内；如属封面/落款信息请调回固定区".to_string(),
                )
            };
            field_items.push(AttachAlignFieldItem {
                key: sf.key.clone(),
                label: sf.label,
                status: "needs_review".to_string(),
                saved_part: Some(sf.part),
                source_anchor_id: source_anchor_id.clone(),
                detail: detail.clone(),
            });
            review_items.push(AttachAlignReviewItem {
                kind: kind.to_string(),
                label,
                detail,
                anchor_block_id: source_anchor_id,
            });
        } else {
            unmatched_field_keys.push(sf.key.clone());
            let detail = if source_anchor_id.is_some() {
                format!(
                    "参考范文存在对应段落位置但尚未标注 {{{{{}}}}}，请保存前在右侧固定区字段面板补标以免丢失",
                    sf.key
                )
            } else {
                format!(
                    "参考范文中未检测到 {{{{{}}}}} 字段标记；如仍需保留请在保存前于固定区字段面板补标",
                    sf.key
                )
            };
            field_items.push(AttachAlignFieldItem {
                key: sf.key.clone(),
                label: sf.label,
                status: "missing".to_string(),
                saved_part: Some(sf.part),
                source_anchor_id: source_anchor_id.clone(),
                detail: detail.clone(),
            });
            review_items.push(AttachAlignReviewItem {
                kind: "field_missing_in_exemplar".to_string(),
                label: format!("字段 {{{{{}}}}} 需核对", sf.key),
                detail,
                anchor_block_id: source_anchor_id,
            });
        }
    }

    let anchor_ratio = if total_anchors == 0 {
        1.0
    } else {
        (matched_anchors as f64) / (total_anchors as f64)
    };

    let saved_slot = saved_shell.managed_slot_meta();
    if aligned_shell.is_none() {
        review_items.push(AttachAlignReviewItem {
            kind: "zone_boundary_diff".to_string(),
            label: "正文范围尚未指定".to_string(),
            detail: "请手动指定正文范围后再核对固定区".to_string(),
            anchor_block_id: None,
        });
    } else if saved_slot.source_selection.is_some()
        && saved_slot.source_selection != request.zone_selection
    {
        review_items.push(AttachAlignReviewItem {
            kind: "zone_boundary_diff".to_string(),
            label: "正文范围或排除项已改变".to_string(),
            detail: "当前选择与保存模板时的正文范围或排除项不同，请核对后再保存".to_string(),
            anchor_block_id: None,
        });
    } else if saved_slot.kind == TemplateSlotKind::StyleOnly
        && total_anchors == 0
        && aligned_shell.as_ref().is_some_and(|aligned_shell| {
            !aligned_shell.prefix_xml.is_empty()
                || !aligned_shell.suffix_xml.is_empty()
                || !aligned_shell.headers.is_empty()
                || !aligned_shell.footers.is_empty()
        })
    {
        review_items.push(AttachAlignReviewItem {
            kind: "zone_boundary_diff".to_string(),
            label: "参考范文包含固定区或页眉页脚".to_string(),
            detail: "当前净模板此前为纯样式模板，请在左侧大纲核对是否需要划定固定区与正文区"
                .to_string(),
            anchor_block_id: None,
        });
    } else if !shell_hash_matched && !fixed_zones_exact {
        let detail = if total_anchors > 0 && matched_anchors < total_anchors {
            format!("已保存模板有 {total_anchors} 处固定区/页眉页脚锚点，参考范文匹配 {matched_anchors} 处")
        } else {
            "参考范文的固定区或页眉页脚 XML 与已保存净模板不完全一致，请在 A | B 视图核对边界"
                .to_string()
        };
        review_items.push(AttachAlignReviewItem {
            kind: "zone_boundary_diff".to_string(),
            label: "固定区结构存在差异".to_string(),
            detail,
            anchor_block_id: None,
        });
    }

    let (preserved_override_pointers, reconciled_profile) = compute_preserved_overrides(
        saved_profile,
        request.current_draft.as_ref(),
        &request.manual_override_pointers,
    );
    let preserved_override_count = preserved_override_pointers.len();

    let status = if (shell_hash_matched || fixed_zones_exact)
        && unmatched_field_keys.is_empty()
        && review_items.is_empty()
    {
        "aligned".to_string()
    } else if aligned_shell.is_none()
        || (total_anchors > 0 && anchor_ratio >= 0.5)
        || (!preserved_field_keys.is_empty() && review_items.len() <= 2)
    {
        "partial".to_string()
    } else {
        "divergent".to_string()
    };

    let summary = match status.as_str() {
        _ if aligned_shell.is_none() => "范文仅供对照，模板的固定区、字段和样式保持不变。手动选择正文范围后可核对差异。".to_string(),
        "aligned" => format!(
            "已将参考范文完全对齐到当前模板（已保留 {} 项手调样式与 {} 个字段），仅在当前会话生效，保存仍执行净模板裁剪。",
            preserved_override_count,
            preserved_field_keys.len()
        ),
        "partial" => format!(
            "已保留既有手调与字段，请核对差异项（匹配 {matched_anchors}/{total_anchors} 处固定区锚点，{} 个字段需确认，已保留 {} 项手调样式）。",
            unmatched_field_keys.len(),
            preserved_override_count
        ),
        _ => format!(
            "源文档固定区结构差异较大 — 已保留既有手调与字段，请核对差异项（匹配 {matched_anchors}/{total_anchors} 处固定区锚点，已保留 {} 项手调样式）。",
            preserved_override_count
        ),
    };

    Ok(AttachExemplarAlignmentReport {
        status,
        summary,
        shell_hash_matched,
        saved_shell_hash: Some(saved_shell_hash),
        aligned_shell_hash,
        preserved_override_count,
        preserved_override_pointers,
        preserved_field_keys,
        unmatched_field_keys,
        field_items,
        review_items,
        reconciled_profile,
        structure_report: Some(structure_report),
    })
}
