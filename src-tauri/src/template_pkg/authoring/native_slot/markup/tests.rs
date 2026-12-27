use super::*;

fn paragraph(properties: &str) -> String {
    format!("<w:p><w:pPr>{properties}</w:pPr></w:p>")
}

fn table(properties: &str) -> String {
    format!(
        r#"<w:tbl><w:tblPr><w:tblW w:type="auto" w:w="0"/><w:tblLayout w:type="fixed"/>{properties}</w:tblPr><w:tblGrid><w:gridCol w:w="3450"/></w:tblGrid><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>"#
    )
}

#[test]
fn retains_native_indents_rules_and_table_look_without_synthesizing_runs() {
    let rule = paragraph(concat!(
        r#"<w:pBdr><w:bottom w:val="single" w:sz="12" w:space="1" w:color="C00000"/></w:pBdr>"#,
        r#"<w:spacing w:lineRule="exact" w:line="560" w:before="240" w:after="0"/>"#,
        r#"<w:ind w:firstLineChars="200" w:firstLine="400"/>"#
    ));
    let look = table(concat!(
        r#"<w:tblLook w:firstColumn="1" w:firstRow="1" w:lastColumn="0""#,
        r#" w:lastRow="0" w:noHBand="0" w:noVBand="1" w:val="04A0"/>"#
    ));
    check(&format!("{rule}{look}{rule}"), false).unwrap();
    for bad in [
        rule.replace("400", "-1"),
        rule.replace("200", "31681"),
        rule.replace("firstLineChars", "hangingChars"),
        rule.replace("w:firstLineChars", "xmlns:firstLineChars"),
        rule.replace("w:sz=\"12\"", "w:sz=\"97\""),
        rule.replace("bottom", "insideH"),
        rule.replace("w:val=\"single\"", ""),
        paragraph("<w:pBdr/>"),
        paragraph("<w:ind/>"),
        look.replace("04A0", "04A1"),
        look.replace("04A0", "04G0"),
        look.replace("04A0", "A0"),
        look.replace("04A0", "00A0"),
        look.replace("firstColumn", "lastRow"),
        look.replace("w:firstColumn", "r:id"),
        look.replace("w:firstColumn", "xmlns:firstColumn"),
    ] {
        assert!(check(&bad, false).is_err(), "accepted {bad}");
    }
}

