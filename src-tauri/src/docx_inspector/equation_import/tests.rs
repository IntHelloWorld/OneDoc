use super::*;
use crate::docx_inspector::{
    analyze_docx_styles, import_docx_for_conversion, inspect_docx_conversion_losses,
};
use crate::models::{DocBlock, DotxRoleMap, MathKind};
use crate::style_store::presets::preset_modern_report;
use crate::test_support::TempTestDir;
use std::fs::File;
use std::io::Write;
use std::path::PathBuf;
use zip::write::SimpleFileOptions;

const DOC: &str = r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"
    xmlns:ref="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    xmlns:word="urn:schemas-microsoft-com:office:word">
<w:body>
<w:p><w:r><w:t>Ordinary</w:t></w:r></w:p>
<w:p><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">L </w:t>
<w:object><v:shape id="formula_a"><v:path/><v:fill/><v:stroke/>
<v:imagedata ref:id="picture"/><o:lock/><word:wrap/><word:anchorlock/></v:shape>
<o:OLEObject Type="Embed" ProgID="Equation.DSMT4" ShapeID="formula_a" DrawAspect="Content" ref:id="data">
<o:LockedField>false</o:LockedField></o:OLEObject></w:object>
<w:tab/><w:t>R (7)</w:t></w:r></w:p></w:body></w:document>"#;
const RELS: &str = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="picture" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/preview.wmf"/>
<Relationship Id="data" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject" Target="embeddings/expression.bin"/>
</Relationships>"#;
const TYPES: &str = r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="wmf" ContentType="image/x-wmf"/>
<Default Extension="bin" ContentType="application/vnd.openxmlformats-officedocument.oleObject"/>
</Types>"#;

fn package(
    doc: &str,
    rels: &str,
    types: &str,
    data: &[u8],
    preview: bool,
) -> (TempTestDir, PathBuf) {
    let dir = TempTestDir::new("equation_binding");
    let path = dir.path().join("in.docx");
    let mut zip = zip::ZipWriter::new(File::create(&path).unwrap());
    let opts = SimpleFileOptions::default();
    for (path, bytes) in [
        ("word/document.xml", doc.as_bytes()),
        ("word/_rels/document.xml.rels", rels.as_bytes()),
        ("[Content_Types].xml", types.as_bytes()),
        ("word/embeddings/expression.bin", data),
    ] {
        zip.start_file(path, opts).unwrap();
        zip.write_all(bytes).unwrap();
    }
    if preview {
        zip.start_file("word/media/preview.wmf", opts).unwrap();
        // The display bytes must never be interpreted as the formula.
        zip.write_all(b"inert preview").unwrap();
    }
    zip.finish().unwrap();
    (dir, path)
}

#[test]
fn converts_only_the_expression_and_keeps_surrounding_runs_and_warning() {
    let (_dir, path) = package(DOC, RELS, TYPES, &legacy_equation::sample_container(), true);
    let path = path.to_str().unwrap();
    let profile = preset_modern_report();
    let report =
        inspect_docx_conversion_losses(path, &profile, &DotxRoleMap::default(), None).unwrap();
    let (doc, warnings) = import_docx_for_conversion(path, &profile.id, None).unwrap();
    let analysis = analyze_docx_styles(path, profile).unwrap();
    assert_eq!(report.diagnostics.len(), 1);
    let diag = &report.diagnostics[0];
    assert_eq!(diag.code, "LEGACY_EQUATION_CONVERTED");
    assert_eq!(diag.category, "equation_conversion");
    assert_eq!(diag.source_bookmark.as_deref(), Some("odp1"));
    assert!(diag.message.contains("字体"));
    assert_eq!(warnings.as_slice(), std::slice::from_ref(&diag.message));
    assert!(analysis.warnings.contains(&diag.message));
    for doc in [report.doc, doc] {
        let [_, DocBlock::Paragraph { runs, .. }] = doc.blocks.as_slice() else {
            panic!("lost text")
        };
        assert_eq!(
            runs.iter()
                .map(|r| (r.text.as_str(), r.bold, r.math))
                .collect::<Vec<_>>(),
            [
                ("L ", Some(true), None),
                ("x+1", None, Some(MathKind::Omml)),
                ("\tR (7)", Some(true), None)
            ]
        );
        let json = serde_json::to_string(&doc).unwrap();
        assert!(json.contains("Ordinary"));
        assert!(
            !json.contains("preview")
                && !json.contains("OLEObject")
                && !json.contains("embeddings")
        );
    }
}

