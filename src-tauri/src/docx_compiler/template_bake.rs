use super::ooxml_patch::page_setup_differs;
use super::sections::compute_section_geometry;
use super::style_builder::build_styles_xml;
use super::styles_patch::patch_styles_xml_diff;
use super::template_bake_parts::{
    patch_body_slot_sect_pr, patch_table_style_xml, update_simple_headers_footers,
};
use super::template_bake_styles::{build_cascade_aware_snapshot, resolve_shared_style_conflicts};
use crate::models::{
    DotxRoleMap, DoubleNumberingReport, DoubleNumberingStyleHit, SharedStyleSplitInfo,
    StyleProfile, TextStyleSpec, TypographySet,
};
use crate::template_pkg::{inspect_header_footer_lock, SanitizedDotxShell};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SharedStyleConflictStrategy {
    Reject,
    SplitDerived,
}

pub struct TemplateBakeRequest<'a> {
    pub base_profile: &'a StyleProfile,
    pub effective_profile: &'a StyleProfile,
    pub role_map: &'a DotxRoleMap,
    pub conflict_strategy: SharedStyleConflictStrategy,
}

impl TemplateBakeRequest<'_> {
    /// A saved profile becomes the next baseline. Record explicit zero before
    /// that transition so reopening cannot turn a reset back into inheritance.
    pub(crate) fn record_heading_indent_edits(&self, report: &mut DoubleNumberingReport) {
        for hit in &mut report.affected_roles {
            hit.explicit_zero_indent = self.resets_heading_indent(hit).then_some(true);
        }
    }

    pub(super) fn resets_heading_indent(&self, hit: &DoubleNumberingStyleHit) -> bool {
        let role = hit.role.as_str();
        matches!(role, "h1" | "h2" | "h3" | "h4")
            && get_typography_spec(&self.effective_profile.typography, role).first_line_indent_chars
                == 0.0
            && (hit.explicit_zero_indent == Some(true)
                || get_typography_spec(&self.base_profile.typography, role).first_line_indent_chars
                    > 0.0)
    }
}

pub struct TemplateBakeOutcome {
    pub updated_role_map: DotxRoleMap,
    pub split_roles: Vec<SharedStyleSplitInfo>,
    pub header_footer_locked: bool,
    pub warnings: Vec<String>,
}

pub(super) struct RoleDef {
    pub key: &'static str,
    pub derived_base_id: &'static str,
    pub outline_lvl: Option<u8>,
}

/// Tie-break priority when more than one role can retain an existing style:
/// `body > h1 > h2 > h3 > h4 > title > subtitle > quote > caption`.
pub(super) const ROLE_DEFS: [RoleDef; 9] = [
    RoleDef {
        key: "body",
        derived_base_id: "OneDocBody",
        outline_lvl: None,
    },
    RoleDef {
        key: "h1",
        derived_base_id: "OneDocHeading1",
        outline_lvl: Some(0),
    },
    RoleDef {
        key: "h2",
        derived_base_id: "OneDocHeading2",
        outline_lvl: Some(1),
    },
    RoleDef {
        key: "h3",
        derived_base_id: "OneDocHeading3",
        outline_lvl: Some(2),
    },
    RoleDef {
        key: "h4",
        derived_base_id: "OneDocHeading4",
        outline_lvl: Some(3),
    },
    RoleDef {
        key: "title",
        derived_base_id: "OneDocTitle",
        outline_lvl: None,
    },
    RoleDef {
        key: "subtitle",
        derived_base_id: "OneDocSubtitle",
        outline_lvl: None,
    },
    RoleDef {
        key: "quote",
        derived_base_id: "OneDocQuote",
        outline_lvl: None,
    },
    RoleDef {
        key: "caption",
        derived_base_id: "OneDocCaption",
        outline_lvl: None,
    },
];

pub(super) fn get_role_style_id<'a>(rm: &'a DotxRoleMap, key: &str) -> Option<&'a str> {
    let raw = match key {
        "body" => rm.body.as_deref(),
        "h1" => rm.h1.as_deref(),
        "h2" => rm.h2.as_deref(),
        "h3" => rm.h3.as_deref(),
        "h4" => rm.h4.as_deref(),
        "title" => rm.title.as_deref(),
        "subtitle" => rm.subtitle.as_deref(),
        "quote" => rm.quote.as_deref(),
        "caption" => rm.caption.as_deref(),
        _ => None,
    };
    raw.map(str::trim).filter(|s| !s.is_empty())
}

pub(super) fn set_role_style_id(rm: &mut DotxRoleMap, key: &str, sid: String) {
    let slot = match key {
        "body" => &mut rm.body,
        "h1" => &mut rm.h1,
        "h2" => &mut rm.h2,
        "h3" => &mut rm.h3,
        "h4" => &mut rm.h4,
        "title" => &mut rm.title,
        "subtitle" => &mut rm.subtitle,
        "quote" => &mut rm.quote,
        "caption" => &mut rm.caption,
        _ => return,
    };
    *slot = Some(sid);
}

