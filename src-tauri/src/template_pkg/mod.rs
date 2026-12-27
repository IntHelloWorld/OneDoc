pub mod attach_align;
mod attach_anchors;
pub(crate) mod authoring;
mod background;
pub mod body_regions;
pub mod body_sanitize;
pub mod body_structure;
mod body_structure_diag;
pub mod bookmark_prune;
pub mod cas_lock;
mod direct_sections;
pub mod doc_props;
pub mod edit_copy;
mod embedded_objects;
pub(crate) use embedded_objects::validate_managed_parts;
pub mod field_anchors;
pub mod field_markers;
pub mod field_rewriter;
pub mod fixed_zone_para;
pub mod fixed_zone_view;
pub mod fixed_zone_walk;
pub mod hf_sections;
pub mod leak_audit;
mod native_toc;
mod native_vector;
pub mod net_budget;
pub mod package;
pub mod payload_limits;
pub(crate) mod raster;
mod rebindable_title;
mod rels_prune;
pub mod sanitizer;
mod sect_pr_preserve;
pub mod shell_hash;
pub mod snapshot_pin;
mod source_document;
mod source_location;
pub mod xml_doc_parts;
pub mod xml_meta;
pub mod xml_sanitize;

pub use background::SolidBackground;
pub use body_regions::SlotExtractionRequest;
pub(crate) use body_structure::inspect_native_boundaries;
pub use body_structure::{inspect_docx_body_structure_bytes, inspect_docx_body_structure_file};
pub use cas_lock::{
    compute_template_revision, verify_disk_template_cas, with_template_write_lock,
    TEMPLATE_CAS_CONFLICT_CODE, TEMPLATE_CAS_CONFLICT_MSG,
};
pub use doc_props::{
    preserve_doc_props_into_odtpl, scan_doc_props_from_zip_bytes, strip_odtpl_doc_props_metadata,
};
pub use edit_copy::{build_editable_docx_from_dotx, check_office_lock_and_read_copy};
pub use field_anchors::classify_fixed_zone_reload_fields;
pub use leak_audit::{
    extract_outline_headings_from_skeleton, inspect_header_footer_lock,
    scan_odtpl_bytes_leak_audit, scan_template_leak_audit, scan_template_leak_audit_with_doc_props,
};
pub(crate) use native_toc::{PrefixTocStyles, PREFIX_TOC_ANCHOR};
pub use net_budget::estimate_odtpl_net_budget;
pub use package::{
    build_builtin_dotx_from_parts, build_builtin_dotx_from_parts_with_payload,
    canonicalize_dotx_shell_doc_rels, delete_dotx_template, load_dotx_bytes,
    read_dotx_entry_from_bytes, resolve_native_shell_bytes, save_dotx_template,
    validate_managed_odtpl_bytes, validate_template_dotx_bytes, validate_template_id,
    write_sanitized_dotx_bytes, BuiltinShellSeed,
};
pub use payload_limits::{
    validate_blocks_pure_text_table, validate_custom_xml_extension_size, validate_template_payload,
    validate_template_skeleton, validate_template_snippets, MAX_CUSTOM_XML_EXTENSION_BYTES,
    MAX_TEMPLATE_SNIPPETS, MAX_TEMPLATE_SNIPPET_BYTES, SUPPORTED_SKELETON_VERSION,
};
pub use sanitizer::{
    extract_and_sanitize_dotx_bytes, sanitize_dotx_bytes, sanitize_dotx_file,
    sanitize_source_word_bytes, sanitize_source_word_bytes_with_mode, SanitizedDotxShell,
    SanitizedRel,
};
pub use shell_hash::compute_shell_hash;
pub use snapshot_pin::{
    load_pinned_dotx_snapshot, load_pinned_dotx_snapshot_by_revision, pin_dotx_snapshot,
    resolve_native_shell_bytes_by_revision, resolve_native_shell_bytes_pinned,
    MAX_PINNED_SNAPSHOTS, PINNED_DIR_NAME, PINNED_HASH_MISMATCH_ERR, PINNED_REV_DIR_NAME,
};
pub use source_location::{inspect_source_location, SourceFormatContext};
pub use xml_doc_parts::{is_word_footer_part_path, is_word_header_part_path, is_word_hf_part_path};
pub use xml_meta::{
    derive_custom_xml_item_id, read_doc_props_custom, scan_custom_xml_for_onedoc,
    scan_custom_xml_strict, scan_custom_xml_with_item_id, ForeignCustomProp,
};

pub const ONEDOC_TEMPLATE_NS_V1: &str = "urn:onedoc:template:v1";
pub const ONEDOC_TEMPLATE_NS: &str = "urn:onedoc:template:v2";
pub const ONEDOC_META_VERSION: u32 = 2;
pub const MAX_DOTX_ARCHIVE_BYTES: u64 = 8 * 1024 * 1024;
pub const MAX_DOTX_ENTRIES: usize = 64;
pub const MAX_TEMPLATE_SOURCE_ARCHIVE_BYTES: u64 = 32 * 1024 * 1024;
pub const MAX_TEMPLATE_SOURCE_ENTRIES: usize = 512;
pub const MAX_TEMPLATE_SOURCE_ENTRY_BYTES: u64 = 20 * 1024 * 1024;
pub const MAX_TEMPLATE_SOURCE_TOTAL_BYTES: u64 = 64 * 1024 * 1024;

#[cfg(test)]
mod attach_diff_tests;
#[cfg(test)]
mod field_rewriter_tests;
#[cfg(test)]
mod fixed_zones_tests;
#[cfg(test)]
mod pin_and_payload_tests;
#[cfg(test)]
mod route_a_e11_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod zoning_prune_tests;
