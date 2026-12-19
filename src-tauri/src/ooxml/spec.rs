pub const INLINE_MATH_TAG: &str = "OneDoc.InlineMath";
pub const W_NS: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
pub const R_NS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
pub const WP_NS: &str = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
pub const A_NS: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
pub const PIC_NS: &str = "http://schemas.openxmlformats.org/drawingml/2006/picture";
pub const PKG_CONTENT_TYPES_NS: &str =
    "http://schemas.openxmlformats.org/package/2006/content-types";
pub const PKG_RELS_NS: &str = "http://schemas.openxmlformats.org/package/2006/relationships";

pub const REL_OFFICE_DOCUMENT: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument";
pub const REL_STYLES: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles";
pub const REL_NUMBERING: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering";
pub const REL_HEADER: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/header";
pub const REL_FOOTER: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer";
pub const REL_SETTINGS: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings";
pub const REL_THEME: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme";
pub const REL_FONT_TABLE: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/fontTable";
pub const REL_IMAGE: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image";
pub const REL_CUSTOM_PROPS: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties";

pub const CT_RELATIONSHIPS: &str = "application/vnd.openxmlformats-package.relationships+xml";
pub const CT_DOCUMENT: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
pub const CT_STYLES: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml";
pub const CT_NUMBERING: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml";
pub const CT_HEADER: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml";
pub const CT_FOOTER: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml";
pub const CT_SETTINGS: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml";
pub const CT_THEME: &str = "application/vnd.openxmlformats-officedocument.theme+xml";
pub const CT_FONT_TABLE: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.fontTable+xml";
pub const CT_CUSTOM_PROPS: &str =
    "application/vnd.openxmlformats-officedocument.custom-properties+xml";

pub fn mm_to_twips(mm: f64) -> i64 {
    (mm * 56.6929133858).round() as i64
}

pub fn pt_to_twips(pt: f64) -> i64 {
    (pt * 20.0).round() as i64
}

pub fn pt_to_half_pt(pt: f64) -> i64 {
    (pt * 2.0).round() as i64
}

pub fn pt_to_eighth_pt(pt: f64) -> i64 {
    (pt * 8.0).round() as i64
}

pub fn twips_to_mm(twips: f64) -> f64 {
    ((twips / 56.6929133858) * 10.0).round() / 10.0
}

pub fn twips_to_pt(twips: f64) -> f64 {
    ((twips / 20.0) * 10.0).round() / 10.0
}

pub fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

pub fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

pub fn map_align(align: &str) -> &'static str {
    match align.to_lowercase().as_str() {
        "center" => "center",
        "right" => "right",
        "justify" | "both" => "both",
        _ => "left",
    }
}

pub fn map_word_align(raw: &str) -> String {
    match raw.to_ascii_lowercase().as_str() {
        "both" | "distribute" | "justify" => "justify".to_string(),
        "center" => "center".to_string(),
        "right" | "end" => "right".to_string(),
        _ => "left".to_string(),
    }
}

pub fn infer_page_size_name(w_mm: f64, h_mm: f64) -> String {
    let (short, long) = if w_mm <= h_mm {
        (w_mm, h_mm)
    } else {
        (h_mm, w_mm)
    };
    if (short - 210.0).abs() <= 3.0 && (long - 297.0).abs() <= 3.0 {
        "A4".to_string()
    } else if ((short - 176.0).abs() <= 3.0 && (long - 250.0).abs() <= 3.0)
        || ((short - 182.0).abs() <= 3.0 && (long - 257.0).abs() <= 3.0)
    {
        "B5".to_string()
    } else if (short - 215.9).abs() <= 3.0 && (long - 279.4).abs() <= 3.0 {
        "Letter".to_string()
    } else if (short - 297.0).abs() <= 3.0 && (long - 420.0).abs() <= 3.0 {
        "A3".to_string()
    } else {
        "Custom".to_string()
    }
}
