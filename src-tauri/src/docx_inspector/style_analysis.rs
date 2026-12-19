use super::doc_parser::parse_document_xml;
use super::dotx_inspect::build_role_map_from_styles;
use super::double_numbering::{detect_double_heading_numbering_with_samples, HeadingSamples};
use super::header_footer::parse_settings_even_odd;
use super::image_import::{classify_image, unsupported_ext_kind, ImageClassification};
use super::numbering_parse::{parse_numbering_xml, ParsedNumberingDef};
use super::outline::{ParsedBodyElement, ParsedParagraph, ParsedTable};
use super::role_assign::infer_roles;
use super::style_profile::{
    apply_section_and_hf_to_profile, finalize_heading_colors_and_primary, summarize_spec,
};
use super::style_resolve::{
    normalize_style_name, parsed_props_to_spec, resolve_style_by_name_and_id,
};
use super::styles_xml::{parse_styles_xml, ParsedStylesSheet};
use super::table_infer::infer_table_styles;
use super::theme::{parse_theme_xml, ThemeInfo};
use super::DocxStyleAnalysis;
use crate::models::{StyleProfile, TextStyleSpec};
use crate::ooxml::package::{
    parse_document_rels, DocumentRels, DocxPackage, MAX_IMAGE_ENTRY_BYTES,
};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use uuid::Uuid;
pub fn analyze_docx_styles(
    path: &str,
    mut base_profile: StyleProfile,
) -> Result<DocxStyleAnalysis, String> {
    let file_stem = Path::new(path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("提取模板");

    let mut summary: Vec<String> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();

    base_profile.id = format!("custom-{}", &Uuid::new_v4().to_string()[..8]);
    base_profile.name = format!("{} (范文提取)", file_stem);
    base_profile.description = format!("从范文《{}》自动解析提取的版式与样式规范", file_stem);
    base_profile.category = "custom".to_string();
    // Always enforce contract-only heading numbering (auto-injection disabled)
    base_profile.numbering.enabled = false;

    let is_dotx = Path::new(path)
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.eq_ignore_ascii_case("dotx"))
        .unwrap_or(false);

    let mut pkg = DocxPackage::open(path)?;

    // 1. Parse relationships
    let rels_xml = pkg.read_xml("word/_rels/document.xml.rels")?;
    let rels = match rels_xml.as_deref() {
        Some(xml) => parse_document_rels(xml),
        None => DocumentRels::default(),
    };

    // 2. Parse theme1.xml
    let theme_path = rels
        .theme_path
        .as_deref()
        .unwrap_or("word/theme/theme1.xml");
    let theme = match pkg.read_xml(theme_path)? {
        Some(xml) => parse_theme_xml(&xml),
        None => ThemeInfo::default(),
    };
    if theme.loaded {
        let mut theme_parts = Vec::new();
        if let Some(zh) = theme.major_zh() {
            theme_parts.push(format!("标题中文 {}", zh));
        }
        if let Some(zh) = theme.minor_zh() {
            theme_parts.push(format!("正文中文 {}", zh));
        }
        if let Some(en) = theme.minor_en() {
            theme_parts.push(format!("西文 {}", en));
        }
        if !theme_parts.is_empty() {
            summary.push(format!("主题字体：{}", theme_parts.join("，")));
        }
    }

    // 3. Parse word/styles.xml
    let mut referenced_theme = false;
    let styles_path = rels.styles_path.as_deref().unwrap_or("word/styles.xml");
    let styles = match pkg.read_xml(styles_path)? {
        Some(xml) => parse_styles_xml(&xml, &theme, &mut referenced_theme),
        None => {
            warnings.push("文档缺少 word/styles.xml，已基于段落直接格式推断".to_string());
            ParsedStylesSheet {
                para_styles: HashMap::new(),
                default_para_style_id: None,
                table_styles: HashMap::new(),
                default_table_style_id: None,
            }
        }
    };

    // 4. Parse word/numbering.xml & word/settings.xml
    let numbering_path = rels
        .numbering_path
        .as_deref()
        .unwrap_or("word/numbering.xml");
    let numbering = match pkg.read_xml(numbering_path)? {
        Some(xml) => parse_numbering_xml(&xml),
        None => ParsedNumberingDef::default(),
    };

    let settings_path = rels.settings_path.as_deref().unwrap_or("word/settings.xml");
    let even_and_odd = pkg
        .read_xml(settings_path)?
        .map(|xml| parse_settings_even_odd(&xml))
        .unwrap_or(false);

    // 5. Parse word/document.xml
    let doc_xml = pkg
        .read_xml("word/document.xml")?
        .ok_or_else(|| "文件中缺少 word/document.xml".to_string())?;
    let mut equations =
        super::equation_import::EquationImport::new(&mut pkg, &doc_xml, rels_xml.as_deref())?;
    let mut parsed_doc = parse_document_xml(
        &doc_xml,
        &styles,
        &numbering,
        &theme,
        &mut referenced_theme,
        &mut equations,
    )?;
    let stories =
        super::header_footer::read_stories(&mut pkg, &rels, &parsed_doc.sections, &styles, &theme)?;
    parsed_doc.inline_losses.story_math = stories.values().any(|p| p.has_math);

    warnings.extend(parsed_doc.inline_losses.diagnostics().map(|d| d.message));
    if referenced_theme && !theme.loaded {
        warnings
            .push("样式引用了主题字体，但缺少 word/theme/theme1.xml，已回退为默认字体".to_string());
    }

    // Apply stylesheet priors directly from styles.xml even when used_style_ids misses standard roles
    // (empty .dotx templates or preset-but-unused roles), prioritizing normalized w:name over localized styleId.
    let mut prior_heading_color_roles: HashSet<&'static str> = HashSet::new();
    let mut prior_any_loaded = false;
    let mut apply_prior = |name_candidates: &[&str],
                           id_candidates: &[&str],
                           target: &mut TextStyleSpec,
                           prefer_major: bool,
                           heading_role: Option<&'static str>| {
        if let Some(s) =
            resolve_style_by_name_and_id(&styles.para_styles, name_candidates, id_candidates)
        {
            prior_any_loaded = true;
            if let Some(role) = heading_role {
                if s.color.is_set() {
                    prior_heading_color_roles.insert(role);
                }
            }
            *target = parsed_props_to_spec(&s, &theme, target, prefer_major);
        }
    };
    if let Some(ref def_id) = styles.default_para_style_id {
        apply_prior(
            &["normal", "正文", "standard"],
            &[def_id.as_str(), "Normal", "a", "正文"],
            &mut base_profile.typography.body,
            false,
            None,
        );
    } else {
        apply_prior(
            &["normal", "正文", "standard"],
            &["Normal", "a", "正文"],
            &mut base_profile.typography.body,
            false,
            None,
        );
    }
    base_profile.colors.text = base_profile.typography.body.color.clone();

    apply_prior(
        &["title", "onedoctitle", "主标题", "标题"],
        &["OneDocTitle", "Title", "标题"],
        &mut base_profile.typography.title,
        true,
        None,
    );
    apply_prior(
        &["subtitle", "onedocsubtitle", "副标题"],
        &["OneDocSubtitle", "Subtitle", "副标题"],
        &mut base_profile.typography.subtitle,
        false,
        None,
    );
    apply_prior(
        &["heading 1", "heading1", "onedocheading1", "标题 1", "标题1"],
        &["Heading1", "heading 1", "标题 1"],
        &mut base_profile.typography.h1,
        true,
        Some("h1"),
    );
    apply_prior(
        &["heading 2", "heading2", "onedocheading2", "标题 2", "标题2"],
        &["Heading2", "heading 2", "标题 2"],
        &mut base_profile.typography.h2,
        true,
        Some("h2"),
    );
    apply_prior(
        &["heading 3", "heading3", "onedocheading3", "标题 3", "标题3"],
        &["Heading3", "heading 3", "标题 3"],
        &mut base_profile.typography.h3,
        true,
        Some("h3"),
    );
    apply_prior(
        &["heading 4", "heading4", "onedocheading4", "标题 4", "标题4"],
        &["Heading4", "heading 4", "标题 4"],
        &mut base_profile.typography.h4,
        true,
        Some("h4"),
    );
    apply_prior(
        &[
            "quote",
            "onedocquote",
            "block quote",
            "intense quote",
            "引文",
            "引用",
        ],
        &["OneDocQuote", "Quote", "引文", "引用"],
        &mut base_profile.typography.quote,
        false,
        None,
    );
    if let Some(ref bg) = base_profile.typography.quote.background_color {
        base_profile.colors.callout_bg = bg.clone();
    }
    apply_prior(
        &["caption", "onedoccaption", "题注"],
        &["OneDocCaption", "Caption", "题注"],
        &mut base_profile.typography.caption,
        false,
        None,
    );

    // 6. Apply primary section page size, margins, and headers/footers
    apply_section_and_hf_to_profile(
        &stories,
        &rels,
        &parsed_doc.sections,
        even_and_odd,
        &mut base_profile,
        &mut summary,
    );
    // 7. Extract table styles & check merged/uneven tables
    let tables: Vec<&ParsedTable> = parsed_doc
        .elements
        .iter()
        .filter_map(|el| match el {
            ParsedBodyElement::Table(t) => Some(t),
            _ => None,
        })
        .collect();
    let merged_table_count = tables
        .iter()
        .filter(|t| {
            if t.has_merged_cells {
                return true;
            }
            let first_cols = t
                .rows
                .first()
                .map(|r| r.cells.iter().map(|c| c.grid_span.max(1)).sum::<usize>())
                .unwrap_or(0);
            t.rows.iter().skip(1).any(|r| {
                let cols: usize = r.cells.iter().map(|c| c.grid_span.max(1)).sum();
                cols != first_cols
            })
        })
        .count();
    if merged_table_count > 0 {
        warnings.push(format!(
            "文档包含 {} 个含合并单元格或列数不齐的表格，当前数据模型暂不支持合并单元格，导入时将按表头列数自动补齐/截断",
            merged_table_count
        ));
    }
    let inferred_table_info = infer_table_styles(&tables, &styles, &theme, &base_profile);
    if let Some(ref tinfo) = inferred_table_info {
        if let Some(ref st) = tinfo.style {
            base_profile.table.style = st.clone();
        }
        if let Some(ref bc) = tinfo.border_color {
            base_profile.table.border_color = bc.clone();
            base_profile.colors.border = bc.clone();
        }
        if let Some(ref hb) = tinfo.header_bg {
            base_profile.table.header_bg = hb.clone();
            base_profile.colors.table_header_bg = hb.clone();
        }
        if let Some(ref htc) = tinfo.header_text_color {
            base_profile.table.header_text_color = htc.clone();
        }
        if let Some(ref zb) = tinfo.zebra_bg {
            base_profile.table.zebra_bg = zb.clone();
            base_profile.colors.table_zebra_bg = zb.clone();
        }
        base_profile.table.repeat_header = tinfo.repeat_header;
        if let Some(pad) = tinfo.cell_padding_pt {
            base_profile.table.cell_padding_pt = pad;
        }
        if let Some(ref hs) = tinfo.header_spec {
            base_profile.typography.table_header = hs.clone();
        }
        if let Some(ref cs) = tinfo.cell_spec {
            base_profile.typography.table_cell = cs.clone();
        }
        if tinfo.table_count > 0 || tinfo.style.is_some() {
            let scope = if tinfo.table_count > 0 {
                format!("{}个表", tinfo.table_count)
            } else {
                "样式表预设".to_string()
            };
            summary.push(format!(
                "表格风格（{}）：{}，边框 {}，表头底色 {}，内边距 {}pt{}",
                scope,
                base_profile.table.style,
                base_profile.table.border_color,
                base_profile.table.header_bg,
                base_profile.table.cell_padding_pt,
                if base_profile.table.repeat_header {
                    "，跨页重复表头"
                } else {
                    ""
                }
            ));
        }
    }

    // 7b. Pre-inspect referenced images (EMF/WMF, SVG, or oversized) for upfront warnings
    let mut emf_wmf_count = 0usize;
    let mut svg_count = 0usize;
    let mut oversized_img_count = 0usize;
    let mut seen_rids: HashSet<&str> = HashSet::new();
    for el in &parsed_doc.elements {
        if let ParsedBodyElement::Paragraph(p) = el {
            if let Some(ref img) = p.image {
                if !seen_rids.insert(img.rid.as_str()) {
                    continue;
                }
                if let Some(zip_path) = rels.images.get(&img.rid) {
                    if let Some(kind) = unsupported_ext_kind(zip_path) {
                        match kind {
                            ImageClassification::EmfWmf => emf_wmf_count += 1,
                            ImageClassification::Svg => svg_count += 1,
                            _ => {}
                        }
                    } else if let Some((declared_sz, head)) = pkg.peek_image_header(zip_path) {
                        if declared_sz > MAX_IMAGE_ENTRY_BYTES {
                            oversized_img_count += 1;
                        } else {
                            match classify_image(zip_path, &head) {
                                ImageClassification::EmfWmf => emf_wmf_count += 1,
                                ImageClassification::Svg => svg_count += 1,
                                _ => {}
                            }
                        }
                    }
                }
            }
        }
    }
    if emf_wmf_count > 0 {
        warnings.push(format!(
            "文档包含 {} 张 EMF/WMF 矢量图（常见于 Visio/公式对象），Web 预览不支持，导入时将转为占位块",
            emf_wmf_count
        ));
    }
    if svg_count > 0 {
        warnings.push(format!(
            "文档包含 {} 张 SVG 图片，出于安全策略导入时将转为占位块",
            svg_count
        ));
    }
    if oversized_img_count > 0 {
        warnings.push(format!(
            "文档包含 {} 张超出单图 24MB 限制的超大图片，导入时将跳过并保留占位块",
            oversized_img_count
        ));
    }

    // 8. Statistical role inference on non-table body paragraphs
    let paragraphs: Vec<&ParsedParagraph> = parsed_doc
        .elements
        .iter()
        .filter_map(|el| match el {
            ParsedBodyElement::Paragraph(p) => Some(p),
            _ => None,
        })
        .collect();

    let inference = infer_roles(&paragraphs);
    if inference.used_direct_heading_inference {
        warnings.push(
            "文档包含未显式使用 Word 标题样式的直接格式标题，已基于字体/字号/编号自动推断层级，建议核对角色映射"
                .to_string(),
        );
    }
    if inference.has_low_confidence_heading {
        warnings.push("部分推断标题角色置信度偏低，建议在导入前手动确认映射".to_string());
    }

    // Apply inferred clusters onto profile
    let mut numbering_notes = Vec::new();
    let mut applied_roles: HashSet<&str> = HashSet::new();
    let mut detected_patterns: [Option<String>; 4] = [None, None, None, None];
    for cluster in &inference.clusters {
        let role = cluster.suggested_role.as_str();
        if role == "ignore" || applied_roles.contains(role) {
            continue;
        }
        applied_roles.insert(role);
        match role {
            "title" => {
                base_profile.typography.title = cluster.spec.clone();
                summary.push(summarize_spec("主标题", &cluster.spec));
            }
            "subtitle" => {
                base_profile.typography.subtitle = cluster.spec.clone();
                summary.push(summarize_spec("副标题", &cluster.spec));
            }
            "h1" => {
                base_profile.typography.h1 = cluster.spec.clone();
                if let Some(ref pat) = cluster.detected_numbering_pattern {
                    detected_patterns[0] = Some(pat.clone());
                    numbering_notes.push(format!("H1「{}」", pat));
                }
                summary.push(summarize_spec("一级标题", &cluster.spec));
            }
            "h2" => {
                base_profile.typography.h2 = cluster.spec.clone();
                if let Some(ref pat) = cluster.detected_numbering_pattern {
                    detected_patterns[1] = Some(pat.clone());
                    numbering_notes.push(format!("H2「{}」", pat));
                }
                summary.push(summarize_spec("二级标题", &cluster.spec));
            }
            "h3" => {
                base_profile.typography.h3 = cluster.spec.clone();
                if let Some(ref pat) = cluster.detected_numbering_pattern {
                    detected_patterns[2] = Some(pat.clone());
                    numbering_notes.push(format!("H3「{}」", pat));
                }
                summary.push(summarize_spec("三级标题", &cluster.spec));
            }
            "h4" => {
                base_profile.typography.h4 = cluster.spec.clone();
                if let Some(ref pat) = cluster.detected_numbering_pattern {
                    detected_patterns[3] = Some(pat.clone());
                    numbering_notes.push(format!("H4「{}」", pat));
                }
                summary.push(summarize_spec("四级标题", &cluster.spec));
            }
            "body" => {
                base_profile.typography.body = cluster.spec.clone();
                base_profile.colors.text = cluster.spec.color.clone();
                summary.push(summarize_spec("正文", &cluster.spec));
            }
            "quote" => {
                base_profile.typography.quote = cluster.spec.clone();
                if let Some(ref bg) = cluster.spec.background_color {
                    base_profile.colors.callout_bg = bg.clone();
                }
                summary.push(summarize_spec("引文", &cluster.spec));
            }
            "caption" => {
                base_profile.typography.caption = cluster.spec.clone();
                summary.push(summarize_spec("题注", &cluster.spec));
            }
            _ => {}
        }
    }

    let effective_color_roles: HashSet<&str> = if is_dotx || inference.clusters.is_empty() {
        applied_roles
            .iter()
            .copied()
            .chain(prior_heading_color_roles.iter().copied())
            .collect()
    } else {
        applied_roles.clone()
    };
    if let Some(inherit_note) =
        finalize_heading_colors_and_primary(&mut base_profile, &effective_color_roles)
    {
        summary.push(inherit_note);
    }

    // Updated semantics (#18): `numbering.enabled` controls AI/Lint/renumber management
    // (compilation/rendering NEVER auto-injects prefixes). Enable only when a consistent
    // h1 or h2 numbering pattern was detected; leave undetected levels empty (unmanaged).
    let has_consistent_h1_h2 = detected_patterns[0].is_some() || detected_patterns[1].is_some();
    base_profile.numbering.enabled = has_consistent_h1_h2;
    if has_consistent_h1_h2 {
        base_profile.numbering.h1_pattern = detected_patterns[0].clone().unwrap_or_default();
        base_profile.numbering.h2_pattern = detected_patterns[1].clone().unwrap_or_default();
        base_profile.numbering.h3_pattern = detected_patterns[2].clone().unwrap_or_default();
        base_profile.numbering.h4_pattern = detected_patterns[3].clone().unwrap_or_default();
        summary.push(format!(
            "标题编号规范（已启用 AI/Lint/重排管理，编译不自动注入）：{}",
            numbering_notes.join("，")
        ));
    } else if !numbering_notes.is_empty() {
        if let Some(ref p) = detected_patterns[2] {
            base_profile.numbering.h3_pattern = p.clone();
        }
        if let Some(ref p) = detected_patterns[3] {
            base_profile.numbering.h4_pattern = p.clone();
        }
    }

    if summary.is_empty() {
        if prior_any_loaded {
            summary.push(summarize_spec(
                "正文（样式表预设）",
                &base_profile.typography.body,
            ));
        } else {
            summary.push("未检测到显式样式表或正文段落，已保留基准模板配置".to_string());
        }
    }

    // Preserve the ordinary conversion diagnostic's dominant heading style per cluster.
    let mut frequencies = HashMap::new();
    let mut heading_samples: HashMap<String, Vec<String>> = HashMap::new();
    for p in &paragraphs {
        let trimmed = p.text.trim();
        if trimmed.is_empty() || p.is_toc_entry {
            continue;
        }
        if let Some(cid) = inference.para_to_cluster.get(&p.para_index) {
            if let Some(role) = inference.cluster_roles.get(cid) {
                if matches!(role.as_str(), "h1" | "h2" | "h3" | "h4") {
                    let vote = frequencies
                        .entry((role, cid, p.p_style_id.as_deref()))
                        .or_insert((0usize, p.para_index, p.p_style_name.as_deref()));
                    vote.0 += 1;
                    heading_samples
                        .entry(role.clone())
                        .or_default()
                        .push(trimmed.to_string());
                }
            }
        }
    }

    let mut dn_role_map = build_role_map_from_styles(&styles);
    for (role, id) in [
        ("h1", &mut dn_role_map.h1),
        ("h2", &mut dn_role_map.h2),
        ("h3", &mut dn_role_map.h3),
        ("h4", &mut dn_role_map.h4),
    ] {
        if let Some(((_, _, Some(sid)), (_, _, name))) = frequencies
            .iter()
            .filter(|((candidate, _, _), _)| candidate.as_str() == role)
            .max_by_key(|(_, (count, first, _))| (*count, std::cmp::Reverse(*first)))
        {
            if !is_default_body_style(sid, *name, styles.default_para_style_id.as_deref()) {
                *id = Some((*sid).to_string());
            }
        }
    }
    let double_numbering = detect_double_heading_numbering_with_samples(
        &styles,
        &numbering,
        &dn_role_map,
        Some(HeadingSamples::ByRole(&heading_samples)),
        Some(&base_profile.numbering),
    );

    Ok(DocxStyleAnalysis {
        profile: base_profile,
        summary,
        clusters: inference.clusters,
        warnings,
        double_numbering: Some(double_numbering),
    })
}

fn is_default_body_style(
    sid: &str,
    sname: Option<&str>,
    default_para_style_id: Option<&str>,
) -> bool {
    if default_para_style_id == Some(sid) {
        return true;
    }
    let norm_sid = normalize_style_name(sid);
    let norm_name = sname.map(normalize_style_name).unwrap_or_default();
    matches!(norm_name.as_str(), "normal" | "正文" | "standard")
        || matches!(norm_sid.as_str(), "normal" | "正文" | "standard")
}
