use crate::docx_compiler::compile_docx_to_file;
use crate::models::{
    ColorPalette, DocBlock, DocDocument, FileTreeNode, HeaderFooterConfig, HeadingNumbering,
    PageSetup, StyleProfile, TableStyleSpec, TextRun, TextStyleSpec, TypographySet,
    WorkspaceFileContent,
};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use std::fs;
use std::path::{Path, PathBuf};

pub(crate) fn detect_kind(path: &Path) -> Option<&'static str> {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_lowercase())
        .as_deref()
    {
        Some("od") => Some("od"),
        Some("docx") => Some("docx"),
        Some("pdf") => Some("pdf"),
        Some("md") | Some("markdown") => Some("md"),
        Some("txt") | Some("json") => Some("txt"),
        _ => None,
    }
}

pub(crate) fn should_ignore(name: &str) -> bool {
    name.starts_with('.')
        || matches!(
            name.to_ascii_lowercase().as_str(),
            "node_modules"
                | "target"
                | "dist"
                | "build"
                | "__pycache__"
                | "package-lock.json"
                | "pnpm-lock.yaml"
                | "yarn.lock"
        )
}

fn format_scan_io_error(is_root: bool, prefix: &str, err: &std::io::Error) -> String {
    let code = match err.kind() {
        std::io::ErrorKind::NotFound => {
            if is_root {
                "WORKSPACE_NOT_FOUND"
            } else {
                "NOT_FOUND"
            }
        }
        std::io::ErrorKind::PermissionDenied => "PERMISSION_DENIED",
        _ => "IO_ERROR",
    };
    format!("[{code}] {prefix}: {err}")
}

fn build_tree(root: &Path, dir: &Path, depth: usize) -> Result<Vec<FileTreeNode>, String> {
    build_tree_with_metadata(root, dir, depth, &|p: &Path| fs::metadata(p))
}

fn build_tree_with_metadata<F>(
    root: &Path,
    dir: &Path,
    depth: usize,
    read_meta: &F,
) -> Result<Vec<FileTreeNode>, String>
where
    F: Fn(&Path) -> std::io::Result<fs::Metadata>,
{
    if depth > 6 {
        return Ok(Vec::new());
    }
    let is_root = dir == root;
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if !is_root && e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Vec::new());
        }
        Err(e) => return Err(format_scan_io_error(is_root, "读取目录失败", &e)),
    };
    let mut dirs = Vec::new();
    let mut files = Vec::new();

    for entry_res in entries {
        let entry = match entry_res {
            Ok(entry) => entry,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(format_scan_io_error(false, "遍历目录项失败", &e)),
        };
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if should_ignore(&name) {
            continue;
        }
        let rel_raw = path.strip_prefix(root).unwrap_or(&path).to_string_lossy();
        #[cfg(target_os = "windows")]
        let rel = rel_raw.replace('\\', "/");
        #[cfg(not(target_os = "windows"))]
        let rel = rel_raw.into_owned();
        let full = path.to_string_lossy().to_string();

        let meta = match read_meta(&path) {
            Ok(meta) => meta,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(format_scan_io_error(false, "读取目录项元数据失败", &e)),
        };

        if meta.is_dir() {
            let children = build_tree_with_metadata(root, &path, depth + 1, read_meta)?;
            dirs.push(FileTreeNode {
                name,
                path: full,
                relative_path: rel,
                is_dir: true,
                kind: "dir".to_string(),
                size: None,
                children: Some(children),
            });
        } else if let Some(kind) = detect_kind(&path) {
            files.push(FileTreeNode {
                name,
                path: full,
                relative_path: rel,
                is_dir: false,
                kind: kind.to_string(),
                size: Some(meta.len()),
                children: None,
            });
        }
    }

    dirs.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    files.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    dirs.extend(files);
    Ok(dirs)
}

pub fn scan_workspace(root_path: &str) -> Result<Vec<FileTreeNode>, String> {
    let root = Path::new(root_path);
    let meta =
        fs::metadata(root).map_err(|e| format_scan_io_error(true, "工作区目录不可访问", &e))?;
    if !meta.is_dir() {
        return Err("[NOT_A_DIRECTORY] 工作区路径不是有效目录".to_string());
    }
    build_tree(root, root, 0)
}

pub fn read_workspace_file(path: &str) -> Result<WorkspaceFileContent, String> {
    let p = Path::new(path);
    if !p.is_file() {
        return Err("文件不存在或已被移除".to_string());
    }
    let name = p
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("未命名")
        .to_string();
    let kind = detect_kind(p).unwrap_or("txt").to_string();

    if kind == "docx" || kind == "od" {
        return Ok(WorkspaceFileContent {
            path: path.to_string(),
            name,
            kind,
            content: String::new(),
        });
    }

    if kind == "pdf" {
        let content = crate::pdf_reader::extract_pdf_text(path)?;
        return Ok(WorkspaceFileContent {
            path: path.to_string(),
            name,
            kind,
            content,
        });
    }

    let content = fs::read_to_string(p).map_err(|e| format!("读取文件失败: {e}"))?;

    Ok(WorkspaceFileContent {
        path: path.to_string(),
        name,
        kind,
        content,
    })
}