#[test]
fn a_late_toc_field_omits_both_equations_without_claiming_conversion() {
    let xml = DOC.replace(
        "</w:p></w:body>",
        r#"<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
        <m:r><m:t>z</m:t></m:r></m:oMath>
        <w:r><w:fldChar w:fldCharType="begin"/><w:instrText> TOC </w:instrText>
        <w:fldChar w:fldCharType="separate"/><w:fldChar w:fldCharType="end"/></w:r></w:p>
        <w:p><w:r><w:t>After</w:t></w:r></w:p></w:body>"#,
    );
    let (_dir, path) = package(
        &xml,
        RELS,
        TYPES,
        &legacy_equation::sample_container(),
        true,
    );
    let path = path.to_str().unwrap();
    let profile = preset_modern_report();
    let report =
        inspect_docx_conversion_losses(path, &profile, &DotxRoleMap::default(), None).unwrap();
    let (doc, warnings) = import_docx_for_conversion(path, &profile.id, None).unwrap();
    let analysis = analyze_docx_styles(path, profile).unwrap();
    assert_eq!(warnings.len(), 2);
    for code in ["COMPLEX_MATH_OMITTED", "EMBEDDED_EQUATION_OMITTED"] {
        let diag = report.diagnostics.iter().find(|d| d.code == code).unwrap();
        assert_eq!(diag.source_bookmark.as_deref(), Some("odp1"));
        assert!(warnings.contains(&diag.message));
        assert!(analysis.warnings.contains(&diag.message));
    }
    assert!(!report
        .diagnostics
        .iter()
        .any(|d| d.code == "LEGACY_EQUATION_CONVERTED"));
    assert_eq!(
        report
            .anchor_mappings
            .iter()
            .map(|a| a.source_anchor_id.as_str())
            .collect::<Vec<_>>(),
        ["odp0", "odp2"]
    );
    for doc in [report.doc, doc] {
        assert_eq!(doc.blocks.len(), 2);
        let json = serde_json::to_string(&doc).unwrap();
        assert!(json.contains("After"));
        assert!(!json.contains("x+1") && !json.contains("\"math\""));
    }
}

#[test]
fn caption_and_heading_bindings_do_not_flatten_an_equation_before_a_table() {
    let xml = DOC.replace("<w:p><w:r><w:rPr>", r#"<w:p><w:pPr><w:pStyle w:val="Sample"/></w:pPr><w:r><w:rPr>"#)
        .replace("</w:body>", "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body>");
    let (_dir, path) = package(
        &xml,
        RELS,
        TYPES,
        &legacy_equation::sample_container(),
        true,
    );
    let profile = preset_modern_report();
    for roles in [
        DotxRoleMap {
            caption: Some("Sample".into()),
            ..Default::default()
        },
        DotxRoleMap {
            h1: Some("Sample".into()),
            ..Default::default()
        },
    ] {
        let report =
            inspect_docx_conversion_losses(path.to_str().unwrap(), &profile, &roles, None).unwrap();
        let [_, DocBlock::Paragraph { runs, .. }, DocBlock::Table { caption: None, .. }] =
            report.doc.blocks.as_slice()
        else {
            panic!("equation was flattened into a heading or a caption")
        };
        assert_eq!(runs[1].math, Some(MathKind::Omml));
        assert_eq!(report.diagnostics.len(), 1);
        assert_eq!(report.diagnostics[0].code, "LEGACY_EQUATION_CONVERTED");
    }
}

fn assert_loss(doc: &str, rels: &str, types: &str, data: &[u8], preview: bool, code: &str) {
    let (_dir, path) = package(doc, rels, types, data, preview);
    let report = inspect_docx_conversion_losses(
        path.to_str().unwrap(),
        &preset_modern_report(),
        &DotxRoleMap::default(),
        None,
    )
    .unwrap();
    assert_eq!(report.diagnostics.len(), 1);
    assert_eq!(report.diagnostics[0].code, code);
    let [_, DocBlock::Paragraph { runs, .. }] = report.doc.blocks.as_slice() else {
        panic!("ordinary text was changed")
    };
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0].text, "L \tR (7)");
    assert!(runs[0].math.is_none());
}