#[test]
fn a_story_reference_needs_one_typed_slot_on_the_section() {
    let footer = r#"<w:footerReference w:type="default" r:id="rId9"/>"#;
    let section = format!(
        r#"<w:sectPr w:rsidR="00AA00FF" w:rsidRPr="0000000A" w:rsidSect="0000000B"><w:headerReference w:type="default" r:id="h1"/><w:headerReference r:id="first" w:type="first"/>{footer}<w:pgSz w:w="11906" w:h="16838"/></w:sectPr>"#
    );
    check(&section, true).unwrap();
    assert!(check(&section, false).is_err());
    assert!(check(&paragraph(footer), false).is_err());
    for bad in [
        section.replace("00AA00FF", "00ZZ00FF"),
        section.replace("0000000A", "0"),
        section.replace("rsidSect", "unknown"),
        section.replace(footer, &footer.repeat(2)),
        section.replace("r:id=\"rId9\"", ""),
        section.replace("r:id", "w:id"),
        section.replace("r:id", "xmlns:id"),
        section.replace("rId9", "../footer"),
        section.replace("rId9", "rel&#57;"),
        section.replace("rId9", ""),
        section.replace("w:type=\"default\"", ""),
        section.replace("w:type=\"first\"", r#"w:type="default""#),
        section.replace("w:type=\"first\"", r#"w:type="other""#),
        section.replace("w:pgSz", "w:pgSz r:id=\"footer\""),
        section.replace(
            "w:footerReference",
            r#"w:footerReference xmlns:r="urn:other""#,
        ),
    ] {
        assert!(check(&bad, true).is_err(), "accepted {bad}");
    }
}

#[test]
fn section_properties_belong_only_to_the_document_or_a_top_level_paragraph() {
    let section = concat!(
        r#"<w:sectPr w:rsidSect="0A0C0D0E"><w:headerReference w:type="first" r:id="h1"/>"#,
        r#"<w:footerReference w:type="default" r:id="f1"/>"#,
        r#"<w:pgSz w:w="16838" w:h="11906" w:code="9" w:orient="landscape"/>"#,
        r#"<w:pgBorders><w:top w:val="none" w:sz="0" w:space="0"/></w:pgBorders>"#,
        r#"<w:pgNumType w:start="1"/><w:cols w:space="425"/><w:titlePg/>"#,
        r#"<w:docGrid w:linePitch="312" w:type="lines" w:charSpace="0"/></w:sectPr>"#
    );
    let carrier = paragraph(&format!(r#"<w:pStyle w:val="1"/><w:rPr/>{section}"#));
    check(section, true).unwrap();
    check(&carrier.repeat(2), false).unwrap();
    for bad in [
        table("").replace("<w:p/>", &carrier),
        paragraph(&format!("{section}<w:rPr/>")),
        paragraph(&section.repeat(2)),
        carrier.replace("w:start=\"1\"", "w:start=\"0\""),
        carrier.replace("w:start=\"1\"", "w:start=\"32768\""),
        carrier.replace("w:start=\"1\"", ""),
        carrier.replace("w:code=\"9\"", "w:code=\"65536\""),
        carrier.replace("w:top", "w:insideV"),
        carrier.replace("w:titlePg", "w:titlePg w:val=\"maybe\""),
        carrier.replace("lines", "linesOrOther"),
        carrier.replace("w:charSpace=\"0\"", "w:charSpace=\"100\""),
        carrier.replace("w:pgBorders", "w:pgBorders r:id=\"rel1\""),
    ] {
        assert!(check(&bad, false).is_err(), "accepted {bad}");
    }
}

#[test]
fn native_paragraph_marks_and_inline_separators_keep_distinct_attributes() {
    let body = concat!(
        r#"<w:p w14:paraId="7FFFFFFF" w:rsidP="000001AA" w:rsidRDefault="00FFAA01"><w:pPr>"#,
        r#"<w:pStyle w:val="Heading2"/><w:keepNext w:val="0"/><w:widowControl/><w:shd w:val="clear"/>"#,
        r#"<w:tabs><w:tab w:val="left" w:pos="0"/><w:tab w:val="right" w:leader="dot" w:pos="840"/></w:tabs>"#,
        r#"<w:spacing w:line="312" w:lineRule="exact" w:before="40" w:beforeLines="50" w:afterAutospacing="0"/>"#,
        r#"<w:ind w:left="-420" w:leftChars="-200" w:hanging="480" w:firstLineChars="0"/>"#,
        r#"<w:outlineLvl w:val="9"/><w:rPr><w:color w:val="auto"/><w:highlight w:val="none"/></w:rPr></w:pPr>"#,
        r#"<w:r w:rsidRPr="AB000001"><w:rPr><w:rStyle w:val="Char1"/><w:rFonts w:asciiTheme="minorHAnsi" w:hint="eastAsia"/>"#,
        r#"<w:spacing w:val="-20"/><w:w w:val="100"/><w:kern w:val="2"/><w:u w:val="dotted"/>"#,
        r#"<w:vertAlign w:val="baseline"/><w:lang w:val="en" w:eastAsia="zh-CN" w:bidi="ar-SA"/></w:rPr>"#,
        r#"<w:br w:type="page"/><w:lastRenderedPageBreak/><w:cr/><w:tab/><w:sym w:font="Wingdings" w:char="00A8"/>"#,
        r#"<w:t>Visible</w:t></w:r></w:p>"#
    );
    check(body, false).unwrap();
    for bad in [
        body.repeat(2),
        body.replace("7FFFFFFF", "80000000"),
        body.replace("7FFFFFFF", "00000000"),
        body.replace("7FFFFFFF", "1"),
        body.replace("w14:paraId", "w:paraId"),
        body.replace("w14:paraId", r#"xmlns:w14="urn:other" w14:paraId"#),
        body.replace("000001AA", "0000xxxx"),
        body.replace("Heading2", "../part"),
        body.replace("Char1", "Char&#49;"),
        body.replace("w:beforeLines=\"50\"", "w:beforeLines=\"-1\""),
        body.replace("w:before=\"40\"", "w:val=\"40\""),
        body.replace("w:val=\"-20\"", "w:after=\"20\""),
        body.replace("w:val=\"9\"", "w:val=\"10\""),
        body.replace("w:val=\"100\"", "w:val=\"601\""),
        body.replace("w:val=\"none\"", "w:val=\"yellow\""),
        body.replace("zh-CN", "zh-../../"),
        body.replace("w:pos=\"840\"", "w:pos=\"0\""),
        body.replace("w:pos=\"840\"", ""),
        body.replace("<w:tab/>", "<w:tab w:pos=\"1\"/>"),
        body.replace("w:type=\"page\"", "w:type=\"column\""),
        body.replace("w:char=\"00A8\"", ""),
        body.replace("00A8", "D800"),
    ] {
        assert!(check(&bad, false).is_err(), "accepted {bad}");
    }
}

#[test]
fn numbering_level_and_id_are_an_ordered_pair_with_a_narrow_clear_form() {
    let num = |level: &str, id: &str| {
        paragraph(&format!(
            r#"<w:numPr><w:ilvl w:val="{level}"/><w:numId w:val="{id}"/></w:numPr>"#
        ))
    };
    for valid in [num("0", "8"), num("8", "1"), num("0", "0"), num("-1", "0")] {
        check(&valid, false).unwrap();
    }
    for bad in [
        num("-1", "1"),
        num("9", "1"),
        num("-2", "0"),
        num("1", "-1"),
        num("0", "32768"),
        paragraph(r#"<w:numPr><w:ilvl w:val="1"/></w:numPr>"#),
        paragraph(r#"<w:numPr><w:numId w:val="1"/><w:ilvl w:val="1"/></w:numPr>"#),
        paragraph(
            r#"<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/><w:numId w:val="2"/></w:numPr>"#,
        ),
    ] {
        assert!(check(&bad, false).is_err(), "accepted {bad}");
    }
}

#[test]
fn native_vertical_merges_require_the_same_coverage_and_empty_continuations() {
    let grid = concat!(
        r#"<w:tbl><w:tblPr><w:tblStyle w:val="Grid"/><w:tblInd w:w="108" w:type="dxa"/>"#,
        r#"<w:tblCellMar><w:top w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>"#,
        r#"<w:tblGrid><w:gridCol w:w="1600"/><w:gridCol w:w="1400"/></w:tblGrid>"#,
        r#"<w:tr w14:paraId="00010001"><w:tblPrEx><w:tblCellMar><w:left w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPrEx>"#,
        r#"<w:trPr><w:tblHeader/><w:jc w:val="center"/></w:trPr>"#,
        r#"<w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge w:val="restart"/></w:tcPr><w:p/></w:tc></w:tr>"#,
        r#"<w:tr w14:paraId="00010002"><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge w:val="continue"/></w:tcPr>"#,
        r#"<w:p><w:pPr><w:rPr/></w:pPr></w:p></w:tc></w:tr></w:tbl>"#
    );
    check(grid, false).unwrap();
    for bad in [
        grid.replace("restart", "continue"),
        grid.replace("continue", "other"),
        grid.replace("w:val=\"continue\"", "w:val=\"\""),
        grid.replace("00010002", "00010001"),
        grid.replace("w:w=\"108\"", "w:val=\"108\""),
        grid.replace("w:type=\"dxa\"", ""),
        grid.replace("</w:pPr>", "</w:pPr><w:r><w:t>hidden</w:t></w:r>"),
        grid.replace(
            r#"<w:gridSpan w:val="2"/><w:vMerge w:val="continue"/>"#,
            r#"</w:tcPr><w:p/></w:tc><w:tc><w:tcPr><w:vMerge w:val="continue"/>"#,
        ),
    ] {
        assert!(check(&bad, false).is_err(), "accepted {bad}");
    }
}

#[test]
fn row_layout_exceptions_require_explicit_fixed_layout_and_a_complete_grid() {
    let layout = r#"<w:tblLayout w:type="fixed"/>"#;
    let borders = r#"<w:tblBorders><w:bottom w:val="single" w:sz="4"/></w:tblBorders>"#;
    let margins = r#"<w:tblCellMar><w:left w:w="108" w:type="dxa"/></w:tblCellMar>"#;
    let rows = format!(
        r#"<w:tbl><w:tblPr>{layout}</w:tblPr><w:tblGrid><w:gridCol w:w="1000"/><w:gridCol w:w="1100"/></w:tblGrid>
        <w:tr><w:tblPrEx>{borders}{layout}{margins}</w:tblPrEx><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p/></w:tc></w:tr>
        <w:tr><w:tblPrEx>{borders}{layout}</w:tblPrEx><w:tc><w:p/></w:tc><w:tc><w:p/></w:tc></w:tr></w:tbl>"#
    );
    check(&rows, false).unwrap();
    // The table-wide layout has its own grammar.
    check(&rows.replacen("fixed", "autofit", 1), false).unwrap();
    for invalid in [
        "<w:tblLayout/>",
        r#"<w:tblLayout w:type="autofit"/>"#,
        r#"<w:tblLayout w:type="fixed" r:id="extra"/>"#,
        r#"<w:tblLayout xmlns:type="fixed"/>"#,
        r#"<w:tblLayout w:type="fixed"><w:tblStyle w:val="extra"/></w:tblLayout>"#,
    ] {
        let bad = rows.replace(
            &format!("{borders}{layout}"),
            &format!("{borders}{invalid}"),
        );
        assert!(check(&bad, false).is_err(), "accepted {invalid}");
    }
    for bad in [
        rows.replace(&format!("{borders}{layout}"), &format!("{layout}{borders}")),
        rows.replace(&format!("{layout}{margins}"), &format!("{margins}{layout}")),
        rows.replace(&format!("{layout}{margins}"), &format!("{layout}{layout}")),
        rows.replace("<w:tblPrEx>", "<w:trPr/><w:tblPrEx>"),
        rows.replace("<w:tblPrEx>", &format!("{layout}<w:tblPrEx>")),
        rows.replace("w:val=\"2\"", "w:val=\"1\""),
    ] {
        assert!(check(&bad, false).is_err(), "accepted {bad}");
    }
}

#[test]
fn language_may_omit_all_attributes_but_remains_a_run_property() {
    let xml = concat!(
        "<w:p><w:pPr><w:rPr><w:lang/></w:rPr></w:pPr>",
        "<w:r><w:rPr><w:lang></w:lang></w:rPr><w:t>A</w:t></w:r></w:p>"
    );
    check(xml, false).unwrap();
    for invalid in [
        r#"<w:lang w:val=""/>"#,
        r#"<w:lang w:bidi="invalid"/>"#,
        r#"<w:lang w:eastAsia="en-US" r:id="extra"/>"#,
        r#"<w:lang xmlns:w="urn:wrong"/>"#,
        "<w:lang/><w:lang/>",
        "<w:lang><w:b/></w:lang>",
    ] {
        assert!(
            check(&xml.replace("<w:lang/>", invalid), false).is_err(),
            "accepted {invalid}"
        );
    }
    assert!(check("<w:p><w:pPr><w:lang/></w:pPr></w:p>", false).is_err());
    assert!(check("<w:sectPr><w:pgNumType/></w:sectPr>", true).is_err());
}

#[test]
fn no_stateful_or_graphic_payload_is_accepted_as_passive_formatting() {
    for bad in [
        "<w:p><w:bookmarkStart/></w:p>",
        "<w:p><w:hyperlink/></w:p>",
        "<w:p><w:sdt/></w:p>",
        "<w:p><w:r><w:fldChar/></w:r></w:p>",
        "<w:p><w:r><w:instrText>TIME</w:instrText></w:r></w:p>",
        "<w:p><w:r><w:rPr><w:webHidden/></w:rPr></w:r></w:p>",
        "<w:p><w:r><w:drawing/></w:r></w:p>",
        "<w:p><w:r><w:pict/></w:r></w:p>",
        "<w:p><w:r><mc:AlternateContent/></w:r></w:p>",
    ] {
        assert!(check(bad, false).is_err(), "accepted {bad}");
    }
}

fn three_column_table(rows: &str) -> String {
    format!(
        r#"<w:tbl><w:tblGrid><w:gridCol w:w="200"/><w:gridCol w:w="500"/><w:gridCol w:w="150"/></w:tblGrid>{rows}</w:tbl>"#
    )
}

#[test]
fn native_row_gaps_need_exact_counts_and_explicit_matching_widths() {
    let grid = concat!(
        r#"<w:tr><w:trPr><w:gridBefore w:val="1"/><w:gridAfter w:val="1"/>"#,
        r#"<w:wBefore w:type="dxa" w:w="200"/><w:wAfter w:w="150" w:type="dxa"/><w:cantSplit/></w:trPr>"#,
        r#"<w:tc><w:p/></w:tc></w:tr>"#
    );
    let two = concat!(
        r#"<w:tr><w:trPr><w:gridAfter w:val="2"/><w:wAfter w:w="650" w:type="dxa"/></w:trPr>"#,
        r#"<w:tc><w:p/></w:tc></w:tr>"#
    );
    check(&three_column_table(&format!("{grid}{two}")), false).unwrap();
    for bad in [
        grid.replace("200", "201"),
        grid.replace("150", "0"),
        grid.replace("dxa", "auto"),
        grid.replace(r#"<w:gridBefore w:val="1"/>"#, ""),
        grid.replace(r#"<w:gridAfter w:val="1"/>"#, ""),
        grid.replace(r#"<w:wBefore w:type="dxa" w:w="200"/>"#, ""),
        grid.replace(r#"<w:wAfter w:w="150" w:type="dxa"/>"#, ""),
        grid.replace("w:w=", "r:id="),
        grid.replace("w:val=\"1\"", "w:val=\"0\""),
        grid.replace("w:val=\"1\"", "w:val=\"4\""),
        grid.replace("<w:trPr>", "<w:trPr><w:tblHeader/>"),
        grid.replace(
            "<w:tc>",
            r#"<w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>"#,
        ),
        two.replace("650", "500"),
        two.replace(r#"w:val="2""#, r#"w:val="1""#),
        two.replace("<w:tc><w:p/></w:tc>", ""),
    ] {
        assert!(
            check(&three_column_table(&bad), false).is_err(),
            "accepted {bad}"
        );
    }
    for bad in [
        three_column_table(grid).replacen(r#"w:w="200""#, "", 1),
        three_column_table(two).replace(r#"<w:gridCol w:w="500"/>"#, "<w:gridCol/>"),
    ] {
        assert!(check(&bad, false).is_err());
    }
}

#[test]
fn default_vertical_merges_keep_the_prior_columns_even_after_gaps() {
    let base = concat!(
        r#"<w:tr><w:trPr><w:gridBefore w:val="1"/><w:wBefore w:w="200" w:type="dxa"/></w:trPr>"#,
        r#"<w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p/></w:tc><w:tc><w:p/></w:tc></w:tr>"#
    );
    let next = concat!(
        r#"<w:tr><w:trPr><w:gridAfter w:val="1"/><w:wAfter w:w="150" w:type="dxa"/></w:trPr>"#,
        r#"<w:tc><w:p/></w:tc><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc></w:tr>"#
    );
    let rows = format!("{base}{next}{next}");
    check(&three_column_table(&rows), false).unwrap();
    for bad in [
        next.to_string(),
        rows.replace("<w:vMerge/>", r#"<w:vMerge w:val=""/>"#),
        rows.replace("<w:vMerge/>", r#"<w:vMerge w:val="other"/>"#),
        rows.replace("<w:vMerge/>", "<w:vMerge/><w:vMerge/>"),
        rows.replace("<w:vMerge/>", r#"<w:vMerge r:id="a"/>"#),
        rows.replace(
            "<w:vMerge/></w:tcPr>",
            "<w:vMerge/></w:tcPr><w:p><w:r><w:t>hidden</w:t></w:r></w:p>",
        ),
        rows.replace(
            "<w:vMerge/></w:tcPr>",
            &format!("<w:vMerge/></w:tcPr>{}", table("")),
        ),
        format!(
            "{base}{}",
            next.replace("<w:tc><w:p/></w:tc><w:tc>", "<w:tc>")
                .replace("</w:tr>", "<w:tc><w:p/></w:tc></w:tr>")
        ),
    ] {
        assert!(
            check(&three_column_table(&bad), false).is_err(),
            "accepted {bad}"
        );
    }
}

#[test]
fn nested_cells_preserve_the_outer_span_and_vertical_merge_chain() {
    let nested = table("");
    let outer = three_column_table(&format!(
        r#"<w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge w:val="restart"/></w:tcPr>{nested}<w:p/></w:tc><w:tc><w:p/></w:tc></w:tr>
        <w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge/></w:tcPr><w:p/></w:tc><w:tc><w:p/></w:tc></w:tr>"#
    ));
    check(&outer, false).unwrap();
    for bad in [
        outer.replace(&format!("{nested}<w:p/>"), &nested),
        outer.replace(&nested, &nested.repeat(2)),
        outer.replace(
            &nested,
            &nested.replace("<w:p/>", &format!("{nested}<w:p/>")),
        ),
        outer.replace(
            &nested,
            &nested.replace("<w:p/>", "<w:p><w:pPr><w:sectPr/></w:pPr></w:p>"),
        ),
        outer.replace(
            &nested,
            &nested.replace("<w:p/>", "<w:p><w:r><w:t>{{field}}</w:t></w:r></w:p>"),
        ),
        outer.replace(
            &nested,
            &nested.replace("<w:tc>", r#"<w:tc><w:tcPr><w:vMerge/></w:tcPr>"#),
        ),
        outer.replace(
            &nested,
            &nested.replace(
                "<w:tc>",
                r#"<w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>"#,
            ),
        ),
        outer.replace(
            &nested,
            &nested.replace("<w:p/>", "<w:p><w:r><w:object/></w:r></w:p>"),
        ),
    ] {
        assert!(check(&bad, false).is_err(), "accepted {bad}");
    }
}

#[test]
fn floating_tables_need_both_axes_and_distances_in_one_top_level_placement() {
    let placement = concat!(
        r#"<w:tblpPr w:horzAnchor="page" w:vertAnchor="text" w:tblpX="420" w:tblpY="800""#,
        r#" w:leftFromText="12" w:rightFromText="30"/>"#
    );
    let overlap = r#"<w:tblOverlap w:val="never"/>"#;
    let positioned = table("").replace("<w:tblPr>", &format!("<w:tblPr>{placement}{overlap}"));
    check(&positioned, false).unwrap();
    check(
        &positioned
            .replace(overlap, "")
            .replace("page", "margin")
            .replace("text", "page")
            .replace(r#"w:tblpX="420""#, r#"w:tblpXSpec="center""#),
        false,
    )
    .unwrap();
    for bad in [
        table(placement),
        table(overlap),
        table("").replace("<w:p/>", &format!("{positioned}<w:p/>")),
        positioned.replace(placement, ""),
        positioned.replace("never", "overlap"),
        positioned.replace(placement, &placement.repeat(2)),
        positioned.replace("420", "-1"),
        positioned.replace("800", "31681"),
        positioned.replace("w:tblpY", "w:tblpXSpec"),
        positioned.replace("w:tblpY", "r:id"),
        positioned.replace(r#"w:horzAnchor="page""#, ""),
        positioned.replace("w:vertAnchor", "xmlns:vertAnchor"),
        positioned.replace("w:tblpX", r#"w:tblpXSpec="center" w:tblpX"#),
        positioned.replace(r#"w:leftFromText="12""#, ""),
        positioned.replace("w:rightFromText", "w:leftFromText"),
        positioned.replace("w:tblpX", r#"r:link="file" w:tblpX"#),
    ] {
        assert!(check(&bad, false).is_err(), "accepted {bad}");
    }
}

#[test]
fn table_indentation_is_signed_but_cell_margins_are_not() {
    let props = concat!(
        r#"<w:tblInd w:w="-120" w:type="dxa"/>"#,
        r#"<w:shd w:val="clear" w:color="auto" w:fill="FFFFFF"/>"#
    );
    let margins =
        r#"<w:tcMar><w:top w:w="0" w:type="dxa"/><w:left w:w="70" w:type="dxa"/></w:tcMar>"#;
    let cell = table(props).replace("<w:tc>", &format!("<w:tc><w:tcPr>{margins}</w:tcPr>"));
    check(&cell, false).unwrap();
    for bad in [
        table(margins),
        cell.replace("-120", "-31681"),
        cell.replace("-120", "--10"),
        cell.replace("70", "-70"),
        cell.replace("70", "31681"),
        cell.replace(margins, "<w:tcMar/>"),
        cell.replace("w:left", "w:insideH"),
        cell.replace(r#"w:w="70""#, r#"w:val="single""#),
        cell.replace(r#"w:type="dxa""#, ""),
        cell.replace("w:fill", "r:id"),
    ] {
        assert!(check(&bad, false).is_err(), "accepted {bad}");
    }
}

#[test]
fn repeated_text_revisions_require_distinct_paragraph_owners_and_passive_runs() {
    let xml = concat!(
        r#"<w:p w14:paraId="002A0000" w14:textId="002B0000"><w:pPr><w:jc w:val="distribute"/>"#,
        r#"<w:rPr><w:position w:val="6"/></w:rPr></w:pPr><w:r><w:rPr><w:highlight w:val="yellow"/>"#,
        r#"<w:vertAlign w:val="superscript"/></w:rPr><w:t>A</w:t></w:r></w:p>"#
    );
    let rows = table("").replace(
        "<w:tr>",
        r#"<w:tr w14:textId="002B0000" w14:paraId="003C0000" w:rsidRPr="00ABCDEF">"#,
    );
    let both = format!("{xml}{rows}");
    check(&both, false).unwrap();
    check(&xml.replace("superscript", "subscript"), false).unwrap();
    for bad in [
        both.replace("002A0000", "003c0000"),
        both.replace("002B0000", "80000000"),
        both.replace("002B0000", "00000000"),
        both.replace("002B0000", "002B000&#48;"),
        both.replace("002B0000", "01"),
        both.replace("w14:textId", "w:textId"),
        both.replace("w14:textId", "r:id"),
        both.replace(r#"w14:paraId="002A0000""#, ""),
        both.replace("00ABCDEF", "00ABCDEZ"),
        both.replace("superscript", "top"),
        both.replace("yellow", "transparent"),
        both.replace(r#"<w:position w:val="6"/>"#, "<w:position/>"),
        both.replace(r#"w:val="6""#, r#"w:val="-31681""#),
        table(r#"<w:jc w:val="distribute"/>"#),
    ] {
        assert!(check(&bad, false).is_err(), "accepted {bad}");
    }
}
