use crate::docx_compiler::compile_docx_to_file;
use crate::models::{DocBlock, DocDocument, TextRun};
use crate::style_store::presets::{preset_gov_gbt9704, preset_modern_report};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

pub fn create_sample_workspace(target_dir: &str) -> Result<String, String> {
    let root = Path::new(target_dir);
    fs::create_dir_all(root).map_err(|e| format!("创建示例工作区失败: {e}"))?;

    // 1. Sample .od (pure-source OneDoc container with explicit heading num_prefix)
    let report_style = preset_modern_report();
    let onedoc = DocDocument {
        id: "sample-report-01".to_string(),
        title: "OneDoc 智能文档工程平台建设方案".to_string(),
        style_profile_id: report_style.id.clone(),
        fields: None,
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
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            DocBlock::Paragraph {
                artwork: None,
                id: "s-p1".to_string(),
                layout_ref: None,
                runs: vec![
                    TextRun::plain("当前通用大模型在生成正式 Word（.docx）文档时普遍存在"),
                    TextRun {
                        field_ref: None,
                        math: None,
                        text: "内容与版式强耦合、多级标题编号错乱、中西文字体混排失真".to_string(),
                        bold: Some(true),
                        italic: None,
                        underline: None,
                        superscript: None,
                        typography: None,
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
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            DocBlock::Table {
                id: "s-t1".to_string(),
                caption: Some("表1 传统 AI 写文档与 OneDoc 架构对比".to_string()),
                headers: vec![
                    "评估维度".to_string(),
                    "传统 LLM 脚本方式".to_string(),
                    "OneDoc Harness".to_string(),
                ],
                rows: vec![
                    vec![
                        "排版一致性".to_string(),
                        "每次生成样式漂移".to_string(),
                        "100% 受控样式契约".to_string(),
                    ],
                    vec![
                        "修改反馈".to_string(),
                        "盲盒重生成，耗时高".to_string(),
                        "实时分页预览 + 块级 Diff".to_string(),
                    ],
                    vec![
                        "范文复用".to_string(),
                        "需手工反复写 Prompt".to_string(),
                        "支持 .docx 样式一键反向提取".to_string(),
                    ],
                ],
                col_widths: None,
                col_aligns: None,
                header_runs: None,
                grid: None,
                row_runs: None,
            },
        ],
    };
    let od_path = root.join("01_项目建设方案.od");
    crate::od_format::write_od_file(
        &od_path,
        &onedoc,
        &report_style,
        &BTreeMap::new(),
        Some(root),
    )?;

    // 2. Sample real .docx compiled with GB/T 9704 style (can be previewed and extracted!)
    let gov_style = preset_gov_gbt9704();
    let gov_doc = DocDocument {
        id: "sample-gov-02".to_string(),
        title: "关于开展全员数字化公文规范试点的通知".to_string(),
        style_profile_id: gov_style.id.clone(),
        fields: None,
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
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            DocBlock::Paragraph {
                artwork: None,
                id: "g-p1".to_string(),
                layout_ref: None,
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
                runs: None,
                layout_ref: None,
                numbered: None,
            },
            DocBlock::Paragraph {
                artwork: None,
                id: "g-p2".to_string(),
                layout_ref: None,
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
