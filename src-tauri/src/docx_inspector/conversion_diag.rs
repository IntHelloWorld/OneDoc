use super::ast_import::{import_docx_with_trace, ImportRoles};
use crate::common::xml::local_name_bytes;
use crate::models::{
    DocDocument, DotxRoleMap, DoubleNumberingReport, StudioAnchorMapping,
    StudioConversionDiagnostic, StyleProfile,
};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone)]
pub struct DocxConversionInspection {
    pub doc: DocDocument,
    pub double_numbering: Option<DoubleNumberingReport>,
    pub diagnostics: Vec<StudioConversionDiagnostic>,
    pub anchor_mappings: Vec<StudioAnchorMapping>,
}

#[derive(Debug, Clone)]
struct TopLevelBodyScanItem {
    odp_idx: usize,
    is_table: bool,
    text_preview: String,
    has_textbox: bool,
    has_nested_table: bool,
    has_tracked_changes: bool,
    has_toc_field: bool,
}

fn normalize_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn scan_top_level_body_children(doc_xml: &str) -> Vec<TopLevelBodyScanItem> {
    let mut reader = Reader::from_str(doc_xml);
    let mut buf = Vec::new();
    let mut items: Vec<TopLevelBodyScanItem> = Vec::new();

    let mut depth = 0usize;
    let mut body_depth: Option<usize> = None;
    let mut odp_idx = 0usize;

    let mut active_item: Option<TopLevelBodyScanItem> = None;
    let mut active_start_depth = 0usize;
    let mut in_text = false;
    let mut in_instr_text = false;
    let mut del_depth = 0usize;
    let mut txbx_depth = 0usize;
    let mut fallback_depth = 0usize;
    let mut tbl_nesting = 0usize;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Eof) => break,
            Ok(Event::Start(ref e)) => {
                let local = local_name_bytes(e.name().as_ref()).to_vec();
                if body_depth.is_none() && depth == 1 && local.as_slice() == b"body" {
                    body_depth = Some(depth + 1);
                } else if body_depth == Some(depth)
                    && (local.as_slice() == b"p" || local.as_slice() == b"tbl")
                {
                    let is_table = local.as_slice() == b"tbl";
                    active_item = Some(TopLevelBodyScanItem {
                        odp_idx,
                        is_table,
                        text_preview: String::new(),
                        has_textbox: false,
                        has_nested_table: false,
                        has_tracked_changes: false,
                        has_toc_field: false,
                    });
                    odp_idx += 1;
                    active_start_depth = depth;
                    tbl_nesting = usize::from(is_table);
                } else if let Some(ref mut item) = active_item {
                    match local.as_slice() {
                        b"txbxContent" => {
                            item.has_textbox = true;
                            txbx_depth += 1;
                        }
                        b"tbl" => {
                            tbl_nesting += 1;
                            if tbl_nesting > 1 {
                                item.has_nested_table = true;
                            }
                        }
                        b"del" | b"ins" => {
                            item.has_tracked_changes = true;
                            if local.as_slice() == b"del" {
                                del_depth += 1;
                            }
                        }
                        b"Fallback" => {
                            fallback_depth += 1;
                        }
                        b"t" if del_depth == 0 && txbx_depth == 0 && fallback_depth == 0 => {
                            in_text = true;
                        }
                        b"instrText" => {
                            in_instr_text = true;
                        }
                        _ => {}
                    }
                }
                depth += 1;
            }
            Ok(Event::Empty(ref e)) => {
                let qn = e.name();
                let local = local_name_bytes(qn.as_ref());
                if body_depth == Some(depth) && (local == b"p" || local == b"tbl") {
                    items.push(TopLevelBodyScanItem {
                        odp_idx,
                        is_table: local == b"tbl",
                        text_preview: String::new(),
                        has_textbox: false,
                        has_nested_table: false,
                        has_tracked_changes: false,
                        has_toc_field: false,
                    });
                    odp_idx += 1;
                } else if let Some(ref mut item) = active_item {
                    match local {
                        b"del" | b"ins" => item.has_tracked_changes = true,
                        _ => {}
                    }
                }
            }
            Ok(Event::Text(ref e)) => {
                if let Some(ref mut item) = active_item {
                    if let Ok(txt) = e.unescape() {
                        if in_text {
                            if item.text_preview.len() < 160 {
                                item.text_preview.push_str(&txt);
                            }
                        } else if in_instr_text && txt.to_ascii_uppercase().contains("TOC") {
                            item.has_toc_field = true;
                        }
                    }
                }
            }
            Ok(Event::End(ref e)) => {
                depth = depth.saturating_sub(1);
                let qn = e.name();
                let local = local_name_bytes(qn.as_ref());
                if let Some(ref mut item) = active_item {
                    match local {
                        b"txbxContent" => txbx_depth = txbx_depth.saturating_sub(1),
                        b"del" => del_depth = del_depth.saturating_sub(1),
                        b"Fallback" => fallback_depth = fallback_depth.saturating_sub(1),
                        b"tbl" => tbl_nesting = tbl_nesting.saturating_sub(1),
                        b"t" => in_text = false,
                        b"tc" | b"tr" => {
                            if item.text_preview.len() < 160 {
                                item.text_preview.push(' ');
                            }
                        }
                        b"instrText" => in_instr_text = false,
                        _ => {}
                    }
                }
                if active_item.is_some() && depth == active_start_depth {
                    if let Some(mut item) = active_item.take() {
                        item.text_preview = normalize_ws(&item.text_preview);
                        items.push(item);
                    }
                    in_text = false;
                    in_instr_text = false;
                    del_depth = 0;
                    txbx_depth = 0;
                    fallback_depth = 0;
                    tbl_nesting = 0;
                }
                if body_depth.is_some_and(|bd| depth < bd) {
                    body_depth = None;
                }
            }
            Err(_) => break,
            _ => {}
        }
        buf.clear();
    }

    items
}