pub fn read_text_file(path: &str) -> Result<String, String> {
    fs::read_to_string(path).map_err(|e| format!("读取文件失败: {e}"))
}

pub fn write_text_file(path: &str, content: &str) -> Result<(), String> {
    write_text_file_with_options(path, content, false)
}

pub fn write_text_file_with_options(
    path: &str,
    content: &str,
    create_new: bool,
) -> Result<(), String> {
    let p = Path::new(path);
    if create_new {
        return crate::od_format::write_exclusive_new_file(p, content.as_bytes());
    }
    if let Some(parent) = p.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
        }
    }
    fs::write(p, content).map_err(|e| format!("写入文件失败: {e}"))
}

pub fn read_file_base64(path: &str) -> Result<String, String> {
    let bytes = fs::read(path).map_err(|e| format!("读取二进制文件失败: {e}"))?;
    Ok(STANDARD.encode(bytes))
}

pub fn delete_workspace_file(workspace_root: &str, file_path: &str) -> Result<(), String> {
    let root = fs::canonicalize(workspace_root).map_err(|e| format!("无效工作区路径: {e}"))?;
    let target = fs::canonicalize(file_path).map_err(|e| format!("目标文件不存在: {e}"))?;
    if !target.starts_with(&root) {
        return Err("安全拦截：禁止删除工作区外的文件".to_string());
    }
    if target.is_dir() {
        fs::remove_dir_all(&target).map_err(|e| format!("删除目录失败: {e}"))
    } else {
        fs::remove_file(&target).map_err(|e| format!("删除文件失败: {e}"))
    }
}

fn styles_dir(root_path: &str) -> PathBuf {
    Path::new(root_path).join(".onedoc").join("styles")
}

pub fn load_workspace_styles(root_path: &str) -> Result<Vec<StyleProfile>, String> {
    let dir = styles_dir(root_path);
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let mut styles = Vec::new();
    for entry in fs::read_dir(&dir).map_err(|e| e.to_string())?.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) == Some("json") {
            if let Ok(raw) = fs::read_to_string(&path) {
                if let Ok(profile) = serde_json::from_str::<StyleProfile>(&raw) {
                    styles.push(profile);
                }
            }
        }
    }
    Ok(styles)
}

pub fn save_workspace_style(root_path: &str, profile: &StyleProfile) -> Result<(), String> {
    let dir = styles_dir(root_path);
    fs::create_dir_all(&dir).map_err(|e| format!("创建样式目录失败: {e}"))?;
    let file_path = dir.join(format!("{}.json", profile.id));
    let json = serde_json::to_string_pretty(profile).map_err(|e| e.to_string())?;
    fs::write(file_path, json).map_err(|e| format!("保存样式失败: {e}"))
}

