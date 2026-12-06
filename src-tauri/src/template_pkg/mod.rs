pub mod body_regions;
pub mod body_sanitize;
pub mod field_markers;
pub mod migrate;
pub mod package;
pub mod sanitizer;
pub mod shell_hash;
pub mod xml_doc_parts;
pub mod xml_meta;
pub mod xml_sanitize;

pub use body_regions::SlotExtractionRequest;
pub use migrate::migrate_ods_dir_to_dotx;
pub use package::{
    build_builtin_dotx_from_parts, delete_dotx_template, load_dotx_bytes,
    read_dotx_entry_from_bytes, resolve_native_shell_bytes, save_dotx_template,
    validate_template_dotx_bytes, validate_template_id, write_sanitized_dotx_bytes,
    BuiltinShellSeed,
};
pub use sanitizer::{
    extract_and_sanitize_dotx_bytes, sanitize_dotx_bytes, sanitize_dotx_file, SanitizedDotxShell,
    SanitizedRel,
};
pub use shell_hash::compute_shell_hash;
pub use xml_meta::{
    derive_custom_xml_item_id, read_doc_props_custom, scan_custom_xml_for_onedoc,
    scan_custom_xml_with_item_id, ForeignCustomProp,
};

pub const ONEDOC_TEMPLATE_NS_V1: &str = "urn:onedoc:template:v1";
pub const ONEDOC_TEMPLATE_NS: &str = "urn:onedoc:template:v2";
pub const ONEDOC_META_VERSION: u32 = 2;
pub const MAX_DOTX_ARCHIVE_BYTES: u64 = 8 * 1024 * 1024;
pub const MAX_DOTX_ENTRIES: usize = 64;

#[cfg(test)]
mod fixed_zones_tests;
#[cfg(test)]
mod tests;
