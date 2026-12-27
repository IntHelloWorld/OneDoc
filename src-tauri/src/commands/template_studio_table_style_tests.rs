use super::*;

const BASE: &str = r#"<w:style w:type="table" w:default="on" w:styleId="Base">
    <w:name w:val="Private table name"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/>
    <w:tblPr><w:tblInd w:w="0" w:type="dxa"/>
    <w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/>
    <w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar>
    </w:tblPr></w:style>"#;

fn edges(mode: &str, size: u16) -> String {
    ["top", "left", "bottom", "right", "insideH", "insideV"]
        .iter()
        .map(|edge| {
            format!(r#"<w:{edge} w:val="{mode}" w:sz="{size}" w:space="0" w:color="auto"/>"#)
        })
        .collect()
}

#[tokio::test]
async fn adjacent_styled_text_preserves_whitespace_and_cell_boundaries_after_detach() {
    let run = |text, hint| {
        let property = if hint { r#" w:hint="eastAsia""# } else { "" };
        format!(
            r#"<w:r><w:rPr><w:rFonts w:ascii="Arial"{property}/><w:sz w:val="24"/></w:rPr><w:t xml:space="preserve">{text}</w:t></w:r>"#
        )
    };
    let pair = |left, right| format!("{}{}", run(left, true), run(right, true));
    let heading = pair("Heading", " 1");
    let normal = pair("Body", " text");
    let title = pair("Column", " A");
    let label = pair("A", " ");
    let spaces = run("   ", false);
    let value = pair("B", "C");
    let next = pair("Next", " paragraph");
    let other = pair("Other", " cell");
    let body = format!(
        r#"
        <w:p><w:pPr><w:outlineLvl w:val="0"/></w:pPr>{heading}</w:p>
        <w:p>{normal}</w:p>
        <w:tbl><w:tblPr><w:tblStyle w:val="Base"/></w:tblPr>
        <w:tr><w:tc><w:p>{title}</w:p></w:tc><w:tc><w:p/></w:tc></w:tr>
        <w:tr><w:tc><w:p>{label}{spaces}{value}</w:p><w:p>{next}</w:p></w:tc>
        <w:tc><w:p>{other}</w:p></w:tc></w:tr></w:tbl>"#
    );
    let (xml, bytes) = round_trip(&styled_input(&body, BASE), InputProfile::Source).await;
    let doc = String::from_utf8(parts(&bytes).remove("word/document.xml").unwrap()).unwrap();
    for text in [
        "Heading 1",
        "Body text",
        "Column A",
        "A ",
        "   ",
        "BC",
        "Next paragraph",
        "Other cell",
    ] {
        assert_eq!(xml.matches(&format!(">{text}</span>")).count(), 1, "{xml}");
        assert_eq!(
            doc.matches(&format!(r#"<w:t xml:space="preserve">{text}</w:t>"#))
                .count(),
            1,
            "{doc}"
        );
    }
    let row = xml.split_once("<tbody>").unwrap().1;
    assert!(row.contains("BC</span></p><p><span"));
    assert!(row.contains("Next paragraph</span></p></td><td><span"));
    assert_eq!(row.matches(r#"hint="eastAsia""#).count(), 4);
    assert_eq!(doc.matches(r#"w:hint="eastAsia""#).count(), 7);
}

#[tokio::test]
async fn six_row_form_resolves_styles_before_reopen_and_detached_export() {
    let styles = format!(
        r#"{BASE}<w:style w:type="table" w:styleId="Grid">
        <w:basedOn w:val="Base"/><w:uiPriority w:val="39"/><w:rsid w:val="00000012"/>
        <w:tblPr><w:tblBorders>{}</w:tblBorders></w:tblPr></w:style>"#,
        edges("single", 4)
    );
    let mut body = format!(
        r#"<w:tbl><w:tblPr><w:tblStyle w:val="Grid"/><w:tblW w:w="0" w:type="auto"/><w:jc w:val="center"/>
        <w:tblBorders>{}</w:tblBorders><w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>
        <w:tblGrid><w:gridCol w:w="1701"/><w:gridCol w:w="2835"/></w:tblGrid>"#,
        edges("none", 0)
    );
    for row in 0..6 {
        body.push_str(r#"<w:tr w:rsidR="00000012"><w:trPr><w:jc w:val="center"/></w:trPr>"#);
        for (width, align) in [(1701, "left"), (2835, "center")] {
            body.push_str(&format!(
                r#"<w:tc><w:tcPr><w:tcW w:w="{width}" w:type="dxa"/>"#
            ));
            if width == 2835 {
                body.push_str("<w:tcBorders>");
                if row > 0 {
                    body.push_str(r#"<w:top w:val="single" w:sz="4" w:space="0" w:color="auto"/>"#);
                }
                body.push_str(r#"<w:bottom w:val="single" w:sz="4" w:space="0" w:color="auto"/></w:tcBorders>"#);
            }
            body.push_str(&format!(
                r#"</w:tcPr><w:p><w:pPr><w:spacing w:line="400" w:lineRule="exact"/><w:jc w:val="{align}"/>
                <w:rPr><w:rFonts w:ascii="楷体" w:eastAsia="楷体" w:hAnsi="楷体"/><w:sz w:val="28"/></w:rPr></w:pPr>
                <w:r><w:rPr><w:rFonts w:ascii="楷体" w:eastAsia="楷体" w:hAnsi="楷体" w:hint="eastAsia"/><w:sz w:val="28"/></w:rPr>
                <w:t>Item {row}</w:t></w:r></w:p></w:tc>"#
            ));
        }
        body.push_str("</w:tr>");
    }
    body.push_str("</w:tbl>");
    let (_, bytes) = round_trip(&styled_input(&body, &styles), InputProfile::Source).await;
    let doc = String::from_utf8(parts(&bytes).remove("word/document.xml").unwrap()).unwrap();
    let table = doc
        .split_once("<w:tbl>")
        .unwrap()
        .1
        .split_once("</w:tbl>")
        .unwrap()
        .0;
    assert!(!table.contains("<w:tblStyle") && !table.contains("<w:tblHeader"));
    assert!(table.contains(r#"<w:tblInd w:w="0" w:type="dxa"/>"#));
    assert_eq!(table.matches(r#"w:w="108" w:type="dxa""#).count(), 2);
    assert_eq!(table.matches(r#"w:val="none"/>"#).count(), 6);
    assert!(!table.contains(r#"w:val="nil""#));
    assert_eq!(
        table
            .matches(r#"w:val="single" w:sz="4" w:space="0" w:color="auto""#)
            .count(),
        11
    );
    assert_eq!(
        table
            .matches(r#"<w:trPr><w:jc w:val="center"/></w:trPr>"#)
            .count(),
        6
    );
    assert_eq!(table.matches(r#"<w:jc w:val="center"/>"#).count(), 13);
    assert_eq!(table.matches(r#"<w:jc w:val="left"/>"#).count(), 6);
    assert_eq!(
        table.matches(r#"w:line="400" w:lineRule="exact""#).count(),
        12
    );
    assert_eq!(table.matches(r#"<w:sz w:val="28"/>"#).count(), 24);
    assert_eq!(
        table
            .matches(r#"w:ascii="楷体" w:hAnsi="楷体" w:eastAsia="楷体""#)
            .count(),
        24
    );
    assert_eq!(table.matches(r#"w:hint="eastAsia""#).count(), 12);
    assert!(!table.contains("<w:b/>"));
    assert_eq!(table.matches(r#"<w:b w:val="0"/>"#).count(), 24);
}

const TABLE: &str = r#"<w:tbl><w:tblPr><w:tblStyle w:val="Form"/>
    <w:tblBorders><w:top w:val="none"/></w:tblBorders>
    <w:tblCellMar><w:right w:w="0" w:type="dxa"/></w:tblCellMar>
    </w:tblPr>
    <w:tr><w:trPr><w:jc w:val="right"/><w:cantSplit w:val="0"/></w:trPr>
    <w:tc><w:p><w:pPr><w:rPr><w:rFonts w:ascii="A&amp;B"/><w:sz w:val="20"/></w:rPr></w:pPr>
    <w:r><w:t>First</w:t></w:r></w:p></w:tc></w:tr>
    <w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>"#;
const FORM: &str = r#"<w:style w:type="table" w:styleId="Form" w:default="false">
    <w:basedOn w:val="Base"/>
    <w:tblPr><w:tblInd w:type="dxa" w:w="205"/><w:tblBorders>
    <w:top w:val="single" w:sz="8" w:color="445566"/><w:insideH w:val="single" w:sz="6"/>
    </w:tblBorders><w:tblCellMar><w:top w:w="11" w:type="dxa"/></w:tblCellMar></w:tblPr>
    <w:trPr><w:cantSplit/><w:jc w:val="left"/></w:trPr>
    <w:tblStylePr w:type="wholeTable"><w:tblPr><w:tblCellMar><w:top w:w="27" w:type="dxa"/></w:tblCellMar></w:tblPr></w:tblStylePr>
    </w:style>"#;

#[tokio::test]
async fn table_and_cell_border_suppression_survives_style_inheritance_and_detach() {
    let base = BASE.replace(
        "</w:tblPr>",
        r#"<w:tblBorders><w:top w:val="none"/><w:left w:val="none" w:sz="4" w:color="auto"/>
        <w:right w:val="nil"/><w:insideH w:val="nil"/></w:tblBorders></w:tblPr>"#,
    );
    let derived = FORM.replace("<w:tblBorders>", r#"<w:tblBorders><w:right w:val="none"/>"#);
    let table = TABLE.replace(
        "<w:tc><w:p/>",
        r#"<w:tc><w:tcPr><w:tcBorders><w:top w:val="nil"/><w:right w:val="none" w:sz="0"/>
        <w:bottom w:val="single" w:sz="6"/></w:tcBorders></w:tcPr><w:p/>"#,
    );
    let nil = table.replace(r#"w:top w:val="none""#, r#"w:top w:val="nil""#);
    let source = styled_input(&format!("{table}{nil}{table}"), &format!("{base}{derived}"));
    let mut profile = preset_modern_report();
    docx_inspector::convert_ordinary_content(&source, &mut profile).unwrap();
    // Intern identical tables, but never collapse none and nil into one layout.
    assert_eq!(profile.table_layouts.unwrap().len(), 2);
    let (_, bytes) = round_trip(&source, InputProfile::Source).await;
    let doc = String::from_utf8(parts(&bytes).remove("word/document.xml").unwrap()).unwrap();
    let tables: Vec<_> = doc.split("<w:tbl>").skip(1).collect();
    assert_eq!(tables.len(), 3);
    for (table, top) in tables.into_iter().zip(["none", "nil", "none"]) {
        let table = table.split_once("</w:tbl>").unwrap().0;
        assert!(table.contains(&format!(
            r#"<w:tblBorders><w:top w:val="{top}"/><w:left w:val="none"/><w:right w:val="none"/><w:insideH w:val="single" w:sz="6" w:space="0"/></w:tblBorders>"#
        )));
        assert!(table.contains(
            r#"<w:tcBorders><w:top w:val="nil"/><w:bottom w:val="single" w:sz="6" w:space="0"/><w:right w:val="none"/></w:tcBorders>"#
        ));
    }
}

#[test]
fn independent_selection_and_sparse_overrides_do_not_mutate_cached_ancestors() {
    let plain = "<w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>";
    let alternate = TABLE.replace(r#"w:val="Form""#, r#"w:val="Alternate""#);
    let styles = format!(
        r#"{FORM}{BASE}<w:style w:type="table" w:styleId="Alternate">
        <w:basedOn w:val="Base"/><w:tblPr><w:tblInd w:w="33"/><w:tblCellMar><w:left w:w="0"/></w:tblCellMar></w:tblPr></w:style>
        <w:style w:type="table" w:styleId="NotSelected"><w:tblStylePr w:type="firstRow"/></w:style>"#
    );
    let source = styled_input(&format!("{TABLE}{plain}{alternate}{TABLE}"), &styles);
    let mut profile = preset_modern_report();
    let blocks = docx_inspector::convert_ordinary_content(&source, &mut profile).unwrap();
    assert_eq!(blocks.len(), 4);
    let layouts = profile.table_layouts.unwrap();
    assert_eq!(layouts.len(), 3);
    assert!(!serde_json::to_string(&layouts)
        .unwrap()
        .contains("Private table name"));
    let form = &layouts[0];
    assert_eq!(form.indent_twips, Some(205));
    assert_eq!(form.borders.as_ref().unwrap().top.as_ref().unwrap().size, 0);
    assert_eq!(
        form.borders
            .as_ref()
            .unwrap()
            .inside_h
            .as_ref()
            .unwrap()
            .size,
        6
    );
    let margins = form.margins.as_ref().unwrap();
    assert_eq!(
        (margins.top, margins.left, margins.bottom, margins.right),
        (Some(27), Some(108), Some(0), Some(0))
    );
    assert_eq!(form.row_style(0).placement.as_deref(), Some("right"));
    assert_eq!(form.row_style(1).placement.as_deref(), Some("left"));
    assert_eq!(form.row_style(0).cant_split, Some(false));
    assert_eq!(form.row_style(1).cant_split, Some(true));
    assert_eq!(
        form.cell_style(0, 0).mark.unwrap().ascii.as_deref(),
        Some("A&B")
    );
    assert_eq!(layouts[1].indent_twips, Some(0));
    assert_eq!(layouts[1].margins.as_ref().unwrap().right, Some(108));
    assert!(layouts[1].borders.is_none());
    assert_eq!(layouts[2].margins.as_ref().unwrap().left, Some(0));
    assert_eq!(layouts[2].indent_twips, Some(33));
}

#[tokio::test]
async fn cell_highlight_resets_remain_on_the_final_mark_or_the_original_text_run() {
    let reset = r#"<w:highlight w:val="none"/>"#;
    let body = format!(
        r#"<w:tbl><w:tblPr><w:tblStyle w:val="Form"/></w:tblPr>
        <w:tblGrid><w:gridCol w:w="1200"/><w:gridCol w:w="1800"/></w:tblGrid>
        <w:tr><w:tc>
        <w:p><w:r><w:rPr>{reset}</w:rPr><w:t>Run</w:t></w:r></w:p>
        <w:p><w:pPr><w:rPr><w:b w:val="0"/><w:sz w:val="28"/>{reset}</w:rPr></w:pPr>
        <w:r><w:t>Mark</w:t></w:r></w:p>
        </w:tc><w:tc><w:p><w:pPr><w:rPr>{reset}</w:rPr></w:pPr></w:p></w:tc></w:tr>
        <w:tr><w:tc><w:p/></w:tc><w:tc><w:p><w:r><w:t>Inherit</w:t></w:r></w:p></w:tc></w:tr>
        </w:tbl>"#
    );
    let source = styled_input(&body, &format!("{BASE}{FORM}"));
    let mut profile = preset_modern_report();
    docx_inspector::convert_ordinary_content(&source, &mut profile).unwrap();
    let layout = &profile.table_layouts.as_ref().unwrap()[0];
    let cell = layout.cell_style(0, 0);
    assert_eq!(cell.end_mark_bold, Some(false));
    assert_eq!(cell.mark.unwrap().size_half_pt, Some(28));
    for col in 0..2 {
        let mark = layout.cell_style(0, col).mark.unwrap();
        assert_eq!(mark.highlight, Some(crate::models::RunHighlight::None));
        assert!(layout.cell_style(1, col).mark.is_none());
    }
    let (xml, bytes) = round_trip(&source, InputProfile::Source).await;
    // Only the visible run belongs in ODXML. Both end marks use the profile.
    assert_eq!(xml.matches(r#"highlight="none""#).count(), 1);
    let doc = String::from_utf8(parts(&bytes).remove("word/document.xml").unwrap()).unwrap();
    let table = doc
        .split_once("<w:tbl>")
        .unwrap()
        .1
        .split_once("</w:tbl>")
        .unwrap()
        .0;
    assert_eq!(table.matches(reset).count(), 3);
    let paragraphs: Vec<_> = table
        .split("<w:p>")
        .skip(1)
        .map(|p| {
            p.split_once("</w:p>")
                .unwrap()
                .0
                .split_once("</w:pPr>")
                .unwrap()
        })
        .collect();
    assert_eq!(paragraphs.len(), 5);
    for (i, (mark, text)) in paragraphs.iter().enumerate() {
        assert_eq!(mark.contains(reset), i == 1 || i == 2);
        assert_eq!(text.contains(reset), i == 0);
    }
    assert!(paragraphs[1].0.contains(r#"<w:sz w:val="28"/>"#));
    assert!(paragraphs[2].1.is_empty());
}

#[test]
fn malformed_or_unrepresentable_cell_highlights_block_conversion() {
    let reset = r#"<w:highlight w:val="none"/>"#;
    let mark = |flag: &str| format!("<w:p><w:pPr><w:rPr>{flag}</w:rPr></w:pPr></w:p>");
    for paragraphs in [
        mark(r#"<w:highlight w:val="yellow"/>"#),
        mark(r#"<w:highlight w:val="NONE"/>"#),
        mark(r#"<w:highlight xmlns:w="urn:foreign" w:val="none"/>"#),
        mark(r#"<w:highlight w:val="none"><w:sz w:val="28"/></w:highlight>"#),
        mark("<w:highlight/>"),
        mark(&reset.repeat(2)),
        format!("{}<w:p/>", mark(reset)),
        format!("<w:p><w:rPr>{reset}</w:rPr></w:p>"),
        format!("<w:p><w:sdt><w:sdtPr><w:rPr>{reset}</w:rPr></w:sdtPr></w:sdt></w:p>"),
    ] {
        let source = input(&format!(
            "<w:tbl><w:tr><w:tc>{paragraphs}</w:tc></w:tr></w:tbl>"
        ));
        let mut profile = preset_modern_report();
        assert!(
            docx_inspector::convert_ordinary_content(&source, &mut profile).is_err(),
            "{paragraphs}"
        );
        assert!(profile.table_layouts.is_none());
    }
    let inherited = styled_input(
        "<w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>",
        r#"<w:style w:type="paragraph" w:styleId="Body" w:default="1"><w:rPr><w:highlight w:val="yellow"/></w:rPr></w:style>"#,
    );
    assert!(
        docx_inspector::convert_ordinary_content(&inherited, &mut preset_modern_report()).is_err()
    );
}

#[tokio::test]
async fn explicit_row_height_replaces_the_complete_inherited_height() {
    let styled = FORM.replace(
        "<w:cantSplit/>",
        r#"<w:cantSplit/><w:trHeight w:val="560" w:hRule="exact"/>"#,
    );
    let body = TABLE.replace("<w:trPr>", r#"<w:trPr><w:trHeight w:val="200"/>"#);
    let source = styled_input(&body, &format!("{BASE}{styled}"));
    let (_, bytes) = round_trip(&source, InputProfile::Source).await;
    let doc = String::from_utf8(parts(&bytes).remove("word/document.xml").unwrap()).unwrap();
    let mut rows = doc.split("<w:tr>").skip(1);
    assert!(rows
        .next()
        .unwrap()
        .contains(r#"<w:trHeight w:val="200" w:hRule="atLeast"/>"#));
    assert!(rows
        .next()
        .unwrap()
        .contains(r#"<w:trHeight w:val="560" w:hRule="exact"/>"#));
}

#[test]
fn unrelated_shell_defaults_cannot_reappear_on_a_detached_grid() {
    let plain = "<w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>";
    let selected = r#"<w:style w:type="table" w:styleId="Form"/>"#;
    let default = |props: &str| {
        format!(
            r#"<w:style w:type="table" w:default="1" w:styleId="Other">{props}</w:style>{selected}"#
        )
    };
    for props in [
        r#"<w:tblPr><w:tblBorders><w:bottom w:val="single" w:sz="4"/></w:tblBorders></w:tblPr>"#,
        r#"<w:tblStylePr w:type="firstRow"><w:rPr><w:b/></w:rPr></w:tblStylePr>"#,
        r#"<w:trPr><w:jc w:val="right"/></w:trPr>"#,
    ] {
        let source = styled_input(TABLE, &default(props));
        let mut profile = preset_modern_report();
        assert!(docx_inspector::convert_ordinary_content(&source, &mut profile).is_err());
        assert!(profile.table_layouts.is_none());
    }
    // Even when the default has already been cached by a previous table.
    let source = styled_input(&format!("{plain}{TABLE}"), &format!("{BASE}{selected}"));
    let mut profile = preset_modern_report();
    let error = docx_inspector::convert_ordinary_content(&source, &mut profile).unwrap_err();
    assert!(error.contains("第 2 项") && error.contains("默认表格样式"));
    assert!(profile.table_layouts.is_none());
    let source = styled_input(TABLE, &default(r#"<w:name w:val="Only a name"/>"#));
    docx_inspector::convert_ordinary_content(&source, &mut profile).unwrap();
}

#[test]
fn unsupported_chains_and_cell_marks_reject_the_entire_import() {
    let styles = format!("{BASE}{FORM}");
    for root in ["<w:styles>", r#"<w:styles xmlns:w="urn:wrong">"#] {
        let mut entries = parts(&styled_input(TABLE, &styles));
        entries.insert(
            "word/styles.xml".into(),
            format!("{root}{styles}</w:styles>").into_bytes(),
        );
        assert!(docx_inspector::convert_ordinary_content(
            &pack(entries),
            &mut preset_modern_report()
        )
        .is_err());
    }
    let reject = |body: &str, styles: &str| {
        let mut profile = preset_modern_report();
        let source = styled_input(&format!("<w:p/>{body}"), styles);
        let error = docx_inspector::convert_ordinary_content(&source, &mut profile).unwrap_err();
        assert!(error.contains("第 2 项"), "{error}");
        assert!(profile.table_layouts.is_none() && profile.paragraph_layouts.is_none());
    };
    for invalid in [
        BASE.into(),
        FORM.into(),
        format!("{styles}{FORM}"),
        styles.replace(r#"w:val="Base""#, r#"w:val="Form""#),
        styles.replace("<w:semiHidden/>", r#"<w:basedOn w:val="Form"/>"#),
        styles.replacen(r#"w:type="table""#, r#"w:type="paragraph""#, 1),
        styles.replace("wholeTable", "firstRow"),
        styles.replace("w:default=", r#"xmlns:x="urn:wrong" x:default="#),
        styles.replace("w:default=", "xmlns:default="),
        styles.replace("w:styleId=", r#"xmlns:x="urn:wrong" x:styleId="#),
        styles.replace(r#"w:default="false""#, r#"w:default="true""#),
        styles.replace(r#"w:sz="8""#, r#"w:sz="400""#),
        styles.replace("445566", "NOTRGB"),
        styles.replace("w:insideH", "w:diagonal"),
        styles.replace("w:tblInd", "w:x:tblInd"),
        format!(
            r#"{}<w:style w:type="table" w:styleId="Foreign"><w:rPr><w:b/></w:rPr></w:style>"#,
            styles.replace("<w:basedOn ", r#"<w:basedOn xmlns:val="Foreign" "#)
        ),
        styles.replace("w:basedOn", "w:inherited"),
        styles.replace("<w:basedOn ", r#"<w:basedOn w:val="Base"/><w:basedOn "#),
        styles.replace("<w:tblPr>", r#"<w:tblPr xmlns:w="urn:wrong">"#),
        styles.replace("<w:semiHidden/>", "<w:rPr><w:b/></w:rPr>"),
        styles.replace("<w:semiHidden/>", "<w:tcPr><w:noWrap/></w:tcPr>"),
        styles.replace("w:w=\"205\"", "w:w=\"-1\""),
    ] {
        reject(TABLE, &invalid);
    }
    for invalid in [
        TABLE.replace("w:val=\"Form\"", "w:val=\"\""),
        TABLE.replace("w:val=\"right\"", "w:val=\"both\""),
        TABLE.replace("w:val=\"20\"", "w:val=\"401\""),
        TABLE.replace("w:jc", "w:x:jc"),
        TABLE.replace(
            "<w:trPr>",
            r#"<w:trPr><w:trHeight w:val="0" w:hRule="exact"/>"#,
        ),
        TABLE.replace("w:ascii", "w:asciiTheme"),
        TABLE.replace("<w:sz ", "<w:sz w:val=\"10\"/><w:sz "),
        TABLE.replace("</w:rPr>", "<w:rtl/></w:rPr>"),
        TABLE.replace("</w:p></w:tc>", "</w:p><w:p/></w:tc>"),
        TABLE.replace("<w:tblPr>", "<w:tblPr><w:tblStyle w:val=\"Form\"/>"),
    ] {
        reject(&invalid, &styles);
    }
}