fn demo_gov_style() -> StyleProfile {
    let spec = |zh: &str,
                en: &str,
                size: f64,
                bold: bool,
                align: &str,
                rule: &str,
                val: f64,
                indent: f64| TextStyleSpec {
        font_zh: zh.to_string(),
        font_en: en.to_string(),
        size_pt: size,
        bold,
        italic: false,
        color: "#000000".to_string(),
        align: align.to_string(),
        line_spacing_rule: rule.to_string(),
        line_spacing_value: val,
        space_before_pt: 0.0,
        space_after_pt: 0.0,
        first_line_indent_chars: indent,
        keep_with_next: None,
        border_bottom: None,
        background_color: None,
    };
    StyleProfile {
        id: "gov-gbt9704".to_string(),
        name: "党政机关公文 (GB/T 9704)".to_string(),
        description: "国标公文排版规范".to_string(),
        category: "gov".to_string(),
        schema_version: Some(1),
        page: PageSetup {
            size: "A4".to_string(),
            width_mm: 210.0,
            height_mm: 297.0,
            margin_top_mm: 37.0,
            margin_bottom_mm: 35.0,
            margin_left_mm: 28.0,
            margin_right_mm: 26.0,
        },
        header_footer: HeaderFooterConfig {
            show_header: false,
            header_text: String::new(),
            header_border_bottom: false,
            show_footer: true,
            footer_text: String::new(),
            show_page_number: true,
            page_number_format: "dash".to_string(),
            page_number_align: "center".to_string(),
            different_first_page: None,
            different_odd_even: None,
            even_header_text: None,
            first_page_header_text: None,
            first_page_footer_text: None,
        },
        colors: ColorPalette {
            primary: "#CC0000".to_string(),
            accent: "#CC0000".to_string(),
            text: "#000000".to_string(),
            muted: "#475569".to_string(),
            border: "#000000".to_string(),
            table_header_bg: "#F8FAFC".to_string(),
            table_zebra_bg: "#FFFFFF".to_string(),
            callout_bg: "#FEF2F2".to_string(),
        },
        typography: TypographySet {
            title: spec(
                "方正小标宋简体",
                "Times New Roman",
                22.0,
                false,
                "center",
                "exact",
                30.0,
                0.0,
            ),
            subtitle: spec(
                "仿宋_GB2312",
                "Times New Roman",
                16.0,
                false,
                "center",
                "exact",
                28.0,
                0.0,
            ),
            h1: spec(
                "黑体",
                "Times New Roman",
                16.0,
                false,
                "left",
                "exact",
                28.0,
                2.0,
            ),
            h2: spec(
                "楷体_GB2312",
                "Times New Roman",
                16.0,
                false,
                "left",
                "exact",
                28.0,
                2.0,
            ),
            h3: spec(
                "仿宋_GB2312",
                "Times New Roman",
                16.0,
                true,
                "left",
                "exact",
                28.0,
                2.0,
            ),
            h4: spec(
                "仿宋_GB2312",
                "Times New Roman",
                16.0,
                false,
                "left",
                "exact",
                28.0,
                2.0,
            ),
            body: spec(
                "仿宋_GB2312",
                "Times New Roman",
                16.0,
                false,
                "justify",
                "exact",
                28.0,
                2.0,
            ),
            quote: spec(
                "楷体_GB2312",
                "Times New Roman",
                14.0,
                false,
                "justify",
                "exact",
                24.0,
                0.0,
            ),
            caption: spec(
                "黑体",
                "Times New Roman",
                10.5,
                true,
                "center",
                "multiple",
                1.25,
                0.0,
            ),
            table_header: spec(
                "黑体",
                "Times New Roman",
                10.5,
                true,
                "center",
                "multiple",
                1.15,
                0.0,
            ),
            table_cell: spec(
                "仿宋_GB2312",
                "Times New Roman",
                10.5,
                false,
                "left",
                "multiple",
                1.15,
                0.0,
            ),
        },
        numbering: HeadingNumbering {
            enabled: false,
            h1_pattern: "{zh1}、".to_string(),
            h2_pattern: "（{zh2}）".to_string(),
            h3_pattern: "{n3}.".to_string(),
            h4_pattern: "（{n4}）".to_string(),
            scheme_id: None,
            suffix: None,
            unnumbered_titles: None,
            export_mode: None,
        },
        table: TableStyleSpec {
            style: "three_line".to_string(),
            border_color: "#000000".to_string(),
            header_bg: "transparent".to_string(),
            header_text_color: "#000000".to_string(),
            zebra_bg: "transparent".to_string(),
            repeat_header: true,
            cell_padding_pt: 4.0,
        },
    }
}

