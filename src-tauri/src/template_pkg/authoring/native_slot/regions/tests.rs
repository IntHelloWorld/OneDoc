use super::*;
use crate::models::StudioFieldCell;

fn substitute(xml: &str, cut: hosts::Cut, value: &str) -> String {
    let mut out = xml.to_owned();
    out.replace_range(cut.range.clone(), &cut.replace(value));
    out
}

#[test]
fn native_fields_address_one_exact_text_node_and_no_other_run_content() {
    let p = r#"<w:p><w:r><w:t>🚩&amp;</w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t> xyz abc</w:t></w:r></w:p>"#;
    let blank = substitute(p, hosts::text_cut(p, Some(4..7)).unwrap(), "");
    let cut = hosts::text_cut(&blank, None).unwrap();
    assert_eq!(cut.offset, 4);
    let filled = substitute(&blank, cut, "<Safe>");
    assert_eq!(visible_text(&filled).unwrap(), "🚩& <Safe> abc");
    assert!(filled.contains("<w:rPr><w:i/></w:rPr>"));
    assert!(filled.contains("&lt;Safe&gt;"));
    // Neither a UTF-16 split, a cross-run range, nor an empty text
    // selection is a permission. Earlier layers also check graphemes.
    for selection in [0..1, 2..4, 3..3, 0..100] {
        assert!(hosts::text_cut(p, Some(selection)).is_err());
    }
    let too_long = format!("<w:p><w:r><w:t>{}</w:t></w:r></w:p>", "X".repeat(4097));
    assert!(hosts::text_cut(&too_long, Some(0..4097)).is_err());
    for after in ["<w:tab/>", "<w:br/>", "<w:sym/>", "<w:pict/>", "<w:t/>"] {
        let extra = p.replace(" abc</w:t>", &format!(" abc</w:t>{after}"));
        assert!(hosts::text_cut(&extra, Some(4..7)).is_err());
    }
    for missing in [
        "",
        "<w:t/>",
        "<w:t>Unapproved</w:t>",
        r#"<w:t xml:space="preserve"></w:t><w:t xml:space="preserve"></w:t>"#,
    ] {
        let other = blank.replace(r#"<w:t xml:space="preserve"></w:t>"#, missing);
        assert!(hosts::text_cut(&other, None).is_err());
    }
}

#[test]
fn native_fields_only_address_merged_origins_and_preserve_blank_host_styles() {
    let grid = |paragraph: &str| {
        format!(
            r#"<w:tbl><w:tblGrid><w:gridCol w:w="1600"/><w:gridCol w:w="1400"/></w:tblGrid>
            <w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge w:val="restart"/></w:tcPr>{paragraph}</w:tc></w:tr>
            <w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge w:val="continue"/></w:tcPr><w:p/></w:tc></w:tr>
            </w:tbl>"#
        )
    };
    let cell = |row, col| StudioFieldCell { row, col };
    let origin = cell(0, 0);
    for host in [
        "<w:p/>",
        "<w:p><w:pPr><w:keepNext/></w:pPr></w:p>",
        "<w:p><w:r><w:rPr><w:b/></w:rPr></w:r></w:p>",
        "<w:p><w:r><w:t/></w:r></w:p>",
    ] {
        let xml = grid(host);
        let table = hosts::Table::read(&xml).unwrap().unwrap();
        for other in [cell(1, 0), cell(0, 1), cell(1, 1), cell(0, 2)] {
            assert!(table.cut(&xml, &other, Some(0..0)).is_err());
        }
        let blank = substitute(&xml, table.cut(&xml, &origin, Some(0..0)).unwrap(), "");
        let reopened = hosts::Table::read(&blank).unwrap().unwrap();
        let filled = substitute(&blank, reopened.cut(&blank, &origin, None).unwrap(), "Text");
        assert_eq!(filled.matches(">Text<").count(), 1);
        assert_eq!(filled.matches("<w:vMerge").count(), 2);
        for tag in ["<w:keepNext/>", "<w:b/>"] {
            assert_eq!(filled.contains(tag), host.contains(tag));
        }
    }
    for host in ["<w:p/><w:p/>", "<w:p><w:r/><w:r/></w:p>"] {
        let xml = grid(host);
        assert!(hosts::Table::read(&xml)
            .unwrap()
            .unwrap()
            .cut(&xml, &origin, Some(0..0))
            .is_err());
    }
}

#[test]
fn native_fields_omit_ambiguous_grids_from_the_editable_projection() {
    let simple = concat!(
        r#"<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1200"/></w:tblGrid>"#,
        "<w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>",
    );
    assert!(hosts::Table::read(simple).unwrap().is_some());
    for edge in ["gridBefore", "gridAfter"] {
        let omitted = simple
            .replace("</w:tblGrid>", r#"<w:gridCol w:w="1200"/></w:tblGrid>"#)
            .replace(
                "<w:tr>",
                &format!(r#"<w:tr><w:trPr><w:{edge} w:val="1"/></w:trPr>"#),
            );
        assert!(hosts::Table::read(&omitted).unwrap().is_none());
    }
    let floating = simple.replace(
        "<w:tblPr/>",
        r#"<w:tblPr><w:tblpPr w:tblpX="0"/></w:tblPr>"#,
    );
    let nested = simple.replace("<w:p/>", &format!("{simple}<w:p/>"));
    for complex in [floating, nested] {
        assert!(hosts::Table::read(&complex).unwrap().is_none());
    }
}
