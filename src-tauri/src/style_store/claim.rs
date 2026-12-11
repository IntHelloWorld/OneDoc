use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use super::validation::validate_style_profile;
use crate::models::{
    DotxRoleMap, ExemplarSourceStyleCard, ExemplarStylePool, StyleClaimApplyMode,
    StyleClaimApplyRequest, StyleClaimApplyResult, StyleClaimPlan, StyleClaimPlanRequest,
    StyleClaimRolePlanItem, StyleClaimSubmission, StyleProfile, TextStyleSpec,
};

pub const CANONICAL_CLAIM_ROLES: &[&str] = &[
    "title",
    "subtitle",
    "h1",
    "h2",
    "h3",
    "h4",
    "body",
    "quote",
    "caption",
    "tableHeader",
    "tableBody",
    "headerFooter",
];

fn is_canonical_role(role: &str) -> bool {
    CANONICAL_CLAIM_ROLES.contains(&role)
}

fn typography_role_key(role: &str) -> Option<&'static str> {
    match role {
        "title" => Some("title"),
        "subtitle" => Some("subtitle"),
        "h1" => Some("h1"),
        "h2" => Some("h2"),
        "h3" => Some("h3"),
        "h4" => Some("h4"),
        "body" => Some("body"),
        "quote" => Some("quote"),
        "caption" => Some("caption"),
        "tableHeader" => Some("tableHeader"),
        "tableBody" => Some("tableCell"),
        _ => None,
    }
}

fn get_typography_spec<'a>(profile: &'a StyleProfile, role_key: &str) -> Option<&'a TextStyleSpec> {
    match role_key {
        "title" => Some(&profile.typography.title),
        "subtitle" => Some(&profile.typography.subtitle),
        "h1" => Some(&profile.typography.h1),
        "h2" => Some(&profile.typography.h2),
        "h3" => Some(&profile.typography.h3),
        "h4" => Some(&profile.typography.h4),
        "body" => Some(&profile.typography.body),
        "quote" => Some(&profile.typography.quote),
        "caption" => Some(&profile.typography.caption),
        "tableHeader" => Some(&profile.typography.table_header),
        "tableCell" => Some(&profile.typography.table_cell),
        _ => None,
    }
}

fn get_typography_spec_mut<'a>(
    profile: &'a mut StyleProfile,
    role_key: &str,
) -> Option<&'a mut TextStyleSpec> {
    match role_key {
        "title" => Some(&mut profile.typography.title),
        "subtitle" => Some(&mut profile.typography.subtitle),
        "h1" => Some(&mut profile.typography.h1),
        "h2" => Some(&mut profile.typography.h2),
        "h3" => Some(&mut profile.typography.h3),
        "h4" => Some(&mut profile.typography.h4),
        "body" => Some(&mut profile.typography.body),
        "quote" => Some(&mut profile.typography.quote),
        "caption" => Some(&mut profile.typography.caption),
        "tableHeader" => Some(&mut profile.typography.table_header),
        "tableCell" => Some(&mut profile.typography.table_cell),
        _ => None,
    }
}

fn set_role_map_slot(role_map: &mut DotxRoleMap, role: &str, value: Option<String>) {
    match role {
        "title" => role_map.title = value,
        "subtitle" => role_map.subtitle = value,
        "h1" => role_map.h1 = value,
        "h2" => role_map.h2 = value,
        "h3" => role_map.h3 = value,
        "h4" => role_map.h4 = value,
        "body" => role_map.body = value,
        "quote" => role_map.quote = value,
        "caption" => role_map.caption = value,
        "tableHeader" => role_map.table_header = value,
        "tableBody" => role_map.table_body = value,
        "headerFooter" => role_map.header_footer = value,
        _ => {}
    }
}

fn float_ne(a: f64, b: f64) -> bool {
    !a.is_finite() || !b.is_finite() || (a - b).abs() > 1e-6
}

fn opt_float_ne(a: Option<f64>, b: Option<f64>) -> bool {
    match (a, b) {
        (Some(x), Some(y)) => float_ne(x, y),
        (None, None) => false,
        _ => true,
    }
}

fn is_pointer_protected(manual_pointers: &BTreeSet<String>, pointer: &str) -> bool {
    if manual_pointers.contains(pointer) {
        return true;
    }
    manual_pointers.iter().any(|prefix| {
        let trimmed = prefix.trim_end_matches('/');
        !trimmed.is_empty()
            && pointer.len() > trimmed.len()
            && pointer.starts_with(trimmed)
            && pointer.as_bytes()[trimmed.len()] == b'/'
    })
}

