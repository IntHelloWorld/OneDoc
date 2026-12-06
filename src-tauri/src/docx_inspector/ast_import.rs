use super::doc_parser::parse_document_xml;
use super::image_import::{
    classify_image, clean_delta_align, clean_delta_runs, expand_table_row,
    is_unnumbered_heading_title, unsupported_ext_kind, BlockIdAlloc, ImageClassification,
    LoadedImage,
};
use super::numbering_parse::{parse_numbering_xml, split_numbering_prefix, ParsedNumberingDef};
use super::outline::{ParsedBodyElement, ParsedParagraph};
use super::role_assign::infer_roles;
use super::style_profile::resolve_effective_role_map;
use super::styles_xml::{parse_styles_xml, ParsedStylesSheet};
use super::theme::{parse_theme_xml, ThemeInfo};
use crate::models::{DocBlock, DocDocument, TextRun};
use crate::ooxml::package::{parse_document_rels, DocumentRels, DocxPackage, ImageReadOutcome};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use std::collections::HashMap;
use std::path::Path;
use uuid::Uuid;
pub fn import_docx_to_ast_with_mapping(
    path: &str,
    style_profile_id: &str,
    role_overrides: Option<&HashMap<String, String>>,
) -> Result<DocDocument, String> {
    let mut pkg = DocxPackage::open(path)?;

    // 1. Read ALL XML parts FIRST under dedicated XML budget (images never starve XML!)
    let rels = match pkg.read_xml("word/_rels/document.xml.rels")? {
        Some(xml) => parse_document_rels(&xml),
        None => DocumentRels::default(),
    };

    let theme_path = rels
        .theme_path
        .as_deref()
        .unwrap_or("word/theme/theme1.xml");
    let theme = match pkg.read_xml(theme_path)? {
        Some(xml) => parse_theme_xml(&xml),
        None => ThemeInfo::default(),
    };

    let mut referenced_theme = false;
    let styles_path = rels.styles_path.as_deref().unwrap_or("word/styles.xml");
    let styles = match pkg.read_xml(styles_path)? {
        Some(xml) => parse_styles_xml(&xml, &theme, &mut referenced_theme),
        None => ParsedStylesSheet {
            para_styles: HashMap::new(),
            default_para_style_id: None,
            table_styles: HashMap::new(),
            default_table_style_id: None,
        },
    };

    let numbering_path = rels
        .numbering_path
        .as_deref()
        .unwrap_or("word/numbering.xml");
    let numbering = match pkg.read_xml(numbering_path)? {
        Some(xml) => parse_numbering_xml(&xml),
        None => ParsedNumberingDef::default(),
    };

    let doc_xml = pkg
        .read_xml("word/document.xml")?
        .ok_or_else(|| "文件中缺少 word/document.xml".to_string())?;
    let parsed_doc =
        parse_document_xml(&doc_xml, &styles, &numbering, &theme, &mut referenced_theme)?;

    // 2. Load ONLY images actually referenced by body paragraphs under independent image budget.
    // Oversized, EMF/WMF, or SVG images degrade to placeholder blocks instead of failing import.
    let mut loaded_images: HashMap<String, LoadedImage> = HashMap::new();
    for elem in &parsed_doc.elements {
        if let ParsedBodyElement::Paragraph(p) = elem {
            if let Some(ref img) = p.image {
                if loaded_images.contains_key(&img.rid) {
                    continue;
                }
                let loaded = match rels.images.get(&img.rid) {
                    None => LoadedImage::Placeholder {
                        reason: "图片资源缺失未导入".to_string(),
                    },
                    Some(zip_path) => match unsupported_ext_kind(zip_path) {
                        Some(ImageClassification::EmfWmf) => LoadedImage::Placeholder {
                            reason: "EMF/WMF 矢量图暂不支持，未导入".to_string(),
                        },
                        Some(ImageClassification::Svg) => LoadedImage::Placeholder {
                            reason: "SVG 图片出于安全策略未导入".to_string(),
                        },
                        _ => match pkg.read_image_bytes(zip_path) {
                            ImageReadOutcome::Ok(bytes) => match classify_image(zip_path, &bytes) {
                                ImageClassification::Raster(mime) => {
                                    let b64 = STANDARD.encode(&bytes);
                                    LoadedImage::DataUri(format!("data:{};base64,{}", mime, b64))
                                }
                                ImageClassification::EmfWmf => LoadedImage::Placeholder {
                                    reason: "EMF/WMF 矢量图暂不支持，未导入".to_string(),
                                },
                                ImageClassification::Svg => LoadedImage::Placeholder {
                                    reason: "SVG 图片出于安全策略未导入".to_string(),
                                },
                                ImageClassification::Unknown => LoadedImage::Placeholder {
                                    reason: "不支持的图片格式未导入".to_string(),
                                },
                            },
                            ImageReadOutcome::TooLarge(msg) => {
                                LoadedImage::Placeholder { reason: msg }
                            }
                            ImageReadOutcome::Missing | ImageReadOutcome::ReadError => {
                                LoadedImage::Placeholder {
                                    reason: "图片读取失败未导入".to_string(),
                                }
                            }
                        },
                    },
                };
                loaded_images.insert(img.rid.clone(), loaded);
            }
        }
    }

    let paragraphs: Vec<&ParsedParagraph> = parsed_doc
        .elements
        .iter()
        .filter_map(|el| match el {
            ParsedBodyElement::Paragraph(p) => Some(p),
            _ => None,
        })
        .collect();
    let inference = infer_roles(&paragraphs);
    let (role_map, _, _) = resolve_effective_role_map(&inference.clusters, role_overrides);

    let title_fallback = Path::new(path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("导入的文档")
        .to_string();

    let mut id_alloc = BlockIdAlloc::default();
    let mut blocks: Vec<DocBlock> = Vec::new();
    let mut seen_title = false;
    let mut pending_table_caption: Option<(String, Vec<TextRun>, Option<String>)> = None;

    for (el_idx, elem) in parsed_doc.elements.iter().enumerate() {
        match elem {
            ParsedBodyElement::Table(tbl) => {
                let mut rows: Vec<Vec<String>> = tbl
                    .rows
                    .iter()
                    .map(expand_table_row)
                    .filter(|r| !r.is_empty())
                    .collect();
                if !rows.is_empty() {
                    let headers = rows.remove(0);
                    let target_cols = headers.len().max(1);
                    // Normalize every body row to header column count so merged cells never misalign columns
                    for row in &mut rows {
                        if row.len() < target_cols {
                            row.resize(target_cols, String::new());
                        } else if row.len() > target_cols {
                            row.truncate(target_cols);
                        }
                    }
                    blocks.push(DocBlock::Table {
                        id: id_alloc.next("t"),
                        caption: pending_table_caption.take().map(|(text, _, _)| text),
                        headers,
                        rows,
                        col_widths: None,
                        col_aligns: None,
                        header_runs: None,
                        row_runs: None,
                    });
                } else {
                    pending_table_caption = None;
                }
            }
            ParsedBodyElement::Paragraph(p) => {
                if p.is_toc_entry {
                    continue;
                }

                let img_align = p
                    .direct_align
                    .as_deref()
                    .filter(|a| !a.eq_ignore_ascii_case("center"))
                    .map(str::to_string);

                if let Some(ref img) = p.image {
                    if let Some(loaded) = loaded_images.get(&img.rid) {
                        match loaded {
                            LoadedImage::DataUri(data_uri) => {
                                blocks.push(DocBlock::Image {
                                    id: id_alloc.next("img"),
                                    src: data_uri.clone(),
                                    alt: img.alt.clone(),
                                    caption: None,
                                    width_mm: img.width_mm,
                                    align: img_align.clone(),
                                });
                            }
                            LoadedImage::Placeholder { reason } => {
                                let alt_label = match img.alt.as_deref().map(str::trim) {
                                    Some(orig) if !orig.is_empty() => {
                                        format!("{}（{}）", orig, reason)
                                    }
                                    _ => reason.clone(),
                                };
                                blocks.push(DocBlock::Image {
                                    id: id_alloc.next("img"),
                                    src: String::new(),
                                    alt: Some(alt_label),
                                    caption: None,
                                    width_mm: img.width_mm,
                                    align: img_align,
                                });
                            }
                        }
                    }
                }

                if p.is_page_break && p.runs.is_empty() {
                    blocks.push(DocBlock::PageBreak {
                        id: id_alloc.next("pb"),
                    });
                    continue;
                }
                if p.text.is_empty() {
                    continue;
                }

                let cluster_id = inference.para_to_cluster.get(&p.para_index);
                let overridden_role = role_overrides
                    .and_then(|ov| cluster_id.and_then(|cid| ov.get(cid)))
                    .map(|s| s.as_str());
                let effective_role = overridden_role
                    .or_else(|| {
                        cluster_id
                            .and_then(|cid| inference.cluster_roles.get(cid))
                            .map(|s| s.as_str())
                    })
                    .unwrap_or("body");

                let role_spec = role_map
                    .get(effective_role)
                    .or_else(|| role_map.get("body"))
                    .map(|c| &c.spec);

                if effective_role == "caption" {
                    let next_is_table = matches!(
                        parsed_doc.elements.get(el_idx + 1),
                        Some(ParsedBodyElement::Table(_))
                    );
                    if !p.text.starts_with('表')
                        && !p.text.to_ascii_lowercase().starts_with("table")
                    {
                        if let Some(DocBlock::Image { caption, .. }) = blocks.last_mut() {
                            if caption.is_none() {
                                *caption = Some(p.text.clone());
                                continue;
                            }
                        }
                    }
                    let cap_target_align = role_map
                        .get("caption")
                        .map(|c| c.spec.align.as_str())
                        .unwrap_or("center");
                    let cap_target_color = role_map
                        .get("caption")
                        .map(|c| c.spec.color.as_str())
                        .unwrap_or("#000000");
                    let cap_runs = clean_delta_runs(&p.runs, cap_target_color);
                    let cap_align =
                        clean_delta_align(p.direct_align.as_deref(), Some(cap_target_align));
                    if next_is_table {
                        pending_table_caption = Some((p.text.clone(), cap_runs, cap_align));
                        continue;
                    }
                    blocks.push(DocBlock::Paragraph {
                        id: id_alloc.next("p"),
                        runs: cap_runs,
                        indent: Some(false),
                        align: cap_align,
                    });
                    continue;
                }

                // Clear dangling pending_table_caption if a non-table paragraph appears
                if let Some((_, dangling_runs, dangling_align)) = pending_table_caption.take() {
                    blocks.push(DocBlock::Paragraph {
                        id: id_alloc.next("p"),
                        runs: dangling_runs,
                        indent: Some(false),
                        align: dangling_align,
                    });
                }

                match effective_role {
                    "title" if !seen_title || overridden_role == Some("title") => {
                        seen_title = true;
                        blocks.push(DocBlock::Title {
                            id: id_alloc.next("ttl"),
                            text: p.text.clone(),
                        });
                    }
                    "subtitle" => {
                        blocks.push(DocBlock::Subtitle {
                            id: id_alloc.next("sub"),
                            text: p.text.clone(),
                        });
                    }
                    "h1" | "h2" | "h3" | "h4" => {
                        let lvl = match effective_role {
                            "h1" => 1,
                            "h2" => 2,
                            "h3" => 3,
                            _ => 4,
                        };
                        let split = split_numbering_prefix(&p.text);
                        let has_source_numbering = split.is_some() || p.prefix_kind.is_some();
                        let (num_prefix, pure_text) = match split {
                            Some((_, pref, rest)) => (Some(pref), rest),
                            None => (None, p.text.clone()),
                        };
                        let numbered = if num_prefix.is_some() {
                            Some(true)
                        } else if !has_source_numbering && is_unnumbered_heading_title(&pure_text) {
                            Some(false)
                        } else {
                            None
                        };
                        blocks.push(DocBlock::Heading {
                            id: id_alloc.next("s"),
                            level: lvl,
                            text: pure_text,
                            num_prefix,
                            numbered,
                        });
                    }
                    "quote" => {
                        blocks.push(DocBlock::Quote {
                            id: id_alloc.next("q"),
                            title: None,
                            text: p.text.clone(),
                            variant: None,
                        });
                    }
                    _ => {
                        let body_color = role_spec.map(|s| s.color.as_str()).unwrap_or("#000000");
                        let cleaned_runs = clean_delta_runs(&p.runs, body_color);
                        if p.is_list_item && overridden_role.is_none() {
                            if let Some(DocBlock::List { ordered, items, .. }) = blocks.last_mut() {
                                if *ordered == p.list_ordered {
                                    items.push(cleaned_runs);
                                    continue;
                                }
                            }
                            blocks.push(DocBlock::List {
                                id: id_alloc.next("l"),
                                ordered: p.list_ordered,
                                items: vec![cleaned_runs],
                            });
                        } else {
                            let target_align = role_spec.map(|s| s.align.as_str());
                            blocks.push(DocBlock::Paragraph {
                                id: id_alloc.next("p"),
                                runs: cleaned_runs,
                                indent: None,
                                align: clean_delta_align(p.direct_align.as_deref(), target_align),
                            });
                        }
                    }
                }
            }
        }
    }

    if let Some((_, dangling_runs, dangling_align)) = pending_table_caption.take() {
        blocks.push(DocBlock::Paragraph {
            id: id_alloc.next("p"),
            runs: dangling_runs,
            indent: Some(false),
            align: dangling_align,
        });
    }

    let doc_title = blocks
        .iter()
        .find_map(|b| match b {
            DocBlock::Title { text, .. } => Some(text.clone()),
            _ => None,
        })
        .unwrap_or(title_fallback);

    Ok(DocDocument {
        id: format!("doc-{}", &Uuid::new_v4().to_string()[..8]),
        title: doc_title,
        style_profile_id: style_profile_id.to_string(),
        blocks,
        fields: None,
        updated_at: String::new(),
    })
}

pub fn extract_docx_text(path: &str) -> Result<String, String> {
    let doc = import_docx_to_ast_with_mapping(path, "default", None)?;
    let mut out = Vec::new();
    for block in doc.blocks {
        match block {
            DocBlock::Title { text, .. } => out.push(format!("# {}", text)),
            DocBlock::Subtitle { text, .. } => out.push(text),
            DocBlock::Heading {
                level,
                text,
                num_prefix,
                ..
            } => out.push(format!(
                "{} {}{}",
                "#".repeat(level as usize),
                num_prefix.as_deref().unwrap_or(""),
                text
            )),
            DocBlock::Paragraph { runs, .. } => {
                let s: String = runs.into_iter().map(|r| r.text).collect();
                out.push(s);
            }
            DocBlock::Quote { text, .. } => out.push(format!("> {}", text)),
            DocBlock::Table { headers, rows, .. } => {
                out.push(format!("| {} |", headers.join(" | ")));
                for r in rows {
                    out.push(format!("| {} |", r.join(" | ")));
                }
            }
            DocBlock::CodeBlock { code, .. } => out.push(code),
            DocBlock::List { items, .. } => {
                for item in items {
                    let s: String = item.into_iter().map(|r| r.text).collect();
                    out.push(format!("- {}", s));
                }
            }
            DocBlock::Image {
                alt, caption, src, ..
            } => {
                let label = caption
                    .as_deref()
                    .or(alt.as_deref())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| {
                        if src.starts_with("data:") {
                            "embedded-image"
                        } else {
                            src.as_str()
                        }
                    });
                out.push(format!("[图片: {}]", label));
            }
            DocBlock::Toc { title, .. } => {
                out.push(title.unwrap_or_else(|| "目录".to_string()));
            }
            DocBlock::SectionBreak { label, .. } => {
                if let Some(l) = label {
                    if !l.trim().is_empty() {
                        out.push(format!("--- {} ---", l));
                    }
                }
            }
            DocBlock::Divider { .. } | DocBlock::PageBreak { .. } => {}
        }
    }
    Ok(out.join("\n\n"))
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------