pub(super) fn get_typography_spec<'a>(t: &'a TypographySet, key: &str) -> &'a TextStyleSpec {
    match key {
        "body" => &t.body,
        "h1" => &t.h1,
        "h2" => &t.h2,
        "h3" => &t.h3,
        "h4" => &t.h4,
        "title" => &t.title,
        "subtitle" => &t.subtitle,
        "quote" => &t.quote,
        "caption" => &t.caption,
        _ => &t.body,
    }
}

pub(super) fn get_typography_spec_mut<'a>(
    t: &'a mut TypographySet,
    key: &str,
) -> &'a mut TextStyleSpec {
    match key {
        "body" => &mut t.body,
        "h1" => &mut t.h1,
        "h2" => &mut t.h2,
        "h3" => &mut t.h3,
        "h4" => &mut t.h4,
        "title" => &mut t.title,
        "subtitle" => &mut t.subtitle,
        "quote" => &mut t.quote,
        "caption" => &mut t.caption,
        _ => &mut t.body,
    }
}

/// Apply the same native role and cascade rules when baking a template and when
/// compiling document-local edits directly from a saved template.
pub(super) fn prepare_native_styles(
    shell: &SanitizedDotxShell,
    req: &TemplateBakeRequest<'_>,
    suppress_heading_roles: bool,
) -> Result<(String, DotxRoleMap, Vec<SharedStyleSplitInfo>), String> {
    let base_styles_xml = match shell.styles_xml.as_deref() {
        Some(raw) if !raw.trim().is_empty() => raw.to_string(),
        _ => String::from_utf8(build_styles_xml(req.base_profile)?).map_err(|e| e.to_string())?,
    };

    let (mut working_styles, updated_role_map, split_roles, newly_created_sids) =
        resolve_shared_style_conflicts(&base_styles_xml, shell, req, suppress_heading_roles)?;

    let cascade_snap = build_cascade_aware_snapshot(
        &working_styles,
        &updated_role_map,
        req.base_profile,
        req.effective_profile,
        &newly_created_sids,
    );

    working_styles = patch_styles_xml_diff(
        &working_styles,
        &updated_role_map,
        &cascade_snap,
        req.effective_profile,
        suppress_heading_roles,
    )?;

    if let Some(ref tbl_sid) = updated_role_map.table {
        working_styles = patch_table_style_xml(
            &working_styles,
            tbl_sid,
            req.base_profile,
            req.effective_profile,
        )?;
    }
    Ok((working_styles, updated_role_map, split_roles))
}

/// Surgically bakes `effective_profile` into `shell.styles_xml`, `shell.slot_sect_pr_xml`
/// (and `shell.sect_pr_xml` only when the body slot owns the trailing section), and simple
/// headers/footers while strictly preserving cover `prefix_xml` and `word/numbering.xml`.
pub fn bake_style_into_shell(
    shell: &mut SanitizedDotxShell,
    req: &TemplateBakeRequest<'_>,
) -> Result<TemplateBakeOutcome, String> {
    bake_studio_style_into_shell(shell, req, StoryUpdate::Rebuild)
}

pub(crate) enum StoryUpdate {
    Rebuild,
    Direct { independent_even_footer: bool },
}

pub(crate) fn bake_studio_style_into_shell(
    shell: &mut SanitizedDotxShell,
    req: &TemplateBakeRequest<'_>,
    stories: StoryUpdate,
) -> Result<TemplateBakeOutcome, String> {
    let (working_styles, updated_role_map, split_roles) = prepare_native_styles(shell, req, false)?;
    shell.styles_xml = Some(working_styles);

    let hf_lock = inspect_header_footer_lock(shell);
    let geom = compute_section_geometry(req.effective_profile, None);
    let page_changed = page_setup_differs(&req.base_profile.page, &geom);
    let hf_changed = req.base_profile.header_footer != req.effective_profile.header_footer;
    let mut warnings = Vec::new();

    if hf_changed && hf_lock.locked {
        warnings.push(format!(
            "检测到模板包含复杂页眉/页脚对象（{}），已锁定保护原页眉页脚不被覆盖；如需调整请使用「在 Word 中微调」",
            hf_lock.reasons.join("；")
        ));
        if page_changed {
            patch_body_slot_sect_pr(shell, Some(&req.base_profile.page), &geom, None, None)?;
        }
    } else if hf_changed {
        update_simple_headers_footers(
            shell,
            req.effective_profile,
            req.base_profile,
            stories,
            &geom,
            page_changed,
        )?;
    } else if page_changed {
        patch_body_slot_sect_pr(shell, Some(&req.base_profile.page), &geom, None, None)?;
    }

    Ok(TemplateBakeOutcome {
        updated_role_map,
        split_roles,
        header_footer_locked: hf_lock.locked,
        warnings,
    })
}