fn match_elem_to_top_level(
    scan_items: &[TopLevelBodyScanItem],
    elem_is_table: bool,
    elem_preview: Option<&str>,
    cursor: &mut usize,
) -> Option<usize> {
    let norm_elem = elem_preview.map(normalize_ws).unwrap_or_default();
    let max_lookahead = (*cursor + 12).min(scan_items.len());
    for (idx, cand) in scan_items
        .iter()
        .enumerate()
        .take(max_lookahead)
        .skip(*cursor)
    {
        if cand.is_table != elem_is_table {
            continue;
        }
        let matches = if norm_elem.is_empty() || cand.text_preview.is_empty() {
            true
        } else if elem_is_table {
            let first_cell = norm_elem
                .split('|')
                .next()
                .map(str::trim)
                .unwrap_or(&norm_elem);
            first_cell.is_empty() || cand.text_preview.contains(first_cell)
        } else {
            cand.text_preview.contains(&norm_elem)
                || norm_elem.contains(&cand.text_preview)
                || cand.text_preview.chars().take(12).collect::<String>()
                    == norm_elem.chars().take(12).collect::<String>()
        };
        if matches {
            *cursor = idx + 1;
            return Some(cand.odp_idx);
        }
    }
    None
}

/// Structurally extracts body conversion-loss diagnostics and initial `odp<n>` -> `DocBlock`
/// correspondence hints for a source `.docx` file without mutating the source file.
pub fn inspect_docx_conversion_losses(
    docx_path: &str,
    profile: &StyleProfile,
    role_map: &DotxRoleMap,
    prefix_end_top_level_idx: Option<usize>,
) -> Result<DocxConversionInspection, String> {
    let trace = import_docx_with_trace(
        docx_path,
        &profile.id,
        ImportRoles::Studio { profile, role_map },
    )?;
    let scan_items = scan_top_level_body_children(&trace.doc_xml);

    let mut elem_to_odp: HashMap<usize, usize> = HashMap::new();
    let mut scan_cursor = 0usize;
    for el_idx in 0..trace.elem_count {
        // Linear equation syntax can differ from the concatenated source m:t
        // text. Prefer the observed paragraph position over preview matching.
        if let Some(&odp) = trace.inline_losses.math_anchors.get(&el_idx) {
            elem_to_odp.insert(el_idx, odp);
            scan_cursor = scan_cursor.max(odp + 1);
            continue;
        }
        let is_table = trace.elem_is_table.contains(&el_idx);
        let preview = trace.elem_text_preview.get(&el_idx).map(String::as_str);
        if let Some(odp_idx) =
            match_elem_to_top_level(&scan_items, is_table, preview, &mut scan_cursor)
        {
            elem_to_odp.insert(el_idx, odp_idx);
        }
    }

    let mut diagnostics: Vec<StudioConversionDiagnostic> = Vec::new();
    let mut merged_sorted: Vec<usize> = trace.merged_table_elems.iter().copied().collect();
    merged_sorted.sort_unstable();
    for el_idx in merged_sorted {
        let block_id = trace.elem_to_block_id.get(&el_idx).cloned();
        let source_bookmark = elem_to_odp.get(&el_idx).map(|idx| format!("odp{idx}"));
        let uneven = trace.uneven_table_elems.contains(&el_idx);
        diagnostics.push(StudioConversionDiagnostic {
            code: if uneven {
                "UNEVEN_MERGED_TABLE".to_string()
            } else {
                "MERGED_TABLE_CELLS".to_string()
            },
            severity: "warning".to_string(),
            category: "table_merge".to_string(),
            message:
                "检测到正文表格含合并单元格或跨行列结构，导入为规范 AST 表格时已按规整列展开对齐"
                    .to_string(),
            block_id,
            source_bookmark,
            detail: uneven.then(|| "原表各行单元格列数存在差异".to_string()),
        });
    }

    let mut uneven_only: Vec<usize> = trace
        .uneven_table_elems
        .difference(&trace.merged_table_elems)
        .copied()
        .collect();
    uneven_only.sort_unstable();
    for el_idx in uneven_only {
        diagnostics.push(StudioConversionDiagnostic {
            code: "UNEVEN_TABLE_COLUMNS".to_string(),
            severity: "warning".to_string(),
            category: "table_merge".to_string(),
            message: "检测到正文表格行宽/列数不齐，正文草稿区已按表头列数补齐或截断".to_string(),
            block_id: trace.elem_to_block_id.get(&el_idx).cloned(),
            source_bookmark: elem_to_odp.get(&el_idx).map(|idx| format!("odp{idx}")),
            detail: None,
        });
    }

    for fb in &trace.image_fallbacks {
        diagnostics.push(StudioConversionDiagnostic {
            code: fb.code.to_string(),
            severity: "warning".to_string(),
            category: fb.category.to_string(),
            message: format!("正文图片未原样引入，已替换为占位图块：{}", fb.message),
            block_id: fb.block_id.clone(),
            source_bookmark: elem_to_odp.get(&fb.el_idx).map(|idx| format!("odp{idx}")),
            detail: None,
        });
    }

    let has_toc = trace.toc_entry_count > 0 || scan_items.iter().any(|i| i.has_toc_field);
    if has_toc {
        diagnostics.push(StudioConversionDiagnostic {
            code: "TOC_REBUILT_FROM_AST".to_string(),
            severity: "info".to_string(),
            category: "toc_field".to_string(),
            message: "原文档目录段落未按静态文本引入正文 AST；如需动态目录请在正文结构中使用 `<od-toc/>` 重建".to_string(),
            block_id: None,
            source_bookmark: scan_items
                .iter()
                .find(|i| i.has_toc_field)
                .map(|i| format!("odp{}", i.odp_idx)),
            detail: None,
        });
    }

    diagnostics.extend(trace.inline_losses.diagnostics());
    let mut seen_complex: HashSet<&'static str> = HashSet::new();
    for item in &scan_items {
        if item.has_textbox && seen_complex.insert("textbox") {
            diagnostics.push(StudioConversionDiagnostic {
                code: "COMPLEX_TEXTBOX_OMITTED".to_string(),
                severity: "warning".to_string(),
                category: "unsupported_construct".to_string(),
                message: "正文含浮动文本框 (`w:txbxContent`)，不会进入普通正文 AST；若属固定版面请纳入前后固定区".to_string(),
                block_id: None,
                source_bookmark: Some(format!("odp{}", item.odp_idx)),
                detail: None,
            });
        }
        if item.has_nested_table && seen_complex.insert("nested_table") {
            diagnostics.push(StudioConversionDiagnostic {
                code: "NESTED_TABLE_SIMPLIFIED".to_string(),
                severity: "warning".to_string(),
                category: "unsupported_construct".to_string(),
                message: "检测到表内嵌套子表，已扁平化导入外层表格结构".to_string(),
                block_id: None,
                source_bookmark: Some(format!("odp{}", item.odp_idx)),
                detail: None,
            });
        }
        if item.has_tracked_changes && seen_complex.insert("tracked_changes") {
            diagnostics.push(StudioConversionDiagnostic {
                code: "TRACKED_REVISIONS_PRESENT".to_string(),
                severity: "info".to_string(),
                category: "unsupported_construct".to_string(),
                message: "正文包含 Word 修订痕迹 (`w:del`/`w:ins`)，导入时已忽略已删除文本"
                    .to_string(),
                block_id: None,
                source_bookmark: Some(format!("odp{}", item.odp_idx)),
                detail: None,
            });
        }
    }

    let mut anchor_mappings: Vec<StudioAnchorMapping> = Vec::new();
    for (block_id, block_type, label, el_idx) in trace.block_to_elem {
        if let Some(&odp_idx) = elem_to_odp.get(&el_idx) {
            let is_prefix_fixed = prefix_end_top_level_idx.is_some_and(|end| odp_idx < end);
            anchor_mappings.push(StudioAnchorMapping {
                source_anchor_id: format!("odp{odp_idx}"),
                draft_block_id: block_id,
                block_type: block_type.to_string(),
                label,
                source_top_level_index: odp_idx,
                is_prefix_fixed,
            });
        }
    }

    Ok(DocxConversionInspection {
        doc: trace.doc,
        double_numbering: trace.double_numbering,
        diagnostics,
        anchor_mappings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    mod office_math_tests;
    use crate::test_support::TempTestDir;
    use std::fs::File;
    use std::io::Write;
    use std::path::PathBuf;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    fn write_test_docx(
        document_xml: &str,
        rels_xml: Option<&str>,
        extra_files: &[(&str, &[u8])],
    ) -> (TempTestDir, PathBuf) {
        let dir = TempTestDir::new("onedoc_conv_diag");
        let path = dir.path().join("sample.docx");
        let f = File::create(&path).expect("temp docx");
        {
            let mut zip = ZipWriter::new(f);
            let opts = SimpleFileOptions::default();
            zip.start_file("[Content_Types].xml", opts).unwrap();
            zip.write_all(
                br#"<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="emf" ContentType="image/x-emf"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>"#,
            )
            .unwrap();
            zip.start_file("_rels/.rels", opts).unwrap();
            zip.write_all(
                br#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"#,
            )
            .unwrap();
            if let Some(rels) = rels_xml {
                zip.start_file("word/_rels/document.xml.rels", opts)
                    .unwrap();
                zip.write_all(rels.as_bytes()).unwrap();
            }
            for (rel_path, bytes) in extra_files {
                zip.start_file(*rel_path, opts).unwrap();
                zip.write_all(bytes).unwrap();
            }
            zip.start_file("word/document.xml", opts).unwrap();
            zip.write_all(document_xml.as_bytes()).unwrap();
            zip.finish().unwrap();
        }
        (dir, path)
    }

    #[test]
    fn conversion_diag_detects_merged_table_emf_textbox_and_anchor_mapping() {
        let doc_xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
            xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>第一章 总则</w:t></w:r></w:p>
    <w:p><w:r><w:t>正文说明包含浮动文本框。</w:t></w:r><w:r><w:drawing><wp:anchor><w:txbxContent><w:p><w:r><w:t>框内文字</w:t></w:r></w:p></w:txbxContent></wp:anchor></w:drawing></w:r></w:p>
    <w:tbl>
      <w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>跨两列表头</w:t></w:r></w:p></w:tc></w:tr>
      <w:tr><w:tc><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B1</w:t></w:r></w:p></w:tc></w:tr>
    </w:tbl>
    <w:p>
      <w:r><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="vector.emf"/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdImg1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>
    </w:p>
    <w:sectPr/>
  </w:body>
</w:document>"#;
        let rels_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/vector.emf"/>
</Relationships>"#;
        let (_dir, path_buf) = write_test_docx(
            doc_xml,
            Some(rels_xml),
            &[("word/media/vector.emf", b"emf-bytes")],
        );
        let path = path_buf.to_string_lossy().to_string();
        let report = inspect_docx_conversion_losses(
            &path,
            &crate::style_store::presets::preset_modern_report(),
            &DotxRoleMap::default(),
            Some(1),
        )
        .expect("inspect losses succeeds");

        assert!(report
            .diagnostics
            .iter()
            .any(|d| d.category == "table_merge"));
        assert!(report
            .diagnostics
            .iter()
            .any(|d| d.code == "UNSUPPORTED_VECTOR_EMF_WMF"));
        assert!(report
            .diagnostics
            .iter()
            .any(|d| d.code == "COMPLEX_TEXTBOX_OMITTED"));
        assert!(report
            .anchor_mappings
            .iter()
            .any(|m| m.source_anchor_id == "odp0"
                && m.is_prefix_fixed
                && m.block_type == "paragraph"));
        assert!(report
            .anchor_mappings
            .iter()
            .any(|m| m.source_anchor_id == "odp2" && m.block_type == "table"));
    }

    #[test]
    fn inline_losses_match_in_studio_and_conversion_review_without_resolving_objects() {
        use crate::models::DocBlock;
        let doc = r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
          xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
          xmlns:eq="http://schemas.openxmlformats.org/officeDocument/2006/math"
          xmlns:obj="urn:schemas-microsoft-com:office:office"
          xmlns:v="urn:schemas-microsoft-com:vml"
          xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
          <w:body>
            <w:p><w:r><w:t>Ordinary text</w:t></w:r></w:p>
            <w:p/>
            <w:bookmarkStart w:id="1" w:name="spot"/>
            <w:p>
              <w:r><w:t>LEFT</w:t></w:r>
              <w:r><w:object><v:shape><v:imagedata r:id="display"/></v:shape>
                <obj:OLEObject Type="Embed" ProgID="Equation.DSMT4" r:id="ole"/>
              </w:object></w:r>
              <w:r><w:t>RIGHT (12)</w:t></w:r>
            </w:p>
            <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Cell</w:t></w:r>
              <w:r><w:object><obj:OLEObject Type="Link" ProgID="Equation.3" r:id="ext"></obj:OLEObject></w:object></w:r>
            </w:p></w:tc></w:tr></w:tbl>
            <w:p><w:r><w:object><obj:OLEObject Type="Embed" ProgID="Equation.Unrelated"/></w:object></w:r></w:p>
            <w:p><w:r><w:object><w:objectLink w:progId="Excel.Sheet.12" r:id="ext"/></w:object></w:r></w:p>
            <w:p><eq:oMathPara><eq:oMath><eq:nary/></eq:oMath></eq:oMathPara></w:p>
            <w:p><w:r><w:object><w:objectEmbed w:progId="equation.dsmt4"/></w:object></w:r></w:p>
            <w:p><w:r><w:drawing><a:blip r:embed="photo"/></w:drawing></w:r></w:p>
            <w:bookmarkEnd w:id="1"/>
          </w:body>
        </w:document>"#;
        let rels = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="photo" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/photo.png"/>
          <Relationship Id="display" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/display.wmf"/>
          <Relationship Id="ole" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject" Target="embeddings/ole.bin"/>
          <Relationship Id="ext" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject" Target="https://invalid.example/equation" TargetMode="External"/>
        </Relationships>"#;
        let (_dir, path) = write_test_docx(
            doc,
            Some(rels),
            &[
                ("word/media/photo.png", b"\x89PNG\r\n\x1a\n"),
                ("word/embeddings/ole.bin", b"inert"),
            ],
        );
        let path = path.to_str().unwrap();
        let profile = crate::style_store::presets::preset_modern_report();
        let report =
            inspect_docx_conversion_losses(path, &profile, &DotxRoleMap::default(), None).unwrap();
        let analysis = crate::docx_inspector::analyze_docx_styles(path, profile).unwrap();
        let warnings: Vec<_> = report
            .diagnostics
            .iter()
            .map(|d| {
                assert_eq!(d.severity, "warning");
                assert_eq!(d.category, "unsupported_construct");
                assert!(analysis.warnings.contains(&d.message));
                assert!(!d.message.contains("invalid.example"));
                (d.code.as_str(), d.source_bookmark.as_deref().unwrap())
            })
            .collect();
        assert_eq!(
            warnings,
            [
                ("EMBEDDED_EQUATION_OMITTED", "odp2"),
                ("LINKED_EQUATION_OMITTED", "odp3"),
                ("EMBEDDED_OBJECT_OMITTED", "odp4"),
                ("LINKED_OBJECT_OMITTED", "odp5"),
                ("COMPLEX_MATH_OMITTED", "odp6"),
            ]
        );
        assert!(report.diagnostics[0].message.contains("共 2 项"));
        assert!(report.diagnostics[4].message.contains("普通文字"));
        assert!(report
            .doc
            .blocks
            .iter()
            .any(|b| matches!(b, DocBlock::Paragraph { runs, .. }
            if runs.iter().map(|r| r.text.as_str()).collect::<String>() == "LEFTRIGHT (12)")));
        assert!(report
            .doc
            .blocks
            .iter()
            .any(|b| matches!(b, DocBlock::Image { src, .. }
            if src.starts_with("data:image/png;base64,"))));
    }

    #[test]
    fn excluded_markup_and_unrelated_namespaces_do_not_signal_formula_loss() {
        let doc = r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"
            xmlns:o="urn:schemas-microsoft-com:office:office"
            xmlns:x="urn:foreign" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">
            <w:body>
                <w:p><w:r><w:t>Ordinary text</w:t></w:r>
                  <w:del><m:oMath/></w:del>
                  <mc:AlternateContent><mc:Choice Requires="w"/><mc:Fallback><o:OLEObject Type="Embed" ProgID="Equation.3"/></mc:Fallback></mc:AlternateContent>
                  <x:oMath/><x:OLEObject Type="Link" ProgID="Equation.DSMT4"/>
                </w:p>
            </w:body></w:document>"#;
        let (_dir, path) = write_test_docx(doc, None, &[]);
        let profile = crate::style_store::presets::preset_modern_report();
        let report = inspect_docx_conversion_losses(
            path.to_str().unwrap(),
            &profile,
            &DotxRoleMap::default(),
            None,
        )
        .unwrap();
        assert_eq!(report.diagnostics.len(), 1);
        assert_eq!(report.diagnostics[0].code, "TRACKED_REVISIONS_PRESENT");
    }
}
