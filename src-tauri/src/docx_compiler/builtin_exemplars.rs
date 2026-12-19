use super::{compile_docx_bytes_with_options, BuiltinCompileOptions};
use crate::common::fs_io::atomic_write;
use crate::models::{BuiltinExemplarInfo, DocBlock, DocDocument, StyleProfile, TextRun};
use crate::style_store::presets::builtin_style_profile;
use std::fs;
use std::path::{Path, PathBuf};

pub const BUILTIN_EXEMPLAR_VERSION: &str = "v1";

fn p_block(id: &str, text: &str) -> DocBlock {
    DocBlock::Paragraph {
        artwork: None,
        layout_ref: None,
        id: id.to_string(),
        runs: vec![TextRun::plain(text)],
        indent: None,
        align: None,
    }
}

fn cover_section_break() -> DocBlock {
    DocBlock::SectionBreak {
        id: "cov-sec-break".to_string(),
        break_type: Some("nextPage".to_string()),
        orientation: None,
        page_number_style: None,
        page_number_start: Some(1),
        different_first_page: None,
        header_text: None,
        footer_text: None,
        label: Some("封面与正文分节".to_string()),
    }
}

fn build_exemplar_document(profile: &StyleProfile) -> DocDocument {
    let (subtitle_text, include_toc, h1_a, p_a, h2_a, items, h3_a, p_b, table_block) =
        match profile.id.as_str() {
            "gov-gbt9704" => (
                "公文版式标准范本 · 仅供预览与排版参考",
                false,
                "关于规范内部行文格式与版式要素的示例说明",
                "本范本用于展示 GB/T 9704 公文版面边距、标题层级字体及页码双栏规范，正文内容将在生成自定义模板时自动剥离。",
                "版式参数与层级口径",
                vec![
                    vec![TextRun::plain("主标题采用二号小标宋体居中排布，副题与文号保持行距一致")],
                    vec![TextRun::plain("一级至三级标题依次对应黑体、楷体与加粗仿宋，首行缩进两字符")],
                    vec![TextRun::plain("正文行距按固定值排版，页码置于版心下边缘并支持奇偶页左右对称")],
                ],
                "附表与条文排版示例",
                "以下示例表格呈现三线表边框、表头居中对齐以及单元格行距约束，仅作样式校验用途。",
                DocBlock::Table {
                    id: "ex-table".to_string(),
                    caption: Some("公文版式规范参数一览".to_string()),
                    headers: vec![
                        "版式要素".to_string(),
                        "推荐字号与字体".to_string(),
                        "版面控制要点".to_string(),
                    ],
                    rows: vec![
                        vec![
                            "主标题".to_string(),
                            "22pt 小标宋".to_string(),
                            "居中排布，上下留白均衡".to_string(),
                        ],
                        vec![
                            "正文段落".to_string(),
                            "16pt 仿宋".to_string(),
                            "首行缩进 2 字符，固定行距".to_string(),
                        ],
                    ],
                    col_widths: None,
                    col_aligns: None,
                    header_runs: None,
                    grid: None,
                    row_runs: None,
                },
            ),
            "academic-thesis" => (
                "学术排版示范文本 · 仅供版式比对预览",
                true,
                "研究背景与系统结构概述",
                "本示例文档按照学术论文小四宋体正文与固定行距编排，用于直观对比各级标题字号、缩进规则以及标准三线表的成页效果。",
                "实验方法与版式约束",
                vec![
                    vec![TextRun::plain("摘要与目录等预设标题保持独立版式，不参与正文自动章节序号递增")],
                    vec![TextRun::plain("正文采用首行缩进两字符与两端对齐，兼顾中文与英文混排可读性")],
                    vec![TextRun::plain("表题居中置于三线表上方，表头与数据单元格字号统一保持五号")],
                ],
                "指标对比示例说明",
                "下表为全脱敏版式指标对比示例，另存为自定义模板后正文示例内容将被物理裁剪清理。",
                DocBlock::Table {
                    id: "ex-table".to_string(),
                    caption: Some("排版规范对照指标".to_string()),
                    headers: vec![
                        "结构类别".to_string(),
                        "中文/西文字体".to_string(),
                        "对齐与缩进规则".to_string(),
                    ],
                    rows: vec![
                        vec![
                            "一级章节".to_string(),
                            "黑体 / Times New Roman".to_string(),
                            "左对齐，与下段同页保持".to_string(),
                        ],
                        vec![
                            "正文章节".to_string(),
                            "宋体 / Times New Roman".to_string(),
                            "两端对齐，首行缩进 2 字符".to_string(),
                        ],
                    ],
                    col_widths: None,
                    col_aligns: None,
                    header_runs: None,
                    grid: None,
                    row_runs: None,
                },
            ),
            "bid-proposal" => (
                "技术方案排版示范本 · 仅供版式与样式预览",
                true,
                "总体架构与方案设计",
                "本示范包展示第X章层级标识、跨页重复表头与网格商务表格样式；基于本预置另存为自有模板时，仅保留封面占位区与纯净样式外壳。",
                "关键交付能力拆解",
                vec![
                    vec![TextRun::plain("一级标题采用深海蓝底线强调，自动与后续引导段同页保持")],
                    vec![TextRun::plain("商务表格支持跨页重复表头与斑马纹底色，提升长表阅读辨识度")],
                    vec![TextRun::plain("页眉页脚包含分册提示与总页数统计，确保长篇技术文档定位清晰")],
                ],
                "响应指标清单示例",
                "以下脱敏结构化表格用于检验商务表格边框、表头配色与单元格内边距渲染效果。",
                DocBlock::Table {
                    id: "ex-table".to_string(),
                    caption: Some("方案响应维度示例矩阵".to_string()),
                    headers: vec![
                        "方案模块".to_string(),
                        "标准能力项".to_string(),
                        "验收参考口径".to_string(),
                    ],
                    rows: vec![
                        vec![
                            "结构规范".to_string(),
                            "章节编号一致性".to_string(),
                            "支持第X章与多级编号联动".to_string(),
                        ],
                        vec![
                            "表格样式".to_string(),
                            "网格与重复表头".to_string(),
                            "跨页自动重复表头行".to_string(),
                        ],
                    ],
                    col_widths: None,
                    col_aligns: None,
                    header_runs: None,
                    grid: None,
                    row_runs: None,
                },
            ),
            _ => (
                "标准报告排版示范 · 仅供版式预览参考",
                true,
                "执行摘要与版式基线",
                "本示范文档用于展示现代报告模板的标题配色、段前段后留白、列表结构及斑马纹表格效果，不含任何真实业务与个人隐私信息。",
                "核心视觉要素说明",
                vec![
                    vec![TextRun::plain("主标题与副标题搭配底边分割线，明确区分文档封面与正文节奏")],
                    vec![TextRun::plain("一级至三级标题依次采用深海蓝与中性灰阶，建立清晰视觉层级")],
                    vec![TextRun::plain("另存为自定义模板后，所有示例正文、列表和表格将被物理剔除")],
                ],
                "数据呈现样式校验",
                "下表展示斑马纹表格与居中题注的基准排布效果，可供对照调优字号与间距参数。",
                DocBlock::Table {
                    id: "ex-table".to_string(),
                    caption: Some("标准版式元素检查清单".to_string()),
                    headers: vec![
                        "样式角色".to_string(),
                        "字号与字重".to_string(),
                        "排版效果说明".to_string(),
                    ],
                    rows: vec![
                        vec![
                            "正文段落".to_string(),
                            "10.5pt 常规".to_string(),
                            "1.5 倍行距，两端对齐".to_string(),
                        ],
                        vec![
                            "数据表格".to_string(),
                            "10pt / 9.5pt".to_string(),
                            "深蓝表头配浅灰交替底纹".to_string(),
                        ],
                    ],
                    col_widths: None,
                    col_aligns: None,
                    header_runs: None,
                    grid: None,
                    row_runs: None,
                },
            ),
        };

    let mut blocks = vec![
        DocBlock::Title {
            id: "cov-title".to_string(),
            text: "{{doc_title}}".to_string(),
        },
        DocBlock::Subtitle {
            id: "cov-sub".to_string(),
            text: subtitle_text.to_string(),
        },
        p_block("cov-org", "编制机构：{{org_name}}"),
        p_block("cov-date", "成文日期：{{doc_date}}"),
        cover_section_break(),
    ];

    if include_toc {
        blocks.push(DocBlock::Toc {
            id: "ex-toc".to_string(),
            title: Some("目录".to_string()),
            max_level: Some(3),
        });
    }

    blocks.push(DocBlock::Heading {
        id: "ex-h1".to_string(),
        level: 1,
        text: h1_a.to_string(),
        num_prefix: None,
        runs: None,
        layout_ref: None,
        numbered: None,
    });
    blocks.push(p_block("ex-p1", p_a));
    blocks.push(DocBlock::Heading {
        id: "ex-h2".to_string(),
        level: 2,
        text: h2_a.to_string(),
        num_prefix: None,
        runs: None,
        layout_ref: None,
        numbered: None,
    });
    blocks.push(DocBlock::List {
        id: "ex-list".to_string(),
        ordered: true,
        items,
    });
    blocks.push(DocBlock::Heading {
        id: "ex-h3".to_string(),
        level: 3,
        text: h3_a.to_string(),
        num_prefix: None,
        runs: None,
        layout_ref: None,
        numbered: None,
    });
    blocks.push(p_block("ex-p2", p_b));
    blocks.push(table_block);

    DocDocument {
        id: format!("builtin-exemplar-{}", profile.id),
        title: format!("{} 示范文档", profile.name),
        style_profile_id: profile.id.clone(),
        blocks,
        fields: None,
        updated_at: "2026-01-01T00:00:00Z".to_string(),
    }
}

