use super::doc_parser::parse_document_xml;
use super::double_numbering::{detect_double_heading_numbering_with_samples, HeadingSamples};
use super::image_import::{
    classify_image, clean_delta_align, clean_delta_runs, is_unnumbered_heading_title,
    unsupported_ext_kind, BlockIdAlloc, ImageClassification, LoadedImage,
};
use super::numbering_parse::{parse_numbering_xml, split_numbering_prefix, ParsedNumberingDef};
use super::outline::{ParsedBodyElement, ParsedParagraph};
use super::role_assign::{infer_roles, studio_content_roles};
use super::style_profile::resolve_effective_role_map;
use super::styles_xml::{parse_styles_xml, ParsedStylesSheet};
use super::theme::{parse_theme_xml, ThemeInfo};
use crate::models::{
    DocBlock, DocDocument, DotxRoleMap, DoubleNumberingReport, StyleProfile, TextRun,
};
use crate::ooxml::package::{parse_document_rels, DocumentRels, DocxPackage, ImageReadOutcome};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use std::collections::{HashMap, HashSet};
use std::path::Path;
use uuid::Uuid;

pub(super) struct ImageFallbackTrace {
    pub block_id: Option<String>,
    pub category: &'static str,
    pub code: &'static str,
    pub message: String,
    pub el_idx: usize,
}

