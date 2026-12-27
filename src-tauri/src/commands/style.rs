use crate::docx_inspector;
use crate::models::DotxTemplateEntry;
use crate::od_format::{self, OdTemplateDotxWrite};
use crate::style_store;
use crate::style_store::presets::preset_gov_gbt9704;
use crate::template_pkg;
use crate::template_pkg::authoring::{master_kind, MasterKind};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use tauri::Manager;
use uuid::Uuid;

pub(crate) fn app_templates_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法获取应用数据目录: {e}"))?;
    Ok(base.join("templates"))
}

pub(crate) enum OwnedOdDotxWrite {
    InheritExisting,
    Clear,
    Embed(Vec<u8>),
}

impl OwnedOdDotxWrite {
    pub(crate) fn as_borrow(&self) -> OdTemplateDotxWrite<'_> {
        match self {
            OwnedOdDotxWrite::InheritExisting => OdTemplateDotxWrite::InheritExisting,
            OwnedOdDotxWrite::Clear => OdTemplateDotxWrite::Clear,
            OwnedOdDotxWrite::Embed(b) => OdTemplateDotxWrite::Embed(b.as_slice()),
        }
    }
}

fn validate_document_numbering(mode: &str) -> Result<(), String> {
    match mode {
        "native" | "suppress" => Ok(()),
        _ => Err("非法文档标题编号模式，仅支持 native / suppress".to_string()),
    }
}

