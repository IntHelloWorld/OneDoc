mod artwork;
mod assembler;
mod block_emitters;
mod body_emitter;
pub mod bookmarks;
mod bookmarks_package;
mod builtin_exemplars;
mod builtin_shell;
mod deliverable_props;
mod field_emitter;
mod field_xml;
mod inline_math;
mod linked_toc;
mod media_renderer;
mod multi_body;
mod native_shell;
mod numbering_xml;
mod ooxml_patch;
mod paragraph_layout;
mod picture;
mod run_properties;
mod sections;
mod slot_plan;
mod style_builder;
mod styles_patch;
mod table_layout;
mod table_renderer;
mod template_bake;
mod template_bake_parts;
mod template_bake_styles;
mod toc_origin;
mod vml_picture;

use crate::models::{DocDocument, FieldCacheHints, StyleProfile};
pub(crate) use body_emitter::{BlockEmissionSpan, EmissionLedger};
pub use bookmarks::{
    block_bookmark_name, inject_external_docx_paragraph_bookmarks, is_onedoc_block_bookmark_name,
    strip_od_bookmarks, table_row_bookmark_name, BookmarkInjectionMode, TABLE_ANCHOR_ROW_STRIDE,
};
pub use builtin_exemplars::{
    build_builtin_exemplar_docx_bytes, builtin_exemplar_cache_path, ensure_builtin_exemplar_docx,
    BUILTIN_EXEMPLAR_VERSION,
};
pub use builtin_shell::{build_builtin_shell_seed, compile_builtin_dotx_bytes};
pub(crate) use deliverable_props::sanitize_deliverable_custom_props_bytes;
pub use field_emitter::FieldOutputMode;
pub(crate) use media_renderer::{collect_toc_heading_estimates, validate_picture_sources};
pub(crate) use multi_body::compile_multi_body;
pub use multi_body::{BlockPlacement, BodyPlacement, OwnerPlacement};
pub use native_shell::{
    compile_docx_bytes_with_native_shell, compile_docx_to_file_with_native_shell,
    compile_docx_to_file_with_native_shell_and_options, compile_docx_with_native_shell_and_options,
    compile_docx_with_sanitized_shell_and_options, NativeShellCompileOptions,
};
pub(crate) use native_shell::{
    compile_docx_with_native_shell_and_ledger,
    compile_docx_with_native_shell_and_ledger_with_options,
};
pub(crate) use ooxml_patch::scan_shell_max_ids;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::Path;
pub(crate) use template_bake::{bake_studio_style_into_shell, StoryUpdate};
pub use template_bake::{
    bake_style_into_shell, SharedStyleConflictStrategy, TemplateBakeOutcome, TemplateBakeRequest,
};
pub(crate) use toc_origin::NativeTocOrigin;
use zip::CompressionMethod;

enum NativeTocPolicy<'a> {
    Normal(Option<&'a std::sync::OnceLock<NativeTocOrigin>>),
    MultiBody {
        regions: Option<&'a crate::template_pkg::authoring::regions::Regions>,
        probe: Option<&'a std::sync::OnceLock<NativeTocOrigin>>,
        outline: &'a [crate::numbering::OwnedHeading],
    },
    ReadOnly(
        &'a std::sync::OnceLock<NativeTocOrigin>,
        Option<&'a crate::template_pkg::authoring::regions::Regions>,
    ),
}

impl<'a> NativeTocPolicy<'a> {
    fn multi_body(&self) -> bool {
        matches!(self, Self::MultiBody { .. })
    }

    fn probe(self) -> Option<&'a std::sync::OnceLock<NativeTocOrigin>> {
        match self {
            Self::Normal(probe) | Self::MultiBody { probe, .. } => probe,
            Self::ReadOnly(probe, _) => Some(probe),
        }
    }
}

pub(crate) fn compile_docx_with_sanitized_shell_and_ledger_with_options(
    doc: &DocDocument,
    effective_style: &StyleProfile,
    shell: &crate::template_pkg::SanitizedDotxShell,
    base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
    options: &NativeShellCompileOptions<'_>,
    toc_probe: Option<&std::sync::OnceLock<NativeTocOrigin>>,
) -> Result<(Vec<u8>, EmissionLedger), String> {
    native_shell::compile_with_toc_policy(
        doc,
        effective_style,
        shell,
        base_dir,
        extra_assets,
        options,
        NativeTocPolicy::Normal(toc_probe),
    )
}

/// Do not introduce an automatic TOC refresh on a disposable print copy.
/// Retain existing settings so the caller can still reject active input.
pub(crate) fn compile_read_only_native_docx(
    doc: &DocDocument,
    profile: &StyleProfile,
    shell: &crate::template_pkg::SanitizedDotxShell,
    heading_numbering_override: Option<&str>,
    hints: Option<&FieldCacheHints>,
    probe: &std::sync::OnceLock<NativeTocOrigin>,
    regions: Option<&crate::template_pkg::authoring::regions::Regions>,
) -> Result<(Vec<u8>, EmissionLedger), String> {
    native_shell::compile_with_toc_policy(
        doc,
        profile,
        shell,
        None,
        None,
        &NativeShellCompileOptions {
            heading_numbering_override,
            field_cache_hints: hints,
            bookmark_mode: BookmarkInjectionMode::Preview,
            ..Default::default()
        },
        NativeTocPolicy::ReadOnly(probe, regions),
    )
}