struct ValidatedClaimContext<'a> {
    card_map: HashMap<&'a str, &'a ExemplarSourceStyleCard>,
    resolved_primaries: Vec<Option<String>>,
    roles_by_source: BTreeMap<String, Vec<String>>,
    primary_content_owner_by_source: BTreeMap<String, String>,
}

fn validate_submission<'a>(
    pool: &'a ExemplarStylePool,
    submission: &StyleClaimSubmission,
) -> Result<ValidatedClaimContext<'a>, String> {
    let mut card_map: HashMap<&'a str, &'a ExemplarSourceStyleCard> = HashMap::new();
    for card in &pool.cards {
        if card.source_style_id.trim().is_empty() {
            return Err("范文样式池包含空的 sourceStyleId".to_string());
        }
        if card_map
            .insert(card.source_style_id.as_str(), card)
            .is_some()
        {
            return Err(format!(
                "范文样式池存在重复的 sourceStyleId: {}",
                card.source_style_id
            ));
        }
    }

    let mut seen_roles: HashSet<&str> = HashSet::new();
    let mut resolved_primaries: Vec<Option<String>> =
        Vec::with_capacity(submission.assignments.len());
    let mut roles_by_source: BTreeMap<String, Vec<String>> = BTreeMap::new();

    for assignment in &submission.assignments {
        let role = assignment.role.as_str();
        if !is_canonical_role(role) {
            return Err(format!("未知的认领角色: {role}"));
        }
        if !seen_roles.insert(role) {
            return Err(format!("角色认领提交存在重复条目: {role}"));
        }

        if assignment.source_style_ids.is_empty() {
            if assignment
                .primary_source_style_id
                .as_deref()
                .is_some_and(|s| !s.trim().is_empty())
            {
                return Err(format!(
                    "角色 {role} 未选择源样式，不能指定 primarySourceStyleId"
                ));
            }
            resolved_primaries.push(None);
            continue;
        }

        let mut seen_sources_in_role: HashSet<&str> = HashSet::new();
        for sid in &assignment.source_style_ids {
            if !seen_sources_in_role.insert(sid.as_str()) {
                return Err(format!("角色 {role} 包含重复的源样式 ID: {sid}"));
            }
            if !card_map.contains_key(sid.as_str()) {
                return Err(format!("角色 {role} 引用了未知源样式 ID: {sid}"));
            }
            roles_by_source
                .entry(sid.clone())
                .or_default()
                .push(assignment.role.clone());
        }

        let primary_id = if assignment.source_style_ids.len() == 1 {
            let only = &assignment.source_style_ids[0];
            if let Some(ref pid) = assignment.primary_source_style_id {
                let trimmed = pid.trim();
                if !trimmed.is_empty() && trimmed != only {
                    return Err(format!(
                        "角色 {role} 的 primarySourceStyleId ({trimmed}) 与所选源样式 ({only}) 不匹配"
                    ));
                }
            }
            only.clone()
        } else {
            let pid = assignment
                .primary_source_style_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    format!(
                        "角色 {role} 合并了多个源样式，必须显式指定唯一主外观 primarySourceStyleId"
                    )
                })?;
            if !assignment.source_style_ids.iter().any(|s| s == pid) {
                return Err(format!(
                    "角色 {role} 的主外观 primarySourceStyleId ({pid}) 不在已认领源样式列表中"
                ));
            }
            pid.to_string()
        };

        resolved_primaries.push(Some(primary_id));
    }

    if let Some(ref owners) = submission.primary_content_owner_by_source {
        for (sid, owner_role) in owners {
            if !card_map.contains_key(sid.as_str()) {
                return Err(format!("内容归属映射引用了未知源样式 ID: {sid}"));
            }
            if !is_canonical_role(owner_role) {
                return Err(format!("源样式 {sid} 的内容归属角色无效: {owner_role}"));
            }
            let assigned = roles_by_source.get(sid);
            if !assigned.is_some_and(|roles| roles.iter().any(|r| r == owner_role)) {
                return Err(format!(
                    "源样式 {sid} 的内容归属角色 ({owner_role}) 必须是已指派该样式的角色之一"
                ));
            }
        }
    }

    let mut primary_content_owner_by_source: BTreeMap<String, String> = BTreeMap::new();
    for (sid, roles) in &roles_by_source {
        if roles.len() >= 2 {
            let chosen = submission
                .primary_content_owner_by_source
                .as_ref()
                .and_then(|m| m.get(sid))
                .cloned()
                .unwrap_or_else(|| roles[0].clone());
            primary_content_owner_by_source.insert(sid.clone(), chosen);
        }
    }

    Ok(ValidatedClaimContext {
        card_map,
        resolved_primaries,
        roles_by_source,
        primary_content_owner_by_source,
    })
}