/// Update only the in-memory copy selected by the caller's snapshot checks.
/// Equal choices must retain the original package and its byte revision.
pub(crate) fn with_document_numbering(bytes: Vec<u8>, mode: &str) -> Result<Vec<u8>, String> {
    validate_document_numbering(mode)?;
    let shell = template_pkg::sanitize_dotx_bytes(&bytes)?;
    let mut meta = shell
        .existing_meta
        .clone()
        .ok_or_else(|| "母版缺少内部元数据，无法保存文档标题编号策略".to_string())?;
    let report = meta
        .double_numbering
        .as_mut()
        .ok_or_else(|| "母版缺少标题编号信息，无法保存文档标题编号策略".to_string())?;
    if report.recommended_choice == mode {
        return Ok(bytes);
    }
    report.recommended_choice = mode.to_string();
    let revised = template_pkg::write_sanitized_dotx_bytes(&shell, &meta)?;
    template_pkg::preserve_doc_props_into_odtpl(&revised, &bytes)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn resolve_od_dotx_write_mode(
    templates_dir: Option<&Path>,
    snapshot_id: &str,
    native_template_id: Option<&str>,
    native_shell_hash: Option<&str>,
    native_template_revision: Option<&str>,
    native_heading_numbering_mode: Option<&str>,
    target_od_path: Option<&Path>,
    source_od_path: Option<&Path>,
    create_new: bool,
) -> Result<OwnedOdDotxWrite, String> {
    // Legacy callers can explicitly clear native_template_id or bring an
    // older ordinary snapshot. Neither permits creating an unprotected copy
    // of a live multi-body master.
    let embedded = if !create_new {
        target_od_path
            .filter(|p| p.is_file())
            .or_else(|| source_od_path.filter(|p| p.is_file()))
            .map(od_format::read_checked)
            .transpose()?
    } else {
        None
    };
    if embedded.is_none() && !snapshot_id.trim().is_empty() {
        if let Some(dir) = templates_dir {
            if let Some(bytes) = template_pkg::load_dotx_bytes(dir, snapshot_id.trim())? {
                if master_kind(&bytes)? == Some(MasterKind::MultiBody) {
                    return Err("[OD_PROTECTED] 请从模板库确认多正文模板版本后新建".into());
                }
            }
        }
    }
    if let Some(checked) = embedded.as_ref().filter(|c| c.protected()) {
        checked.validate_pins(
            snapshot_id,
            native_template_id,
            native_shell_hash,
            native_template_revision,
            native_heading_numbering_mode,
        )?;
        return Ok(OwnedOdDotxWrite::InheritExisting);
    }
    if let Some(mode) = native_heading_numbering_mode {
        validate_document_numbering(mode)?;
        if native_template_id.unwrap_or(snapshot_id).trim().is_empty() {
            return Err("文档标题编号策略需要指定母版".to_string());
        }
    }
    if let Some(raw) = native_template_id {
        if raw.trim().is_empty() {
            return Ok(OwnedOdDotxWrite::Clear);
        }
    }

    let explicit_native_id = native_template_id.map(str::trim).filter(|s| !s.is_empty());
    let target_id = explicit_native_id.unwrap_or_else(|| snapshot_id.trim());
    if target_id.is_empty() {
        return Ok(OwnedOdDotxWrite::InheritExisting);
    }

    let desired_hash = native_shell_hash
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_lowercase());
    let desired_rev = native_template_revision
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_lowercase());

    if let Some(checked) = embedded {
        if let (Some(embedded_bytes), Some(embedded_entry)) =
            (checked.embedded, checked.payload.native_template)
        {
            if embedded_entry.source_kind == template_pkg::authoring::WRITING
                && embedded_entry.id == target_id
                && (desired_rev.as_ref() != embedded_entry.template_revision.as_ref()
                    || desired_hash.as_ref() != Some(&embedded_entry.shell_hash))
            {
                return Err(template_pkg::PINNED_HASH_MISMATCH_ERR.into());
            }
            let matches_pin = embedded_entry.id == target_id
                && desired_hash
                    .as_deref()
                    .is_none_or(|hash| embedded_entry.shell_hash.eq_ignore_ascii_case(hash))
                && desired_rev.as_deref().is_none_or(|rev| {
                    template_pkg::compute_template_revision(&embedded_bytes)
                        .eq_ignore_ascii_case(rev)
                });
            if matches_pin {
                if let Some(mode) = native_heading_numbering_mode {
                    if embedded_entry
                        .double_numbering
                        .as_ref()
                        .is_none_or(|report| report.recommended_choice != mode)
                    {
                        return with_document_numbering(embedded_bytes, mode)
                            .map(OwnedOdDotxWrite::Embed);
                    }
                }
                return Ok(OwnedOdDotxWrite::InheritExisting);
            }
        }
    }
    let resolved = template_pkg::resolve_native_shell_bytes_by_revision(
        templates_dir,
        snapshot_id,
        native_template_id,
        desired_hash.as_deref(),
        desired_rev.as_deref(),
        || Ok(None),
    )?;
    match (resolved, native_heading_numbering_mode) {
        (Some(bytes), Some(mode)) => {
            with_document_numbering(bytes, mode).map(OwnedOdDotxWrite::Embed)
        }
        (Some(bytes), None) => Ok(OwnedOdDotxWrite::Embed(bytes)),
        (None, Some(_)) => Err("找不到用于保存文档标题编号策略的母版".to_string()),
        (None, None) => Ok(OwnedOdDotxWrite::InheritExisting),
    }
}

fn read_managed_template(path: &Path) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    fs::File::open(path)
        .and_then(|file| {
            file.take(template_pkg::MAX_DOTX_ARCHIVE_BYTES + 1)
                .read_to_end(&mut bytes)
        })
        .map_err(|e| format!("读取 .odtpl 模板文件失败: {e}"))?;
    if bytes.len() as u64 > template_pkg::MAX_DOTX_ARCHIVE_BYTES {
        return Err("安全拦截：导入 .odtpl 模板文件超过 8 MiB 上限".into());
    }
    Ok(bytes)
}