fn demo_modern_report_style() -> StyleProfile {
    let spec = |size: f64,
                bold: bool,
                color: &str,
                align: &str,
                line_val: f64,
                before: f64,
                after: f64,
                keep: Option<bool>,
                border_bottom: Option<bool>,
                bg: Option<&str>| TextStyleSpec {
        font_zh: "微软雅黑".to_string(),
        font_en: "Calibri".to_string(),
        size_pt: size,
        bold,
        italic: false,
        color: color.to_string(),
        align: align.to_string(),
        line_spacing_rule: "multiple".to_string(),
        line_spacing_value: line_val,
        space_before_pt: before,
        space_after_pt: after,
        first_line_indent_chars: 0.0,
        keep_with_next: keep,
        border_bottom,
        background_color: bg.map(String::from),
    };
    StyleProfile {
        id: "modern-report".to_string(),
        name: "现代技术/商业报告".to_string(),
        description: "清爽微软雅黑 + Calibri 混排，适合产品白皮书、研发方案与工作汇报".to_string(),
        category: "report".to_string(),
        schema_version: Some(1),
        page: PageSetup {
            size: "A4".to_string(),
            width_mm: 210.0,
            height_mm: 297.0,
            margin_top_mm: 25.4,
            margin_bottom_mm: 25.4,
            margin_left_mm: 28.0,
            margin_right_mm: 28.0,
        },
        header_footer: HeaderFooterConfig {
            show_header: true,
            header_text: "OneDoc 技术与业务交付文档".to_string(),
            header_border_bottom: true,
            show_footer: true,
            footer_text: "内部技术资料 · 请注意保密".to_string(),
            show_page_number: true,
            page_number_format: "of_total".to_string(),
            page_number_align: "right".to_string(),
            different_first_page: None,
            different_odd_even: None,
            even_header_text: None,
            first_page_header_text: None,
            first_page_footer_text: None,
        },
        colors: ColorPalette {
            primary: "#1D4ED8".to_string(),
            accent: "#2563EB".to_string(),
            text: "#1E293B".to_string(),
            muted: "#64748B".to_string(),
            border: "#CBD5E1".to_string(),
            table_header_bg: "#1E3A8A".to_string(),
            table_zebra_bg: "#F8FAFC".to_string(),
            callout_bg: "#EFF6FF".to_string(),
        },
        typography: TypographySet {
            title: spec(
                22.0, true, "#0F172A", "left", 1.25, 0.0, 8.0, None, None, None,
            ),
            subtitle: spec(
                12.0,
                false,
                "#475569",
                "left",
                1.4,
                0.0,
                16.0,
                None,
                Some(true),
                None,
            ),
            h1: spec(
                16.0,
                true,
                "#1E3A8A",
                "left",
                1.35,
                16.0,
                6.0,
                Some(true),
                Some(true),
                None,
            ),
            h2: spec(
                14.0,
                true,
                "#1E293B",
                "left",
                1.35,
                12.0,
                4.0,
                Some(true),
                None,
                None,
            ),
            h3: spec(
                12.0,
                true,
                "#334155",
                "left",
                1.35,
                8.0,
                3.0,
                Some(true),
                None,
                None,
            ),
            h4: spec(
                10.5,
                true,
                "#475569",
                "left",
                1.35,
                6.0,
                2.0,
                Some(true),
                None,
                None,
            ),
            body: spec(
                10.5, false, "#1E293B", "justify", 1.5, 0.0, 6.0, None, None, None,
            ),
            quote: spec(
                10.0,
                false,
                "#334155",
                "left",
                1.45,
                4.0,
                8.0,
                None,
                None,
                Some("#EFF6FF"),
            ),
            caption: spec(
                9.5, true, "#475569", "center", 1.25, 8.0, 4.0, None, None, None,
            ),
            table_header: spec(
                10.0, true, "#FFFFFF", "left", 1.2, 0.0, 0.0, None, None, None,
            ),
            table_cell: spec(
                9.5, false, "#1E293B", "left", 1.25, 0.0, 0.0, None, None, None,
            ),
        },
        numbering: HeadingNumbering {
            enabled: false,
            h1_pattern: "{n1}. ".to_string(),
            h2_pattern: "{n1}.{n2} ".to_string(),
            h3_pattern: "{n1}.{n2}.{n3} ".to_string(),
            h4_pattern: "{n1}.{n2}.{n3}.{n4} ".to_string(),
            scheme_id: None,
            suffix: None,
            unnumbered_titles: None,
            export_mode: None,
        },
        table: TableStyleSpec {
            style: "zebra".to_string(),
            border_color: "#CBD5E1".to_string(),
            header_bg: "#1E3A8A".to_string(),
            header_text_color: "#FFFFFF".to_string(),
            zebra_bg: "#F8FAFC".to_string(),
            repeat_header: true,
            cell_padding_pt: 4.5,
        },
    }
}

