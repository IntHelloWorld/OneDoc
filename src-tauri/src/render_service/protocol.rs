use super::{RenderEngineKind, RenderFieldsMode, RenderMarkupMode};
use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::Read;
use std::path::Path;

pub(super) const OLE2_MAGIC: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
pub(super) const ZIP_LOCAL_MAGIC: [u8; 4] = [0x50, 0x4B, 0x03, 0x04];
pub(super) const PDF_HEADER_MAGIC: &[u8; 5] = b"%PDF-";

/// Non-empty sentinel passed to Word/WPS `Documents.Open` `PasswordDocument` and
/// `WritePasswordDocument`. Empirical E01-T03 testing confirmed `""` triggers a blocking
/// modal password dialog in Word 16.0, whereas a non-empty sentinel fails immediately.
pub(super) const REJECT_PASSWORD_SENTINEL: &str = "__onedoc_reject_pw__";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum WorkerOp {
    Render,
    StudioPages,
    WritingPages,
    ConvertDocToDocx,
    Shutdown,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct WorkerRequest {
    pub(super) id: u64,
    pub(super) op: WorkerOp,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) engine: Option<RenderEngineKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) docx_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) expected_input_sha256: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) pdf_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) input_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) output_docx_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) markup: Option<RenderMarkupMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) fields: Option<RenderFieldsMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) map_pages: Option<Vec<u32>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) window: Option<crate::models::StudioPageWindowRequest>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) timeout_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct WorkerPidsEvent {
    pub(super) id: u64,
    pub(super) event: String,
    pub(super) engine: RenderEngineKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) word_pid: Option<u32>,
    #[serde(default)]
    pub(super) pids: Vec<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct WorkerResponse {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) window_pdf_sha256: Option<String>,
    pub(super) id: u64,
    pub(super) ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) pages: Option<u32>,
    pub(super) ms: u64,
    pub(super) engine: RenderEngineKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) engine_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) layout: Option<crate::models::StudioWordLayout>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) environment_sha256: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) word_pid: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) error: Option<String>,
}

#[derive(Debug, Clone)]
pub(super) enum WorkerOutboundFrame {
    Pids(WorkerPidsEvent),
    Response(WorkerResponse),
}

