use super::helpers::write_synthetic_zip_bytes;
use crate::docx_inspector::resolve_source_format;
use crate::models::{SourceFormatProperty, SourceFormatReport};

fn blank() -> SourceFormatReport {
    SourceFormatReport {
        effective_profile: None,
        part: "word/document.xml".into(),
        child_idx: Some(9),
        paragraph_index: 0,
        run_index: None,
        section_index: 1,
        shared_sections: vec![],
        paragraphs: vec![],
        runs: vec![],
        properties: vec![],
        warnings: vec![],
        locked: false,
    }
}

fn property<'a>(r: &'a SourceFormatReport, key: &str) -> &'a SourceFormatProperty {
    r.properties.iter().find(|p| p.key == key).unwrap()
}

fn check(r: &SourceFormatReport, key: &str, raw: &str, unit: Option<&str>, origin: &str) {
    let p = property(r, key);
    assert_eq!(p.status, "known", "{p:?}");
    assert_eq!(p.raw.as_deref(), Some(raw), "{key}");
    assert_eq!(p.unit.as_deref(), unit, "{key}");
    assert_eq!(p.origin.as_deref(), Some(origin), "{key}");
}

fn package(styles: &str) -> Vec<u8> {
    write_synthetic_zip_bytes(&[("word/styles.xml", styles.as_bytes())])
}