/// Options controlling built-in shell `.docx` compilation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BuiltinCompileOptions<'a> {
    pub compression: CompressionMethod,
    pub bookmark_mode: BookmarkInjectionMode,
    pub field_cache_hints: Option<&'a FieldCacheHints>,
}

impl Default for BuiltinCompileOptions<'_> {
    fn default() -> Self {
        Self {
            compression: CompressionMethod::Deflated,
            bookmark_mode: BookmarkInjectionMode::Disabled,
            field_cache_hints: None,
        }
    }
}

pub(super) fn write_docx_bytes_to_file(output_path: &str, bytes: &[u8]) -> Result<String, String> {
    let path = Path::new(output_path);
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("Failed to create directory: {e}"))?;
        }
    }
    let mut file = File::create(path).map_err(|e| format!("Failed to create docx file: {e}"))?;
    file.write_all(bytes)
        .map_err(|e| format!("Failed to write docx bytes: {e}"))?;
    Ok(output_path.to_string())
}

pub fn compile_docx_bytes_with_options(
    doc: &DocDocument,
    style: &StyleProfile,
    base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
    options: &BuiltinCompileOptions<'_>,
) -> Result<Vec<u8>, String> {
    let (bytes, _) =
        compile_docx_with_ledger_and_options(doc, style, base_dir, extra_assets, options)?;
    Ok(bytes)
}

pub(crate) fn compile_docx_with_ledger_and_options(
    doc: &DocDocument,
    style: &StyleProfile,
    base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
    options: &BuiltinCompileOptions<'_>,
) -> Result<(Vec<u8>, EmissionLedger), String> {
    let (body, ledger) = body_emitter::emit_body_fragment_with_mode(
        doc,
        style,
        base_dir,
        extra_assets,
        &body_emitter::EmissionMode::InlineFull,
        options.field_cache_hints,
    )?;
    let shell = builtin_shell::build_builtin_shell(style, &body, options.field_cache_hints)?;
    let bytes = assembler::assemble_docx_bytes_with_bookmarks(
        shell,
        body,
        options.compression,
        Some((&ledger, options.bookmark_mode)),
    )?;
    Ok((bytes, ledger))
}

pub fn compile_docx_bytes_with_assets(
    doc: &DocDocument,
    style: &StyleProfile,
    base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
) -> Result<Vec<u8>, String> {
    compile_docx_bytes_with_assets_with_compression(
        doc,
        style,
        base_dir,
        extra_assets,
        CompressionMethod::Deflated,
    )
}

pub fn compile_docx_bytes_with_assets_with_compression(
    doc: &DocDocument,
    style: &StyleProfile,
    base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
    compression: CompressionMethod,
) -> Result<Vec<u8>, String> {
    compile_docx_bytes_with_options(
        doc,
        style,
        base_dir,
        extra_assets,
        &BuiltinCompileOptions {
            compression,
            bookmark_mode: BookmarkInjectionMode::Disabled,
            field_cache_hints: None,
        },
    )
}

pub(crate) fn compile_docx_with_ledger(
    doc: &DocDocument,
    style: &StyleProfile,
    base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
) -> Result<(Vec<u8>, EmissionLedger), String> {
    compile_docx_with_ledger_and_options(
        doc,
        style,
        base_dir,
        extra_assets,
        &BuiltinCompileOptions::default(),
    )
}

pub fn compile_docx_to_file_with_options(
    doc: &DocDocument,
    style: &StyleProfile,
    output_path: &str,
    base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
    options: &BuiltinCompileOptions<'_>,
) -> Result<String, String> {
    let bytes = compile_docx_bytes_with_options(doc, style, base_dir, extra_assets, options)?;
    write_docx_bytes_to_file(output_path, &bytes)
}

pub fn compile_docx_to_file_with_assets(
    doc: &DocDocument,
    style: &StyleProfile,
    output_path: &str,
    base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
) -> Result<String, String> {
    let bytes = compile_docx_bytes_with_assets(doc, style, base_dir, extra_assets)?;
    write_docx_bytes_to_file(output_path, &bytes)
}

pub fn compile_docx_bytes(doc: &DocDocument, style: &StyleProfile) -> Result<Vec<u8>, String> {
    compile_docx_bytes_with_assets(doc, style, None, None)
}

pub fn compile_docx_to_file(
    doc: &DocDocument,
    style: &StyleProfile,
    output_path: &str,
) -> Result<String, String> {
    compile_docx_to_file_with_assets(doc, style, output_path, None, None)
}

#[cfg(test)]
mod tests;