fn record_pointer_update(
    ptr: String,
    preserve_manual: bool,
    manual_set: &BTreeSet<String>,
    updated: &mut Vec<String>,
    preserved: &mut Vec<String>,
) -> bool {
    if preserve_manual && is_pointer_protected(manual_set, &ptr) {
        preserved.push(ptr);
        false
    } else {
        updated.push(ptr);
        true
    }
}

fn apply_text_spec_diff(
    role_key: &str,
    current: &TextStyleSpec,
    target: &TextStyleSpec,
    preserve_manual: bool,
    manual_set: &BTreeSet<String>,
    updated: &mut Vec<String>,
    preserved: &mut Vec<String>,
) -> TextStyleSpec {
    let mut next = current.clone();

    macro_rules! sync_eq {
        ($field:ident, $prop:expr) => {
            if current.$field != target.$field {
                let ptr = format!("/typography/{role_key}/{}", $prop);
                if record_pointer_update(ptr, preserve_manual, manual_set, updated, preserved) {
                    next.$field = target.$field.clone();
                }
            }
        };
    }

    macro_rules! sync_float {
        ($field:ident, $prop:expr) => {
            if float_ne(current.$field, target.$field) {
                let ptr = format!("/typography/{role_key}/{}", $prop);
                if record_pointer_update(ptr, preserve_manual, manual_set, updated, preserved) {
                    next.$field = target.$field;
                }
            }
        };
    }

    sync_eq!(font_zh, "fontZh");
    sync_eq!(font_en, "fontEn");
    sync_float!(size_pt, "sizePt");
    sync_eq!(bold, "bold");
    sync_eq!(italic, "italic");
    sync_eq!(color, "color");
    sync_eq!(align, "align");
    sync_eq!(line_spacing_rule, "lineSpacingRule");
    sync_float!(line_spacing_value, "lineSpacingValue");
    sync_float!(space_before_pt, "spaceBeforePt");
    sync_float!(space_after_pt, "spaceAfterPt");
    sync_float!(first_line_indent_chars, "firstLineIndentChars");
    sync_eq!(keep_with_next, "keepWithNext");
    sync_eq!(border_bottom, "borderBottom");
    sync_eq!(background_color, "backgroundColor");

    next
}