#[test]
fn direct_title_and_body_retain_native_measurements_and_explicit_off() {
    let bytes = package(
        r#"<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="22"/></w:rPr></w:rPrDefault>
        <w:pPrDefault><w:pPr><w:spacing w:lineRule="auto" w:line="276"/></w:pPr></w:pPrDefault>
      </w:docDefaults>
      <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>
    </w:styles>"#,
    );
    let mut report = blank();
    let title = r#"<w:p><w:pPr><w:spacing w:lineRule="exact" w:line="880" w:before="360" w:after="360"/><w:jc w:val="center"/></w:pPr></w:p>"#;
    let runs = [r#"<w:r><w:rPr><w:rFonts w:eastAsia="方正小标宋简体" w:ascii="方正小标宋简体"/><w:b w:val="0"/><w:sz w:val="44"/></w:rPr><w:t>T</w:t></w:r>"#.to_owned()];
    let section = r#"<w:sectPr><w:docGrid w:linePitch="360"/></w:sectPr>"#;
    resolve_source_format(&bytes, title, &runs, Some(section), None, &mut report).unwrap();
    assert_eq!(report.properties.len(), 29);
    for key in ["fontZh", "fontEn"] {
        check(&report, key, "方正小标宋简体", None, "run");
    }
    check(&report, "sizePt", "44", Some("halfPoint"), "run");
    check(&report, "bold", "false", Some("boolean"), "run");
    check(&report, "align", "center", None, "paragraph");
    check(
        &report,
        "lineSpacingValue",
        "880",
        Some("twip"),
        "paragraph",
    );
    check(&report, "spaceBeforePt", "360", Some("twip"), "paragraph");
    check(&report, "gridLinePitch", "360", Some("twip"), "section");
    assert_eq!(property(&report, "gridType").status, "unknown");
    let body = r#"<w:p><w:pPr><w:spacing w:lineRule="exact" w:line="560" w:before="0" w:after="0"/>
        <w:ind w:firstLineChars="200" w:firstLine="400"/></w:pPr></w:p>"#;
    let runs = [r#"<w:r><w:rPr><w:rFonts w:eastAsia="仿宋_GB2312" w:ascii="仿宋_GB2312"/><w:b w:val="0"/><w:sz w:val="32"/></w:rPr></w:r>"#.to_owned()];
    resolve_source_format(&bytes, body, &runs, Some(section), None, &mut report).unwrap();
    check(&report, "fontZh", "仿宋_GB2312", None, "run");
    check(&report, "sizePt", "32", Some("halfPoint"), "run");
    check(&report, "lineSpacingRule", "exact", None, "paragraph");
    check(
        &report,
        "lineSpacingValue",
        "560",
        Some("twip"),
        "paragraph",
    );
    check(
        &report,
        "firstLineIndentChars",
        "200",
        Some("hundredthChar"),
        "paragraph",
    );
    check(&report, "firstLineIndent", "400", Some("twip"), "paragraph");
    assert!(property(&report, "firstLineIndent")
        .reason
        .as_ref()
        .unwrap()
        .contains("字符"));
}

#[test]
fn cascade_uses_named_paragraph_and_character_bases_theme_and_direct_values() {
    let styles = r#"<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:docDefaults><w:pPrDefault><w:pPr><w:widowControl/><w:spacing w:beforeLines="123" w:lineRule="auto" w:line="257"/></w:pPr></w:pPrDefault></w:docDefaults>
        <w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:rFonts w:asciiTheme="majorHAnsi" w:ascii="Cached" w:eastAsiaTheme="minorEastAsia"/><w:b/></w:rPr>
        <w:pPr><w:jc w:val="both"/><w:keepNext/></w:pPr></w:style>
        <w:style w:type="paragraph" w:styleId="Heading"><w:basedOn w:val="Base"/><w:rPr><w:b/><w:sz w:val="37"/></w:rPr></w:style>
        <w:style w:type="character" w:styleId="Emph"><w:rPr><w:i/><w:color w:val="000000" w:themeColor="accent1"/></w:rPr></w:style>
        <w:style w:type="character" w:styleId="Link"><w:basedOn w:val="Emph"/><w:rPr><w:sz w:val="27"/></w:rPr></w:style>
    </w:styles>"#;
    let theme = r#"<a:theme><a:majorFont><a:latin typeface="Latin"/></a:majorFont>
        <a:minorFont><a:font script="Hans" typeface="宋体"/></a:minorFont>
        <a:clrScheme><a:accent1><a:srgbClr val="DDAABB"/></a:accent1></a:clrScheme></a:theme>"#;
    let rels = r#"<Relationships><Relationship Id="t" Type="x/theme" Target="theme/custom.xml"/></Relationships>"#;
    let bytes = write_synthetic_zip_bytes(&[
        ("word/styles.xml", styles.as_bytes()),
        ("word/theme/custom.xml", theme.as_bytes()),
        ("word/_rels/document.xml.rels", rels.as_bytes()),
    ]);
    let mut report = blank();
    let paragraph = r#"<w:p><w:pPr><w:pStyle w:val="Heading"/><w:keepNext w:val="off"/><w:keepLines/><w:snapToGrid w:val="0"/>
        <w:pageBreakBefore/><w:rPr><w:sz w:val="200"/></w:rPr>
        <w:pPrChange><w:pPr><w:jc w:val="center"/></w:pPr></w:pPrChange></w:pPr></w:p>"#;
    let runs = [r#"<w:r><w:rPr><w:rStyle w:val="Link"/><w:rPrChange><w:rPr><w:sz w:val="199"/></w:rPr></w:rPrChange></w:rPr></w:r>"#.into()];
    resolve_source_format(&bytes, paragraph, &runs, None, None, &mut report).unwrap();
    check(&report, "fontEn", "Latin", None, "paragraphStyle");
    check(&report, "fontZh", "宋体", None, "paragraphStyle");
    assert_eq!(
        property(&report, "fontZh").theme_ref.as_deref(),
        Some("minorEastAsia")
    );
    assert_eq!(
        property(&report, "fontZh").style_id.as_deref(),
        Some("Base")
    );
    check(&report, "sizePt", "27", Some("halfPoint"), "characterStyle");
    assert_eq!(
        property(&report, "sizePt").style_id.as_deref(),
        Some("Link")
    );
    check(&report, "italic", "true", Some("boolean"), "characterStyle");
    check(&report, "color", "#DDAABB", None, "characterStyle");
    check(&report, "bold", "false", Some("boolean"), "paragraphStyle");
    check(&report, "align", "both", None, "paragraphStyle");
    check(
        &report,
        "keepWithNext",
        "false",
        Some("boolean"),
        "paragraph",
    );
    check(&report, "keepLines", "true", Some("boolean"), "paragraph");
    check(
        &report,
        "widowControl",
        "true",
        Some("boolean"),
        "docDefaults",
    );
    check(
        &report,
        "pageBreakBefore",
        "true",
        Some("boolean"),
        "paragraph",
    );
    check(&report, "snapToGrid", "false", Some("boolean"), "paragraph");
    check(
        &report,
        "spaceBeforeLines",
        "123",
        Some("hundredthLine"),
        "docDefaults",
    );
    check(
        &report,
        "lineSpacingValue",
        "257",
        Some("line240"),
        "docDefaults",
    );
}

#[test]
fn mixed_runs_and_selected_run_keep_distinct_origins_in_shared_header() {
    let bytes = package(
        r#"<w:styles><w:style w:styleId="Normal" w:default="true">
        <w:rPr><w:rFonts w:ascii="A" w:eastAsia="宋体"/><w:sz w:val="21"/></w:rPr>
        <w:pPr><w:spacing w:lineRule="atLeast" w:line="241"/></w:pPr>
        </w:style></w:styles>"#,
    );
    let mut report = blank();
    report.part = "word/header1.xml".into();
    report.shared_sections = vec![1, 2];
    report.locked = true;
    let runs = [
        "<w:r><w:t>One</w:t></w:r>".into(),
        r#"<w:r><w:rPr><w:rFonts w:ascii="B" w:eastAsia="宋体"/><w:sz w:val="25"/></w:rPr></w:r>"#
            .into(),
    ];
    resolve_source_format(&bytes, "<w:p/>", &runs, None, None, &mut report).unwrap();
    check(
        &report,
        "lineSpacingRule",
        "atLeast",
        None,
        "paragraphStyle",
    );
    check(
        &report,
        "lineSpacingValue",
        "241",
        Some("twip"),
        "paragraphStyle",
    );
    assert_eq!(property(&report, "sizePt").status, "mixed");
    assert_eq!(property(&report, "fontEn").status, "mixed");
    assert_eq!(property(&report, "fontZh").status, "known");
    assert!(property(&report, "fontZh").origin.is_none());
    assert!(property(&report, "fontZh").reason.is_some());
    report.run_index = Some(1);
    resolve_source_format(&bytes, "<w:p/>", &runs, None, None, &mut report).unwrap();
    check(&report, "sizePt", "25", Some("halfPoint"), "run");
    check(&report, "fontEn", "B", None, "run");
    assert!(report.locked);
    assert_eq!(report.shared_sections, vec![1, 2]);
    assert_eq!(report.part, "word/header1.xml");
}

#[test]
fn numbering_resolves_level_override_below_direct_paragraph_indents_and_zero_cancels() {
    let numbering = r#"<w:numbering><w:abstractNum w:abstractNumId="8">
        <w:lvl w:ilvl="2"><w:pStyle w:val="ListStyle"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%3."/>
        <w:pPr><w:ind w:left="1440" w:hanging="360"/></w:pPr>
        <w:rPr><w:b/></w:rPr></w:lvl></w:abstractNum>
        <w:num w:numId="12"><w:abstractNumId w:val="8"/><w:lvlOverride w:ilvl="2"><w:lvl w:ilvl="2">
        <w:numFmt w:val="upperRoman"/><w:lvlText w:val="(%3)"/></w:lvl></w:lvlOverride></w:num></w:numbering>"#;
    let styles = r#"<w:styles><w:style w:type="paragraph" w:styleId="ListStyle"><w:pPr><w:numPr>
        <w:numId w:val="12"/></w:numPr></w:pPr></w:style></w:styles>"#;
    let bytes = write_synthetic_zip_bytes(&[
        ("word/styles.xml", styles.as_bytes()),
        ("word/numbering.xml", numbering.as_bytes()),
    ]);
    let mut report = blank();
    let paragraph = r#"<w:p><w:pPr><w:pStyle w:val="ListStyle"/><w:ind w:left="991" w:right="-77"/></w:pPr></w:p>"#;
    resolve_source_format(&bytes, paragraph, &[], None, None, &mut report).unwrap();
    check(&report, "numId", "12", None, "paragraphStyle");
    check(&report, "ilvl", "2", None, "numbering");
    check(&report, "numFormat", "upperRoman", None, "numbering");
    check(&report, "numText", "(%3)", None, "numbering");
    check(&report, "leftIndent", "991", Some("twip"), "paragraph");
    check(&report, "rightIndent", "-77", Some("twip"), "paragraph");
    check(&report, "hangingIndent", "360", Some("twip"), "numbering");
    assert_eq!(property(&report, "bold").status, "unknown");
    let disabled = r#"<w:p><w:pPr><w:pStyle w:val="ListStyle"/><w:numPr><w:numId w:val="0"/></w:numPr></w:pPr></w:p>"#;
    resolve_source_format(&bytes, disabled, &[], None, None, &mut report).unwrap();
    check(&report, "numId", "0", None, "paragraph");
    assert_eq!(property(&report, "numFormat").status, "unknown");
}

#[test]
fn table_base_and_grid_are_resolved_without_guessing_conditionals_or_unknown_theme() {
    let styles = r#"<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="table" w:styleId="Ledger">
      <w:pPr><w:spacing w:line="329" w:lineRule="exact"/></w:pPr><w:rPr><w:b/><w:sz w:val="20"/></w:rPr>
      <w:tblStylePr w:type="firstRow"><w:rPr><w:b/><w:i/></w:rPr></w:tblStylePr>
    </w:style></w:styles>"#;
    let mut report = blank();
    let runs = [r#"<w:r><w:rPr><w:rFonts w:asciiTheme="majorAscii" w:ascii="Cached"/><w:i w:val="false"/></w:rPr></w:r>"#.into()];
    let section = r#"<w:sectPr><w:docGrid w:type="lines" w:linePitch="317"/></w:sectPr>"#;
    resolve_source_format(
        &package(styles),
        "<w:p/>",
        &runs,
        Some(section),
        Some("Ledger"),
        &mut report,
    )
    .unwrap();
    check(&report, "gridType", "lines", None, "section");
    check(&report, "sizePt", "20", Some("halfPoint"), "tableStyle");
    check(
        &report,
        "lineSpacingValue",
        "329",
        Some("twip"),
        "tableStyle",
    );
    check(&report, "italic", "false", Some("boolean"), "run");
    for key in ["fontEn", "bold"] {
        assert_eq!(property(&report, key).status, "unknown");
        assert!(property(&report, key).reason.is_some());
    }
}

#[test]
fn missing_data_cycles_bad_indices_and_invalid_xml_are_not_treated_as_named_presets() {
    let mut report = blank();
    let bytes = write_synthetic_zip_bytes(&[]);
    resolve_source_format(&bytes, "<w:p/>", &[], None, None, &mut report).unwrap();
    assert!(report
        .properties
        .iter()
        .all(|p| p.status == "unknown" && p.reason.is_some()));
    let cycle = package(
        r#"<w:styles><w:style w:styleId="A"><w:basedOn w:val="B"/></w:style><w:style w:styleId="B"><w:basedOn w:val="A"/></w:style></w:styles>"#,
    );
    let paragraph = r#"<w:p><w:pPr><w:pStyle w:val="A"/><w:jc w:val="right"/></w:pPr></w:p>"#;
    resolve_source_format(&cycle, paragraph, &[], None, None, &mut report).unwrap();
    assert!(report.warnings.iter().any(|w| w.contains("循环")));
    check(&report, "align", "right", None, "paragraph");
    assert_eq!(property(&report, "fontZh").status, "unknown");
    assert!(resolve_source_format(
        &package("<w:styles>"),
        paragraph,
        &[],
        None,
        None,
        &mut report
    )
    .is_err());
    assert!(
        resolve_source_format(&bytes, "<w:p><w:pPr></w:p>", &[], None, None, &mut report).is_err()
    );
    report.run_index = Some(1);
    assert!(resolve_source_format(
        &bytes,
        paragraph,
        &["<w:r/>".into()],
        None,
        None,
        &mut report
    )
    .is_err());
}

#[test]
fn theme_font_language_selects_the_package_script_or_explains_ambiguity() {
    let theme = r#"<a:theme><a:themeElements><a:fontScheme><a:majorFont>
        <a:ea typeface=""/><a:font script="Hans" typeface="黑体"/>
        <a:font script="Jpan" typeface="Yu &amp; Gothic"/><a:font script="Hant" typeface="細明體"/>
        <a:font script="Hang" typeface="Gulim"/>
        </a:majorFont></a:fontScheme></a:themeElements></a:theme>"#;
    let runs = [r#"<w:r><w:rPr><w:rFonts w:eastAsiaTheme="majorEastAsia" w:eastAsia="Cached"/></w:rPr></w:r>"#.into()];
    for (lang, face) in [
        ("ja-JP", "Yu & Gothic"),
        ("zh-CN", "黑体"),
        ("zh-TW", "細明體"),
        ("ko-KR", "Gulim"),
    ] {
        let settings =
            format!(r#"<w:settings><w:themeFontLang w:eastAsia="{lang}"/></w:settings>"#);
        let bytes = write_synthetic_zip_bytes(&[
            ("word/theme/theme1.xml", theme.as_bytes()),
            ("word/settings.xml", settings.as_bytes()),
        ]);
        let mut report = blank();
        resolve_source_format(&bytes, "<w:p/>", &runs, None, None, &mut report).unwrap();
        check(&report, "fontZh", face, None, "run");
        assert_eq!(
            property(&report, "fontZh").theme_ref.as_deref(),
            Some("majorEastAsia")
        );
    }
    let bytes = write_synthetic_zip_bytes(&[("word/theme/theme1.xml", theme.as_bytes())]);
    let mut report = blank();
    resolve_source_format(&bytes, "<w:p/>", &runs, None, None, &mut report).unwrap();
    let unresolved = property(&report, "fontZh");
    assert_eq!(unresolved.status, "unknown");
    assert!(unresolved.raw.is_none());
    assert!(unresolved
        .reason
        .as_ref()
        .unwrap()
        .contains("majorEastAsia"));
}

#[test]
fn ascii_and_high_ansi_fonts_cascade_separately_before_run_projection() {
    let styles = r#"<w:styles><w:style w:styleId="Base" w:type="paragraph" w:default="1">
      <w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Calibri"/></w:rPr></w:style></w:styles>"#;
    let bytes = package(styles);
    let runs = ["ABC", "é", "A&#x00E9;"].map(|text| {
        format!(
            r#"<w:r>
      <w:rPr><w:rFonts w:hAnsi="Cambria"/></w:rPr><w:t>{text}</w:t></w:r>"#
        )
    });
    let mut report = blank();
    report.run_index = Some(0);
    resolve_source_format(&bytes, "<w:p/>", &runs, None, None, &mut report).unwrap();
    check(&report, "fontEn", "Arial", None, "paragraphStyle");
    assert_eq!(
        property(&report, "fontEn").style_id.as_deref(),
        Some("Base")
    );
    assert!(property(&report, "fontEn")
        .reason
        .as_ref()
        .unwrap()
        .contains("Cambria"));
    report.run_index = Some(1);
    resolve_source_format(&bytes, "<w:p/>", &runs, None, None, &mut report).unwrap();
    check(&report, "fontEn", "Cambria", None, "run");
    report.run_index = Some(2);
    resolve_source_format(&bytes, "<w:p/>", &runs, None, None, &mut report).unwrap();
    assert_eq!(property(&report, "fontEn").status, "mixed");
    report.run_index = None;
    resolve_source_format(&bytes, "<w:p/>", &runs[..2], None, None, &mut report).unwrap();
    assert_eq!(property(&report, "fontEn").status, "mixed");
    let bytes = package("<w:styles/>");
    resolve_source_format(&bytes, "<w:p/>", &runs[..1], None, None, &mut report).unwrap();
    assert_eq!(property(&report, "fontEn").status, "unknown");
}

#[test]
fn themed_latin_attributes_apply_only_to_their_own_slot() {
    let styles = r#"<w:styles><w:docDefaults><w:rPrDefault><w:rPr>
        <w:rFonts w:asciiTheme="minorHAnsi" w:hAnsi="Calibri"/>
      </w:rPr></w:rPrDefault></w:docDefaults></w:styles>"#;
    let theme = r#"<a:theme><a:majorFont><a:latin typeface="Cambria"/></a:majorFont>
        <a:minorFont><a:latin typeface="Arial"/></a:minorFont></a:theme>"#;
    let bytes = write_synthetic_zip_bytes(&[
        ("word/styles.xml", styles.as_bytes()),
        ("word/theme/theme1.xml", theme.as_bytes()),
    ]);
    let runs = ["ABC", "ñ"].map(|text| {
        format!(
            r#"<w:r>
      <w:rPr><w:rFonts w:hAnsi="Cached" w:hAnsiTheme="majorHAnsi"/></w:rPr><w:t>{text}</w:t></w:r>"#
        )
    });
    let mut report = blank();
    report.run_index = Some(0);
    resolve_source_format(&bytes, "<w:p/>", &runs, None, None, &mut report).unwrap();
    check(&report, "fontEn", "Arial", None, "docDefaults");
    assert_eq!(
        property(&report, "fontEn").theme_ref.as_deref(),
        Some("minorHAnsi")
    );
    report.run_index = Some(1);
    resolve_source_format(&bytes, "<w:p/>", &runs, None, None, &mut report).unwrap();
    check(&report, "fontEn", "Cambria", None, "run");
    assert_eq!(
        property(&report, "fontEn").theme_ref.as_deref(),
        Some("majorHAnsi")
    );
}

#[test]
fn inherited_num_id_uses_the_selected_heading_style_within_the_matching_abstract_list() {
    let styles = r#"<w:styles>
      <w:style w:type="paragraph" w:styleId="HeadingBase"><w:pPr><w:numPr><w:numId w:val="12"/></w:numPr></w:pPr></w:style>
      <w:style w:type="paragraph" w:styleId="Heading2"><w:basedOn w:val="HeadingBase"/></w:style>
      </w:styles>"#;
    let numbering = r#"<w:numbering>
      <w:abstractNum w:abstractNumId="9">
        <w:lvl w:ilvl="0"><w:pStyle w:val="HeadingBase"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
        <w:lvl w:ilvl="1"><w:pStyle w:val="Heading2"/><w:numFmt w:val="lowerRoman"/><w:lvlText w:val="%1.%2"/><w:pPr><w:ind w:left="1437"/></w:pPr></w:lvl>
      </w:abstractNum>
      <w:abstractNum w:abstractNumId="10">
        <w:lvl w:ilvl="2"><w:pStyle w:val="Heading2"/><w:numFmt w:val="upperRoman"/><w:lvlText w:val="(%3)"/></w:lvl>
      </w:abstractNum>
      <w:num w:numId="12"><w:abstractNumId w:val="9"/></w:num>
      <w:num w:numId="27"><w:abstractNumId w:val="10"/></w:num>
    </w:numbering>"#;
    let bytes = write_synthetic_zip_bytes(&[
        ("word/styles.xml", styles.as_bytes()),
        ("word/numbering.xml", numbering.as_bytes()),
    ]);
    let mut report = blank();
    let paragraph = r#"<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr></w:p>"#;
    resolve_source_format(&bytes, paragraph, &[], None, None, &mut report).unwrap();
    check(&report, "numId", "12", None, "paragraphStyle");
    assert_eq!(
        property(&report, "numId").style_id.as_deref(),
        Some("HeadingBase")
    );
    check(&report, "ilvl", "1", None, "numbering");
    check(&report, "numFormat", "lowerRoman", None, "numbering");
    check(&report, "numText", "%1.%2", None, "numbering");
    check(&report, "leftIndent", "1437", Some("twip"), "numbering");
    let second = r#"<w:p><w:pPr><w:pStyle w:val="Heading2"/><w:numPr><w:numId w:val="27"/></w:numPr></w:pPr></w:p>"#;
    resolve_source_format(&bytes, second, &[], None, None, &mut report).unwrap();
    check(&report, "ilvl", "2", None, "numbering");
    check(&report, "numFormat", "upperRoman", None, "numbering");
}
