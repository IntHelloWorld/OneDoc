mod ods_codec;
mod overrides;
pub mod presets;
mod store;
mod validation;

pub use crate::common::crypto::{canonical_json_string, sha256_bytes, sha256_hex};
pub use crate::common::fs_io::atomic_write;

pub const ODS_FORMAT: &str = "onedoc-style";
pub const ODS_SCHEMA_VERSION: u32 = 1;
pub const INVALID_ODS_ERROR: &str = "该文件不是有效的 OneDoc 样式模板 (.ods) 文件";
pub(super) const MAX_ODS_FILE_BYTES: u64 = 5 * 1024 * 1024; // 5 MiB

pub const BUILTIN_STYLE_IDS: &[&str] = &[
    "modern-report",
    "gov-gbt9704",
    "academic-thesis",
    "bid-proposal",
];

pub use ods_codec::{parse_ods_file, serialize_ods_file};
pub use overrides::apply_style_overrides;
pub use store::{
    delete_installed_style, export_style_ods, import_style_ods, list_installed_styles,
    migrate_legacy_styles, save_installed_style,
};
pub use validation::{
    compute_style_hash, is_builtin_style_id, validate_style_id, validate_style_profile,
};

#[cfg(test)]
mod tests;
