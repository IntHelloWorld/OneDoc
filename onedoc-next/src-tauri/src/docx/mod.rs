mod numbering;
mod paragraph;

use crate::document::{DocBlock, Document};
use crate::template::{Border, Page, Paper};
use crate::validation::{CheckedImage, ImageMime};
use base64::{engine::general_purpose::STANDARD, Engine};
use paragraph::Formats;
use std::collections::HashMap;
use std::fmt::Write as _;
use std::io::{Cursor, Write};
use std::ops::Range;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, DateTime, ZipWriter};

const WORD_NS: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const REL_NS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE_NS: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const DRAWING_NS: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const PICTURE_NS: &str = "http://schemas.openxmlformats.org/drawingml/2006/picture";
const CONTENT_TYPES: &str = r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="png" ContentType="image/png"/>
<Default Extension="jpg" ContentType="image/jpeg"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>
</Types>"#;
const SETTINGS: &str = r#"<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat>
</w:settings>"#;

struct Geometry {
    width: u32,
    height: u32,
    section: String,
}

impl Geometry {
    fn new(page: &Page) -> Self {
        let (width, height) = match page.paper {
            Paper::A4 => (11906, 16838),
            Paper::Letter => (12240, 15840),
        };
        let [top, right, bottom, left] = [page.top_mm, page.right_mm, page.bottom_mm, page.left_mm]
            .map(|mm| (f64::from(mm) * 1440.0 / 25.4).round() as u32);
        Self {
            width: width - left - right,
            height: height - top - bottom,
            section: format!(
                r#"<w:sectPr><w:pgSz w:w="{width}" w:h="{height}"/><w:pgMar w:top="{top}" w:right="{right}" w:bottom="{bottom}" w:left="{left}" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr>"#
            ),
        }
    }
}

