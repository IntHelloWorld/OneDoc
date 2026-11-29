mod block_emitters;
mod media_renderer;
mod numbering_xml;
mod sections;
mod style_builder;
mod table_renderer;

use crate::models::{DocDocument, StyleProfile};
use block_emitters::build_document_xml_and_manifest;
use numbering_xml::{
    build_content_types, build_document_rels, build_numbering_xml, build_root_rels,
};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Cursor, Write};
use std::path::Path;
use style_builder::build_styles_xml;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};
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
    let (doc_xml, manifest, ordered_list_count) =
        build_document_xml_and_manifest(doc, style, base_dir, extra_assets)?;

    let buf = Cursor::new(Vec::new());
    let mut zip = ZipWriter::new(buf);
    let options = SimpleFileOptions::default().compression_method(compression);

    let fixed_entries: [(&str, Vec<u8>); 5] = [
        ("[Content_Types].xml", build_content_types(&manifest)?),
        ("_rels/.rels", build_root_rels()?),
        (
            "word/_rels/document.xml.rels",
            build_document_rels(&manifest)?,
        ),
        ("word/styles.xml", build_styles_xml(style)?),
        (
            "word/numbering.xml",
            build_numbering_xml(&style.typography.body, ordered_list_count)?,
        ),
    ];

    for (name, bytes) in fixed_entries {
        zip.start_file(name, options).map_err(|e| e.to_string())?;
        zip.write_all(&bytes).map_err(|e| e.to_string())?;
    }

    for (name, bytes) in &manifest.extra_entries {
        zip.start_file(name, options).map_err(|e| e.to_string())?;
        zip.write_all(bytes).map_err(|e| e.to_string())?;
    }

    zip.start_file("word/document.xml", options)
        .map_err(|e| e.to_string())?;
    zip.write_all(&doc_xml).map_err(|e| e.to_string())?;

    let cursor = zip.finish().map_err(|e| e.to_string())?;
    Ok(cursor.into_inner())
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

pub fn compile_docx_bytes_with_base(
    doc: &DocDocument,
    style: &StyleProfile,
    base_dir: Option<&Path>,
) -> Result<Vec<u8>, String> {
    compile_docx_bytes_with_assets(doc, style, base_dir, None)
}

pub fn compile_docx_to_file_with_base(
    doc: &DocDocument,
    style: &StyleProfile,
    output_path: &str,
    base_dir: Option<&Path>,
) -> Result<String, String> {
    compile_docx_to_file_with_assets(doc, style, output_path, base_dir, None)
}

pub fn compile_docx_bytes(doc: &DocDocument, style: &StyleProfile) -> Result<Vec<u8>, String> {
    compile_docx_bytes_with_base(doc, style, None)
}

pub fn compile_docx_to_file(
    doc: &DocDocument,
    style: &StyleProfile,
    output_path: &str,
) -> Result<String, String> {
    compile_docx_to_file_with_base(doc, style, output_path, None)
}

#[cfg(test)]
mod tests;
