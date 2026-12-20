use super::external_engines::{try_headless_browser_pdf, try_libreoffice_pdf};
use super::word_com::try_word_com_pdf;
use super::PdfExportResult;
use crate::common::fs_io::to_abs_no_verbatim;
use crate::models::{DocDocument, StyleProfile};
use std::collections::HashMap;
use std::path::Path;

#[cfg(test)]
pub(super) use super::external_engines::{libreoffice_profile_dir, path_to_file_url};
#[cfg(test)]
pub(super) use super::process_utils::{wait_child_with_timeout, ChildWaitOutcome};
#[cfg(all(test, target_os = "windows"))]
pub(super) use super::word_com::probe_word_registry;
#[cfg(test)]
pub(super) use super::word_com::{
    classify_docx_progid, normalize_registry_exe_path, parse_tasklist_pids,
    select_newly_spawned_pids, DocxProgIdKind, WordRegistryProbe, WORD_COM_PS_SCRIPT,
};

const FALLBACK_PRINT_MESSAGE: &str = "未检测到 LibreOffice / Word / Edge，已切换系统打印导出 PDF";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum PdfEngineKind {
    WordCom,
    LibreOffice,
    HeadlessBrowser,
}

pub(super) const ENGINE_PRIORITY: [PdfEngineKind; 3] = [
    PdfEngineKind::WordCom,
    PdfEngineKind::LibreOffice,
    PdfEngineKind::HeadlessBrowser,
];

pub(super) fn load_optional_od_assets(
    od_path: Option<&str>,
) -> Result<Option<HashMap<String, Vec<u8>>>, String> {
    match od_path.map(str::trim).filter(|s| !s.is_empty()) {
        Some(p) if Path::new(p).is_file() => {
            Ok(Some(crate::od_format::load_od_assets_map(Path::new(p))?))
        }
        _ => Ok(None),
    }
}

pub(super) fn run_pdf_engines_in_order<F>(mut run_engine: F) -> Option<PdfExportResult>
where
    F: FnMut(PdfEngineKind) -> Option<PdfExportResult>,
{
    for engine in ENGINE_PRIORITY {
        if let Some(res) = run_engine(engine) {
            return Some(res);
        }
    }
    None
}

pub(super) fn fallback_print_result() -> PdfExportResult {
    PdfExportResult {
        ok: false,
        output_path: None,
        engine: None,
        fallback_print: Some(true),
        message: FALLBACK_PRINT_MESSAGE.to_string(),
    }
}

pub fn export_pdf(
    doc: &DocDocument,
    style: &StyleProfile,
    output_path: String,
    workspace_root: Option<String>,
    html_content: Option<String>,
    od_path: Option<String>,
) -> Result<PdfExportResult, String> {
    let embedded_dotx = od_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(Path::new)
        .filter(|p| p.is_file())
        .map(crate::od_format::load_od_template_dotx)
        .transpose()?
        .flatten();
    let embedded_dotx = match embedded_dotx {
        Some(bytes) if crate::template_pkg::read_dotx_entry_from_bytes(&bytes)?.id == style.id => {
            Some(bytes)
        }
        _ => None,
    };
    export_pdf_with_shell(
        doc,
        style,
        output_path,
        workspace_root,
        html_content,
        od_path,
        embedded_dotx.as_deref(),
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn export_pdf_with_shell(
    doc: &DocDocument,
    style: &StyleProfile,
    output_path: String,
    workspace_root: Option<String>,
    html_content: Option<String>,
    od_path: Option<String>,
    native_dotx: Option<&[u8]>,
    heading_numbering_mode: Option<&str>,
) -> Result<PdfExportResult, String> {
    // A broken layout reference must not silently select a fallback engine.
    style.validate_layouts()?;
    style.validate_layout_references(&doc.blocks)?;
    crate::models::validate_picture_layouts(&doc.blocks)?;
    crate::models::validate_paragraph_artwork(&doc.blocks)?;
    let needs_native = doc.blocks.iter().any(|b| {
        matches!(
            b,
            crate::models::DocBlock::Paragraph {
                artwork: Some(_),
                ..
            }
        )
    });
    let abs_pdf = match to_abs_no_verbatim(&output_path) {
        Err(e) if needs_native => return Err(e.to_string()),
        Ok(p) => p,
        Err(_) => return Ok(fallback_print_result()),
    };

    let od_assets = load_optional_od_assets(od_path.as_deref())?;
    crate::docx_compiler::validate_picture_sources(doc, od_assets.as_ref())?;
    let native_shell = native_dotx.map(|b| (b, heading_numbering_mode));

    if let Some(res) = run_pdf_engines_in_order(|engine| match engine {
        PdfEngineKind::WordCom => try_word_com_pdf(
            doc,
            style,
            &abs_pdf,
            workspace_root.as_deref(),
            od_assets.as_ref(),
            native_shell,
        ),
        PdfEngineKind::LibreOffice => try_libreoffice_pdf(
            doc,
            style,
            &abs_pdf,
            workspace_root.as_deref(),
            od_assets.as_ref(),
            native_shell,
        ),
        PdfEngineKind::HeadlessBrowser if needs_native => None,
        PdfEngineKind::HeadlessBrowser => try_headless_browser_pdf(
            doc,
            style,
            &abs_pdf,
            workspace_root.as_deref(),
            html_content.as_deref(),
            od_assets.as_ref(),
        ),
    }) {
        return Ok(res);
    }

    if needs_native {
        return Err("含静态绘图的 PDF 需要可用的 Word 或 LibreOffice 导出引擎".into());
    }
    Ok(fallback_print_result())
}
