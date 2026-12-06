use crate::models::{DocBlock, DocDocument, StyleProfile};
use crate::style_store::presets::preset_gov_gbt9704;

pub(super) const TINY_PNG_B64: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

pub(super) fn sample_gbt9704_style() -> StyleProfile {
    preset_gov_gbt9704()
}

pub(super) fn sample_pdf_doc(
    id: &str,
    title: &str,
    style: &StyleProfile,
    updated_at: &str,
    blocks: Vec<DocBlock>,
) -> DocDocument {
    DocDocument {
        id: id.to_string(),
        title: title.to_string(),
        style_profile_id: style.id.clone(),
        fields: None,
        updated_at: updated_at.to_string(),
        blocks,
    }
}
