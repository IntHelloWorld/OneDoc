//! Explicit, all-or-nothing conversion of an ordinary body or a reviewed
//! set of intervals. Native gaps never enter the converter or consume layout IDs.
mod evidence;
mod run_switches;
mod table;
#[cfg(test)]
mod tests;

use super::doc_parser::parse_document_xml;
use super::equation_import::EquationImport;
use super::numbering_parse::{parse_numbering_xml, ParsedNumberingDef};
use super::outline::{ParsedBodyElement, ParsedParagraph};
use super::source_format::OrdinaryFormats;
use super::styles_xml::{parse_styles_xml, ParsedStylesSheet};
use super::theme::{parse_theme_xml, ThemeInfo};
use crate::common::image::{asset_bytes_to_data_uri, sniff_image_format};
use crate::common::xml::escape_xml_attr;
use crate::models::{DocBlock, PictureLayout, StyleProfile, TextRun};
use crate::ooxml::package::{parse_document_rels, DocumentRels, DocxPackage, ImageReadOutcome};
use crate::template_pkg::{
    authoring::CheckedNativeSpans, body_regions::parse_raw_body_children,
    inspect_docx_body_structure_bytes, MAX_DOTX_ARCHIVE_BYTES,
};
use std::collections::BTreeMap;
use uuid::Uuid;

struct Source {
    pkg: DocxPackage,
    rels: DocumentRels,
    formats: OrdinaryFormats,
    styles: ParsedStylesSheet,
    output_styles: [Vec<String>; 5],
    table_styles: Result<table::TableStyles, String>,
    numbering: ParsedNumberingDef,
    theme: ThemeInfo,
    prefix: String,
    remaining_media: u64,
}

fn id() -> String {
    format!("b-{}", Uuid::new_v4().simple())
}

// Resolve every original Word run first. ODXML joins adjacent text with
// equal attributes on read, so publish the same grouping before projection.
fn join_paragraph_text(runs: &mut Vec<TextRun>) {
    runs.dedup_by(|next, previous| {
        if !previous.can_join_text(next) {
            return false;
        }
        previous.text.push_str(&next.text);
        true
    });
}

fn attrs(items: Vec<(String, String)>) -> String {
    let mut text = String::new();
    for (name, value) in items {
        if name.starts_with("xmlns") {
            text.push_str(&format!(" {name}=\"{}\"", escape_xml_attr(&value)));
        }
    }
    text
}

impl Source {
    fn open(
        mut pkg: DocxPackage,
        bytes: &[u8],
        prefix: String,
        mode: Option<&str>,
        selected: bool,
    ) -> Result<Self, String> {
        let rel_xml = pkg
            .read_xml("word/_rels/document.xml.rels")?
            .unwrap_or_default();
        evidence::check_relationships(&rel_xml)?;
        let rels = parse_document_rels(&rel_xml);
        let theme = pkg
            .read_xml(
                rels.theme_path
                    .as_deref()
                    .unwrap_or("word/theme/theme1.xml"),
            )?
            .as_deref()
            .map(parse_theme_xml)
            .unwrap_or_default();
        let styles_xml = pkg.read_xml(rels.styles_path.as_deref().unwrap_or("word/styles.xml"))?;
        let styles = parse_styles_xml(
            styles_xml.as_deref().unwrap_or("<w:styles/>"),
            &theme,
            &mut false,
        );
        let numbering = pkg
            .read_xml(
                rels.numbering_path
                    .as_deref()
                    .unwrap_or("word/numbering.xml"),
            )?
            .as_deref()
            .map(parse_numbering_xml)
            .unwrap_or_default();
        let mut formats = OrdinaryFormats::load(bytes)?;
        let table_styles = table::TableStyles::read(styles_xml.as_deref());
        // The unbound native compiler uses a localized style ID only when
        // inheriting Word's numbering. Imported headings suppress the number
        // itself but still inherit paragraph properties from that style.
        let mut output_styles = ["Normal", "Heading1", "Heading2", "Heading3", "Heading4"]
            .map(|name| vec![name.to_owned()]);
        if selected || (formats.checks_output_styles() && mode != Some("suppress")) {
            let report = super::double_numbering::detect_double_heading_numbering(
                &styles,
                &numbering,
                &Default::default(),
            );
            let mut reset_numbering = [false; 5];
            for (level, role) in (1..=4).zip(["h1", "h2", "h3", "h4"]) {
                let ids = &mut output_styles[level];
                if mode == Some("suppress") {
                    reset_numbering[level] = report.has_native_heading_numbering;
                } else if let Some(hit) = report.affected_roles.iter().find(|h| h.role == role) {
                    // An explicit "none" uses the standard name in the initial
                    // preview. A reopened master with no override can select
                    // native numbering, so both style chains must be safe.
                    if mode == Some("none") {
                        ids.push(hit.style_id.clone());
                    } else {
                        ids[0].clone_from(&hit.style_id);
                        reset_numbering[level] = true;
                    }
                }
            }
            if selected {
                formats.guard_selected_output(reset_numbering);
            }
        }
        Ok(Self {
            pkg,
            rels,
            styles,
            output_styles,
            table_styles,
            numbering,
            theme,
            formats,
            prefix,
            remaining_media: MAX_DOTX_ARCHIVE_BYTES,
        })
    }