pub fn create_sample_workspace(target_dir: &str) -> Result<String, String> {
    let root = Path::new(target_dir);
    fs::create_dir_all(root).map_err(|e| format!("创建示例工作区失败: {e}"))?;

    // 1. Sample .od (pure-source OneDoc container with explicit heading num_prefix)
    let report_style = demo_modern_report_style();
    let onedoc = DocDocument {
        id: "sample-report-01".to_string(),
        title: "OneDoc 智能文档工程平台建设方案".to_string(),
        style_profile_id: report_style.id.clone(),
        updated_at: "2026-11-28T12:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Title {
                id: "s-title".to_string(),
                text: "智能文档工程平台建设方案".to_string(),
            },
            DocBlock::Subtitle {
                id: "s-sub".to_string(),
                text: "面向政企办公、招投标与科研写作的下一代 Agent Harness 系统".to_string(),
            },
            DocBlock::Heading {
                id: "s-h1".to_string(),
                level: 1,
                text: "建设背景与核心痛点".to_string(),
                num_prefix: Some("1. ".to_string()),
                numbered: None,
            },
            DocBlock::Paragraph {
                id: "s-p1".to_string(),
                runs: vec![
                    TextRun::plain("当前通用大模型在生成正式 Word（.docx）文档时普遍存在"),
                    TextRun {
                        text: "内容与版式强耦合、多级标题编号错乱、中西文字体混排失真".to_string(),
                        bold: Some(true),
                        italic: None,
                        underline: None,
                        code: None,
                        color: None,
                    },
                    TextRun::plain("等问题。本方案通过将语义 AST 与确定性样式编译器解耦，实现即写即所得的合规交付。"),
                ],
                indent: None,
                align: None,
            },
            DocBlock::Quote {
                id: "s-q1".to_string(),
                title: Some("核心架构原则".to_string()),
                text: "AI 仅专注输出高纯度语义结构，一切页边距、字体字号、三线表及多级编号交由本地确定性编译器精确渲染。".to_string(),
                variant: Some("note".to_string()),
            },
            DocBlock::Heading {
                id: "s-h2".to_string(),
                level: 1,
                text: "核心能力对比".to_string(),
                num_prefix: Some("2. ".to_string()),
                numbered: None,
            },
            DocBlock::Table {
                id: "s-t1".to_string(),
                caption: Some("表1 传统 AI 写文档与 OneDoc 架构对比".to_string()),
                headers: vec!["评估维度".to_string(), "传统 LLM 脚本方式".to_string(), "OneDoc Harness".to_string()],
                rows: vec![
                    vec!["排版一致性".to_string(), "每次生成样式漂移".to_string(), "100% 受控样式契约".to_string()],
                    vec!["修改反馈".to_string(), "盲盒重生成，耗时高".to_string(), "实时分页预览 + 块级 Diff".to_string()],
                    vec!["范文复用".to_string(), "需手工反复写 Prompt".to_string(), "支持 .docx 样式一键反向提取".to_string()],
                ],
                col_widths: None,
                col_aligns: None,
                header_runs: None,
                row_runs: None,
            },
        ],
    };
    let od_path = root.join("01_项目建设方案.od");
    crate::od_format::write_od_file(
        &od_path,
        &onedoc,
        &report_style,
        &std::collections::BTreeMap::new(),
        Some(root),
    )?;

    // 2. Sample real .docx compiled with GB/T 9704 style (can be previewed and extracted!)
    let gov_style = demo_gov_style();
    let gov_doc = DocDocument {
        id: "sample-gov-02".to_string(),
        title: "关于开展全员数字化公文规范试点的通知".to_string(),
        style_profile_id: gov_style.id.clone(),
        updated_at: "2026-11-28T12:00:00Z".to_string(),
        blocks: vec![
            DocBlock::Title {
                id: "g-t".to_string(),
                text: "关于开展全员数字化公文规范试点的通知".to_string(),
            },
            DocBlock::Divider {
                id: "g-d".to_string(),
                style: Some("double_red".to_string()),
            },
            DocBlock::Heading {
                id: "g-h1".to_string(),
                level: 1,
                text: "工作目标".to_string(),
                num_prefix: Some("一、".to_string()),
                numbered: None,
            },
            DocBlock::Paragraph {
                id: "g-p1".to_string(),
                runs: vec![TextRun::plain(
                    "为进一步提升各部门公文拟制与流转质效，严格落实 GB/T 9704 党政机关公文格式要求，决定在全单位开展智能化排版试点工作。",
                )],
                indent: None,
                align: None,
            },
            DocBlock::Heading {
                id: "g-h2".to_string(),
                level: 2,
                text: "统一字体与行距标准".to_string(),
                num_prefix: Some("（一）".to_string()),
                numbered: None,
            },
            DocBlock::Paragraph {
                id: "g-p2".to_string(),
                runs: vec![TextRun::plain(
                    "正文统一采用三号仿宋_GB2312字体，首行缩进二字符，行距固定二十八磅；一级标题用黑体，二级标题用楷体_GB2312。",
                )],
                indent: None,
                align: None,
            },
        ],
    };
    let docx_path = root.join("02_公文排版范文_GBT9704.docx");
    compile_docx_to_file(&gov_doc, &gov_style, &docx_path.to_string_lossy())?;

    // 3. Sample Markdown
    let md_sample = "# 需求调研会议纪要\n\n## 一、核心业务诉求\n\n- 支持 **docx / md / txt** 混合工作区预览与上下文挂载\n- 支持按不同组织或高校模板一键切换排版样式\n- 支持选定局部段落让 AI 精准改写并高亮对比 Diff\n\n## 二、里程碑安排\n\n| 阶段 | 交付物 | 负责人 |\n| --- | --- | --- |\n| Phase 1 | 样式编译器与桌面端工作台 | 研发组 |\n| Phase 2 | 存量文档修订模式与批量审校 | 算法组 |\n";
    fs::write(root.join("03_需求调研会议纪要.md"), md_sample).map_err(|e| e.to_string())?;

    // 4. Sample TXT reference material
    let txt_sample = "【2026年度参考数据口径】\n1. 全年预计研发投入：1,280 万元\n2. 预期文档合规审校效率提升：4.6 倍\n3. 覆盖业务部门：办公室、法务部、招采中心、技术研发部\n4. 验收指标：所有导出 .docx 文件需在 Microsoft Word 与 WPS 中零错位打开。\n";
    fs::write(root.join("04_参考数据与口径.txt"), txt_sample).map_err(|e| e.to_string())?;

    Ok(target_dir.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempTestDir;
    use std::io::Read;
    use zip::ZipArchive;

    #[test]
    fn test_sample_workspace_smoke_and_docx_zip() {
        let tmp_dir = TempTestDir::new("onedoc_workspace_smoke");
        let tmp = tmp_dir.path();
        let dir_str = tmp.to_string_lossy().to_string();

        create_sample_workspace(&dir_str).expect("create_sample_workspace failed");
        let tree = scan_workspace(&dir_str).expect("scan_workspace failed");
        assert_eq!(tree.len(), 4);
        assert!(tree
            .iter()
            .any(|n| n.name == "01_项目建设方案.od" && n.kind == "od"));

        let od_path = tmp.join("01_项目建设方案.od");
        assert!(od_path.is_file());
        let od_meta = read_workspace_file(&od_path.to_string_lossy()).expect("read od meta");
        assert_eq!(od_meta.kind, "od");
        assert!(od_meta.content.is_empty());
        let od_pkg = crate::od_format::read_od_file(&od_path).expect("read_od_file failed");
        assert!(!od_pkg.template_snapshot.numbering.enabled);
        assert!(od_pkg.document.blocks.iter().any(|b| matches!(
            b,
            DocBlock::Heading { num_prefix: Some(p), .. } if p == "1. "
        )));

        let docx_path = tmp.join("02_公文排版范文_GBT9704.docx");
        assert!(docx_path.exists());
        let file = fs::File::open(&docx_path).expect("open docx");
        let mut zip = ZipArchive::new(file).expect("valid zip");
        for entry in [
            "[Content_Types].xml",
            "word/document.xml",
            "word/styles.xml",
            "word/numbering.xml",
            "word/header1.xml",
            "word/footer1.xml",
        ] {
            let mut zf = zip.by_name(entry).expect(entry);
            let mut xml = String::new();
            zf.read_to_string(&mut xml).expect("read xml");
            assert!(!xml.is_empty());
        }
    }

    #[test]
    fn test_json_treated_as_txt_and_lockfiles_ignored() {
        let tmp_dir = TempTestDir::new("onedoc_workspace_json_txt_test");
        let tmp = tmp_dir.path();

        fs::write(tmp.join("legacy.onedoc.json"), r#"{"title":"旧格式"}"#).unwrap();
        fs::write(tmp.join("config.json"), r#"{"ok":true}"#).unwrap();
        fs::write(tmp.join("package-lock.json"), "{}").unwrap();
        fs::write(tmp.join("pnpm-lock.yaml"), "lockfileVersion: 9").unwrap();
        fs::write(tmp.join("yarn.lock"), "# yarn").unwrap();

        let tree = scan_workspace(&tmp.to_string_lossy()).expect("scan_workspace failed");
        let names: Vec<(&str, &str)> = tree
            .iter()
            .map(|n| (n.name.as_str(), n.kind.as_str()))
            .collect();
        assert_eq!(
            names,
            vec![("config.json", "txt"), ("legacy.onedoc.json", "txt")]
        );

        let file = read_workspace_file(&tmp.join("legacy.onedoc.json").to_string_lossy())
            .expect("read_workspace_file failed");
        assert_eq!(file.kind, "txt");
        assert_eq!(file.content, r#"{"title":"旧格式"}"#);
    }

    #[test]
    fn test_read_workspace_file_rejects_missing_docx_and_od() {
        let tmp_dir = TempTestDir::new("onedoc_workspace_missing_file_test");
        let tmp = tmp_dir.path();

        let missing_docx = tmp.join("missing.docx");
        let missing_od = tmp.join("missing.od");

        assert!(read_workspace_file(&missing_docx.to_string_lossy()).is_err());
        assert!(read_workspace_file(&missing_od.to_string_lossy()).is_err());
    }

    #[test]
    fn test_scan_workspace_classifies_missing_root_and_non_dir() {
        let tmp_dir = TempTestDir::new("onedoc_workspace_err_kind_test");
        let missing = tmp_dir.path().join("does_not_exist");
        let missing_err = scan_workspace(&missing.to_string_lossy()).unwrap_err();
        assert!(
            missing_err.starts_with("[WORKSPACE_NOT_FOUND]"),
            "expected [WORKSPACE_NOT_FOUND], got: {missing_err}"
        );

        let file_path = tmp_dir.path().join("plain.txt");
        fs::write(&file_path, "hello").unwrap();
        let file_err = scan_workspace(&file_path.to_string_lossy()).unwrap_err();
        assert!(
            file_err.starts_with("[NOT_A_DIRECTORY]"),
            "expected [NOT_A_DIRECTORY] for non-dir, got: {file_err}"
        );
    }

    #[test]
    fn test_build_tree_propagates_non_not_found_metadata_errors_and_skips_vanished_entries() {
        let tmp_dir = TempTestDir::new("onedoc_workspace_meta_err_test");
        let root = tmp_dir.path();
        let ok_file = root.join("keep.md");
        let target_file = root.join("trouble.md");
        fs::write(&ok_file, "# ok").unwrap();
        fs::write(&target_file, "# trouble").unwrap();

        // 1. Concurrent deletion (NotFound) of a child entry is safely skipped
        let tree_after_vanish = build_tree_with_metadata(root, root, 0, &|p| {
            if p == target_file {
                Err(std::io::Error::new(
                    std::io::ErrorKind::NotFound,
                    "vanished during scan",
                ))
            } else {
                fs::metadata(p)
            }
        })
        .expect("vanished child entry must not fail whole scan");
        assert_eq!(tree_after_vanish.len(), 1);
        assert_eq!(tree_after_vanish[0].name, "keep.md");

        // 2. PermissionDenied on child entry MUST fail scan instead of returning partial snapshot
        let perm_err = build_tree_with_metadata(root, root, 0, &|p| {
            if p == target_file {
                Err(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "access denied",
                ))
            } else {
                fs::metadata(p)
            }
        })
        .expect_err("permission denied during metadata read must fail scan");
        assert!(
            perm_err.starts_with("[PERMISSION_DENIED]"),
            "expected [PERMISSION_DENIED], got: {perm_err}"
        );

        // 3. Generic IO error on child entry MUST fail scan with [IO_ERROR]
        let io_err = build_tree_with_metadata(root, root, 0, &|p| {
            if p == target_file {
                Err(std::io::Error::other("sharing violation (os error 32)"))
            } else {
                fs::metadata(p)
            }
        })
        .expect_err("generic IO error during metadata read must fail scan");
        assert!(
            io_err.starts_with("[IO_ERROR]"),
            "expected [IO_ERROR], got: {io_err}"
        );
    }

    #[test]
    fn test_write_text_file_create_new_is_exclusive_and_never_overwrites() {
        let tmp_dir = TempTestDir::new("onedoc_workspace_create_new_test");
        let target = tmp_dir.path().join("exclusive.md");
        let target_str = target.to_string_lossy().to_string();

        // 1. Fresh exclusive creation succeeds
        write_text_file_with_options(&target_str, "# Original Content", true)
            .expect("fresh create_new text write should succeed");
        assert_eq!(fs::read_to_string(&target).unwrap(), "# Original Content");

        // 2. Second exclusive creation on the same path MUST fail with [ALREADY_EXISTS]
        //    and leave existing bytes untouched
        let err = write_text_file_with_options(&target_str, "# Overwritten!", true)
            .expect_err("create_new must reject existing file");
        assert!(
            err.starts_with("[ALREADY_EXISTS]"),
            "expected [ALREADY_EXISTS], got: {err}"
        );
        assert_eq!(
            fs::read_to_string(&target).unwrap(),
            "# Original Content",
            "rejected create_new must not alter existing file"
        );

        // 3. Normal overwrite (create_new = false) still works
        write_text_file_with_options(&target_str, "# Updated Content", false)
            .expect("overwrite write should succeed");
        assert_eq!(fs::read_to_string(&target).unwrap(), "# Updated Content");

        // 4. Concurrent exclusive creations on a brand-new file: exactly 1 succeeds, others get [ALREADY_EXISTS]
        let race_path = tmp_dir
            .path()
            .join("race.txt")
            .to_string_lossy()
            .to_string();
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(4));
        let mut handles = Vec::new();
        for idx in 0..4 {
            let p = race_path.clone();
            let b = std::sync::Arc::clone(&barrier);
            handles.push(std::thread::spawn(move || {
                b.wait();
                write_text_file_with_options(&p, &format!("winner-{idx}"), true)
            }));
        }
        let results: Vec<Result<(), String>> =
            handles.into_iter().map(|h| h.join().unwrap()).collect();
        let ok_count = results.iter().filter(|r| r.is_ok()).count();
        let exists_count = results
            .iter()
            .filter(|r| matches!(r, Err(e) if e.starts_with("[ALREADY_EXISTS]")))
            .count();
        assert_eq!(ok_count, 1, "exactly one thread may win exclusive creation");
        assert_eq!(
            exists_count, 3,
            "other threads must receive [ALREADY_EXISTS]"
        );
        let leftover_tmp = fs::read_dir(tmp_dir.path())
            .unwrap()
            .filter_map(Result::ok)
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .count();
        assert_eq!(
            leftover_tmp, 0,
            "atomic exclusive text create must leave zero temporary staging files"
        );
    }

    #[test]
    fn test_g7_delete_workspace_file_blocks_outside_and_deletes_inside() {
        let parent_guard = TempTestDir::new("onedoc_g7_delete_parent");
        let ws_root = parent_guard.path().join("workspace");
        let sibling_prefix_trap = parent_guard.path().join("workspace_evil");
        let outside_guard = TempTestDir::new("onedoc_g7_delete_outside");

        fs::create_dir_all(ws_root.join("nested").join("subdir")).unwrap();
        fs::create_dir_all(&sibling_prefix_trap).unwrap();

        let inside_file = ws_root.join("nested").join("keep_then_delete.md");
        let inside_subdir = ws_root.join("nested").join("subdir");
        let inside_subfile = inside_subdir.join("child.txt");
        let outside_file = outside_guard.path().join("secret.txt");
        let trap_file = sibling_prefix_trap.join("trap.txt");

        fs::write(&inside_file, "# inside").unwrap();
        fs::write(&inside_subfile, "child").unwrap();
        fs::write(&outside_file, "do not delete").unwrap();
        fs::write(&trap_file, "sibling prefix trap").unwrap();

        let ws_str = ws_root.to_string_lossy().to_string();

        // 1. Direct outside path rejected
        let err_out = delete_workspace_file(&ws_str, &outside_file.to_string_lossy())
            .expect_err("outside file must be blocked");
        assert!(err_out.contains("安全拦截"), "unexpected err: {err_out}");
        assert!(outside_file.is_file());

        // 2. Parent traversal (`..`) rejected
        let traversal = ws_root.join("..").join("workspace_evil").join("trap.txt");
        let err_trav = delete_workspace_file(&ws_str, &traversal.to_string_lossy())
            .expect_err("traversal outside workspace must be blocked");
        assert!(err_trav.contains("安全拦截"), "unexpected err: {err_trav}");
        assert!(trap_file.is_file());

        // 3. Sibling prefix-trap directory (`workspace_evil` vs `workspace`) rejected
        let err_trap = delete_workspace_file(&ws_str, &trap_file.to_string_lossy())
            .expect_err("sibling prefix trap must be blocked");
        assert!(err_trap.contains("安全拦截"), "unexpected err: {err_trap}");
        assert!(trap_file.is_file());

        // 4. Missing target file returns error
        assert!(
            delete_workspace_file(&ws_str, &ws_root.join("missing.md").to_string_lossy()).is_err()
        );

        // 5. Legitimate file inside workspace is deleted
        delete_workspace_file(&ws_str, &inside_file.to_string_lossy())
            .expect("legitimate inside file delete should succeed");
        assert!(!inside_file.exists());

        // 6. Legitimate subdirectory inside workspace is deleted recursively
        delete_workspace_file(&ws_str, &inside_subdir.to_string_lossy())
            .expect("legitimate inside directory delete should succeed");
        assert!(!inside_subdir.exists());
    }

    #[test]
    fn test_g7_build_tree_truncates_beyond_depth_6() {
        let tmp_dir = TempTestDir::new("onedoc_g7_depth_test");
        let root = tmp_dir.path();

        // Build chain: root (depth 0) / d0 (1) / d1 (2) / d2 (3) / d3 (4) / d4 (5) / d5 (6) / d6 (7 -> truncated) / d7 (8)
        let mut cur = root.to_path_buf();
        fs::write(cur.join("f0.md"), "# d0").unwrap();
        for level in 0..8 {
            cur = cur.join(format!("d{level}"));
            fs::create_dir_all(&cur).unwrap();
            fs::write(cur.join(format!("f{}.md", level + 1)), "# file").unwrap();
        }

        let tree = scan_workspace(&root.to_string_lossy()).expect("scan_workspace failed");
        let mut nodes = tree.as_slice();
        for level in 0..7 {
            let expected_file = format!("f{level}.md");
            assert!(
                nodes.iter().any(|n| !n.is_dir && n.name == expected_file),
                "depth {level} must include {expected_file}"
            );
            let dir_name = format!("d{level}");
            let dir_node = nodes
                .iter()
                .find(|n| n.is_dir && n.name == dir_name)
                .unwrap_or_else(|| panic!("depth {level} must include directory {dir_name}"));
            nodes = dir_node
                .children
                .as_deref()
                .expect("dir node must have children vec");
        }

        // At depth 7 (children of d6), build_tree returns Ok(Vec::new()) because depth > 6
        assert!(
            nodes.is_empty(),
            "build_tree must truncate entries beyond depth 6, found: {:?}",
            nodes.iter().map(|n| &n.name).collect::<Vec<_>>()
        );
    }
}
