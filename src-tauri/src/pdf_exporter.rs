use crate::common::fs_io::{hidden_command, hidden_program, to_abs_no_verbatim};
use crate::common::image::{asset_bytes_to_data_uri, classify_safe_img_src, ImageSrcKind};
use crate::common::xml::{escape_html, is_safe_color_value};
use crate::docx_compiler::compile_docx_to_file_with_assets;
use crate::models::{DocDocument, StyleProfile, TextStyleSpec};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;
use walkdir::WalkDir;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfExportResult {
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fallback_print: Option<bool>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontCheckResult {
    pub font: String,
    pub installed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub matched_file: Option<String>,
}

fn find_in_path(names: &[&str]) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        for name in names {
            let cand = dir.join(name);
            if cand.is_file() {
                return Some(cand);
            }
        }
    }
    None
}

fn find_libreoffice() -> Option<PathBuf> {
    let path_names: &[&str] = if cfg!(target_os = "windows") {
        &["soffice.exe", "soffice.com", "soffice"]
    } else {
        &["soffice", "libreoffice"]
    };
    if let Some(p) = find_in_path(path_names) {
        return Some(p);
    }

    let candidates: Vec<PathBuf> = if cfg!(target_os = "windows") {
        vec![
            PathBuf::from(r"C:\Program Files\LibreOffice\program\soffice.exe"),
            PathBuf::from(r"C:\Program Files (x86)\LibreOffice\program\soffice.exe"),
        ]
    } else if cfg!(target_os = "macos") {
        vec![PathBuf::from(
            "/Applications/LibreOffice.app/Contents/MacOS/soffice",
        )]
    } else {
        vec![
            PathBuf::from("/usr/bin/soffice"),
            PathBuf::from("/usr/bin/libreoffice"),
            PathBuf::from("/usr/local/bin/soffice"),
        ]
    };

    candidates.into_iter().find(|p| p.is_file())
}

