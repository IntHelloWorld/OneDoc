use onedoc_lib::models::{
    ColorPalette, HeaderFooterConfig, HeadingNumbering, PageSetup, StyleProfile, TableStyleSpec,
    TextStyleSpec, TypographySet,
};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub struct TempTestDir(PathBuf);

impl TempTestDir {
    pub fn new(prefix: &str) -> Self {
        let base = std::env::temp_dir();
        for _ in 0..16 {
            let dir = base.join(format!("{prefix}_{}", Uuid::new_v4()));
            match fs::create_dir(&dir) {
                Ok(()) => return Self(dir),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(e) => panic!("create exclusive temp test dir {dir:?}: {e}"),
            }
        }
        panic!("failed to allocate exclusive temp test dir with prefix {prefix}");
    }

    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempTestDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub fn assert_valid_xml(xml: &str, label: &str) {
    let mut reader = Reader::from_str(xml);
    loop {
        match reader.read_event() {
            Ok(Event::Eof) => break,
            Ok(_) => {}
            Err(e) => panic!("Invalid XML in {label}: {e}\n{xml}"),
        }
    }
}

fn make_gov_spec(
    font_zh: &str,
    size_pt: f64,
    bold: bool,
    align: &str,
    line_spacing_rule: &str,
    line_spacing_value: f64,
    first_line_indent_chars: f64,
) -> TextStyleSpec {
    TextStyleSpec {
        font_zh: font_zh.to_string(),
        font_en: "Times New Roman".to_string(),
        size_pt,
        bold,
        italic: false,
        color: "#000000".to_string(),
        align: align.to_string(),
        line_spacing_rule: line_spacing_rule.to_string(),
        line_spacing_value,
        space_before_pt: 0.0,
        space_after_pt: 0.0,
        first_line_indent_chars,
        keep_with_next: None,
        border_bottom: None,
        background_color: None,
    }
}

pub fn sample_gbt9704_style() -> StyleProfile {
    StyleProfile {
        id: "gov-gbt9704".to_string(),
        name: "党政机关公文 (GB/T 9704)".to_string(),
        description: "国标公文排版规范".to_string(),
        category: "gov".to_string(),
        schema_version: Some(1),
        page: PageSetup {
            size: "A4".to_string(),
            width_mm: 210.0,
            height_mm: 297.0,
            margin_top_mm: 37.0,
            margin_bottom_mm: 35.0,
            margin_left_mm: 28.0,
            margin_right_mm: 26.0,
        },
        header_footer: HeaderFooterConfig {
            show_header: false,
            header_text: String::new(),
            header_border_bottom: false,
            show_footer: true,
            footer_text: String::new(),
            show_page_number: true,
            page_number_format: "dash".to_string(),
            page_number_align: "center".to_string(),
            different_first_page: None,
            different_odd_even: None,
            even_header_text: None,
            first_page_header_text: None,
            first_page_footer_text: None,
        },
        colors: ColorPalette {
            primary: "#CC0000".to_string(),
            accent: "#CC0000".to_string(),
            text: "#000000".to_string(),
            muted: "#475569".to_string(),
            border: "#000000".to_string(),
            table_header_bg: "#F8FAFC".to_string(),
            table_zebra_bg: "#FFFFFF".to_string(),
            callout_bg: "#FEF2F2".to_string(),
        },
        typography: TypographySet {
            title: make_gov_spec("方正小标宋简体", 22.0, false, "center", "exact", 30.0, 0.0),
            subtitle: make_gov_spec("仿宋_GB2312", 16.0, false, "center", "exact", 28.0, 0.0),
            h1: make_gov_spec("黑体", 16.0, false, "left", "exact", 28.0, 2.0),
            h2: make_gov_spec("楷体_GB2312", 16.0, false, "left", "exact", 28.0, 2.0),
            h3: make_gov_spec("仿宋_GB2312", 16.0, true, "left", "exact", 28.0, 2.0),
            h4: make_gov_spec("仿宋_GB2312", 16.0, false, "left", "exact", 28.0, 2.0),
            body: make_gov_spec("仿宋_GB2312", 16.0, false, "justify", "exact", 28.0, 2.0),
            quote: make_gov_spec("楷体_GB2312", 14.0, false, "justify", "exact", 24.0, 0.0),
            caption: make_gov_spec("黑体", 10.5, true, "center", "multiple", 1.25, 0.0),
            table_header: make_gov_spec("黑体", 10.5, true, "center", "multiple", 1.15, 0.0),
            table_cell: make_gov_spec("仿宋_GB2312", 10.5, false, "left", "multiple", 1.15, 0.0),
        },
        numbering: HeadingNumbering {
            enabled: false,
            h1_pattern: "{zh1}、".to_string(),
            h2_pattern: "（{zh2}）".to_string(),
            h3_pattern: "{n3}.".to_string(),
            h4_pattern: "（{n4}）".to_string(),
            scheme_id: None,
            suffix: None,
            unnumbered_titles: None,
            export_mode: None,
        },
        table: TableStyleSpec {
            style: "three_line".to_string(),
            border_color: "#000000".to_string(),
            header_bg: "transparent".to_string(),
            header_text_color: "#000000".to_string(),
            zebra_bg: "transparent".to_string(),
            repeat_header: true,
            cell_padding_pt: 4.0,
        },
    }
}