fn list_dotx_templates_inner(templates_dir: &Path) -> Result<Vec<DotxTemplateEntry>, String> {
    if !templates_dir.is_dir() {
        return Ok(Vec::new());
    }

    let mut files: Vec<PathBuf> = fs::read_dir(templates_dir)
        .map_err(|e| format!("读取母版模板目录失败: {e}"))?
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| {
            p.is_file()
                && p.extension()
                    .and_then(|x| x.to_str())
                    .map(|x| x.eq_ignore_ascii_case("dotx"))
                    .unwrap_or(false)
        })
        .collect();
    files.sort();

    // Strictly read-only listing: parse entries directly without rewriting templates_dir/*.dotx
    // or reading legacy <app_data_dir>/styles/*.ods.
    let mut entries = Vec::new();
    for path in files {
        let Ok(meta_fs) = fs::metadata(&path) else {
            continue;
        };
        if meta_fs.len() > template_pkg::MAX_DOTX_ARCHIVE_BYTES {
            continue;
        }
        let Ok(raw_bytes) = read_managed_template(&path) else {
            continue;
        };
        if let Ok(Some(MasterKind::MultiBody)) = master_kind(&raw_bytes) {
            let Some(id) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            let revision = template_pkg::compute_template_revision(&raw_bytes);
            if let Ok(entry) = template_pkg::with_template_write_lock(id, || {
                let checked = super::authoring::checked_multi_body(templates_dir, id, &revision)?;
                Ok(checked.entry().clone())
            }) {
                entries.push(entry);
            }
        } else if let Ok(entry) = template_pkg::authoring::library_entry(&raw_bytes) {
            if entry.source_kind == template_pkg::authoring::MASTER
                && (style_store::validate_style_profile(&entry.profile).is_err()
                    || path.file_stem() != Some(entry.id.as_ref()))
            {
                continue;
            }
            entries.push(entry);
        }
    }
    entries.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.id.cmp(&b.id)));
    Ok(entries)
}

#[tauri::command]
pub async fn list_dotx_templates(app: tauri::AppHandle) -> Result<Vec<DotxTemplateEntry>, String> {
    let templates_dir = app_templates_dir(&app)?;
    tokio::task::spawn_blocking(move || list_dotx_templates_inner(&templates_dir))
        .await
        .map_err(|e| format!("读取 .dotx 母版列表任务失败: {e}"))?
}

const OLE2_MAGIC: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
const ZIP_LOCAL_MAGIC: [u8; 4] = [0x50, 0x4B, 0x03, 0x04];

fn check_odtpl_leading_magic(bytes: &[u8]) -> Result<(), String> {
    if bytes.len() >= OLE2_MAGIC.len() && bytes[..OLE2_MAGIC.len()] == OLE2_MAGIC {
        return Err(
            "[ENCRYPTED_DOCX] 检测到受密码保护或旧版 OLE2 文档，无法作为 .odtpl 模板直接导入"
                .to_string(),
        );
    }
    if bytes.len() < ZIP_LOCAL_MAGIC.len() || bytes[..ZIP_LOCAL_MAGIC.len()] != ZIP_LOCAL_MAGIC {
        return Err("无效的 .odtpl 模板文件：文件不是有效的 ZIP/OOXML 容器".to_string());
    }
    Ok(())
}

// Imports carry no edit revision. Only insert a missing entry or accept an
// exact repeat. Check before pinning so even the hash cache stays untouched.
fn install_import_if_vacant(
    templates_dir: &Path,
    entry: &DotxTemplateEntry,
    clean_bytes: &[u8],
) -> Result<bool, String> {
    template_pkg::with_template_write_lock(&entry.id, || {
        if let Some(existing) = template_pkg::load_dotx_bytes(templates_dir, &entry.id)? {
            return Ok(existing == clean_bytes);
        }
        template_pkg::pin_dotx_snapshot(templates_dir, &entry.id, &entry.shell_hash, clean_bytes)?;
        template_pkg::save_dotx_template(templates_dir, &entry.id, clean_bytes)?;
        Ok(true)
    })
}