pub fn build_builtin_exemplar_docx_bytes(profile: &StyleProfile) -> Result<Vec<u8>, String> {
    let doc = build_exemplar_document(profile);
    compile_docx_bytes_with_options(&doc, profile, None, None, &BuiltinCompileOptions::default())
}

pub fn builtin_exemplar_cache_path(app_data_dir: &Path, preset_id: &str) -> PathBuf {
    app_data_dir
        .join("builtin-exemplars")
        .join(format!("{preset_id}-{BUILTIN_EXEMPLAR_VERSION}.docx"))
}

pub fn ensure_builtin_exemplar_docx(
    app_data_dir: &Path,
    preset_id: &str,
) -> Result<BuiltinExemplarInfo, String> {
    let trimmed = preset_id.trim();
    let profile = builtin_style_profile(trimmed)
        .ok_or_else(|| format!("不支持的内置预置模板 ID: {trimmed}"))?;
    let bytes = build_builtin_exemplar_docx_bytes(&profile)?;
    let path = builtin_exemplar_cache_path(app_data_dir, &profile.id);
    if fs::read(&path).ok().as_deref() != Some(bytes.as_slice()) {
        atomic_write(&path, &bytes)?;
    }
    Ok(BuiltinExemplarInfo {
        preset_id: profile.id,
        exemplar_path: path.to_string_lossy().to_string(),
        version: BUILTIN_EXEMPLAR_VERSION.to_string(),
        title: profile.name,
        archive_bytes: bytes.len() as u64,
    })
}