    fn child(
        &mut self,
        kind: &str,
        raw: &str,
        profile: &mut StyleProfile,
    ) -> Result<DocBlock, String> {
        if !matches!(kind, "p" | "tbl") {
            return Err(format!("不支持的顶层结构 {kind}"));
        }
        let mut facts = evidence::inspect(raw, kind == "tbl")?;
        let empty = kind == "p"
            && matches!(
                quick_xml::Reader::from_str(raw).read_event(),
                Ok(quick_xml::events::Event::Empty(_))
            );
        let fragment = if empty { "<w:p></w:p>" } else { raw };
        let xml = format!("{}{fragment}</w:body></w:document>", self.prefix);
        if facts.check_switches || raw.contains("highlight") || raw.contains("rStyle") {
            facts.break_highlight = run_switches::inspect(&xml)?;
        }
        let mut equations = EquationImport::new(&mut self.pkg, &xml, None)?;
        let mut parsed = parse_document_xml(
            &xml,
            &self.styles,
            &self.numbering,
            &self.theme,
            &mut false,
            &mut equations,
            true,
        )?;
        if let Some(loss) = parsed.inline_losses.diagnostics().next() {
            return Err(loss.message);
        }
        if parsed.elements.len() != 1 || !parsed.sections.is_empty() {
            return Err("正文结构与原始元素不能一一对应".into());
        }
        match parsed.elements.pop().expect("one child") {
            ParsedBodyElement::Paragraph(p) if kind == "p" => {
                self.paragraph(p, raw, facts, profile)
            }
            ParsedBodyElement::Table(mut t) if kind == "tbl" => {
                if t.rows
                    .iter()
                    .flat_map(|r| &r.cells)
                    .any(|c| c.paragraphs.is_empty())
                {
                    return Err("表格内存在缺少段落的单元格".into());
                }
                let text: String = t
                    .rows
                    .iter()
                    .flat_map(|r| &r.cells)
                    .flat_map(|c| c.paragraphs.iter().flatten())
                    .map(|r| r.text.as_str())
                    .collect();
                if text != facts.text {
                    return Err("表格文字无法完整保留".into());
                }
                let (selected, mut layout) = self
                    .table_styles
                    .as_mut()
                    .map_err(|reason| reason.clone())?
                    .resolve(t.tbl_style_id.as_deref())?;
                let cell_defaults = self.formats.table_runs(
                    selected.as_deref(),
                    &facts.runs,
                    t.rows
                        .iter_mut()
                        .flat_map(|r| &mut r.cells)
                        .flat_map(|c| c.paragraphs.iter_mut().flatten()),
                )?;
                for paragraph in t
                    .rows
                    .iter_mut()
                    .flat_map(|r| &mut r.cells)
                    .flat_map(|c| &mut c.paragraphs)
                {
                    join_paragraph_text(paragraph);
                }
                if cell_defaults.is_some() {
                    layout.row_defaults.get_or_insert_default().cell = cell_defaults;
                }
                table::convert(raw, t, layout, selected.as_deref(), profile, id())
            }
            _ => Err("正文元素发生非预期转换".into()),
        }
    }