pub(super) fn parse_worker_outbound_line(line: &str) -> Result<WorkerOutboundFrame, String> {
    let val: serde_json::Value =
        serde_json::from_str(line).map_err(|e| format!("解析 worker JSON 行失败: {e}"))?;
    if val
        .get("event")
        .and_then(|v| v.as_str())
        .is_some_and(|ev| ev == "worker_pids")
    {
        let ev: WorkerPidsEvent =
            serde_json::from_value(val).map_err(|e| format!("解析 worker_pids 事件失败: {e}"))?;
        return Ok(WorkerOutboundFrame::Pids(ev));
    }
    let resp: WorkerResponse =
        serde_json::from_value(val).map_err(|e| format!("解析 worker 响应失败: {e}"))?;
    Ok(WorkerOutboundFrame::Response(resp))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum DocxMagicKind {
    ZipOoxml,
}

/// Validates leading bytes of a `.docx` container, rejecting OLE2 encrypted packages
/// before Word/WPS COM touches them.
pub(super) fn inspect_docx_magic_bytes(head: &[u8]) -> Result<DocxMagicKind, String> {
    if head.len() >= OLE2_MAGIC.len() && head[..OLE2_MAGIC.len()] == OLE2_MAGIC {
        return Err(
            "[ENCRYPTED_DOCX] 检测到受密码保护或旧版 OLE2 文档，已拒绝打开以避免 Office 阻塞弹窗"
                .to_string(),
        );
    }
    if head.len() >= ZIP_LOCAL_MAGIC.len() && head[..ZIP_LOCAL_MAGIC.len()] == ZIP_LOCAL_MAGIC {
        return Ok(DocxMagicKind::ZipOoxml);
    }
    Err("[INVALID_DOCX] 文件不是有效的 OOXML (.docx) ZIP 容器".to_string())
}

pub(super) fn inspect_docx_file_header(path: &Path) -> Result<DocxMagicKind, String> {
    let mut f = File::open(path)
        .map_err(|e| format!("无法打开源 .docx 文件 {}: {e}", path.to_string_lossy()))?;
    let mut buf = [0u8; 8];
    let n = f
        .read(&mut buf)
        .map_err(|e| format!("读取 .docx 文件头失败: {e}"))?;
    inspect_docx_magic_bytes(&buf[..n])
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum WordContainerMagicKind {
    ZipOoxml,
    Ole2Legacy,
}

/// Inspects leading container magic bytes FIRST (never ZIP-footer scanning),
/// because real OLE2 `.doc` files can contain an embedded theme ZIP stream.
pub(super) fn inspect_word_container_magic(head: &[u8]) -> Result<WordContainerMagicKind, String> {
    if head.len() >= ZIP_LOCAL_MAGIC.len() && head[..ZIP_LOCAL_MAGIC.len()] == ZIP_LOCAL_MAGIC {
        return Ok(WordContainerMagicKind::ZipOoxml);
    }
    if head.len() >= OLE2_MAGIC.len() && head[..OLE2_MAGIC.len()] == OLE2_MAGIC {
        return Ok(WordContainerMagicKind::Ole2Legacy);
    }
    Err("[INVALID_WORD_DOC] 文件不是有效的 Word (.docx/.dotx/.doc/.dot) 容器".to_string())
}

pub(super) fn inspect_word_file_magic(path: &Path) -> Result<WordContainerMagicKind, String> {
    let mut f = File::open(path)
        .map_err(|e| format!("无法打开源 Word 文件 {}: {e}", path.to_string_lossy()))?;
    let mut buf = [0u8; 8];
    let n = f
        .read(&mut buf)
        .map_err(|e| format!("读取 Word 文件头失败: {e}"))?;
    inspect_word_container_magic(&buf[..n])
}

pub(super) fn validate_docx_zip_output(path: &Path) -> Result<(), String> {
    if !path.is_file() {
        return Err(format!(
            "转换输出 .docx 文件不存在: {}",
            path.to_string_lossy()
        ));
    }
    let mut f = File::open(path).map_err(|e| {
        format!(
            "无法打开转换输出 .docx 文件 {}: {e}",
            path.to_string_lossy()
        )
    })?;
    let mut buf = [0u8; 4];
    f.read_exact(&mut buf)
        .map_err(|e| format!("读取转换输出 .docx 文件头失败: {e}"))?;
    if buf != ZIP_LOCAL_MAGIC {
        return Err("转换输出文件不是有效的 OOXML (.docx) ZIP 容器".to_string());
    }
    Ok(())
}

/// Rewrites raw file bytes to a fresh path (NEVER `fs::copy`) so Windows NTFS
/// `Zone.Identifier` Alternate Data Streams are stripped cleanly.
pub(super) fn copy_bytes_stripping_ads(src: &Path, dst: &Path) -> Result<(), String> {
    let bytes = fs::read(src)
        .map_err(|e| format!("读取源文件以剥离备用流失败 {}: {e}", src.to_string_lossy()))?;
    if let Some(parent) = dst.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("创建临时目录失败: {e}"))?;
        }
    }
    fs::write(dst, &bytes)
        .map_err(|e| format!("写入干净临时副本失败 {}: {e}", dst.to_string_lossy()))
}

pub(super) const MAX_STUDIO_PDF_BYTES: u64 = 32 * 1024 * 1024;

pub(super) fn read_studio_pdf(path: &Path) -> Result<Vec<u8>, String> {
    let file = File::open(path).map_err(|e| format!("无法打开预览 PDF: {e}"))?;
    let mut bytes = Vec::new();
    file.take(MAX_STUDIO_PDF_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("读取预览 PDF 失败: {e}"))?;
    if bytes.len() as u64 > MAX_STUDIO_PDF_BYTES || !bytes.starts_with(PDF_HEADER_MAGIC) {
        return Err("预览 PDF 无效或超过 32 MiB".into());
    }
    Ok(bytes)
}

pub(super) fn read_and_validate_pdf(path: &Path) -> Result<(Vec<u8>, Option<u32>), String> {
    let bytes = fs::read(path).map_err(|e| format!("读取渲染 PDF 失败: {e}"))?;
    if !bytes.starts_with(PDF_HEADER_MAGIC) {
        return Err("生成的 PDF 输出文件为空或缺少 %PDF- 文件头".to_string());
    }
    let pages = lopdf::Document::load_mem(&bytes)
        .ok()
        .map(|doc| doc.get_pages().len() as u32);
    Ok((bytes, pages))
}
