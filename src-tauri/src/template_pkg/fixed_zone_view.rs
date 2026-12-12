use super::field_markers::scan_template_fields;
use super::fixed_zone_candidates::scan_candidates_in_para;
use super::fixed_zone_para::{is_meaningful_para, InternalParaRecord};
use super::fixed_zone_walk::collect_story_para_records;
use super::hf_sections::{build_shell_source_context, inspect_hf_field_rewrite_lock_detailed};
use super::sanitizer::SanitizedDotxShell;
use crate::models::{
    FixedZoneAnchorConfidence, FixedZoneFieldCandidate, FixedZoneParaItem, FixedZoneTextView,
    StudioZoneSelection, TemplateFieldDiagnostic,
};
use std::collections::{HashMap, HashSet};

const FIELD_MARKER_DIAG_CODES: &[&str] = &[
    "unsupported_alt_branch",
    "fullwidth_placeholder",
    "non_ascii_key",
    "invalid_placeholder_key",
];

pub(crate) fn merge_field_diagnostics(
    base_diagnostics: &[TemplateFieldDiagnostic],
    fresh_field_diags: Vec<TemplateFieldDiagnostic>,
) -> Vec<TemplateFieldDiagnostic> {
    let mut merged: Vec<TemplateFieldDiagnostic> = base_diagnostics
        .iter()
        .filter(|d| !FIELD_MARKER_DIAG_CODES.contains(&d.code.as_str()))
        .cloned()
        .collect();
    for d in fresh_field_diags {
        if !merged.contains(&d) {
            merged.push(d);
        }
    }
    merged
}