fn build_plan_and_draft(
    current_draft: &StyleProfile,
    pool: &ExemplarStylePool,
    submission: &StyleClaimSubmission,
    manual_override_pointers: &[String],
    existing_role_map: Option<&DotxRoleMap>,
) -> Result<(StyleClaimPlan, StyleProfile, DotxRoleMap), String> {
    let ctx = validate_submission(pool, submission)?;
    let preserve_manual = submission.mode == StyleClaimApplyMode::PreserveManual;
    let manual_set: BTreeSet<String> = manual_override_pointers
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    let mut next_profile = current_draft.clone();
    let mut next_role_map = existing_role_map.cloned().unwrap_or_default();
    let mut aliases: BTreeMap<String, Vec<String>> =
        next_role_map.role_aliases.take().unwrap_or_default();

    let mut role_items: Vec<StyleClaimRolePlanItem> =
        Vec::with_capacity(submission.assignments.len());
    let mut updated_roles: Vec<String> = Vec::new();
    let mut preserved_manual_roles: Vec<String> = Vec::new();

    for (idx, assignment) in submission.assignments.iter().enumerate() {
        let role = &assignment.role;
        let Some(ref primary_id) = ctx.resolved_primaries[idx] else {
            set_role_map_slot(&mut next_role_map, role, None);
            aliases.remove(role);
            role_items.push(StyleClaimRolePlanItem {
                role: role.clone(),
                action: "preset_fallback".to_string(),
                primary_source_style_id: None,
                merged_source_style_ids: Vec::new(),
                is_one_to_many_derived: false,
                preset_fallback: true,
                updated_pointers: Vec::new(),
                preserved_manual_pointers: Vec::new(),
            });
            continue;
        };

        let primary_card = ctx
            .card_map
            .get(primary_id.as_str())
            .ok_or_else(|| format!("缺少主外观源样式卡片: {primary_id}"))?;
        let is_one_to_many_derived = assignment
            .source_style_ids
            .iter()
            .any(|sid| ctx.roles_by_source.get(sid).is_some_and(|r| r.len() >= 2));

        // Clone preview_spec independently per role so 1-to-many targets never share mutable state.
        let target_spec = primary_card.preview_spec.clone();
        let mut updated_pointers: Vec<String> = Vec::new();
        let mut preserved_manual_pointers: Vec<String> = Vec::new();

        if let Some(role_key) = typography_role_key(role) {
            if let Some(current_spec) = get_typography_spec(current_draft, role_key) {
                let next_spec = apply_text_spec_diff(
                    role_key,
                    current_spec,
                    &target_spec,
                    preserve_manual,
                    &manual_set,
                    &mut updated_pointers,
                    &mut preserved_manual_pointers,
                );
                if let Some(slot) = get_typography_spec_mut(&mut next_profile, role_key) {
                    *slot = next_spec;
                }
            }

            match role.as_str() {
                "body" => {
                    if current_draft.colors.text != target_spec.color
                        && record_pointer_update(
                            "/colors/text".to_string(),
                            preserve_manual,
                            &manual_set,
                            &mut updated_pointers,
                            &mut preserved_manual_pointers,
                        )
                    {
                        next_profile.colors.text = target_spec.color.clone();
                    }
                }
                "quote" => {
                    if let Some(ref bg) = target_spec.background_color {
                        if current_draft.colors.callout_bg != *bg
                            && record_pointer_update(
                                "/colors/calloutBg".to_string(),
                                preserve_manual,
                                &manual_set,
                                &mut updated_pointers,
                                &mut preserved_manual_pointers,
                            )
                        {
                            next_profile.colors.callout_bg = bg.clone();
                        }
                    }
                }
                "tableHeader" => {
                    if current_draft.table.header_text_color != target_spec.color
                        && record_pointer_update(
                            "/table/headerTextColor".to_string(),
                            preserve_manual,
                            &manual_set,
                            &mut updated_pointers,
                            &mut preserved_manual_pointers,
                        )
                    {
                        next_profile.table.header_text_color = target_spec.color.clone();
                    }
                    if let Some(bg) = primary_card
                        .header_bg
                        .as_ref()
                        .or(target_spec.background_color.as_ref())
                    {
                        if current_draft.table.header_bg != *bg
                            && record_pointer_update(
                                "/table/headerBg".to_string(),
                                preserve_manual,
                                &manual_set,
                                &mut updated_pointers,
                                &mut preserved_manual_pointers,
                            )
                        {
                            next_profile.table.header_bg = bg.clone();
                        }
                        if current_draft.colors.table_header_bg != *bg
                            && record_pointer_update(
                                "/colors/tableHeaderBg".to_string(),
                                preserve_manual,
                                &manual_set,
                                &mut updated_pointers,
                                &mut preserved_manual_pointers,
                            )
                        {
                            next_profile.colors.table_header_bg = bg.clone();
                        }
                    }
                }
                _ => {}
            }

            if matches!(role.as_str(), "tableHeader" | "tableBody") {
                let mapped_id = primary_card
                    .word_style_id
                    .clone()
                    .unwrap_or_else(|| primary_card.source_style_id.clone());
                set_role_map_slot(&mut next_role_map, role, Some(mapped_id));
                if let Some(ref wid) = primary_card.word_style_id {
                    if matches!(
                        primary_card.source_kind.as_str(),
                        "tableHeader" | "tableBody"
                    ) && (next_role_map.table.is_none() || role == "tableBody")
                    {
                        next_role_map.table = Some(wid.clone());
                    }
                }
            } else {
                set_role_map_slot(&mut next_role_map, role, primary_card.word_style_id.clone());
            }
        } else if role == "headerFooter" {
            let font_candidate = {
                let zh = target_spec.font_zh.trim();
                if !zh.is_empty() {
                    Some(zh.to_string())
                } else {
                    let en = target_spec.font_en.trim();
                    if !en.is_empty() {
                        Some(en.to_string())
                    } else {
                        None
                    }
                }
            };
            if let Some(target_font) = font_candidate {
                if current_draft.header_footer.page_number_font.as_deref()
                    != Some(target_font.as_str())
                    && record_pointer_update(
                        "/headerFooter/pageNumberFont".to_string(),
                        preserve_manual,
                        &manual_set,
                        &mut updated_pointers,
                        &mut preserved_manual_pointers,
                    )
                {
                    next_profile.header_footer.page_number_font = Some(target_font);
                }
            }
            if target_spec.size_pt.is_finite() && target_spec.size_pt > 0.0 {
                let target_size = Some(target_spec.size_pt);
                if opt_float_ne(current_draft.header_footer.page_number_size_pt, target_size)
                    && record_pointer_update(
                        "/headerFooter/pageNumberSizePt".to_string(),
                        preserve_manual,
                        &manual_set,
                        &mut updated_pointers,
                        &mut preserved_manual_pointers,
                    )
                {
                    next_profile.header_footer.page_number_size_pt = target_size;
                }
            }
            let mapped_id = primary_card
                .word_style_id
                .clone()
                .unwrap_or_else(|| primary_card.source_style_id.clone());
            set_role_map_slot(&mut next_role_map, role, Some(mapped_id));
        }

        if assignment.source_style_ids.len() >= 2 {
            let mut merged_ids: Vec<String> = Vec::new();
            let mut seen_alias: HashSet<String> = HashSet::new();
            for sid in &assignment.source_style_ids {
                if let Some(card) = ctx.card_map.get(sid.as_str()) {
                    let alias = card
                        .word_style_id
                        .clone()
                        .unwrap_or_else(|| card.source_style_id.clone());
                    if seen_alias.insert(alias.clone()) {
                        merged_ids.push(alias);
                    }
                }
            }
            aliases.insert(role.clone(), merged_ids);
        } else {
            aliases.remove(role);
        }

        let action = match (
            updated_pointers.is_empty(),
            preserved_manual_pointers.is_empty(),
        ) {
            (false, true) => "update",
            (false, false) => "partial_preserve_manual",
            (true, false) => "preserve_manual_all",
            (true, true) => "unchanged",
        }
        .to_string();

        if !updated_pointers.is_empty() {
            updated_roles.push(role.clone());
        }
        if !preserved_manual_pointers.is_empty() {
            preserved_manual_roles.push(role.clone());
        }

        role_items.push(StyleClaimRolePlanItem {
            role: role.clone(),
            action,
            primary_source_style_id: Some(primary_id.clone()),
            merged_source_style_ids: assignment.source_style_ids.clone(),
            is_one_to_many_derived,
            preset_fallback: false,
            updated_pointers,
            preserved_manual_pointers,
        });
    }

    next_role_map.role_aliases = if aliases.is_empty() {
        None
    } else {
        Some(aliases)
    };
    next_role_map.primary_content_owners = if ctx.primary_content_owner_by_source.is_empty() {
        None
    } else {
        Some(ctx.primary_content_owner_by_source.clone())
    };

    let plan = StyleClaimPlan {
        mode: submission.mode,
        will_update_count: updated_roles.len(),
        will_preserve_manual_count: preserved_manual_roles.len(),
        updated_roles,
        preserved_manual_roles,
        role_items,
        primary_content_owner_by_source: ctx.primary_content_owner_by_source,
    };

    Ok((plan, next_profile, next_role_map))
}

pub fn plan_style_claim(req: &StyleClaimPlanRequest) -> Result<StyleClaimPlan, String> {
    let (plan, _, _) = build_plan_and_draft(
        &req.current_draft,
        &req.pool,
        &req.submission,
        &req.manual_override_pointers,
        None,
    )?;
    Ok(plan)
}

pub fn apply_style_claim(req: &StyleClaimApplyRequest) -> Result<StyleClaimApplyResult, String> {
    let (plan, profile, role_map) = build_plan_and_draft(
        &req.current_draft,
        &req.pool,
        &req.submission,
        &req.manual_override_pointers,
        req.existing_role_map.as_ref(),
    )?;
    validate_style_profile(&profile)?;
    Ok(StyleClaimApplyResult {
        profile,
        role_map,
        plan,
    })
}

pub fn validate_style_claim_submission(
    pool: &ExemplarStylePool,
    submission: &StyleClaimSubmission,
) -> Result<(), String> {
    validate_submission(pool, submission).map(|_| ())
}