fn install_import(
    templates_dir: &Path,
    entry: DotxTemplateEntry,
    clean_bytes: &[u8],
) -> Result<DotxTemplateEntry, String> {
    let builtin = style_store::is_builtin_style_id(&entry.id);
    if !builtin && install_import_if_vacant(templates_dir, &entry, clean_bytes)? {
        return Ok(entry);
    }
    // Release the original ID lock before acquiring the independent copy lock.
    let mut shell = template_pkg::sanitize_dotx_bytes(clean_bytes)?;
    let mut meta = shell.existing_meta.take().ok_or("模板缺少内部元数据")?;
    let minted_id = format!("tpl-{}", &Uuid::new_v4().simple().to_string()[..8]);
    meta.template_id = minted_id.clone();
    meta.profile.id = minted_id;
    shell.existing_item_id = None;
    meta.custom_xml_item_id = None;
    if !builtin {
        meta.profile.name.push_str("（导入副本）");
    }
    let bytes = template_pkg::write_sanitized_dotx_bytes(&shell, &meta)?;
    let mut copy = template_pkg::read_dotx_entry_from_bytes(&bytes)?;
    copy.warnings = entry.warnings;
    if !builtin {
        copy.warnings.push(
            "[ODTPL_IMPORTED_COPY] 本机已有同一标识的其他版本，已保留原模板并另存为副本".into(),
        );
    }
    if !install_import_if_vacant(templates_dir, &copy, &bytes)? {
        return Err(template_pkg::TEMPLATE_CAS_CONFLICT_MSG.into());
    }
    Ok(copy)
}

fn import_managed_odtpl_file(
    templates_dir: &Path,
    src: &Path,
    file_len: u64,
    name_override: Option<&str>,
) -> Result<DotxTemplateEntry, String> {
    if file_len > template_pkg::MAX_DOTX_ARCHIVE_BYTES {
        return Err("安全拦截：导入 .odtpl 模板文件超过 8 MiB 上限".to_string());
    }
    let raw = read_managed_template(src)?;
    check_odtpl_leading_magic(&raw)?;
    if template_pkg::authoring::is_master(&raw)? {
        return super::authoring::import(templates_dir, &raw, name_override);
    }
    let (shell, mut entry) = template_pkg::validate_managed_odtpl_bytes(&raw)?;
    if entry.id != entry.profile.id {
        return Err("导入模板的标识与样式标识不一致".into());
    }
    style_store::validate_style_profile(&entry.profile)?;

    if entry.shell_refreshed == Some(true) {
        return Err(
            "[ODTPL_HASH_DRIFT] 检测到 .odtpl 模板内容与受管 shellHash 不一致（可能经历过外部修改），已拦截静默入库，请先审查差异或使用「从 Word 制作模板」重新导入"
                .to_string(),
        );
    }

    // A freshly saved package may have its item ID only in itemProps. Check
    // exact repeats before normalizing that ID into the managed metadata.
    let custom_name = name_override.map(str::trim).filter(|s| !s.is_empty());
    if !style_store::is_builtin_style_id(&entry.id)
        && custom_name.is_none_or(|name| name == entry.name)
        && template_pkg::with_template_write_lock(&entry.id, || {
            Ok(template_pkg::load_dotx_bytes(templates_dir, &entry.id)?.as_ref() == Some(&raw))
        })?
    {
        return Ok(entry);
    }

    let orig_warnings = std::mem::take(&mut entry.warnings);
    let mut meta = shell
        .existing_meta
        .clone()
        .ok_or_else(|| "模板缺少 OneDoc 受管 customXml 元数据".to_string())?;
    if meta.shell_hash.is_empty() {
        meta.shell_hash = entry.shell_hash.clone();
    }
    if let Some(custom_name) = custom_name {
        meta.profile.name = custom_name.to_string();
    }
    let clean_bytes = template_pkg::write_sanitized_dotx_bytes(&shell, &meta)?;
    let mut saved_entry = template_pkg::read_dotx_entry_from_bytes(&clean_bytes)?;
    if saved_entry.warnings.is_empty() && !orig_warnings.is_empty() {
        saved_entry.warnings = orig_warnings;
    }
    install_import(templates_dir, saved_entry, &clean_bytes)
}