pub(super) struct ImportedDocxTrace {
    pub inline_losses: super::inline_loss::InlineLosses,
    pub doc: DocDocument,
    pub doc_xml: String,
    pub elem_count: usize,
    pub block_to_elem: Vec<(String, &'static str, Option<String>, usize)>,
    pub grid_table_elems: Vec<usize>,
    pub unsupported_table_elems: Vec<(usize, String)>,
    pub uneven_table_elems: HashSet<usize>,
    pub elem_to_block_id: HashMap<usize, String>,
    pub image_fallbacks: Vec<ImageFallbackTrace>,
    pub toc_entry_count: usize,
    pub double_numbering: Option<DoubleNumberingReport>,
    pub elem_text_preview: HashMap<usize, String>,
    pub elem_is_table: HashSet<usize>,
}

fn block_summary_info(block: &DocBlock) -> (&str, &'static str, Option<String>) {
    match block {
        DocBlock::Title { id, text } => (id.as_str(), "title", Some(text.clone())),
        DocBlock::Subtitle { id, text } => (id.as_str(), "subtitle", Some(text.clone())),
        DocBlock::Heading { id, text, .. } => (id.as_str(), "heading", Some(text.clone())),
        DocBlock::Paragraph { id, runs, .. } => {
            let joined: String = runs.iter().map(|r| r.text.as_str()).collect();
            let preview = joined.trim();
            (
                id.as_str(),
                "paragraph",
                (!preview.is_empty()).then(|| preview.chars().take(48).collect()),
            )
        }
        DocBlock::List { id, items, .. } => {
            let first = items
                .first()
                .map(|r| r.iter().map(|x| x.text.as_str()).collect::<String>())
                .unwrap_or_default();
            (
                id.as_str(),
                "list",
                (!first.trim().is_empty()).then(|| first.trim().chars().take(48).collect()),
            )
        }
        DocBlock::Quote { id, text, .. } => (
            id.as_str(),
            "quote",
            (!text.trim().is_empty()).then(|| text.trim().chars().take(48).collect()),
        ),
        DocBlock::CodeBlock { id, language, .. } => (id.as_str(), "code_block", language.clone()),
        DocBlock::Table {
            id,
            caption,
            headers,
            ..
        } => (
            id.as_str(),
            "table",
            caption
                .clone()
                .or_else(|| (!headers.is_empty()).then(|| headers.join(" / "))),
        ),
        DocBlock::Divider { id, .. } => (id.as_str(), "divider", None),
        DocBlock::PageBreak { id } => (id.as_str(), "page_break", None),
        DocBlock::Image {
            id, caption, alt, ..
        } => (
            id.as_str(),
            "image",
            caption.clone().or_else(|| alt.clone()),
        ),
        DocBlock::Toc { id, title, .. } => (id.as_str(), "toc", title.clone()),
        DocBlock::SectionBreak { id, label, .. } => (id.as_str(), "section_break", label.clone()),
    }
}

pub fn import_docx_to_ast_with_mapping(
    path: &str,
    style_profile_id: &str,
    role_overrides: Option<&HashMap<String, String>>,
) -> Result<DocDocument, String> {
    import_docx_for_conversion(path, style_profile_id, role_overrides).map(|(doc, _)| doc)
}

pub fn import_docx_for_conversion(
    path: &str,
    style_profile_id: &str,
    role_overrides: Option<&HashMap<String, String>>,
) -> Result<(DocDocument, Vec<String>), String> {
    let trace =
        import_docx_with_trace(path, style_profile_id, ImportRoles::Convert(role_overrides))?;
    let warnings = trace
        .inline_losses
        .diagnostics()
        .map(|d| d.message)
        .collect();
    Ok((trace.doc, warnings))
}

pub(super) enum ImportRoles<'a> {
    Convert(Option<&'a HashMap<String, String>>),
    Studio {
        profile: &'a StyleProfile,
        role_map: &'a DotxRoleMap,
    },
}

pub(super) fn import_docx_with_trace(
    path: &str,
    style_profile_id: &str,
    roles: ImportRoles<'_>,
) -> Result<ImportedDocxTrace, String> {
    let mut pkg = DocxPackage::open(path)?;

    // 1. Read ALL XML parts FIRST under dedicated XML budget (images never starve XML!)
    let rels_xml = pkg.read_xml("word/_rels/document.xml.rels")?;
    let rels = match rels_xml.as_deref() {
        Some(xml) => parse_document_rels(xml),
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

    // 2. Load ONLY images actually referenced by body paragraphs under independent image budget.
    // Oversized, EMF/WMF, or SVG images degrade to placeholder blocks instead of failing import.
    let mut loaded_images: HashMap<String, (LoadedImage, &'static str)> = HashMap::new();
    for elem in &parsed_doc.elements {
        if let ParsedBodyElement::Paragraph(p) = elem {
            if let Some(ref img) = p.image {
                if loaded_images.contains_key(&img.rid) {
                    continue;
                }
                let loaded = match rels.images.get(&img.rid) {
                    None => (
                        LoadedImage::Placeholder {
                            reason: "图片资源缺失未导入".to_string(),
                        },
                        "MISSING_IMAGE_RESOURCE",
                    ),
                    Some(zip_path) => match unsupported_ext_kind(zip_path) {
                        Some(ImageClassification::EmfWmf) => (
                            LoadedImage::Placeholder {
                                reason: "EMF/WMF 矢量图暂不支持，未导入".to_string(),
                            },
                            "UNSUPPORTED_VECTOR_EMF_WMF",
                        ),
                        Some(ImageClassification::Svg) => (
                            LoadedImage::Placeholder {
                                reason: "SVG 图片出于安全策略未导入".to_string(),
                            },
                            "UNSUPPORTED_SVG_IMAGE",
                        ),
                        _ => match pkg.read_image_bytes(zip_path) {
                            ImageReadOutcome::Ok(bytes) => match classify_image(zip_path, &bytes) {
                                ImageClassification::Raster(mime) => (
                                    LoadedImage::DataUri(format!(
                                        "data:{};base64,{}",
                                        mime,
                                        STANDARD.encode(&bytes)
                                    )),
                                    "",
                                ),
                                ImageClassification::EmfWmf => (
                                    LoadedImage::Placeholder {
                                        reason: "EMF/WMF 矢量图暂不支持，未导入".to_string(),
                                    },
                                    "UNSUPPORTED_VECTOR_EMF_WMF",
                                ),
                                ImageClassification::Svg => (
                                    LoadedImage::Placeholder {
                                        reason: "SVG 图片出于安全策略未导入".to_string(),
                                    },
                                    "UNSUPPORTED_SVG_IMAGE",
                                ),
                                ImageClassification::Unknown => (
                                    LoadedImage::Placeholder {
                                        reason: "不支持的图片格式未导入".to_string(),
                                    },
                                    "UNSUPPORTED_IMAGE_FORMAT",
                                ),
                            },
                            ImageReadOutcome::TooLarge(msg) => (
                                LoadedImage::Placeholder { reason: msg },
                                "OVERSIZED_IMAGE_FALLBACK",
                            ),
                            ImageReadOutcome::Missing | ImageReadOutcome::ReadError => (
                                LoadedImage::Placeholder {
                                    reason: "图片读取失败未导入".to_string(),
                                },
                                "MISSING_IMAGE_RESOURCE",
                            ),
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
    let is_studio = matches!(roles, ImportRoles::Studio { .. });
    let (inference, role_overrides, bindings, double_numbering) = match roles {
        ImportRoles::Convert(overrides) => {
            (infer_roles(&paragraphs), overrides, HashMap::new(), None)
        }
        ImportRoles::Studio { profile, role_map } => {
            // Index literal samples by native style only. Diagnostics cannot assign Studio roles.
            let mut samples: HashMap<String, Vec<String>> = HashMap::new();
            for p in &paragraphs {
                if let Some(sid) = &p.p_style_id {
                    if !p.is_toc_entry && !p.text.trim().is_empty() {
                        samples
                            .entry(sid.clone())
                            .or_default()
                            .push(p.text.trim().to_owned());
                    }
                }
            }
            let report = detect_double_heading_numbering_with_samples(
                &styles,
                &numbering,
                role_map,
                Some(HeadingSamples::ByStyle(&samples)),
                Some(&profile.numbering),
            );
            (
                Default::default(),
                None,
                studio_content_roles(role_map),
                Some(report),
            )
        }
    };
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
    let mut elem_to_block_id: HashMap<usize, String> = HashMap::new();
    let mut grid_table_elems = Vec::new();
    let mut unsupported_table_elems = Vec::new();
    let mut uneven_table_elems: HashSet<usize> = HashSet::new();
    let mut image_fallbacks: Vec<ImageFallbackTrace> = Vec::new();
    let mut toc_entry_count = 0usize;
    let mut elem_text_preview: HashMap<usize, String> = HashMap::new();
    let mut elem_is_table: HashSet<usize> = HashSet::new();

    for (el_idx, elem) in parsed_doc.elements.iter().enumerate() {
        match elem {
            ParsedBodyElement::Table(tbl) => {
                elem_is_table.insert(el_idx);
                let imported = match super::table_import::import_table(tbl) {
                    Ok(table) => table,
                    Err(reason) if is_studio => {
                        // This is a source review, before the user chooses fixed zones.
                        // Never substitute a partial grid for the original native table.
                        unsupported_table_elems.push((el_idx, reason));
                        if let Some((_, runs, align)) = pending_table_caption.take() {
                            let id = id_alloc.next("p");
                            elem_to_block_id.insert(el_idx - 1, id.clone());
                            blocks.push(DocBlock::Paragraph {
                                artwork: None,
                                id,
                                layout_ref: None,
                                runs,
                                indent: Some(false),
                                align,
                            });
                        }
                        continue;
                    }
                    Err(reason) => {
                        return Err(format!(
                            "第 {} 个表格无法导入：{reason}",
                            elem_is_table.len()
                        ))
                    }
                };
                if imported.grid.is_some() {
                    grid_table_elems.push(el_idx);
                } else if tbl
                    .rows
                    .iter()
                    .any(|row| row.cells.len() != imported.headers.len())
                {
                    uneven_table_elems.insert(el_idx);
                }
                let bid = id_alloc.next("t");
                elem_to_block_id.insert(el_idx, bid.clone());
                let caption = pending_table_caption.take().map(|(text, _, _)| text);
                blocks.push(imported.into_block(bid, caption));
            }
            ParsedBodyElement::Paragraph(p) => {
                if !p.text.trim().is_empty() {
                    elem_text_preview.insert(el_idx, p.text.trim().to_string());
                }
                if p.is_toc_entry {
                    toc_entry_count += 1;
                    continue;
                }

                let img_align = p
                    .direct_align
                    .as_deref()
                    .filter(|a| !a.eq_ignore_ascii_case("center"))
                    .map(str::to_string);

                if let Some(ref img) = p.image {
                    if let Some((loaded, code)) = loaded_images.get(&img.rid) {
                        match loaded {
                            LoadedImage::DataUri(data_uri) => {
                                let bid = id_alloc.next("img");
                                elem_to_block_id
                                    .entry(el_idx)
                                    .or_insert_with(|| bid.clone());
                                blocks.push(DocBlock::Image {
                                    id: bid,
                                    src: data_uri.clone(),
                                    alt: img.alt.clone(),
                                    caption: None,
                                    width_mm: img.width_mm,
                                    layout: None,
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
                                let bid = id_alloc.next("img");
                                elem_to_block_id
                                    .entry(el_idx)
                                    .or_insert_with(|| bid.clone());
                                image_fallbacks.push(ImageFallbackTrace {
                                    block_id: Some(bid.clone()),
                                    category: "image_fallback",
                                    code,
                                    message: reason.clone(),
                                    el_idx,
                                });
                                blocks.push(DocBlock::Image {
                                    id: bid,
                                    src: String::new(),
                                    alt: Some(alt_label),
                                    caption: None,
                                    width_mm: img.width_mm,
                                    layout: None,
                                    align: img_align,
                                });
                            }
                        }
                    }
                }

                if p.is_page_break && p.runs.is_empty() {
                    let bid = id_alloc.next("pb");
                    elem_to_block_id
                        .entry(el_idx)
                        .or_insert_with(|| bid.clone());
                    blocks.push(DocBlock::PageBreak { id: bid });
                    continue;
                }
                if p.text.is_empty() {
                    continue;
                }

                let cluster_id = inference.para_to_cluster.get(&p.para_index);
                let overridden_role = role_overrides
                    .and_then(|ov| cluster_id.and_then(|cid| ov.get(cid)))
                    .map(|s| s.as_str());
                let explicit_role = p
                    .p_style_id
                    .as_deref()
                    .and_then(|id| bindings.get(id).copied());
                let effective_role = explicit_role
                    .or(overridden_role)
                    .or_else(|| {
                        cluster_id
                            .and_then(|cid| inference.cluster_roles.get(cid))
                            .map(|s| s.as_str())
                    })
                    .unwrap_or("body");

                // Text-only headings, quotes and captions cannot carry a
                // typed expression. Preserve the ordered runs in a paragraph
                // or list even when the role was inferred from the first line.
                let effective_role = if p.imports_math() {
                    "body"
                } else {
                    effective_role
                };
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
                    let bid = id_alloc.next("p");
                    elem_to_block_id
                        .entry(el_idx)
                        .or_insert_with(|| bid.clone());
                    blocks.push(DocBlock::Paragraph {
                        artwork: None,
                        id: bid,
                        layout_ref: None,
                        runs: cap_runs,
                        indent: Some(false),
                        align: cap_align,
                    });
                    continue;
                }

                // Clear dangling pending_table_caption if a non-table paragraph appears
                if let Some((_, dangling_runs, dangling_align)) = pending_table_caption.take() {
                    blocks.push(DocBlock::Paragraph {
                        artwork: None,
                        id: id_alloc.next("p"),
                        layout_ref: None,
                        runs: dangling_runs,
                        indent: Some(false),
                        align: dangling_align,
                    });
                }

                match effective_role {
                    "title"
                        if !seen_title || explicit_role.or(overridden_role) == Some("title") =>
                    {
                        seen_title = true;
                        let bid = id_alloc.next("ttl");
                        elem_to_block_id
                            .entry(el_idx)
                            .or_insert_with(|| bid.clone());
                        blocks.push(DocBlock::Title {
                            id: bid,
                            text: p.text.clone(),
                        });
                    }
                    "subtitle" => {
                        let bid = id_alloc.next("sub");
                        elem_to_block_id
                            .entry(el_idx)
                            .or_insert_with(|| bid.clone());
                        blocks.push(DocBlock::Subtitle {
                            id: bid,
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
                        let bid = id_alloc.next("s");
                        elem_to_block_id
                            .entry(el_idx)
                            .or_insert_with(|| bid.clone());
                        // The effective color is an aggregate of these runs. Comparing
                        // against it would erase a single explicitly colored fragment.
                        let raw: String = p.runs.iter().map(|r| r.text.as_str()).collect();
                        let end = raw.trim_end().len();
                        let start = raw
                            .trim_end()
                            .strip_suffix(&pure_text)
                            .ok_or("标题文字与源片段不一致")?
                            .len();
                        let runs = crate::models::slice_heading_runs(&p.runs, start..end);
                        blocks.push(DocBlock::Heading {
                            runs,
                            id: bid,
                            level: lvl,
                            text: pure_text,
                            num_prefix,
                            layout_ref: None,
                            numbered,
                        });
                    }
                    "quote" => {
                        let bid = id_alloc.next("q");
                        elem_to_block_id
                            .entry(el_idx)
                            .or_insert_with(|| bid.clone());
                        blocks.push(DocBlock::Quote {
                            id: bid,
                            title: None,
                            text: p.text.clone(),
                            variant: None,
                        });
                    }
                    _ => {
                        let body_color = role_spec.map(|s| s.color.as_str()).unwrap_or("#000000");
                        let cleaned_runs = clean_delta_runs(&p.runs, body_color);
                        if p.is_list_item && overridden_role.is_none() {
                            if let Some(DocBlock::List { id, ordered, items }) = blocks.last_mut() {
                                if *ordered == p.list_ordered {
                                    elem_to_block_id.entry(el_idx).or_insert_with(|| id.clone());
                                    items.push(cleaned_runs);
                                    continue;
                                }
                            }
                            let bid = id_alloc.next("l");
                            elem_to_block_id
                                .entry(el_idx)
                                .or_insert_with(|| bid.clone());
                            blocks.push(DocBlock::List {
                                id: bid,
                                ordered: p.list_ordered,
                                items: vec![cleaned_runs],
                            });
                        } else {
                            let target_align = role_spec.map(|s| s.align.as_str());
                            let bid = id_alloc.next("p");
                            elem_to_block_id
                                .entry(el_idx)
                                .or_insert_with(|| bid.clone());
                            blocks.push(DocBlock::Paragraph {
                                artwork: None,
                                id: bid,
                                layout_ref: None,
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
            artwork: None,
            id: id_alloc.next("p"),
            layout_ref: None,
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

    let block_meta: HashMap<String, (&'static str, Option<String>)> = blocks
        .iter()
        .map(|b| {
            let (bid, bt, lbl) = block_summary_info(b);
            (bid.to_string(), (bt, lbl))
        })
        .collect();
    let mut block_to_elem: Vec<(String, &'static str, Option<String>, usize)> = Vec::new();
    let mut sorted_links: Vec<(usize, String)> = elem_to_block_id
        .iter()
        .map(|(&k, v)| (k, v.clone()))
        .collect();
    sorted_links.sort_by_key(|(el_idx, _)| *el_idx);
    for (el_idx, bid) in sorted_links {
        if let Some((bt, lbl)) = block_meta.get(&bid) {
            block_to_elem.push((bid, *bt, lbl.clone(), el_idx));
        }
    }

    let doc = DocDocument {
        id: format!("doc-{}", &Uuid::new_v4().to_string()[..8]),
        title: doc_title,
        style_profile_id: style_profile_id.to_string(),
        blocks,
        fields: None,
        updated_at: String::new(),
    };

    Ok(ImportedDocxTrace {
        inline_losses: parsed_doc.inline_losses,
        doc,
        doc_xml,
        elem_count: parsed_doc.elements.len(),
        block_to_elem,
        grid_table_elems,
        unsupported_table_elems,
        uneven_table_elems,
        elem_to_block_id,
        image_fallbacks,
        toc_entry_count,
        double_numbering,
        elem_text_preview,
        elem_is_table,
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
