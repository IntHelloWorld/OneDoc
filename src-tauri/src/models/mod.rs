mod artwork;
mod document;
mod fixed_zone_fields;
mod heading_layout;
mod heading_runs;
mod inline_math;
mod ipc;
mod multi_body;
mod paragraph_layout;
mod picture_layout;
mod repeat_rows;
mod run_typography;
mod source_format;
mod studio_compare;
mod studio_direct;
pub(crate) mod studio_form;
mod studio_pages;
mod style;
mod table_grid;
mod table_layout;
pub mod template_studio;

pub use artwork::{DrawingDisplay, ParagraphArtwork, WrapShape};
pub use document::*;
pub use fixed_zone_fields::*;
pub use heading_layout::*;
pub(crate) use heading_runs::{slice_heading_runs, validate_heading_ids, validate_heading_runs};
pub use inline_math::*;
pub use ipc::*;
pub use multi_body::{MultiBodyOwner, MultiBodyPolicy, MultiBodyScope};
pub use paragraph_layout::*;
pub use picture_layout::*;
pub use repeat_rows::{RepeatInstance, RepeatPattern};
pub use run_typography::{RunFontHint, RunHighlight, RunTypography, ScriptEmphasis};
pub use source_format::*;
pub use studio_compare::*;
pub use studio_direct::*;
pub use studio_form::{
    StudioFieldCell, StudioFieldDefinition, StudioFieldForm, StudioFieldOccurrence,
};
pub use studio_pages::*;
pub use style::*;
mod writing_fields;
mod writing_policy;
pub use table_grid::*;
pub use table_layout::*;
pub use template_studio::*;
pub use writing_fields::WritingFieldForm;
pub use writing_policy::WritingPolicy;

#[cfg(test)]
mod tests;
