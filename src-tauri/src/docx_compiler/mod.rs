mod assembler;
mod block_emitters;
mod body_emitter;
mod builtin_shell;
mod media_renderer;
mod native_shell;
mod numbering_xml;
mod ooxml_patch;
mod sections;
mod style_builder;
mod styles_patch;
mod table_renderer;

use crate::models::{DocDocument, StyleProfile};
pub(crate) use body_emitter::{BlockEmissionSpan, EmissionLedger};
pub use builtin_shell::{build_builtin_shell_seed, compile_builtin_dotx_bytes};
pub(crate) use native_shell::compile_docx_with_native_shell_and_ledger;
pub use native_shell::{
    compile_docx_bytes_with_native_shell, compile_docx_to_file_with_native_shell,
};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::Path;
use zip::CompressionMethod;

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
    let body = body_emitter::emit_body_fragment(doc, style, base_dir, extra_assets)?;
    let shell = builtin_shell::build_builtin_shell(style, &body)?;
    assembler::assemble_docx_bytes(shell, body, compression)
}

pub(crate) fn compile_docx_with_ledger(
    doc: &DocDocument,
    style: &StyleProfile,
    base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
) -> Result<(Vec<u8>, EmissionLedger), String> {
    let (body, ledger) =
        body_emitter::emit_body_fragment_with_ledger(doc, style, base_dir, extra_assets)?;
    let shell = builtin_shell::build_builtin_shell(style, &body)?;
    let bytes = assembler::assemble_docx_bytes(shell, body, CompressionMethod::Deflated)?;
    Ok((bytes, ledger))
}

pub fn compile_docx_to_file_with_assets(
    doc: &DocDocument,
    style: &StyleProfile,
    output_path: &str,
    base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
) -> Result<String, String> {
    let bytes = compile_docx_bytes_with_assets(doc, style, base_dir, extra_assets)?;
    let path = Path::new(output_path);
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("Failed to create directory: {e}"))?;
        }
    }
    let mut file = File::create(path).map_err(|e| format!("Failed to create docx file: {e}"))?;
    file.write_all(&bytes)
        .map_err(|e| format!("Failed to write docx bytes: {e}"))?;
    Ok(output_path.to_string())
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