#[test]
fn malformed_or_ambiguous_objects_and_links_never_convert() {
    let data = legacy_equation::sample_container();
    let omitted = "EMBEDDED_EQUATION_OMITTED";
    for doc in [
        DOC.replace("ShapeID=\"formula_a\"", "ShapeID=\"unknown\""),
        DOC.replace(
            "<w:body>",
            r#"<w:body><w:del><o:OLEObject ShapeID="formula_a"/></w:del>"#,
        ),
        DOC.replace("<v:path/>", r#"<v:fill ref:id="remote"/>"#),
        DOC.replace(
            "<v:path/>",
            &format!("<v:path/><!--{}-->", "x".repeat(64 * 1024)),
        ),
        DOC.replace("<v:path/>", &"<v:path/>".repeat(129)),
        DOC.replace("<v:path/>", "<v:imagedata ref:id=\"picture\"/>"),
        DOC.replace("<v:path/>", "<v:imagedata ref:id=\"unused\"/>"),
        DOC.replace("<v:path/>", "<w:r><w:t>hidden</w:t></w:r>"),
        DOC.replace("<w:body>", "<w:body><v:shape id=\"formula_a\"/>"),
        DOC.replace("<w:body>", "<w:body><w:bookmarkStart ref:id=\"data\"/>"),
        DOC.replace("DrawAspect=\"Content\"", "DrawAspect=\"Icon\""),
        DOC.replace("ref:id=\"picture\"", "ref:id=\"data\""),
        DOC.replace(
            "ref:id=\"picture\"",
            "src=\"file:///hidden\" ref:id=\"picture\"",
        ),
        DOC.replace(
            "xmlns:ref=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"",
            "xmlns:ref=\"urn:wrong\"",
        ),
    ] {
        assert_loss(&doc, RELS, TYPES, &data, true, omitted);
    }
    assert_loss(
        &DOC.replace("Type=\"Embed\"", "Type=\"Link\""),
        RELS,
        TYPES,
        &data,
        true,
        "LINKED_EQUATION_OMITTED",
    );
    assert_loss(
        &DOC.replace("Equation.DSMT4", "Unrelated.1"),
        RELS,
        TYPES,
        &data,
        true,
        "EMBEDDED_OBJECT_OMITTED",
    );
    assert_loss(DOC, RELS, TYPES, b"bad container", true, omitted);
    assert_loss(
        DOC,
        RELS,
        TYPES,
        &vec![0; legacy_equation::MAX_CONTAINER_BYTES + 1],
        true,
        omitted,
    );
    assert_loss(DOC, RELS, TYPES, &data, false, omitted);
}

#[test]
fn reject_invalid_types_owners_and_relationships() {
    let data = legacy_equation::sample_container();
    let omitted = "EMBEDDED_EQUATION_OMITTED";
    for rels in [
        RELS.replace("Id=\"picture\"","Id=\"data\""),
        RELS.replace("Target=\"media/","TargetMode=\"External\" Target=\"media/"),
        RELS.replace("Target=\"embeddings/","TargetMode=\"External\" Target=\"embeddings/"),
        RELS.replace("Target=\"embeddings/","Target=\"../word/embeddings/"),
        RELS.replace("Target=\"embeddings/","Target=\"https://invalid.example/embeddings/"),
        RELS.replace("/oleObject\"","/package\""),
        RELS.replace("/image\"","/oleObject\""),
        RELS.replace("Id=\"data\"","Id=\"other\""),
        RELS.replace("</Relationships>",r#"<Relationship Id="shadow" Type="other" Target="./embeddings/expression.bin"/></Relationships>"#),
    ] {assert_loss(DOC,&rels,TYPES,&data,true,omitted);}
    for types in [
        TYPES.replace("image/x-wmf", "image/png"),
        TYPES.replace(".oleObject", ".unknown"),
        TYPES.replace("Extension=\"bin\"", "Extension=\"wmf\""),
        TYPES.replace(
            "</Types>",
            r#"<Override PartName="/word/media/preview.wmf" ContentType="image/png"/></Types>"#,
        ),
    ] {
        assert_loss(DOC, RELS, &types, &data, true, omitted);
    }
}

#[test]
fn read_budget_is_cumulative_independent_of_decoding() {
    let limit = legacy_equation::MAX_CONTAINER_BYTES;
    let (_dir, path) = package(DOC, RELS, TYPES, &vec![0; limit], true);
    let mut pkg = DocxPackage::open(path.to_str().unwrap()).unwrap();
    let read = |pkg: &mut DocxPackage| {
        pkg.read_equation_container(
            "word/embeddings/expression.bin",
            "word/media/preview.wmf",
            limit,
        )
    };
    for _ in 0..(2 * 1024 * 1024 / limit) {
        assert_eq!(read(&mut pkg).unwrap().len(), limit);
    }
    assert!(read(&mut pkg).is_none());
}

#[test]
fn ambiguous_zip_names_disable_only_legacy_conversion() {
    let (_dir, path) = package(DOC, RELS, TYPES, &legacy_equation::sample_container(), true);
    let file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(&path)
        .unwrap();
    let mut writer = zip::ZipWriter::new_append(file).unwrap();
    writer
        .start_file(
            "word/embeddings/EXPRESSION.bin",
            SimpleFileOptions::default(),
        )
        .unwrap();
    writer.write_all(b"inert").unwrap();
    writer.finish().unwrap();
    let path = path.to_str().unwrap();
    let (doc, warnings) = import_docx_for_conversion(path, "modern-report", None).unwrap();
    assert_eq!(warnings.len(), 1);
    assert!(warnings[0].contains("已跳过公式"));
    assert_eq!(doc.blocks.len(), 2);
}