async fn import_dotx_template_inner(
    manager: &crate::render_service::RenderServiceManager,
    templates_dir: &Path,
    source_path: &str,
    name_override: Option<String>,
) -> Result<DotxTemplateEntry, String> {
    let src = PathBuf::from(source_path);
    let meta = fs::metadata(&src).map_err(|e| format!("读取模板文件失败: {e}"))?;
    if !meta.is_file() {
        return Err("指定的模板路径不是普通文件".to_string());
    }
    let ext_lower = src
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase());

    match ext_lower.as_deref() {
        Some("odtpl") => {
            let templates_dir_owned = templates_dir.to_path_buf();
            let file_len = meta.len();
            return tokio::task::spawn_blocking(move || {
                import_managed_odtpl_file(
                    &templates_dir_owned,
                    &src,
                    file_len,
                    name_override.as_deref(),
                )
            })
            .await
            .map_err(|e| format!("导入 .odtpl 模板任务失败: {e}"))?;
        }
        Some("doc") | Some("dot") | Some("docx") | Some("dotx") => {}
        Some(ext @ ("docm" | "dotm")) => {
            return Err(format!(
                "安全拦截：禁止导入含宏模板或文档 (.{ext})，请另存为无宏 .docx / .dotx 或 .odtpl 后导入"
            ));
        }
        _ => {
            return Err(
                "不支持的模板文件格式，仅支持 .doc、.docx、.dotx、.dot 或 .odtpl".to_string(),
            );
        }
    }

    if meta.len() > template_pkg::MAX_TEMPLATE_SOURCE_ARCHIVE_BYTES {
        return Err("安全拦截：导入 Word 模板源文件超过 32 MiB 上限".to_string());
    }

    let converted = manager.ensure_docx_from_word_file(&src).await?;
    let resolved_path = converted.docx_path;
    let templates_dir_owned = templates_dir.to_path_buf();
    let source_path_owned = source_path.to_string();

    tokio::task::spawn_blocking(move || {
        let resolved_meta =
            fs::metadata(&resolved_path).map_err(|e| format!("读取解析后模板文件失败: {e}"))?;
        if !resolved_meta.is_file() {
            return Err("解析后的模板路径不是普通文件".to_string());
        }
        if resolved_meta.len() > template_pkg::MAX_TEMPLATE_SOURCE_ARCHIVE_BYTES {
            return Err("安全拦截：解析后的 Word 模板源文件超过 32 MiB 上限".to_string());
        }
        let raw = fs::read(&resolved_path).map_err(|e| format!("读取模板源文件失败: {e}"))?;
        let orig = Path::new(&source_path_owned);
        let name_hint = orig
            .file_stem()
            .and_then(|s| s.to_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("导入母版");
        let (clean_bytes, entry) = docx_inspector::import_or_refresh_dotx_package(
            &raw,
            &preset_gov_gbt9704(),
            name_hint,
            Some(&templates_dir_owned),
            Some(&resolved_path),
            name_override.as_deref(),
        )?;
        style_store::validate_style_profile(&entry.profile)?;
        install_import(&templates_dir_owned, entry, &clean_bytes)
    })
    .await
    .map_err(|e| format!("导入 Word 模板任务失败: {e}"))?
}

#[tauri::command]
pub async fn import_dotx_template(
    app: tauri::AppHandle,
    manager: tauri::State<'_, crate::render_service::RenderServiceManager>,
    source_path: String,
    name_override: Option<String>,
) -> Result<DotxTemplateEntry, String> {
    manager.bind_app_cache_if_unset(&app)?;
    let templates_dir = app_templates_dir(&app)?;
    import_dotx_template_inner(&manager, &templates_dir, &source_path, name_override).await
}

#[tauri::command]
pub async fn delete_dotx_template(
    app: tauri::AppHandle,
    template_id: String,
    expected_revision: String,
) -> Result<bool, String> {
    if style_store::is_builtin_style_id(&template_id) {
        return Err("[BUILTIN_READONLY] 内置模板不能删除".into());
    }
    let templates_dir = app_templates_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        template_pkg::delete_dotx_template(&templates_dir, &template_id, &expected_revision)
    })
    .await
    .map_err(|e| format!("删除 .dotx 母版任务失败: {e}"))?
}

