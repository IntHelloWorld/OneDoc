use std::fs;
use std::path::Path;

use super::style::app_templates_dir;
use super::template_studio::resolve_word_source_path_if_legacy;
use crate::docx_compiler;
use crate::models::{AttachExemplarAlignRequest, AttachExemplarAlignmentReport, StyleProfile};
use crate::render_service::RenderServiceManager;
use crate::style_store;
use crate::style_store::presets::builtin_style_profile;
use crate::template_pkg;
use tauri::{AppHandle, State};

fn load_saved_shell_for_align(
    templates_dir: &Path,
    request: &AttachExemplarAlignRequest,
) -> Result<(template_pkg::SanitizedDotxShell, Option<StyleProfile>), String> {
    if let Some(raw_tid) = request
        .template_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let valid_id = template_pkg::validate_template_id(raw_tid)?;
        let bytes = if style_store::is_builtin_style_id(valid_id) {
            let profile = builtin_style_profile(valid_id)
                .ok_or_else(|| format!("未找到内置模板预置: {valid_id}"))?;
            let seed = docx_compiler::build_builtin_shell_seed(&profile)?;
            template_pkg::build_builtin_dotx_from_parts(seed, "builtin_preset", None)?
        } else {
            template_pkg::load_dotx_bytes(templates_dir, valid_id)?
                .ok_or_else(|| format!("未找到母版模板: {valid_id}"))?
        };
        let shell = template_pkg::sanitize_dotx_bytes(&bytes)?;
        let saved_profile = shell
            .existing_meta
            .as_ref()
            .map(|m| m.profile.clone())
            .or_else(|| {
                style_store::is_builtin_style_id(valid_id)
                    .then(|| builtin_style_profile(valid_id))
                    .flatten()
            });
        return Ok((shell, saved_profile));
    }

    if let Some(ref draft) = request.current_draft {
        style_store::validate_style_profile(draft)?;
        let seed = docx_compiler::build_builtin_shell_seed(draft)?;
        let bytes = template_pkg::build_builtin_dotx_from_parts(seed, "draft_snapshot", None)?;
        let shell = template_pkg::sanitize_dotx_bytes(&bytes)?;
        return Ok((shell, Some(draft.clone())));
    }

    Err("挂接参考范文对齐检查需要提供 templateId 或 currentDraft".to_string())
}

fn read_source_exemplar_bytes(path: &Path) -> Result<Vec<u8>, String> {
    let ext_lower = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase());
    match ext_lower.as_deref() {
        Some(ext @ ("docm" | "dotm")) => {
            return Err(format!(
                "安全拦截：禁止挂接含宏文档 (.{ext})，请另存为无宏 .docx / .dotx"
            ));
        }
        Some("docx") | Some("dotx") => {}
        _ => {
            return Err("不支持的参考范文格式，仅支持 .docx 或 .dotx".to_string());
        }
    }
    let meta = fs::metadata(path).map_err(|e| format!("无法读取参考范文文件信息: {e}"))?;
    if !meta.is_file() {
        return Err("指定的参考范文路径不是普通文件".to_string());
    }
    if meta.len() > template_pkg::MAX_TEMPLATE_SOURCE_ARCHIVE_BYTES {
        return Err("安全拦截：参考范文体积超过 32 MiB 上限".to_string());
    }
    fs::read(path).map_err(|e| format!("读取参考范文失败: {e}"))
}

pub(crate) fn align_attached_exemplar_inner(
    templates_dir: &Path,
    request: AttachExemplarAlignRequest,
) -> Result<AttachExemplarAlignmentReport, String> {
    let src_trimmed = request.source_file_path.trim();
    if src_trimmed.is_empty() {
        return Err("请提供有效的参考范文路径 (.docx / .dotx / .doc / .dot)".to_string());
    }
    let source_bytes = read_source_exemplar_bytes(Path::new(src_trimmed))?;
    let (saved_shell, saved_profile) = load_saved_shell_for_align(templates_dir, &request)?;
    template_pkg::attach_align::align_saved_template_with_source(
        &saved_shell,
        saved_profile.as_ref(),
        &source_bytes,
        &request,
    )
}

