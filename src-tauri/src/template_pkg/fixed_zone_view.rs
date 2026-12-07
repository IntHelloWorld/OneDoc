use super::field_markers::scan_template_fields;
use super::fixed_zone_candidates::scan_candidates_in_para;
use super::fixed_zone_para::{is_meaningful_para, InternalParaRecord};
use super::fixed_zone_walk::collect_story_para_records;
use super::sanitizer::SanitizedDotxShell;
use crate::models::{
    FixedZoneFieldCandidate, FixedZoneParaItem, FixedZoneTextView, TemplateFieldDiagnostic,
};
use std::collections::HashSet;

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

    let mut paragraphs = Vec::new();
    let mut candidates: Vec<FixedZoneFieldCandidate> = Vec::new();

    for rec in &all_records {
        if !is_meaningful_para(rec) {
            continue;
        }
        scan_candidates_in_para(rec, &mut used_keys, &mut key_counter, &mut candidates);
        paragraphs.push(FixedZoneParaItem {
            part: rec.part.clone(),
            zone: rec.zone.clone(),
            para_index: rec.para_index,
            text: rec.text.clone(),
            in_table_cell: rec.in_table_cell,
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
    })
}