fn find_headless_browser() -> Option<(&'static str, PathBuf)> {
    let mut candidates: Vec<(&'static str, PathBuf)> = Vec::new();

    if cfg!(target_os = "windows") {
        if let Some(p) = find_in_path(&["msedge.exe", "msedge"]) {
            candidates.push(("edge", p));
        }
        candidates.push((
            "edge",
            PathBuf::from(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
        ));
        candidates.push((
            "edge",
            PathBuf::from(r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"),
        ));
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            candidates.push((
                "edge",
                PathBuf::from(&local).join(r"Microsoft\Edge\Application\msedge.exe"),
            ));
            candidates.push((
                "chrome",
                PathBuf::from(&local).join(r"Google\Chrome\Application\chrome.exe"),
            ));
        }
        if let Some(p) = find_in_path(&["chrome.exe", "chrome"]) {
            candidates.push(("chrome", p));
        }
        candidates.push((
            "chrome",
            PathBuf::from(r"C:\Program Files\Google\Chrome\Application\chrome.exe"),
        ));
        candidates.push((
            "chrome",
            PathBuf::from(r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"),
        ));
    } else if cfg!(target_os = "macos") {
        candidates.push((
            "edge",
            PathBuf::from("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"),
        ));
        candidates.push((
            "chrome",
            PathBuf::from("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
        ));
        if let Some(p) = find_in_path(&["msedge", "google-chrome", "chromium"]) {
            candidates.push(("chrome", p));
        }
    } else {
        for name in ["msedge", "microsoft-edge"] {
            if let Some(p) = find_in_path(&[name]) {
                candidates.push(("edge", p));
            }
        }
        for name in ["google-chrome", "chromium", "chromium-browser", "chrome"] {
            if let Some(p) = find_in_path(&[name]) {
                candidates.push(("chrome", p));
            }
        }
        candidates.push(("edge", PathBuf::from("/usr/bin/microsoft-edge")));
        candidates.push(("chrome", PathBuf::from("/usr/bin/google-chrome")));
        candidates.push(("chrome", PathBuf::from("/usr/bin/chromium")));
        candidates.push(("chrome", PathBuf::from("/usr/bin/chromium-browser")));
    }

    candidates.into_iter().find(|(_, p)| p.is_file())
}

fn spec_css(
    spec: &TextStyleSpec,
    indent_override: Option<bool>,
    align_override: Option<&str>,
) -> String {
    let indent = match indent_override {
        Some(false) => 0.0,
        Some(true) => {
            if spec.first_line_indent_chars > 0.0 {
                spec.first_line_indent_chars
            } else {
                2.0
            }
        }
        None => spec.first_line_indent_chars,
    };
    let line_height = if spec.line_spacing_rule == "exact" {
        format!("{}pt", spec.line_spacing_value)
    } else {
        format!("{}", spec.line_spacing_value)
    };
    let align = align_override.unwrap_or(&spec.align);
    let mut css = format!(
        "font-family:\"{}\",\"{}\",\"Microsoft YaHei\",serif;font-size:{}pt;font-weight:{};font-style:{};color:{};text-align:{};line-height:{};margin-top:{}pt;margin-bottom:{}pt;text-indent:{}em;",
        escape_html(&spec.font_en),
        escape_html(&spec.font_zh),
        spec.size_pt,
        if spec.bold { 700 } else { 400 },
        if spec.italic { "italic" } else { "normal" },
        escape_html(&spec.color),
        escape_html(align),
        line_height,
        spec.space_before_pt,
        spec.space_after_pt,
        indent
    );
    if spec.border_bottom.unwrap_or(false) {
        css.push_str("border-bottom:1px solid #CBD5E1;padding-bottom:4pt;");
    }
    css
}

fn render_runs_html(runs_val: Option<&serde_json::Value>) -> String {
    let Some(arr) = runs_val.and_then(|v| v.as_array()) else {
        return String::new();
    };
    let mut out = String::new();
    for r in arr {
        let text = r.get("text").and_then(|v| v.as_str()).unwrap_or("");
        let mut s = escape_html(text).replace('\n', "<br/>");
        if r.get("code").and_then(|v| v.as_bool()).unwrap_or(false) {
            s = format!(
                "<code style=\"font-family:Consolas,monospace;background:#F1F5F9;padding:1px 4px;border-radius:3px;\">{s}</code>"
            );
        }
        if r.get("bold").and_then(|v| v.as_bool()).unwrap_or(false) {
            s = format!("<strong>{s}</strong>");
        }
        if r.get("italic").and_then(|v| v.as_bool()).unwrap_or(false) {
            s = format!("<em>{s}</em>");
        }
        if r.get("underline")
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
        {
            s = format!("<u>{s}</u>");
        }
        if let Some(color) = r.get("color").and_then(|v| v.as_str()) {
            let trimmed = color.trim();
            if is_safe_color_value(trimmed) {
                s = format!("<span style=\"color:{}\">{s}</span>", escape_html(trimmed));
            }
        }
        out.push_str(&s);
    }
    out
}

pub fn render_document_html(
    doc: &DocDocument,
    style: &StyleProfile,
    workspace_root: Option<&str>,
) -> String {
    render_document_html_with_assets(doc, style, workspace_root, None)
}

pub fn render_document_html_with_assets(
    doc: &DocDocument,
    style: &StyleProfile,
    _workspace_root: Option<&str>,
    od_assets: Option<&HashMap<String, Vec<u8>>>,
) -> String {
    let heading_display = if style.numbering.enabled {
        Some(crate::numbering::compute_heading_display(
            &doc.blocks,
            &style.numbering,
        ))
    } else {
        None
    };
    let mut body = String::new();

    for block in &doc.blocks {
        let val = serde_json::to_value(block).unwrap_or(serde_json::Value::Null);
        let btype = val.get("type").and_then(|v| v.as_str()).unwrap_or("");
        match btype {
            "title" => {
                let text = val.get("text").and_then(|v| v.as_str()).unwrap_or("");
                body.push_str(&format!(
                    "<h1 style=\"{}\">{}</h1>\n",
                    spec_css(&style.typography.title, Some(false), None),
                    escape_html(text)
                ));
            }
            "subtitle" => {
                let text = val.get("text").and_then(|v| v.as_str()).unwrap_or("");
                body.push_str(&format!(
                    "<div style=\"{}\">{}</div>\n",
                    spec_css(&style.typography.subtitle, Some(false), None),
                    escape_html(text)
                ));
            }
            "heading" => {
                let id = val.get("id").and_then(|v| v.as_str()).unwrap_or("");
                let level = val
                    .get("level")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(1)
                    .clamp(1, 4) as u8;
                let text = val.get("text").and_then(|v| v.as_str()).unwrap_or("");
                let num_prefix = val.get("numPrefix").and_then(|v| v.as_str());
                let display = crate::numbering::resolve_heading_display_text_for_export(
                    id,
                    text,
                    num_prefix,
                    heading_display.as_ref(),
                );
                let spec = match level {
                    1 => &style.typography.h1,
                    2 => &style.typography.h2,
                    3 => &style.typography.h3,
                    _ => &style.typography.h4,
                };
                let tag = format!("h{}", level);
                body.push_str(&format!(
                    "<{tag} style=\"{}\">{}</{tag}>\n",
                    spec_css(spec, Some(false), None),
                    escape_html(&display)
                ));
            }
            "paragraph" => {
                let indent = val.get("indent").and_then(|v| v.as_bool());
                let align = val.get("align").and_then(|v| v.as_str());
                let inner = render_runs_html(val.get("runs"));
                body.push_str(&format!(
                    "<p style=\"{}\">{}</p>\n",
                    spec_css(&style.typography.body, indent, align),
                    if inner.is_empty() {
                        "&nbsp;".to_string()
                    } else {
                        inner
                    }
                ));
            }
            "list" => {
                let ordered = val
                    .get("ordered")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                let tag = if ordered { "ol" } else { "ul" };
                body.push_str(&format!(
                    "<{tag} style=\"{}margin-left:2em;text-indent:0;\">\n",
                    spec_css(&style.typography.body, Some(false), None)
                ));
                if let Some(items) = val.get("items").and_then(|v| v.as_array()) {
                    for it in items {
                        body.push_str(&format!("<li>{}</li>\n", render_runs_html(Some(it))));
                    }
                }
                body.push_str(&format!("</{tag}>\n"));
            }
            "quote" => {
                let title = val.get("title").and_then(|v| v.as_str()).unwrap_or("");
                let text = val.get("text").and_then(|v| v.as_str()).unwrap_or("");
                let bg = style
                    .typography
                    .quote
                    .background_color
                    .as_deref()
                    .unwrap_or(&style.colors.callout_bg);
                body.push_str(&format!(
                    "<blockquote style=\"{}border-left:4px solid {};background:{};padding:8pt 12pt;margin:8pt 0;text-indent:0;\">",
                    spec_css(&style.typography.quote, Some(false), None),
                    escape_html(&style.colors.primary),
                    escape_html(bg)
                ));
                if !title.trim().is_empty() {
                    body.push_str(&format!(
                        "<div style=\"font-weight:700;color:{};margin-bottom:4pt;\">{}</div>",
                        escape_html(&style.colors.primary),
                        escape_html(title)
                    ));
                }
                body.push_str(&escape_html(text).replace('\n', "<br/>"));
                body.push_str("</blockquote>\n");
            }
            "code_block" => {
                let code = val.get("code").and_then(|v| v.as_str()).unwrap_or("");
                body.push_str(&format!(
                    "<pre style=\"font-family:Consolas,monospace;font-size:9.5pt;background:#F8FAFC;border:1px solid #E2E8F0;padding:8pt 10pt;border-radius:4px;white-space:pre-wrap;\">{}</pre>\n",
                    escape_html(code)
                ));
            }
            "table" => {
                if let Some(cap) = val.get("caption").and_then(|v| v.as_str()) {
                    if !cap.trim().is_empty() {
                        body.push_str(&format!(
                            "<div style=\"{}\">{}</div>\n",
                            spec_css(&style.typography.caption, Some(false), None),
                            escape_html(cap)
                        ));
                    }
                }
                let border_color = escape_html(&style.table.border_color);
                let is_three_line = style.table.style == "three_line";
                let tbl_border = if is_three_line {
                    format!(
                        "border-top:2px solid {border_color};border-bottom:2px solid {border_color};border-collapse:collapse;width:100%;margin:6pt 0 10pt 0;"
                    )
                } else {
                    format!(
                        "border:1px solid {border_color};border-collapse:collapse;width:100%;margin:6pt 0 10pt 0;"
                    )
                };
                body.push_str(&format!("<table style=\"{tbl_border}\">\n"));

                let pad = style.table.cell_padding_pt.max(2.0);
                if let Some(headers) = val.get("headers").and_then(|v| v.as_array()) {
                    let h_runs = val.get("headerRuns").and_then(|v| v.as_array());
                    let bg = if !is_three_line
                        && !style.table.header_bg.eq_ignore_ascii_case("transparent")
                    {
                        format!("background:{};", escape_html(&style.table.header_bg))
                    } else {
                        String::new()
                    };
                    let th_border = if is_three_line {
                        format!("border-bottom:1px solid {border_color};")
                    } else {
                        format!("border:1px solid {border_color};")
                    };
                    body.push_str("<thead><tr>");
                    for (ci, h) in headers.iter().enumerate() {
                        let cell_html = h_runs
                            .and_then(|arr| arr.get(ci))
                            .map(|r| render_runs_html(Some(r)))
                            .filter(|s| !s.is_empty())
                            .unwrap_or_else(|| escape_html(h.as_str().unwrap_or("")));
                        body.push_str(&format!(
                            "<th style=\"{}{}{}padding:{}pt;text-indent:0;\">{}</th>",
                            spec_css(&style.typography.table_header, Some(false), None),
                            bg,
                            th_border,
                            pad,
                            cell_html
                        ));
                    }
                    body.push_str("</tr></thead>\n");
                }
                if let Some(rows) = val.get("rows").and_then(|v| v.as_array()) {
                    let r_runs = val.get("rowRuns").and_then(|v| v.as_array());
                    let td_border = if is_three_line {
                        String::new()
                    } else {
                        format!("border:1px solid {border_color};")
                    };
                    body.push_str("<tbody>");
                    for (ri, row) in rows.iter().enumerate() {
                        let zebra = if style.table.style == "zebra"
                            && ri % 2 == 1
                            && !style.table.zebra_bg.eq_ignore_ascii_case("transparent")
                        {
                            format!("background:{};", escape_html(&style.table.zebra_bg))
                        } else {
                            String::new()
                        };
                        body.push_str(&format!("<tr style=\"{zebra}\">"));
                        if let Some(cells) = row.as_array() {
                            for (ci, cell) in cells.iter().enumerate() {
                                let cell_html = r_runs
                                    .and_then(|rr| rr.get(ri))
                                    .and_then(|r| r.as_array())
                                    .and_then(|r| r.get(ci))
                                    .map(|runs| render_runs_html(Some(runs)))
                                    .filter(|s| !s.is_empty())
                                    .unwrap_or_else(|| escape_html(cell.as_str().unwrap_or("")));
                                body.push_str(&format!(
                                    "<td style=\"{}{}padding:{}pt;text-indent:0;\">{}</td>",
                                    spec_css(&style.typography.table_cell, Some(false), None),
                                    td_border,
                                    pad,
                                    cell_html
                                ));
                            }
                        }
                        body.push_str("</tr>\n");
                    }
                    body.push_str("</tbody>");
                }
                body.push_str("</table>\n");
            }
            "divider" => {
                let dstyle = val.get("style").and_then(|v| v.as_str()).unwrap_or("solid");
                if dstyle == "double_red" {
                    body.push_str("<hr style=\"border:none;border-top:3px double #CC0000;margin:10pt 0;\"/>\n");
                } else {
                    body.push_str(&format!(
                        "<hr style=\"border:none;border-top:1px solid {};margin:10pt 0;\"/>\n",
                        escape_html(&style.colors.border)
                    ));
                }
            }
            "page_break" | "section_break" => {
                body.push_str(
                    "<div style=\"page-break-before:always;break-before:page;\"></div>\n",
                );
            }
            "image" => {
                let src = val.get("src").and_then(|v| v.as_str()).unwrap_or("");
                let alt = val.get("alt").and_then(|v| v.as_str()).unwrap_or("");
                let cap = val.get("caption").and_then(|v| v.as_str()).unwrap_or("");
                let align = val
                    .get("align")
                    .and_then(|v| v.as_str())
                    .unwrap_or("center");
                let resolved_src = match classify_safe_img_src(src) {
                    Ok(ImageSrcKind::RasterDataUri(u)) | Ok(ImageSrcKind::HttpUrl(u)) => u,
                    Ok(ImageSrcKind::Asset(key)) | Ok(ImageSrcKind::LegacyAsset(key)) => od_assets
                        .and_then(|map| map.get(&key))
                        .map(|bytes| asset_bytes_to_data_uri(&key, bytes))
                        .unwrap_or_default(),
                    _ => String::new(),
                };
                let width_css = val
                    .get("widthMm")
                    .and_then(|v| v.as_f64())
                    .map(|w| format!("max-width:100%;width:{w}mm;"))
                    .unwrap_or_else(|| "max-width:100%;".to_string());
                body.push_str(&format!(
                    "<figure style=\"text-align:{};margin:8pt 0;\"><img src=\"{}\" alt=\"{}\" style=\"{}\"/>",
                    escape_html(align),
                    escape_html(&resolved_src),
                    escape_html(alt),
                    width_css
                ));
                if !cap.trim().is_empty() {
                    body.push_str(&format!(
                        "<figcaption style=\"{}\">{}</figcaption>",
                        spec_css(&style.typography.caption, Some(false), None),
                        escape_html(cap)
                    ));
                }
                body.push_str("</figure>\n");
            }
            "toc" => {
                let title = val.get("title").and_then(|v| v.as_str()).unwrap_or("目录");
                body.push_str(&format!(
                    "<div style=\"margin:8pt 0 12pt 0;\"><div style=\"{}\">{}</div></div>\n",
                    spec_css(&style.typography.h2, Some(false), None),
                    escape_html(title)
                ));
            }
            _ => {}
        }
    }

    format!(
        "<!DOCTYPE html>
<html lang=\"zh-CN\">
<head>
<meta charset=\"UTF-8\"/>
<title>{}</title>
<style>
@page {{
  size: {}mm {}mm;
  margin: {}mm {}mm {}mm {}mm;
}}
* {{ box-sizing: border-box; }}
body {{
  margin: 0;
  padding: 0;
  background: #FFFFFF;
  color: {};
}}
</style>
</head>
<body>
{}
</body>
</html>",
        escape_html(&doc.title),
        style.page.width_mm,
        style.page.height_mm,
        style.page.margin_top_mm,
        style.page.margin_right_mm,
        style.page.margin_bottom_mm,
        style.page.margin_left_mm,
        escape_html(&style.colors.text),
        body
    )
}

fn load_optional_od_assets(
    od_path: Option<&str>,
) -> Result<Option<HashMap<String, Vec<u8>>>, String> {
    match od_path.map(str::trim).filter(|s| !s.is_empty()) {
        Some(p) if Path::new(p).is_file() => {
            Ok(Some(crate::od_format::load_od_assets_map(Path::new(p))?))
        }
        _ => Ok(None),
    }
}

fn try_libreoffice_pdf(
    doc: &DocDocument,
    style: &StyleProfile,
    abs_pdf_path: &Path,
    workspace_root: Option<&str>,
    od_assets: Option<&HashMap<String, Vec<u8>>>,
) -> Option<PdfExportResult> {
    let soffice = find_libreoffice()?;
    let tmp_dir = std::env::temp_dir().join(format!("onedoc_lo_{}", Uuid::new_v4()));
    let profile_dir = tmp_dir.join("profile");
    if fs::create_dir_all(&profile_dir).is_err() {
        return None;
    }

    let tmp_docx = tmp_dir.join("export_source.docx");
    let base_dir = workspace_root
        .filter(|s| !s.trim().is_empty())
        .map(Path::new);
    if compile_docx_to_file_with_assets(
        doc,
        style,
        &tmp_docx.to_string_lossy(),
        base_dir,
        od_assets,
    )
    .is_err()
    {
        let _ = fs::remove_dir_all(&tmp_dir);
        return None;
    }

    let profile_url = format!(
        "file:///{}",
        profile_dir
            .to_string_lossy()
            .replace('\\', "/")
            .trim_start_matches('/')
    );
    let user_inst = format!("-env:UserInstallation={profile_url}");

    let status = hidden_command(&soffice)
        .args([
            "--headless",
            "--norestore",
            "--nofirststartwizard",
            &user_inst,
            "--convert-to",
            "pdf",
            "--outdir",
        ])
        .arg(&tmp_dir)
        .arg(&tmp_docx)
        .status();

    let generated = tmp_dir.join("export_source.pdf");
    let ok = status.map(|s| s.success()).unwrap_or(false)
        && generated.is_file()
        && fs::metadata(&generated)
            .map(|m| m.len() > 0)
            .unwrap_or(false);

    if ok {
        if let Some(parent) = abs_pdf_path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if fs::copy(&generated, abs_pdf_path).is_ok() {
            let _ = fs::remove_dir_all(&tmp_dir);
            return Some(PdfExportResult {
                ok: true,
                output_path: Some(abs_pdf_path.to_string_lossy().to_string()),
                engine: Some("libreoffice".to_string()),
                fallback_print: None,
                message: "已使用 LibreOffice 导出 PDF".to_string(),
            });
        }
    }

    let _ = fs::remove_dir_all(&tmp_dir);
    None
}

#[cfg(target_os = "windows")]
fn try_word_com_pdf(
    doc: &DocDocument,
    style: &StyleProfile,
    abs_pdf_path: &Path,
    workspace_root: Option<&str>,
    od_assets: Option<&HashMap<String, Vec<u8>>>,
) -> Option<PdfExportResult> {
    // Fast check if Word COM ProgID is registered before spawning PowerShell
    let has_word = hidden_program("reg")
        .args(["query", r"HKCR\Word.Application"])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    if !has_word {
        return None;
    }

    let tmp_dir = std::env::temp_dir().join(format!("onedoc_word_pdf_{}", Uuid::new_v4()));
    if fs::create_dir_all(&tmp_dir).is_err() {
        return None;
    }
    let tmp_docx = tmp_dir.join("source.docx");
    let base_dir = workspace_root
        .filter(|s| !s.trim().is_empty())
        .map(Path::new);
    if compile_docx_to_file_with_assets(
        doc,
        style,
        &tmp_docx.to_string_lossy(),
        base_dir,
        od_assets,
    )
    .is_err()
    {
        let _ = fs::remove_dir_all(&tmp_dir);
        return None;
    }
    if let Some(parent) = abs_pdf_path.parent() {
        let _ = fs::create_dir_all(parent);
    }

    let ps_script = r#"
$ErrorActionPreference = 'Stop'
$word = $null
$doc = $null
try {
  $word = New-Object -ComObject Word.Application
  $word.Visible = $false
  $word.DisplayAlerts = 0
  $doc = $word.Documents.Open($env:ONEDOC_DOCX, $false, $true)
  $doc.ExportAsFixedFormat($env:ONEDOC_PDF, 17)
} finally {
  if ($doc -ne $null) { try { $doc.Close($false) } catch {} }
  if ($word -ne $null) { try { $word.Quit($false) } catch {} }
}
"#;

    let status = hidden_program("powershell")
        .args([
            "-NoProfile",
            "-WindowStyle",
            "Hidden",
            "-Command",
            ps_script,
        ])
        .env("ONEDOC_DOCX", &tmp_docx)
        .env("ONEDOC_PDF", abs_pdf_path)
        .status();

    let ok = status.map(|s| s.success()).unwrap_or(false)
        && abs_pdf_path.is_file()
        && fs::metadata(abs_pdf_path)
            .map(|m| m.len() > 0)
            .unwrap_or(false);

    let _ = fs::remove_dir_all(&tmp_dir);

    if ok {
        Some(PdfExportResult {
            ok: true,
            output_path: Some(abs_pdf_path.to_string_lossy().to_string()),
            engine: Some("word".to_string()),
            fallback_print: None,
            message: "已使用 Microsoft Word 导出 PDF".to_string(),
        })
    } else {
        None
    }
}

#[cfg(not(target_os = "windows"))]
fn try_word_com_pdf(
    _doc: &DocDocument,
    _style: &StyleProfile,
    _abs_pdf_path: &Path,
    _workspace_root: Option<&str>,
    _od_assets: Option<&HashMap<String, Vec<u8>>>,
) -> Option<PdfExportResult> {
    None
}

fn try_headless_browser_pdf(
    doc: &DocDocument,
    style: &StyleProfile,
    abs_pdf_path: &Path,
    workspace_root: Option<&str>,
    html_content: Option<&str>,
    od_assets: Option<&HashMap<String, Vec<u8>>>,
) -> Option<PdfExportResult> {
    let (engine_name, browser_path) = find_headless_browser()?;
    let tmp_dir = std::env::temp_dir().join(format!("onedoc_browser_pdf_{}", Uuid::new_v4()));
    let user_data_dir = tmp_dir.join("profile");
    if fs::create_dir_all(&user_data_dir).is_err() {
        return None;
    }

    let html = match html_content {
        Some(h) if !h.trim().is_empty() => h.to_string(),
        _ => render_document_html_with_assets(doc, style, workspace_root, od_assets),
    };
    let tmp_html = tmp_dir.join("render.html");
    if fs::write(&tmp_html, html).is_err() {
        let _ = fs::remove_dir_all(&tmp_dir);
        return None;
    }

    if let Some(parent) = abs_pdf_path.parent() {
        let _ = fs::create_dir_all(parent);
    }

    let print_arg = format!("--print-to-pdf={}", abs_pdf_path.to_string_lossy());
    let data_dir_arg = format!("--user-data-dir={}", user_data_dir.to_string_lossy());
    let html_url = format!(
        "file:///{}",
        tmp_html
            .to_string_lossy()
            .replace('\\', "/")
            .trim_start_matches('/')
    );

    let status = hidden_command(&browser_path)
        .args([
            "--headless",
            "--disable-gpu",
            "--no-pdf-header-footer",
            &print_arg,
            &data_dir_arg,
            &html_url,
        ])
        .status();

    let ok = status.map(|s| s.success()).unwrap_or(false)
        && abs_pdf_path.is_file()
        && fs::metadata(abs_pdf_path)
            .map(|m| m.len() > 0)
            .unwrap_or(false);

    let _ = fs::remove_dir_all(&tmp_dir);

    if ok {
        Some(PdfExportResult {
            ok: true,
            output_path: Some(abs_pdf_path.to_string_lossy().to_string()),
            engine: Some(engine_name.to_string()),
            fallback_print: None,
            message: format!("已使用 {} Headless 导出 PDF", engine_name),
        })
    } else {
        None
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
    let abs_pdf = match to_abs_no_verbatim(&output_path) {
        Ok(p) => p,
        Err(_) => {
            return Ok(PdfExportResult {
                ok: false,
                output_path: None,
                engine: None,
                fallback_print: Some(true),
                message: "未检测到 LibreOffice / Word / Edge，已切换系统打印导出 PDF".to_string(),
            });
        }
    };

    let od_assets = load_optional_od_assets(od_path.as_deref())?;

    if let Some(res) = try_libreoffice_pdf(
        doc,
        style,
        &abs_pdf,
        workspace_root.as_deref(),
        od_assets.as_ref(),
    ) {
        return Ok(res);
    }

    if let Some(res) = try_word_com_pdf(
        doc,
        style,
        &abs_pdf,
        workspace_root.as_deref(),
        od_assets.as_ref(),
    ) {
        return Ok(res);
    }

    if let Some(res) = try_headless_browser_pdf(
        doc,
        style,
        &abs_pdf,
        workspace_root.as_deref(),
        html_content.as_deref(),
        od_assets.as_ref(),
    ) {
        return Ok(res);
    }

    Ok(PdfExportResult {
        ok: false,
        output_path: None,
        engine: None,
        fallback_print: Some(true),
        message: "未检测到 LibreOffice / Word / Edge，已切换系统打印导出 PDF".to_string(),
    })
}

// ============================================================================
// Installed Font Checker
// ============================================================================

fn normalize_font_key(s: &str) -> String {
    s.trim()
        .to_lowercase()
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '_' && *c != '-')
        .collect()
}

fn font_aliases(query: &str) -> Vec<String> {
    let q_lower = query.trim().to_lowercase();
    let q_norm = normalize_font_key(query);
    let groups: &[&[&str]] = &[
        &[
            "仿宋_gb2312",
            "仿宋",
            "fangsong_gb2312",
            "fangsong",
            "simfang",
            "stfangsong",
        ],
        &["宋体", "新宋体", "simsun", "nsimsun", "songti", "stsong"],
        &["黑体", "simhei", "heiti", "stheiti"],
        &[
            "楷体_gb2312",
            "楷体",
            "kaiti_gb2312",
            "kaiti",
            "simkai",
            "stkaiti",
        ],
        &["微软雅黑", "microsoft yahei", "msyh", "msyhbd", "msyhl"],
        &["方正小标宋简体", "方正小标宋", "fzxbs", "fzxbsjw", "fzxbsk"],
        &[
            "思源黑体 cn",
            "思源黑体",
            "noto sans cjk sc",
            "noto sans cjk",
            "source han sans",
        ],
        &[
            "思源宋体 cn",
            "思源宋体",
            "noto serif cjk sc",
            "noto serif cjk",
            "source han serif",
        ],
        &["times new roman", "times", "timesbd", "timesi"],
        &["calibri", "carlito"],
        &["arial", "arialbd", "liberation sans"],
        &["consolas", "consola"],
        &["segoe ui", "segoeui"],
        &["georgia"],
        &["inter"],
    ];

    let mut out = vec![q_lower.clone(), q_norm.clone()];
    for grp in groups {
        let hit = grp
            .iter()
            .any(|a| *a == q_lower || normalize_font_key(a) == q_norm);
        if hit {
            for a in *grp {
                out.push(a.to_string());
                out.push(normalize_font_key(a));
            }
        }
    }
    out.sort();
    out.dedup();
    out
}

#[derive(Default)]
struct InstalledFontIndex {
    // normalized key -> full file path or file name
    entries: HashMap<String, String>,
}

impl InstalledFontIndex {
    fn insert(&mut self, key: &str, file_path: &str) {
        let low = key.trim().to_lowercase();
        let norm = normalize_font_key(key);
        if !low.is_empty() {
            self.entries
                .entry(low)
                .or_insert_with(|| file_path.to_string());
        }
        if !norm.is_empty() {
            self.entries
                .entry(norm)
                .or_insert_with(|| file_path.to_string());
        }
    }

    fn find_match(&self, query: &str) -> Option<String> {
        let aliases = font_aliases(query);
        for alias in &aliases {
            if let Some(found) = self.entries.get(alias) {
                return Some(found.clone());
            }
        }
        // Fallback substring match for compound registry names like "SimSun & NSimSun (TrueType)"
        for alias in &aliases {
            if alias.chars().count() < 2 {
                continue;
            }
            for (k, v) in &self.entries {
                if k.contains(alias) {
                    return Some(v.clone());
                }
            }
        }
        None
    }
}

fn scan_font_directory(dir: &Path, index: &mut InstalledFontIndex) {
    if !dir.exists() || !dir.is_dir() {
        return;
    }
    for entry in WalkDir::new(dir).max_depth(3).into_iter().flatten() {
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_lowercase())
            .unwrap_or_default();
        if !matches!(ext.as_str(), "ttf" | "ttc" | "otf" | "woff2" | "fon") {
            continue;
        }
        if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
            let full = path.to_string_lossy().to_string();
            index.insert(stem, &full);
        }
    }
}

#[cfg(target_os = "windows")]
fn scan_windows_font_registry(index: &mut InstalledFontIndex) {
    let keys = [
        r"HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts",
        r"HKCU\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts",
    ];
    let win_fonts = PathBuf::from(r"C:\Windows\Fonts");
    for key in keys {
        let Ok(output) = hidden_program("reg").args(["query", key]).output() else {
            continue;
        };
        if !output.status.success() {
            continue;
        }
        let stdout = String::from_utf8_lossy(&output.stdout);
        for line in stdout.lines() {
            let trimmed = line.trim();
            let Some((name_part, val_part)) = trimmed.split_once("REG_SZ") else {
                continue;
            };
            let display_name = name_part.trim();
            let font_file = val_part.trim();
            if display_name.is_empty() || font_file.is_empty() {
                continue;
            }
            let resolved = if Path::new(font_file).is_absolute() {
                font_file.to_string()
            } else {
                win_fonts.join(font_file).to_string_lossy().to_string()
            };
            // Index full display name + cleaned name without "(TrueType)" / "&" parts
            let clean_display = display_name
                .split('(')
                .next()
                .unwrap_or(display_name)
                .trim();
            index.insert(clean_display, &resolved);
            for part in clean_display.split('&') {
                index.insert(part.trim(), &resolved);
            }
            if let Some(stem) = Path::new(font_file).file_stem().and_then(|s| s.to_str()) {
                index.insert(stem, &resolved);
            }
        }
    }
}

fn build_system_font_index() -> InstalledFontIndex {
    let mut index = InstalledFontIndex::default();

    #[cfg(target_os = "windows")]
    {
        scan_font_directory(Path::new(r"C:\Windows\Fonts"), &mut index);
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            scan_font_directory(
                &PathBuf::from(local).join(r"Microsoft\Windows\Fonts"),
                &mut index,
            );
        }
        scan_windows_font_registry(&mut index);
    }

    #[cfg(target_os = "macos")]
    {
        scan_font_directory(Path::new("/Library/Fonts"), &mut index);
        scan_font_directory(Path::new("/System/Library/Fonts"), &mut index);
        if let Ok(home) = std::env::var("HOME") {
            scan_font_directory(&PathBuf::from(home).join("Library/Fonts"), &mut index);
        }
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        scan_font_directory(Path::new("/usr/share/fonts"), &mut index);
        scan_font_directory(Path::new("/usr/local/share/fonts"), &mut index);
        if let Ok(home) = std::env::var("HOME") {
            let h = PathBuf::from(home);
            scan_font_directory(&h.join(".local/share/fonts"), &mut index);
            scan_font_directory(&h.join(".fonts"), &mut index);
        }
    }

    index
}

pub fn check_installed_fonts(fonts: Vec<String>) -> Result<Vec<FontCheckResult>, String> {
    let index = build_system_font_index();
    let mut seen: HashSet<String> = HashSet::new();
    let mut out = Vec::with_capacity(fonts.len());
    for font in fonts {
        let trimmed = font.trim().to_string();
        if trimmed.is_empty() || !seen.insert(trimmed.clone()) {
            continue;
        }
        let matched = index.find_match(&trimmed);
        out.push(FontCheckResult {
            font: trimmed,
            installed: matched.is_some(),
            matched_file: matched,
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::docx_compiler::sample_gbt9704_style;
    use crate::models::{DocBlock, TextRun};

    #[test]
    fn test_font_alias_index_matching() {
        let mut idx = InstalledFontIndex::default();
        idx.insert("simfang", r"C:\Windows\Fonts\simfang.ttf");
        idx.insert("Microsoft YaHei", r"C:\Windows\Fonts\msyh.ttc");
        idx.insert("simsun", r"C:\Windows\Fonts\simsun.ttc");

        assert_eq!(
            idx.find_match("仿宋_GB2312").as_deref(),
            Some(r"C:\Windows\Fonts\simfang.ttf")
        );
        assert_eq!(
            idx.find_match("微软雅黑").as_deref(),
            Some(r"C:\Windows\Fonts\msyh.ttc")
        );
        assert_eq!(
            idx.find_match("宋体").as_deref(),
            Some(r"C:\Windows\Fonts\simsun.ttc")
        );
        assert!(idx.find_match("NonExistentFancyFontXYZ_999").is_none());
    }

    #[test]
    fn test_check_installed_fonts_live_system() {
        let results = check_installed_fonts(vec![
            "NonExistentFancyFontXYZ_999".to_string(),
            "Arial".to_string(),
            "仿宋_GB2312".to_string(),
        ])
        .unwrap();
        assert_eq!(results.len(), 3);
        assert!(!results[0].installed);
        assert!(results[0].matched_file.is_none());

        #[cfg(target_os = "windows")]
        {
            assert!(results[1].installed, "Arial should be installed on Windows");
            assert!(results[1].matched_file.is_some());
        }
    }

    #[test]
    fn test_render_document_html_produces_valid_print_markup() {
        let style = sample_gbt9704_style();
        let doc = DocDocument {
            id: "doc-html".to_string(),
            title: "HTML 导出测试".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-27T00:00:00Z".to_string(),
            blocks: vec![
                DocBlock::Title {
                    id: "t1".to_string(),
                    text: "测试报告".to_string(),
                },
                DocBlock::Heading {
                    id: "h1".to_string(),
                    level: 1,
                    text: "总体结论".to_string(),
                    num_prefix: Some("一、".to_string()),
                    numbered: None,
                },
                DocBlock::Paragraph {
                    id: "p1".to_string(),
                    runs: vec![TextRun::plain("正文内容。")],
                    indent: None,
                    align: None,
                },
            ],
        };
        let html = render_document_html(&doc, &style, None);
        assert!(html.contains("@page"));
        assert!(html.contains("210mm 297mm"));
        assert!(html.contains("一、总体结论"));
        assert!(html.contains("正文内容。"));
    }

    #[test]
    fn test_pdf_export_result_serde_camel_case() {
        let res = PdfExportResult {
            ok: false,
            output_path: None,
            engine: None,
            fallback_print: Some(true),
            message: "未检测到 LibreOffice / Word / Edge，已切换系统打印导出 PDF".to_string(),
        };
        let json = serde_json::to_string(&res).unwrap();
        assert!(json.contains("\"fallbackPrint\":true"));
        assert!(!json.contains("outputPath"));
        assert!(!json.contains("engine"));
    }

    #[test]
    fn test_od3b_pdf_export_resolves_od_assets_in_html_and_docx_engines() {
        use std::collections::BTreeMap;
        use std::io::Read;

        const TINY_PNG_B64: &str =
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
        const TINY_BMP_B64: &str =
            "Qk06AAAAAAAAADYAAAAoAAAAAQAAAAEAAAABABgAAAAAAAQAAAATCwAAEwsAAAAAAAAAAAAA////AA==";

        let tmp_dir = crate::test_support::TempTestDir::new("onedoc_pdf_od_assets");
        let dir = tmp_dir.path();
        let od_path = dir.join("report_with_imgs.od");
        let style = sample_gbt9704_style();

        let doc = DocDocument {
            id: "doc-pdf-od".to_string(),
            title: "PDF带图测试".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-29T00:00:00Z".to_string(),
            blocks: vec![
                DocBlock::Image {
                    id: "img1".to_string(),
                    src: format!("data:image/png;base64,{TINY_PNG_B64}"),
                    alt: Some("PNG图".to_string()),
                    caption: Some("图1 PNG".to_string()),
                    width_mm: Some(60.0),
                    align: Some("center".to_string()),
                },
                DocBlock::Image {
                    id: "img2".to_string(),
                    src: format!("data:image/bmp;base64,{TINY_BMP_B64}"),
                    alt: Some("BMP图".to_string()),
                    caption: Some("图2 BMP".to_string()),
                    width_mm: Some(50.0),
                    align: Some("left".to_string()),
                },
            ],
        };

        crate::od_format::write_od_file(&od_path, &doc, &style, &BTreeMap::new(), Some(dir))
            .expect("write .od failed");
        let loaded = crate::od_format::read_od_file(&od_path).expect("read .od failed");
        let od_path_str = od_path.to_string_lossy().to_string();

        // 1. HTML engine path (headless browser / print fallback): assets/* resolved to data URIs
        let loaded_assets = load_optional_od_assets(Some(&od_path_str))
            .expect("load_optional_od_assets failed")
            .expect("must load assets from existing .od");
        assert_eq!(loaded_assets.len(), 2);

        let html_with = render_document_html_with_assets(
            &loaded.document,
            &loaded.template_snapshot,
            None,
            Some(&loaded_assets),
        );
        assert!(html_with.contains(&format!("src=\"data:image/png;base64,{TINY_PNG_B64}\"")));
        assert!(html_with.contains(&format!("src=\"data:image/bmp;base64,{TINY_BMP_B64}\"")));

        let html_without = render_document_html(&loaded.document, &loaded.template_snapshot, None);
        assert!(html_without.contains("src=\"\" alt=\"PNG图\""));

        // 2. DOCX engine path (LibreOffice / Word COM): compiled source DOCX embeds both images
        let tmp_docx = dir.join("pdf_source.docx");
        compile_docx_to_file_with_assets(
            &loaded.document,
            &loaded.template_snapshot,
            &tmp_docx.to_string_lossy(),
            None,
            Some(&loaded_assets),
        )
        .expect("compile pdf source docx failed");
        let mut zip = zip::ZipArchive::new(fs::File::open(&tmp_docx).unwrap()).unwrap();
        assert!(zip.by_name("word/media/image1.png").is_ok());
        assert!(zip.by_name("word/media/image2.bmp").is_ok());
        let mut doc_xml = String::new();
        zip.by_name("word/document.xml")
            .unwrap()
            .read_to_string(&mut doc_xml)
            .unwrap();
        assert!(doc_xml.contains("<w:drawing>"));
        assert!(!doc_xml.contains("[图片占位"));

        // 3. Corrupt .od file passed to export_pdf fails cleanly during asset loading
        let corrupt_od = dir.join("corrupt.od");
        fs::write(&corrupt_od, b"not-a-zip").unwrap();
        let err = export_pdf(
            &loaded.document,
            &loaded.template_snapshot,
            dir.join("out.pdf").to_string_lossy().to_string(),
            None,
            None,
            Some(corrupt_od.to_string_lossy().to_string()),
        )
        .expect_err("corrupt od_path must return error");
        assert!(err.contains("无效的 .od 压缩包"), "got: {err}");
    }

    #[test]
    fn test_g5_render_document_html_all_13_doc_blocks_golden_snapshot() {
        let mut style = sample_gbt9704_style();
        style.typography.h1.border_bottom = Some(true);
        style.typography.quote.background_color = Some("#FEF2F2".to_string());
        style.table.style = "three_line".to_string();
        style.table.border_color = "#111111".to_string();
        style.table.cell_padding_pt = 4.0;

        let png_uri = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
        let doc = DocDocument {
            id: "doc-g5-all13".to_string(),
            title: "全13块 & <HTML> 快照".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-28T12:00:00Z".to_string(),
            blocks: vec![
                DocBlock::Title {
                    id: "ttl1".to_string(),
                    text: "文档主标题".to_string(),
                },
                DocBlock::Subtitle {
                    id: "sub1".to_string(),
                    text: "副标题 <V1>".to_string(),
                },
                DocBlock::Divider {
                    id: "hr1".to_string(),
                    style: Some("double_red".to_string()),
                },
                DocBlock::Toc {
                    id: "toc1".to_string(),
                    title: Some("目 录".to_string()),
                    max_level: Some(3),
                },
                DocBlock::Heading {
                    id: "h1".to_string(),
                    level: 1,
                    text: "总则".to_string(),
                    num_prefix: Some("一、".to_string()),
                    numbered: Some(true),
                },
                DocBlock::Paragraph {
                    id: "p1".to_string(),
                    runs: vec![
                        TextRun::plain("行1\n行2"),
                        TextRun {
                            text: "全样式".to_string(),
                            bold: Some(true),
                            italic: Some(true),
                            underline: Some(true),
                            code: Some(true),
                            color: Some("#CC0000".to_string()),
                        },
                    ],
                    indent: Some(true),
                    align: Some("left".to_string()),
                },
                DocBlock::Paragraph {
                    id: "p-empty".to_string(),
                    runs: vec![],
                    indent: Some(false),
                    align: None,
                },
                DocBlock::List {
                    id: "l1".to_string(),
                    ordered: true,
                    items: vec![
                        vec![TextRun::plain("有序项一")],
                        vec![TextRun {
                            text: "有序项二".to_string(),
                            bold: Some(true),
                            italic: None,
                            underline: None,
                            code: None,
                            color: None,
                        }],
                    ],
                },
                DocBlock::Quote {
                    id: "q1".to_string(),
                    title: Some("重要提示".to_string()),
                    text: "引文第一行\n引文第二行".to_string(),
                    variant: Some("warning".to_string()),
                },
                DocBlock::CodeBlock {
                    id: "c1".to_string(),
                    language: Some("rust".to_string()),
                    code: "let x = a < b && c > 0;".to_string(),
                },
                DocBlock::Table {
                    id: "t1".to_string(),
                    caption: Some("表1 三线表".to_string()),
                    headers: vec!["指标".to_string(), "数值".to_string()],
                    rows: vec![vec!["旧值".to_string(), "100%".to_string()]],
                    col_widths: None,
                    col_aligns: None,
                    header_runs: Some(vec![
                        vec![TextRun {
                            text: "富文本指标".to_string(),
                            bold: Some(true),
                            italic: None,
                            underline: None,
                            code: None,
                            color: None,
                        }],
                        vec![],
                    ]),
                    row_runs: Some(vec![vec![
                        vec![TextRun {
                            text: "富文本值".to_string(),
                            bold: None,
                            italic: Some(true),
                            underline: None,
                            code: None,
                            color: None,
                        }],
                        vec![],
                    ]]),
                },
                DocBlock::Image {
                    id: "img1".to_string(),
                    src: png_uri.to_string(),
                    alt: Some("架构图".to_string()),
                    caption: Some("图1 架构图".to_string()),
                    width_mm: Some(80.0),
                    align: Some("center".to_string()),
                },
                DocBlock::PageBreak {
                    id: "pb1".to_string(),
                },
                DocBlock::SectionBreak {
                    id: "sb1".to_string(),
                    break_type: Some("nextPage".to_string()),
                    orientation: Some("landscape".to_string()),
                    page_number_style: None,
                    page_number_start: None,
                    different_first_page: None,
                    header_text: None,
                    footer_text: None,
                    label: None,
                },
            ],
        };

        let html = render_document_html(&doc, &style, None);
        let expected_body = format!(
            concat!(
                "<h1 style=\"{title_css}\">文档主标题</h1>\n",
                "<div style=\"{sub_css}\">副标题 &lt;V1&gt;</div>\n",
                "<hr style=\"border:none;border-top:3px double #CC0000;margin:10pt 0;\"/>\n",
                "<div style=\"margin:8pt 0 12pt 0;\"><div style=\"{h2_css}\">目 录</div></div>\n",
                "<h1 style=\"{h1_css}\">一、总则</h1>\n",
                "<p style=\"{p1_css}\">行1<br/>行2<span style=\"color:#CC0000\"><u><em><strong><code style=\"font-family:Consolas,monospace;background:#F1F5F9;padding:1px 4px;border-radius:3px;\">全样式</code></strong></em></u></span></p>\n",
                "<p style=\"{p_empty_css}\">&nbsp;</p>\n",
                "<ol style=\"{list_css}margin-left:2em;text-indent:0;\">\n",
                "<li>有序项一</li>\n",
                "<li><strong>有序项二</strong></li>\n",
                "</ol>\n",
                "<blockquote style=\"{quote_css}border-left:4px solid #CC0000;background:#FEF2F2;padding:8pt 12pt;margin:8pt 0;text-indent:0;\">",
                "<div style=\"font-weight:700;color:#CC0000;margin-bottom:4pt;\">重要提示</div>",
                "引文第一行<br/>引文第二行</blockquote>\n",
                "<pre style=\"font-family:Consolas,monospace;font-size:9.5pt;background:#F8FAFC;border:1px solid #E2E8F0;padding:8pt 10pt;border-radius:4px;white-space:pre-wrap;\">let x = a &lt; b &amp;&amp; c &gt; 0;</pre>\n",
                "<div style=\"{cap_css}\">表1 三线表</div>\n",
                "<table style=\"border-top:2px solid #111111;border-bottom:2px solid #111111;border-collapse:collapse;width:100%;margin:6pt 0 10pt 0;\">\n",
                "<thead><tr>",
                "<th style=\"{th_css}border-bottom:1px solid #111111;padding:4pt;text-indent:0;\"><strong>富文本指标</strong></th>",
                "<th style=\"{th_css}border-bottom:1px solid #111111;padding:4pt;text-indent:0;\">数值</th>",
                "</tr></thead>\n",
                "<tbody><tr style=\"\">",
                "<td style=\"{td_css}padding:4pt;text-indent:0;\"><em>富文本值</em></td>",
                "<td style=\"{td_css}padding:4pt;text-indent:0;\">100%</td>",
                "</tr>\n</tbody></table>\n",
                "<figure style=\"text-align:center;margin:8pt 0;\"><img src=\"{png_uri}\" alt=\"架构图\" style=\"max-width:100%;width:80mm;\"/><figcaption style=\"{cap_css}\">图1 架构图</figcaption></figure>\n",
                "<div style=\"page-break-before:always;break-before:page;\"></div>\n",
                "<div style=\"page-break-before:always;break-before:page;\"></div>\n"
            ),
            title_css = spec_css(&style.typography.title, Some(false), None),
            sub_css = spec_css(&style.typography.subtitle, Some(false), None),
            h2_css = spec_css(&style.typography.h2, Some(false), None),
            h1_css = spec_css(&style.typography.h1, Some(false), None),
            p1_css = spec_css(&style.typography.body, Some(true), Some("left")),
            p_empty_css = spec_css(&style.typography.body, Some(false), None),
            list_css = spec_css(&style.typography.body, Some(false), None),
            quote_css = spec_css(&style.typography.quote, Some(false), None),
            cap_css = spec_css(&style.typography.caption, Some(false), None),
            th_css = spec_css(&style.typography.table_header, Some(false), None),
            td_css = spec_css(&style.typography.table_cell, Some(false), None),
            png_uri = png_uri,
        );

        let expected_full = format!(
            "<!DOCTYPE html>\n<html lang=\"zh-CN\">\n<head>\n<meta charset=\"UTF-8\"/>\n<title>全13块 &amp; &lt;HTML&gt; 快照</title>\n<style>\n@page {{\n  size: 210mm 297mm;\n  margin: 37mm 26mm 35mm 28mm;\n}}\n* {{ box-sizing: border-box; }}\nbody {{\n  margin: 0;\n  padding: 0;\n  background: #FFFFFF;\n  color: #000000;\n}}\n</style>\n</head>\n<body>\n{expected_body}\n</body>\n</html>"
        );
        assert_eq!(html, expected_full);
    }

    #[test]
    fn test_g5_render_document_html_zebra_table_solid_divider_and_unsafe_image_guard() {
        let mut style = sample_gbt9704_style();
        style.colors.border = "#CBD5E1".to_string();
        style.table.style = "zebra".to_string();
        style.table.border_color = "#CBD5E1".to_string();
        style.table.header_bg = "#1E3A8A".to_string();
        style.table.zebra_bg = "#F8FAFC".to_string();

        let doc = DocDocument {
            id: "doc-g5-zebra".to_string(),
            title: "斑马纹与安全图".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-28T12:00:00Z".to_string(),
            blocks: vec![
                DocBlock::Divider {
                    id: "hr-solid".to_string(),
                    style: Some("solid".to_string()),
                },
                DocBlock::List {
                    id: "ul1".to_string(),
                    ordered: false,
                    items: vec![vec![TextRun::plain("无序条目")]],
                },
                DocBlock::Table {
                    id: "t-zebra".to_string(),
                    caption: None,
                    headers: vec!["A".to_string()],
                    rows: vec![vec!["R0".to_string()], vec!["R1".to_string()]],
                    col_widths: None,
                    col_aligns: None,
                    header_runs: None,
                    row_runs: None,
                },
                DocBlock::Image {
                    id: "img-unsafe".to_string(),
                    src: "javascript:alert(1)".to_string(),
                    alt: Some("拦截".to_string()),
                    caption: None,
                    width_mm: None,
                    align: None,
                },
                DocBlock::Image {
                    id: "img-http".to_string(),
                    src: "https://example.com/ok.png".to_string(),
                    alt: None,
                    caption: None,
                    width_mm: None,
                    align: Some("left".to_string()),
                },
            ],
        };

        let html = render_document_html(&doc, &style, None);
        assert!(html
            .contains("<hr style=\"border:none;border-top:1px solid #CBD5E1;margin:10pt 0;\"/>"));
        assert!(html.contains("<ul style="));
        assert!(html.contains("background:#1E3A8A;border:1px solid #CBD5E1;"));
        assert!(html.contains("<tr style=\"\"><td"));
        assert!(html.contains("<tr style=\"background:#F8FAFC;\"><td"));
        assert!(html.contains("<img src=\"\" alt=\"拦截\" style=\"max-width:100%;\"/>"));
        assert!(html.contains(
            "<figure style=\"text-align:left;margin:8pt 0;\"><img src=\"https://example.com/ok.png\" alt=\"\" style=\"max-width:100%;\"/></figure>"
        ));
    }

    #[test]
    fn test_od1_render_document_html_injects_native_numbering_when_enabled() {
        let mut style = sample_gbt9704_style();
        style.numbering.enabled = true;

        let doc = DocDocument {
            id: "doc-pdf-num".to_string(),
            title: "PDF 原生编号测试".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-29T00:00:00Z".to_string(),
            blocks: vec![
                DocBlock::Heading {
                    id: "h0".to_string(),
                    level: 1,
                    text: "摘要".to_string(),
                    num_prefix: None,
                    numbered: None,
                },
                DocBlock::Heading {
                    id: "h1".to_string(),
                    level: 1,
                    text: "总则".to_string(),
                    num_prefix: Some("一、".to_string()),
                    numbered: None,
                },
                DocBlock::Heading {
                    id: "h2".to_string(),
                    level: 2,
                    text: "子项一".to_string(),
                    num_prefix: None,
                    numbered: None,
                },
                DocBlock::Heading {
                    id: "h3".to_string(),
                    level: 1,
                    text: "免编号说明".to_string(),
                    num_prefix: None,
                    numbered: Some(false),
                },
            ],
        };

        let html = render_document_html(&doc, &style, None);
        assert!(html.contains(">摘要</h1>"));
        assert!(!html.contains("一、摘要"));
        assert!(html.contains(">一、总则</h1>"));
        assert!(!html.contains("一、一、总则"));
        assert!(html.contains(">（一）子项一</h2>"));
        assert!(html.contains(">免编号说明</h1>"));
    }
}