    fn paragraph(
        &mut self,
        mut p: ParsedParagraph,
        raw: &str,
        facts: evidence::Evidence<'_>,
        profile: &mut StyleProfile,
    ) -> Result<DocBlock, String> {
        let text: String = p
            .runs
            .iter()
            .filter(|r| r.math.is_none())
            .map(|r| r.text.as_str())
            .collect();
        if text != facts.text
            || p.runs.iter().filter(|r| r.math.is_some()).count() != facts.math
            || p.image.as_ref().map(|image| &image.rid) != facts.image.as_ref()
            || p.is_page_break != (facts.breaks == 1)
            || p.is_list_item
            || p.is_toc_entry
        {
            return Err("无法完整保留文字、编号或对象".into());
        }
        // Preserve an explicitly declared Word outline level. Similar-looking
        // prose, numbered prefixes and template tokens remain literal.
        let level = if p.image.is_none() && !p.is_page_break && !text.trim().is_empty() {
            let outline = facts.outline.or_else(|| {
                super::style_resolve::resolve_para_base_style(&self.styles, p.p_style_id.as_deref())
                    .outline_lvl
            });
            match outline {
                Some(n @ 0..=3) => Some(n + 1),
                None | Some(9) => None,
                _ => return Err("大纲级别超出可编辑范围".into()),
            }
        } else {
            None
        };
        let output_styles = &self.output_styles[usize::from(level.unwrap_or(0))];
        let layout_ref = self.formats.apply(
            raw,
            &facts.runs,
            &mut p.runs,
            (level, output_styles),
            profile,
            (p.is_page_break, facts.break_highlight),
        )?;
        if let Some(img) = p.image {
            let target = self
                .rels
                .images
                .get(&img.rid)
                .ok_or("缺少有效的内嵌图片关系")?;
            let ImageReadOutcome::Ok(data) = self.pkg.read_image_bytes(target) else {
                return Err("图片部件缺失或过大".into());
            };
            if sniff_image_format(&data).is_none() {
                return Err("不支持此图片格式".into());
            }
            self.remaining_media = self
                .remaining_media
                .checked_sub(data.len() as u64)
                .ok_or("图片超出直接制模资源预算")?;
            let (width_emu, height_emu) = facts.extent.ok_or("图片缺少显示尺寸")?;
            let layout = PictureLayout {
                width_emu,
                height_emu,
                crop: None,
                grayscale: facts.grayscale.then_some(true),
                bilevel: facts.bilevel.then_some(true),
                fill: None,
                anchor: None,
                snap_to_grid: None,
                legacy_vml: None,
                paragraph_layout_ref: layout_ref,
                text: None,
            };
            layout.validate()?;
            return Ok(DocBlock::Image {
                id: id(),
                src: asset_bytes_to_data_uri(target, &data),
                alt: img.alt,
                caption: None,
                width_mm: None,
                layout: Some(Box::new(layout)),
                align: p.direct_align,
            });
        }
        if p.is_page_break {
            return Ok(DocBlock::PageBreak {
                id: id(),
                layout_ref,
            });
        }
        join_paragraph_text(&mut p.runs);
        if let Some(level) = level {
            if facts.math != 0 {
                return Err("标题含有公式，无法完整保留".into());
            }
            return Ok(DocBlock::Heading {
                id: id(),
                level,
                text,
                runs: p.runs.iter().any(TextRun::has_text_style).then_some(p.runs),
                num_prefix: None,
                layout_ref,
                numbered: Some(false),
            });
        }
        Ok(DocBlock::Paragraph {
            id: id(),
            layout_ref,
            artwork: None,
            runs: p.runs,
            indent: Some(false),
            align: None,
        })
    }
}