fn table(xml: &mut String, rows: &[Vec<String>], border: Border, width: u32, formats: &Formats) {
    xml.push_str("<w:tbl><w:tblPr>");
    if let Some(id) = &formats.table_style {
        write!(xml, r#"<w:tblStyle w:val="{id}"/>"#).unwrap();
    }
    write!(
        xml,
        r#"<w:tblW w:w="{width}" w:type="dxa"/><w:jc w:val="center"/><w:tblBorders>"#
    )
    .unwrap();
    for edge in ["top", "left", "bottom", "right", "insideH", "insideV"] {
        let visible = match border {
            Border::Grid => true,
            Border::Horizontal => matches!(edge, "top" | "bottom" | "insideH"),
            Border::None => false,
        };
        if visible {
            write!(
                xml,
                r#"<w:{edge} w:val="single" w:sz="4" w:color="778293"/>"#
            )
            .unwrap();
        } else {
            write!(xml, r#"<w:{edge} w:val="nil"/>"#).unwrap();
        }
    }
    xml.push_str(r#"</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="72" w:type="dxa"/><w:right w:w="72" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>"#);
    let count = rows[0].len() as u32;
    let widths: Vec<u32> = (0..count)
        .map(|i| width / count + u32::from(i < width % count))
        .collect();
    for col in &widths {
        write!(xml, r#"<w:gridCol w:w="{col}"/>"#).unwrap();
    }
    xml.push_str("</w:tblGrid>");
    for (index, row) in rows.iter().enumerate() {
        xml.push_str("<w:tr>");
        let format = if index == 0 {
            xml.push_str("<w:trPr><w:tblHeader/></w:trPr>");
            &formats.header
        } else {
            &formats.cell
        };
        for (cell, col) in row.iter().zip(&widths) {
            write!(xml, r#"<w:tc><w:tcPr><w:tcW w:w="{col}" w:type="dxa"/><w:vAlign w:val="center"/></w:tcPr>"#).unwrap();
            format.paragraph(xml, "", cell);
            xml.push_str("</w:tc>");
        }
        xml.push_str("</w:tr>");
    }
    xml.push_str("</w:tbl>");
}

fn figure(xml: &mut String, number: usize, image: &CheckedImage, page: &Geometry, caption: bool) {
    // One twip is 635 EMU. Preserve the aspect ratio at 96 DPI, reserving
    // vertical space for the caption on tall portraits.
    let scale = 9525.0_f64
        .min(f64::from(page.width * 635) / f64::from(image.width))
        .min(f64::from(page.height * 635) * 0.85 / f64::from(image.height));
    let cx = (scale * f64::from(image.width)).round().max(1.0) as u64;
    let cy = (scale * f64::from(image.height)).round().max(1.0) as u64;
    let keep = u8::from(caption);
    write!(xml,r#"<w:p><w:pPr><w:keepNext w:val="{keep}"/><w:snapToGrid w:val="0"/><w:spacing w:before="60" w:after="0" w:line="240" w:lineRule="auto"/><w:jc w:val="center"/></w:pPr>
<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">
<wp:extent cx="{cx}" cy="{cy}"/><wp:docPr id="{number}" name="Picture {number}"/>
<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>
<a:graphic><a:graphicData uri="{PICTURE_NS}"><pic:pic>
<pic:nvPicPr><pic:cNvPr id="{number}" name="Picture {number}"/><pic:cNvPicPr/></pic:nvPicPr>
<pic:blipFill><a:blip r:embed="img{number}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm>
<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>"#).unwrap();
}

struct Package(ZipWriter<Cursor<Vec<u8>>>);

impl Package {
    fn add(&mut self, name: &str, bytes: &[u8]) -> Result<(), String> {
        let options = SimpleFileOptions::default()
            .compression_method(CompressionMethod::Deflated)
            .last_modified_time(DateTime::default());
        self.0
            .start_file(name, options)
            .map_err(|e| e.to_string())?;
        self.0.write_all(bytes).map_err(|e| e.to_string())
    }
}

pub fn compile(document: &Document) -> Result<Vec<u8>, String> {
    assemble(document, &document.validated_images()?, None)
}

pub fn compile_for_copy(
    document: &Document,
    preview_docx: &str,
    first: usize,
    last: usize,
) -> Result<Vec<u8>, String> {
    if first > last || last >= document.blocks.len() {
        return Err("请选择连续的完整内容块。".into());
    }
    let range = first..last + 1;
    if document.blocks[range.clone()]
        .iter()
        .any(|block| matches!(block, DocBlock::Image { .. }))
    {
        return Err("选区包含图片，请改用 DOCX 导出以保留图片和图注。".into());
    }
    // Validate the entire source, including content outside the selection.
    // Only locally compiled bytes can ever reach the Word worker.
    let images = document.validated_images()?;
    if STANDARD.encode(assemble(document, &images, None)?) != preview_docx {
        return Err("预览已过期，请刷新预览后再复制。".into());
    }
    assemble(document, &images, Some(range))
}

fn assemble(
    document: &Document,
    images: &HashMap<&str, CheckedImage>,
    selection: Option<Range<usize>>,
) -> Result<Vec<u8>, String> {
    let template = &document.template;
    let page = Geometry::new(&template.page);
    let clipboard = selection.is_some();
    let formats = Formats::new(&template.groups, clipboard);
    let labels = numbering::labels(&document.blocks, &template.numbering);
    let mut package = Package(ZipWriter::new(Cursor::new(Vec::new())));
    let root = format!(
        r#"<Relationships xmlns="{PACKAGE_NS}"><Relationship Id="document" Type="{REL_NS}/officeDocument" Target="word/document.xml"/></Relationships>"#
    );
    package.add("[Content_Types].xml", CONTENT_TYPES.as_bytes())?;
    package.add("_rels/.rels", root.as_bytes())?;
    package.add("word/styles.xml", formats.styles().as_bytes())?;
    package.add("word/settings.xml", SETTINGS.as_bytes())?;
    let mut rels = format!(
        r#"<Relationships xmlns="{PACKAGE_NS}"><Relationship Id="styles" Type="{REL_NS}/styles" Target="styles.xml"/><Relationship Id="settings" Type="{REL_NS}/settings" Target="settings.xml"/>"#
    );
    let mut xml = format!(
        r#"<w:document xmlns:w="{WORD_NS}" xmlns:r="{REL_NS}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="{DRAWING_NS}" xmlns:pic="{PICTURE_NS}"><w:body>"#
    );
    let mut image_number = 0;
    let mut last_table = false;
    for index in selection.unwrap_or(0..document.blocks.len()) {
        let block = &document.blocks[index];
        let label = &labels[index];
        match block {
            DocBlock::Title { text, .. } => formats.title.paragraph(&mut xml, "", text),
            DocBlock::Heading { level, text, .. } => {
                formats.headings[usize::from(*level) - 1].paragraph(&mut xml, label, text);
            }
            DocBlock::Paragraph { text, .. } => formats.body.paragraph(&mut xml, "", text),
            DocBlock::List { ordered, items, .. } => {
                for (i, item) in items.iter().enumerate() {
                    let marker = if *ordered {
                        format!("{}.", i + 1)
                    } else {
                        "•".into()
                    };
                    formats.list.paragraph(&mut xml, &marker, item);
                }
            }
            DocBlock::Table { rows, caption, .. } => {
                if !caption.is_empty() || !label.is_empty() {
                    formats.table_caption.paragraph(&mut xml, label, caption);
                } else if last_table {
                    // Word combines adjacent tables without an intervening paragraph.
                    xml.push_str("<w:p/>");
                }
                table(
                    &mut xml,
                    rows,
                    template.groups.table.border,
                    page.width,
                    &formats,
                );
            }
            DocBlock::Image {
                id, mime, caption, ..
            } => {
                image_number += 1;
                let extension = match mime {
                    ImageMime::Png => "png",
                    ImageMime::Jpeg => "jpg",
                };
                let path = format!("media/image{image_number}.{extension}");
                let image = &images[id.as_str()];
                package.add(&format!("word/{path}"), &image.bytes)?;
                write!(rels,r#"<Relationship Id="img{image_number}" Type="{REL_NS}/image" Target="{path}"/>"#).unwrap();
                let show = !caption.is_empty() || !label.is_empty();
                figure(&mut xml, image_number, image, &page, show);
                if show {
                    formats.figure_caption.paragraph(&mut xml, label, caption);
                }
            }
        }
        last_table = matches!(block, DocBlock::Table { .. });
    }
    // Word's final paragraph mark carries section formatting. In a fragment,
    // give the worker a separate, empty terminal paragraph to exclude.
    if clipboard || last_table || document.blocks.is_empty() {
        xml.push_str("<w:p/>");
    }
    if !clipboard {
        xml.push_str(&page.section);
    }
    xml.push_str("</w:body></w:document>");
    rels.push_str("</Relationships>");
    package.add("word/document.xml", xml.as_bytes())?;
    package.add("word/_rels/document.xml.rels", rels.as_bytes())?;
    package.0.set_comment(format!("{EXPORT_TAG}{:064}", 0));
    let mut bytes = package
        .0
        .finish()
        .map(Cursor::into_inner)
        .map_err(|e| e.to_string())?;
    let at = bytes.len() - COMMENT_BYTES;
    let comment = export_comment(&bytes[..at]);
    bytes[at..].copy_from_slice(comment.as_bytes());
    Ok(bytes)
}

// The ZIP comment covers the complete archive through the end-of-central-directory
// length field. A Word resave or an external edit requires a new export name.
// The checksum detects changed outputs. The native picker and confirmation own
// authorization, and the export boundary checks the package separately.
const EXPORT_TAG: &str = "OneDoc Next DOCX v1 ";
const COMMENT_BYTES: usize = EXPORT_TAG.len() + 64;
const EOCD_BYTES: usize = 22;

fn export_comment(prefix: &[u8]) -> String {
    format!("{EXPORT_TAG}{}", crate::storage::revision(prefix))
}

pub fn unchanged_export(bytes: &[u8]) -> bool {
    let Some(end) = bytes.len().checked_sub(COMMENT_BYTES + EOCD_BYTES) else {
        return false;
    };
    let at = end + EOCD_BYTES;
    bytes.starts_with(b"PK\x03\x04")
        && bytes[end..].starts_with(b"PK\x05\x06")
        && bytes[at - 2..at] == (COMMENT_BYTES as u16).to_le_bytes()
        && bytes[at..].starts_with(EXPORT_TAG.as_bytes())
        && bytes[at..] == *export_comment(&bytes[..at]).as_bytes()
}

#[cfg(test)]
mod tests;
