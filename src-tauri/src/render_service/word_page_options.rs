use super::{ComVariant, DispObj, OfficeComHost, RenderFieldsMode, RenderMarkupMode, WorkerOp};
use crate::common::crypto::sha256_hex;
use std::path::Path;

// Match scripts/word-comparison/render.ps1. Word can persist these options
// beyond this process, so change only differing values and restore on errors.
const PRINT_OPTIONS: &[(&str, bool)] = &[
    ("UpdateLinksAtOpen", false),
    ("UpdateLinksAtPrint", false),
    ("UpdateFieldsAtPrint", false),
    ("UpdateFieldsWithTrackedChangesAtPrint", false),
    ("PrintFieldCodes", false),
    ("PrintHiddenText", false),
    ("PrintComments", false),
    ("PrintDrawingObjects", true),
    ("PrintDraft", false),
    ("PrintBackgrounds", true),
    ("PrintReverse", false),
];

fn environment(app: &DispObj) -> Result<String, String> {
    let printer = app
        .get_prop("ActivePrinter")?
        .as_string()
        .filter(|s| !s.trim().is_empty())
        .ok_or("缺少 Word 打印机信息")?;
    let build = app.get_prop("Build")?;
    let build = build
        .as_string()
        .or_else(|| build.as_i32().map(|n| n.to_string()))
        .filter(|s| !s.trim().is_empty())
        .ok_or("缺少 Word 版本信息")?;
    let fonts = super::super::engines::compute_system_font_fingerprint();
    let material = format!("word-print-v1/{build}/{printer}/{fonts}/{PRINT_OPTIONS:?}");
    Ok(sha256_hex(material.as_bytes()))
}

impl OfficeComHost {
    pub(in crate::render_service) fn render_print_pages(
        &self,
        path: &Path,
        pdf: &Path,
        map_pages: Option<&[u32]>,
        op: WorkerOp,
        window: Option<(crate::models::StudioPageWindowRequest, &str)>,
    ) -> Result<(String, Option<crate::models::StudioWordLayout>), String> {
        let app = self.app.as_ref().ok_or("Word 进程已关闭")?;
        if app.get_prop("AutomationSecurity")?.as_i32() != Some(3) {
            return Err("无法确认 Word 宏已禁用".into());
        }
        let options = app
            .get_prop("Options")?
            .as_dispatch()
            .ok_or("无法获取 Word 打印设置")?;
        let mut changed = Vec::new();
        let result = (|| {
            for &(name, required) in PRINT_OPTIONS {
                let original = options
                    .get_prop(name)?
                    .as_bool()
                    .ok_or_else(|| format!("无法读取 Word 设置 {name}"))?;
                if original != required {
                    changed.push((name, original));
                    options.put_prop(name, ComVariant::from_bool(required))?;
                    if options.get_prop(name)?.as_bool() != Some(required) {
                        return Err(format!("Word 未应用设置 {name}"));
                    }
                }
            }
            let before = environment(app)?;
            let layout = if let Some((request, digest)) = window {
                Some(self.render_window(path, pdf, request, digest, &before)?)
            } else {
                self.render_docx_to_pdf(
                    path,
                    pdf,
                    RenderMarkupMode::Final,
                    RenderFieldsMode::None,
                    op,
                    map_pages,
                )?
            };
            for &(name, required) in PRINT_OPTIONS {
                if options.get_prop(name)?.as_bool() != Some(required) {
                    return Err(format!("Word 排版期间设置 {name} 已改变，请重试"));
                }
            }
            if before != environment(app)? {
                return Err("Word 打印环境已改变，请重试".into());
            }
            Ok((before, layout))
        })();
        let mut restore_errors = Vec::new();
        for (name, original) in changed.into_iter().rev() {
            if let Err(error) = options.put_prop(name, ComVariant::from_bool(original)) {
                restore_errors.push(format!("{name}: {error}"));
            }
        }
        if !restore_errors.is_empty() {
            return Err(format!(
                "无法恢复 Word 打印设置: {}",
                restore_errors.join(", ")
            ));
        }
        result
    }
}