#[cfg(test)]
pub(crate) fn convert_ordinary_content(
    bytes: &[u8],
    profile: &mut StyleProfile,
) -> Result<Vec<DocBlock>, String> {
    let [blocks]: [Vec<DocBlock>; 1] = convert_for_review(
        ReviewSource::Whole(bytes),
        profile,
        &mut BTreeMap::new(),
        None,
    )?
    .try_into()
    .expect("whole document has one body");
    Ok(blocks)
}

pub(crate) enum ReviewSource<'a> {
    Whole(&'a [u8]),
    Selected(&'a CheckedNativeSpans<'a>),
}

/// One output group per source interval. Cache indices count converted
/// blocks across groups, excluding gaps and collapsing each complete TOC.
pub(crate) fn convert_for_review(
    input: ReviewSource<'_>,
    profile: &mut StyleProfile,
    prior: &mut BTreeMap<usize, Vec<String>>,
    mode: Option<&str>,
) -> Result<Vec<Vec<DocBlock>>, String> {
    let whole_report;
    let whole_body;
    let (bytes, report, spans) = match input {
        ReviewSource::Selected(checked) => (checked.bytes(), checked.report(), checked.spans()),
        ReviewSource::Whole(bytes) => {
            whole_report = inspect_docx_body_structure_bytes(bytes)?;
            whole_body = 0..whole_report.total_top_level_children;
            (bytes, &whole_report, std::slice::from_ref(&whole_body))
        }
    };
    let mut pkg = DocxPackage::from_snapshot(bytes)?;
    let xml = pkg.read_xml("word/document.xml")?.ok_or("缺少文档正文")?;
    let (doc, body, children, _) = parse_raw_body_children(&xml)?;
    if doc
        .iter()
        .chain(&body)
        .any(|(name, value)| name == "xmlns:w" && value != crate::ooxml::spec::W_NS)
    {
        return Err("无法核对正文的 Word 命名空间".into());
    }
    if children.len() != report.total_top_level_children {
        return Err("无法核对原文全部内容".into());
    }
    let mut source = Source::open(
        pkg,
        bytes,
        format!("<w:document{}><w:body{}>", attrs(doc), attrs(body)),
        mode,
        matches!(input, ReviewSource::Selected(_)),
    )?;
    // The boundary scan emits complete, ordered contents groups. Skip
    // groups in retained gaps without parsing their cached text.
    let mut contents = report.toc_notices.iter().peekable();
    let mut working = profile.clone();
    let mut blocks = Vec::new();
    let mut caches = BTreeMap::new();
    let mut boundaries = Vec::with_capacity(spans.len());
    for range in spans {
        boundaries.push(blocks.len());
        while contents
            .peek()
            .is_some_and(|toc| toc.range.end_child_idx_exclusive <= range.start)
        {
            contents.next();
        }
        let mut i = range.start;
        while i < range.end {
            let at = |reason: String| format!("无法直接保存正文第 {} 项：{reason}", i + 1);
            if let Some(toc) = contents.next_if(|toc| toc.range.start_child_idx == i) {
                let end = toc.range.end_child_idx_exclusive;
                if end <= i || end > range.end {
                    return Err(at("目录范围无效".into()));
                }
                blocks.push(
                    evidence::contents(
                        &children[i..end],
                        id(),
                        caches.entry(blocks.len()).or_default(),
                    )
                    .map_err(at)?,
                );
                i = end;
            } else {
                let (kind, raw) = &children[i];
                blocks.push(source.child(kind, raw, &mut working).map_err(at)?);
                i += 1;
            }
        }
    }
    working.validate_layout_references(&blocks)?;
    // Split from the end so each block moves at most once. Preserve the
    // original allocation on the whole-document and one-slot paths.
    let mut groups = Vec::with_capacity(spans.len());
    for start in boundaries.into_iter().skip(1).rev() {
        groups.push(blocks.split_off(start));
    }
    groups.push(blocks);
    groups.reverse();
    for (index, rows) in caches {
        prior.entry(index).or_default().extend(rows);
    }
    *profile = working;
    Ok(groups)
}
