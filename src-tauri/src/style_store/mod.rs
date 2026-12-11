mod claim;
mod overrides;
pub mod presets;
mod validation;

pub use crate::common::crypto::{canonical_json_string, sha256_bytes, sha256_hex};
pub use crate::common::fs_io::atomic_write;

pub const BUILTIN_STYLE_IDS: &[&str] = &[
    "modern-report",
    "gov-gbt9704",
    "academic-thesis",
    "bid-proposal",
];

pub use claim::{
    apply_style_claim, plan_style_claim, validate_style_claim_submission, CANONICAL_CLAIM_ROLES,
};
pub use overrides::apply_style_overrides;
pub use validation::{
    compute_style_hash, is_builtin_style_id, validate_style_id, validate_style_profile,
};

#[cfg(test)]
mod tests;