#[tauri::command]
pub async fn align_attached_exemplar(
    app: AppHandle,
    render_mgr: State<'_, RenderServiceManager>,
    mut request: AttachExemplarAlignRequest,
) -> Result<AttachExemplarAlignmentReport, String> {
    render_mgr.bind_app_cache_if_unset(&app)?;
    let trimmed = request.source_file_path.trim().to_string();
    if trimmed.is_empty() {
        return Err("请提供有效的参考范文路径 (.docx / .dotx / .doc / .dot)".to_string());
    }
    if let Some(converted) = resolve_word_source_path_if_legacy(&render_mgr, &trimmed).await? {
        request.source_file_path = converted.to_string_lossy().to_string();
    } else {
        request.source_file_path = trimmed;
    }
    let templates_dir = app_templates_dir(&app)?;
    tokio::task::spawn_blocking(move || align_attached_exemplar_inner(&templates_dir, request))
        .await
        .map_err(|e| format!("参考范文对齐分析任务失败: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::DotxTemplateEntry;
    use crate::style_store::presets::preset_gov_gbt9704;
    use crate::test_support::TempTestDir;
    use std::io::{Cursor, Write};
    use zip::write::SimpleFileOptions;
    use zip::{CompressionMethod, ZipWriter};

    fn write_test_docx(path: &Path) -> Vec<u8> {
        let ct = r#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-officedocument.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>"#;
        let rels = r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#;
        let doc_rels = r#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>"#;
        let doc = r#"<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>通知头部 {{doc_no}}</w:t></w:r></w:p><w:p><w:r><w:t>正文第一段</w:t></w:r></w:p><w:sectPr/></w:body></w:document>"#;
        let styles = r#"<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>"#;
        let mut cur = Cursor::new(Vec::new());
        {
            let mut w = ZipWriter::new(&mut cur);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            for (k, v) in [
                ("[Content_Types].xml", ct.as_bytes()),
                ("_rels/.rels", rels.as_bytes()),
                ("word/_rels/document.xml.rels", doc_rels.as_bytes()),
                ("word/document.xml", doc.as_bytes()),
                ("word/styles.xml", styles.as_bytes()),
            ] {
                w.start_file(k, opts).unwrap();
                w.write_all(v).unwrap();
            }
            w.finish().unwrap();
        }
        let bytes = cur.into_inner();
        fs::write(path, &bytes).unwrap();
        bytes
    }

    #[test]
    fn test_align_attached_exemplar_inner_rejects_docm_and_aligns_saved_dotx() {
        let dir = TempTestDir::new("onedoc_cmd_attach_align");
        let templates_dir = dir.path().join("templates");
        fs::create_dir_all(&templates_dir).unwrap();
        let src_path = dir.path().join("exemplar.docx");
        let bytes = write_test_docx(&src_path);

        let shell = template_pkg::sanitize_source_word_bytes_with_mode(
            &bytes,
            template_pkg::SlotExtractionRequest::UserTopLevelRange {
                start_child_idx: 1,
                end_child_idx_exclusive: 2,
                excluded_ranges: vec![],
            },
        )
        .unwrap();
        let base_profile = preset_gov_gbt9704();
        let meta = crate::models::DotxMetadata {
            template_id: "saved-attach-test".to_string(),
            shell_hash: template_pkg::compute_shell_hash(&shell),
            meta_version: template_pkg::ONEDOC_META_VERSION,
            source_kind: "word_template".to_string(),
            profile: base_profile.clone(),
            role_map: crate::models::DotxRoleMap::default(),
            fonts: vec![],
            double_numbering: None,
            slot_meta: Some(shell.slot_meta.clone()),
            fields: Some(shell.fields.clone()),
            diagnostics: None,
            custom_xml_item_id: None,
            skeleton: None,
            snippets: None,
        };
        let dotx_bytes = template_pkg::write_sanitized_dotx_bytes(&shell, &meta).unwrap();
        template_pkg::save_dotx_template(&templates_dir, "saved-attach-test", &dotx_bytes).unwrap();
        let saved_entry: DotxTemplateEntry =
            template_pkg::read_dotx_entry_from_bytes(&dotx_bytes).unwrap();

        let macro_err = align_attached_exemplar_inner(
            &templates_dir,
            AttachExemplarAlignRequest {
                source_file_path: dir.path().join("bad.docm").to_string_lossy().to_string(),
                template_id: Some(saved_entry.id.clone()),
                ..Default::default()
            },
        )
        .unwrap_err();
        assert!(macro_err.contains(".docm"));

        let mut tweaked = base_profile;
        tweaked.typography.body.size_pt = 14.0;
        let report = align_attached_exemplar_inner(
            &templates_dir,
            AttachExemplarAlignRequest {
                zone_selection: Some(crate::models::StudioZoneSelection::UserTopLevelRange {
                    start_child_idx: 1,
                    end_child_idx_exclusive: 2,
                    excluded_ranges: vec![],
                }),
                source_file_path: src_path.to_string_lossy().to_string(),
                template_id: Some(saved_entry.id),
                expected_shell_hash: Some(saved_entry.shell_hash),
                current_draft: Some(tweaked),
                manual_override_pointers: vec!["/typography/body/sizePt".to_string()],
                existing_field_keys: vec!["doc_no".to_string()],
            },
        )
        .unwrap();
        assert_eq!(report.status, "aligned");
        assert_eq!(report.preserved_field_keys, vec!["doc_no"]);
        assert!(report.preserved_override_count >= 1);
    }
}