#[tauri::command]
pub async fn install_embedded_dotx_from_od(
    app: tauri::AppHandle,
    od_path: String,
    overwrite: Option<bool>,
) -> Result<DotxTemplateEntry, String> {
    let templates_dir = app_templates_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        let od = Path::new(&od_path);
        let raw_dotx = od_format::load_od_template_dotx(od)?
            .ok_or_else(|| "当前 .od 文档未内嵌原生态 .dotx 母版".to_string())?;
        if template_pkg::read_dotx_entry_from_bytes(&raw_dotx)?.source_kind
            == template_pkg::authoring::WRITING
        {
            return Err("写作文档仅保存版式，请从原可编辑模板导入".into());
        }
        let hint = od
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("内嵌母版");
        let (clean_bytes, entry) = docx_inspector::import_or_refresh_dotx_package(
            &raw_dotx,
            &preset_gov_gbt9704(),
            hint,
            Some(&templates_dir),
            None,
            None,
        )?;
        template_pkg::with_template_write_lock(&entry.id, || {
            template_pkg::pin_dotx_snapshot(
                &templates_dir,
                &entry.id,
                &entry.shell_hash,
                &clean_bytes,
            )?;
            let existing = template_pkg::load_dotx_bytes(&templates_dir, &entry.id)?;
            if existing.is_none() || overwrite.unwrap_or(true) {
                template_pkg::save_dotx_template(&templates_dir, &entry.id, &clean_bytes)?;
            }
            Ok(())
        })?;
        Ok(entry)
    })
    .await
    .map_err(|e| format!("安装 .od 内嵌母版任务失败: {e}"))?
}

pub(crate) fn update_dotx_heading_numbering_mode_inner(
    templates_dir: &Path,
    template_id: &str,
    mode: &str,
    expected_revision: Option<&str>,
) -> Result<DotxTemplateEntry, String> {
    let trimmed = mode.trim();
    if trimmed != "native" && trimmed != "suppress" && trimmed != "none" {
        return Err("非法标题编号模式，仅支持 native / suppress / none".to_string());
    }
    let valid_id = template_pkg::validate_template_id(template_id)?;
    template_pkg::with_template_write_lock(valid_id, || {
        let raw_bytes =
            template_pkg::verify_disk_template_cas(templates_dir, valid_id, expected_revision)?
                .ok_or_else(|| format!("未找到母版模板: {valid_id}"))?;
        let shell = template_pkg::sanitize_dotx_bytes(&raw_bytes)?;
        let mut meta = shell
            .existing_meta
            .clone()
            .ok_or_else(|| "母版缺少内部元数据，请重新导入后再设置".to_string())?;
        if let Some(ref mut dn) = meta.double_numbering {
            dn.recommended_choice = trimmed.to_string();
        }
        let clean_bytes = template_pkg::write_sanitized_dotx_bytes(&shell, &meta)?;
        let entry = template_pkg::read_dotx_entry_from_bytes(&clean_bytes)?;
        template_pkg::pin_dotx_snapshot(templates_dir, &entry.id, &entry.shell_hash, &clean_bytes)?;
        template_pkg::save_dotx_template(templates_dir, valid_id, &clean_bytes)?;
        Ok(entry)
    })
}

#[tauri::command]
pub async fn update_dotx_heading_numbering_mode(
    app: tauri::AppHandle,
    template_id: String,
    mode: String,
    expected_revision: Option<String>,
) -> Result<DotxTemplateEntry, String> {
    let templates_dir = app_templates_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        update_dotx_heading_numbering_mode_inner(
            &templates_dir,
            &template_id,
            &mode,
            expected_revision.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("更新母版标题编号策略失败: {e}"))?
}

#[cfg(test)]
#[path = "style_delivery_tests.rs"]
mod delivery_tests;
#[cfg(test)]
mod multi_body_tests;
#[cfg(test)]
mod native_slot_tests;
#[cfg(test)]
#[path = "style_tests.rs"]
mod tests;