#[allow(clippy::too_many_arguments)]
pub fn build_fixed_zone_text_view(
    shell: &SanitizedDotxShell,
    target_kind: &str,
    session_id: Option<&str>,
    template_id: Option<&str>,
    shell_hash: Option<&str>,
    template_revision: Option<&str>,
    can_edit: bool,
    read_only_reason: Option<&str>,
) -> Result<FixedZoneTextView, String> {
    build_fixed_zone_text_view_with_context(
        shell,
        target_kind,
        session_id,
        template_id,
        shell_hash,
        template_revision,
        can_edit,
        read_only_reason,
        None,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn build_fixed_zone_text_view_with_context(
    shell: &SanitizedDotxShell,
    target_kind: &str,
    session_id: Option<&str>,
    template_id: Option<&str>,
    shell_hash: Option<&str>,
    template_revision: Option<&str>,
    can_edit: bool,
    read_only_reason: Option<&str>,
    source_bytes: Option<&[u8]>,
    zone_selection: Option<&StudioZoneSelection>,
) -> Result<FixedZoneTextView, String> {
    let lock_inspection = inspect_hf_field_rewrite_lock_detailed(shell);
    let source_ctx =
        build_shell_source_context(shell, source_bytes, zone_selection, &lock_inspection);

    let mut all_records: Vec<InternalParaRecord> = Vec::new();
    if !shell.prefix_xml.is_empty() {
        all_records.extend(collect_story_para_records(
            "prefix",
            "prefix",
            &shell.prefix_xml,
        )?);
    }
    if !shell.suffix_xml.is_empty() {
        all_records.extend(collect_story_para_records(
            "suffix",
            "suffix",
            &shell.suffix_xml,
        )?);
    }
    for (part, xml) in &shell.headers {
        all_records.extend(collect_story_para_records(part, "header", xml)?);
    }
    for (part, xml) in &shell.footers {
        all_records.extend(collect_story_para_records(part, "footer", xml)?);
    }

    let (fields, field_diags) = scan_template_fields(
        &shell.prefix_xml,
        &shell.suffix_xml,
        &shell.headers,
        &shell.footers,
    );

    let mut used_keys: HashSet<String> = fields.iter().map(|f| f.key.clone()).collect();
    used_keys.insert("body".to_string());
    let mut key_counter = 0usize;

    let meaningful_records: Vec<&InternalParaRecord> = all_records
        .iter()
        .filter(|rec| is_meaningful_para(rec))
        .collect();

    let mut candidates: Vec<FixedZoneFieldCandidate> = Vec::new();
    let mut table_para_counts: HashMap<String, usize> = HashMap::new();
    let mut table_has_nested: HashSet<String> = HashSet::new();
    let mut table_id_by_loc: HashMap<(String, usize), String> = HashMap::new();

    for rec in &meaningful_records {
        if let Some(ref tid) = rec.table_id {
            *table_para_counts.entry(tid.clone()).or_insert(0) += 1;
            if rec.has_nested_tbl {
                table_has_nested.insert(tid.clone());
            }
            table_id_by_loc.insert((rec.part.clone(), rec.para_index), tid.clone());
        }
        let prev_len = candidates.len();
        scan_candidates_in_para(rec, &mut used_keys, &mut key_counter, &mut candidates);
        if let Some(reasons) = lock_inspection.part_reasons.get(&rec.part) {
            let reason_msg = format!("页眉页脚已锁定：{}", reasons.join("；"));
            for cand in &mut candidates[prev_len..] {
                cand.can_auto_rewrite = false;
                if cand.blocked_reason.is_none() {
                    cand.blocked_reason = Some(reason_msg.clone());
                }
            }
        }
    }

    let mut table_placeholder_counts: HashMap<(String, String), usize> = HashMap::new();
    for cand in &candidates {
        if let Some(tid) = table_id_by_loc.get(&(cand.part.clone(), cand.para_index)) {
            *table_placeholder_counts
                .entry((tid.clone(), cand.matched_text.trim().to_string()))
                .or_insert(0) += 1;
        }
    }
    let mut table_dup_placeholders: HashSet<String> = HashSet::new();
    for ((tid, _), count) in table_placeholder_counts {
        if count > 1 {
            table_dup_placeholders.insert(tid);
        }
    }

    let mut paragraphs = Vec::with_capacity(meaningful_records.len());
    for rec in &meaningful_records {
        let anchor_block_id = rec
            .top_level_item_idx
            .and_then(|idx| match rec.zone.as_str() {
                "prefix" => source_ctx.prefix_top_odps.get(idx).and_then(|o| o.clone()),
                "suffix" => source_ctx.suffix_top_odps.get(idx).and_then(|o| o.clone()),
                _ => None,
            });
        let anchor_confidence = if let Some(ref tid) = rec.table_id {
            let count = table_para_counts.get(tid).copied().unwrap_or(0);
            if count <= 1
                && !table_has_nested.contains(tid)
                && !table_dup_placeholders.contains(tid)
            {
                Some(FixedZoneAnchorConfidence::Cell)
            } else {
                Some(FixedZoneAnchorConfidence::TableFallback)
            }
        } else if rec.zone == "prefix" || rec.zone == "suffix" {
            Some(FixedZoneAnchorConfidence::Paragraph)
        } else {
            None
        };

        paragraphs.push(FixedZoneParaItem {
            part: rec.part.clone(),
            zone: rec.zone.clone(),
            para_index: rec.para_index,
            text: rec.text.clone(),
            in_table_cell: rec.in_table_cell,
            anchor_block_id,
            anchor_confidence,
            table_id: rec.table_id.clone(),
            row_index: rec.row_index,
            col_index: rec.col_index,
            alt_content_scope_id: rec.alt_path.last().map(|x| x.0.clone()),
            alt_branch: rec.alt_path.last().map(|x| x.1),
            alt_pairing_status: rec.alt_pairing_status,
            paired_para_index: rec.paired_para_indices.first().copied(),
            alt_blocked_reason: rec.alt_blocked_reason.clone(),
            locked_spans: rec.locked_spans.clone(),
            existing_tokens: rec.existing_tokens.clone(),
        });
    }

    let merged_diags = merge_field_diagnostics(&shell.diagnostics, field_diags);
    let header_footer_lock = if shell.headers.is_empty() && shell.footers.is_empty() {
        None
    } else {
        Some(lock_inspection.info)
    };

    Ok(FixedZoneTextView {
        target_kind: target_kind.to_string(),
        session_id: session_id.map(str::to_string),
        template_id: template_id.map(str::to_string),
        shell_hash: shell_hash.map(str::to_string),
        template_revision: template_revision.map(str::to_string),
        can_edit,
        read_only_reason: read_only_reason.map(str::to_string),
        paragraphs,
        candidates,
        fields,
        diagnostics: merged_diags,
        hf_scopes: source_ctx.hf_scopes,
        header_footer_lock,
    })
}
