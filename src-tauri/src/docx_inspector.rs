use crate::models::{
    DocBlock, DocDocument, ExtractedStyleResult, StyleProfile, TextRun, TextStyleSpec,
};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::Read;
use std::path::Path;
use uuid::Uuid;
use zip::ZipArchive;

const MAX_XML_ENTRY_BYTES: u64 = 16 * 1024 * 1024;
const MAX_TOTAL_XML_READ_BYTES: u64 = 64 * 1024 * 1024;
const MAX_IMAGE_ENTRY_BYTES: u64 = 24 * 1024 * 1024;
const MAX_TOTAL_IMAGE_READ_BYTES: u64 = 256 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InferredRoleCluster {
    pub cluster_id: String,
    pub suggested_role: String,
    pub confidence: f64,
    pub paragraph_count: usize,
    pub sample_texts: Vec<String>,
    pub spec: TextStyleSpec,
    pub detected_numbering_pattern: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxStyleAnalysis {
    pub profile: StyleProfile,
    pub summary: Vec<String>,
    pub clusters: Vec<InferredRoleCluster>,
    pub warnings: Vec<String>,
}

// ---------------------------------------------------------------------------
// Unit & XML helper utilities
// ---------------------------------------------------------------------------

fn twips_to_mm(twips: f64) -> f64 {
    ((twips / 56.6929133858) * 10.0).round() / 10.0
}

fn twips_to_pt(twips: f64) -> f64 {
    ((twips / 20.0) * 10.0).round() / 10.0
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

fn local_name(name: &[u8]) -> String {
    let s = String::from_utf8_lossy(name);
    s.rsplit(':').next().unwrap_or(&s).to_string()
}

fn attr_val<'a>(e: &'a BytesStart<'a>, key: &str) -> Option<String> {
    let short_key = key.rsplit(':').next().unwrap_or(key);
    for attr in e.attributes().flatten() {
        let k = String::from_utf8_lossy(attr.key.as_ref());
        if k == key || k.rsplit(':').next() == Some(short_key) {
            return Some(String::from_utf8_lossy(&attr.value).to_string());
        }
    }
    None
}

fn parse_on_off_attr(e: &BytesStart<'_>) -> bool {
    match attr_val(e, "w:val").map(|v| v.to_ascii_lowercase()) {
        Some(ref v) if v == "0" || v == "false" || v == "off" => false,
        _ => true,
    }
}

fn normalize_hex_color(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_start_matches('#');
    if trimmed.eq_ignore_ascii_case("auto")
        || trimmed.eq_ignore_ascii_case("none")
        || trimmed.eq_ignore_ascii_case("nil")
        || trimmed.is_empty()
    {
        return None;
    }
    if trimmed.len() == 6 && trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
        Some(format!("#{}", trimmed.to_ascii_uppercase()))
    } else if trimmed.len() == 3 && trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
        let expanded: String = trimmed
            .chars()
            .flat_map(|c| [c, c])
            .collect::<String>()
            .to_ascii_uppercase();
        Some(format!("#{}", expanded))
    } else {
        None
    }
}

fn is_white_hex(hex: &str) -> bool {
    hex.eq_ignore_ascii_case("#FFFFFF")
}

fn parse_hex_rgb(hex: &str) -> Option<(u8, u8, u8)> {
    let clean = hex.trim().trim_start_matches('#');
    if clean.len() != 6 {
        return None;
    }
    let r = u8::from_str_radix(&clean[0..2], 16).ok()?;
    let g = u8::from_str_radix(&clean[2..4], 16).ok()?;
    let b = u8::from_str_radix(&clean[4..6], 16).ok()?;
    Some((r, g, b))
}

fn is_chromatic_color(hex: &str) -> bool {
    let Some((r, g, b)) = parse_hex_rgb(hex) else {
        return false;
    };
    let max_c = r.max(g).max(b);
    let min_c = r.min(g).min(b);
    max_c.saturating_sub(min_c) >= 35
}

fn is_near_black_color(hex: &str) -> bool {
    let Some((r, g, b)) = parse_hex_rgb(hex) else {
        return false;
    };
    let max_c = r.max(g).max(b);
    let min_c = r.min(g).min(b);
    max_c <= 60 && max_c.saturating_sub(min_c) < 35
}

fn relative_luminance(hex: &str) -> Option<f64> {
    let (r, g, b) = parse_hex_rgb(hex)?;
    let lin = |c: u8| -> f64 {
        let v = c as f64 / 255.0;
        if v <= 0.03928 {
            v / 12.92
        } else {
            ((v + 0.055) / 1.055).powf(2.4)
        }
    };
    Some(0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b))
}

fn is_dark_background(bg_hex: Option<&str>) -> bool {
    bg_hex
        .and_then(relative_luminance)
        .map(|lum| lum < 0.4)
        .unwrap_or(false)
}

fn resolve_auto_color_for_bg(bg_hex: Option<&str>) -> String {
    if is_dark_background(bg_hex) {
        "#FFFFFF".to_string()
    } else {
        "#000000".to_string()
    }
}

fn rgb_to_hsl(r: u8, g: u8, b: u8) -> (f64, f64, f64) {
    let rf = r as f64 / 255.0;
    let gf = g as f64 / 255.0;
    let bf = b as f64 / 255.0;
    let max = rf.max(gf).max(bf);
    let min = rf.min(gf).min(bf);
    let l = (max + min) / 2.0;
    if (max - min).abs() < f64::EPSILON {
        return (0.0, 0.0, l);
    }
    let d = max - min;
    let s = if l > 0.5 {
        d / (2.0 - max - min)
    } else {
        d / (max + min)
    };
    let h = if (max - rf).abs() < f64::EPSILON {
        let mut v = (gf - bf) / d;
        if gf < bf {
            v += 6.0;
        }
        v
    } else if (max - gf).abs() < f64::EPSILON {
        (bf - rf) / d + 2.0
    } else {
        (rf - gf) / d + 4.0
    } / 6.0;
    (h, s, l)
}

fn hsl_to_rgb(h: f64, s: f64, l: f64) -> (u8, u8, u8) {
    if s.abs() < f64::EPSILON {
        let v = (l.clamp(0.0, 1.0) * 255.0).round() as u8;
        return (v, v, v);
    }
    let hue_to_rgb = |p: f64, q: f64, mut t: f64| -> f64 {
        if t < 0.0 {
            t += 1.0;
        }
        if t > 1.0 {
            t -= 1.0;
        }
        if t < 1.0 / 6.0 {
            return p + (q - p) * 6.0 * t;
        }
        if t < 0.5 {
            return q;
        }
        if t < 2.0 / 3.0 {
            return p + (q - p) * (2.0 / 3.0 - t) * 6.0;
        }
        p
    };
    let q = if l < 0.5 {
        l * (1.0 + s)
    } else {
        l + s - l * s
    };
    let p = 2.0 * l - q;
    let r = (hue_to_rgb(p, q, h + 1.0 / 3.0).clamp(0.0, 1.0) * 255.0).round() as u8;
    let g = (hue_to_rgb(p, q, h).clamp(0.0, 1.0) * 255.0).round() as u8;
    let b = (hue_to_rgb(p, q, h - 1.0 / 3.0).clamp(0.0, 1.0) * 255.0).round() as u8;
    (r, g, b)
}

fn apply_theme_tint_shade(
    base_hex: &str,
    theme_shade: Option<&str>,
    theme_tint: Option<&str>,
) -> String {
    let parse_mod = |raw: Option<&str>| -> Option<f64> {
        let s = raw?.trim();
        if s.is_empty() {
            return None;
        }
        u8::from_str_radix(s, 16).ok().map(|v| (v as f64) / 255.0)
    };
    let tint = parse_mod(theme_tint);
    let shade = parse_mod(theme_shade);
    if tint.is_none() && shade.is_none() {
        return base_hex.to_string();
    }
    let Some((r, g, b)) = parse_hex_rgb(base_hex) else {
        return base_hex.to_string();
    };
    let (h, s, mut l) = rgb_to_hsl(r, g, b);
    if let Some(t) = tint {
        l = (l + (1.0 - l) * (1.0 - t)).clamp(0.0, 1.0);
    }
    if let Some(sh) = shade {
        l = (l * sh).clamp(0.0, 1.0);
    }
    let (nr, ng, nb) = hsl_to_rgb(h, s, l);
    format!("#{:02X}{:02X}{:02X}", nr, ng, nb)
}

fn contains_cjk(s: &str) -> bool {
    s.chars().any(|c| {
        ('\u{4E00}'..='\u{9FFF}').contains(&c)
            || ('\u{3400}'..='\u{4DBF}').contains(&c)
            || ('\u{F900}'..='\u{FAFF}').contains(&c)
    })
}

fn map_word_align(raw: &str) -> String {
    match raw.to_ascii_lowercase().as_str() {
        "both" | "distribute" | "justify" => "justify".to_string(),
        "center" => "center".to_string(),
        "right" | "end" => "right".to_string(),
        _ => "left".to_string(),
    }
}

fn infer_page_size_name(w_mm: f64, h_mm: f64) -> String {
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

// ---------------------------------------------------------------------------
// Safe OOXML ZIP package reader (anti zip-slip & zip-bomb)
// ---------------------------------------------------------------------------

fn resolve_ooxml_target(base_dir: &str, target: &str) -> Option<String> {
    let trimmed = target.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("file:")
        || lower.starts_with("ftp:")
        || lower.starts_with("mailto:")
        || lower.starts_with("data:")
    {
        return None;
    }

    let normalized = trimmed.replace('\\', "/");
    let mut stack: Vec<&str> = Vec::new();
    if !normalized.starts_with('/') {
        for seg in base_dir.split('/') {
            if !seg.is_empty() && seg != "." {
                stack.push(seg);
            }
        }
    }
    for seg in normalized.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                stack.pop()?;
            }
            other => {
                if other.contains(':') {
                    return None;
                }
                stack.push(other);
            }
        }
    }
    if stack.is_empty() {
        None
    } else {
        Some(stack.join("/"))
    }
}

enum ImageReadOutcome {
    Ok(Vec<u8>),
    Missing,
    TooLarge(String),
    ReadError,
}

struct DocxPackage {
    archive: ZipArchive<File>,
    total_xml_read: u64,
    total_image_read: u64,
}

impl DocxPackage {
    fn open(path: &str) -> Result<Self, String> {
        let file = File::open(path).map_err(|e| format!("无法打开文件 {path}: {e}"))?;
        let archive = ZipArchive::new(file).map_err(|e| format!("无效的 .docx 压缩包: {e}"))?;
        Ok(Self {
            archive,
            total_xml_read: 0,
            total_image_read: 0,
        })
    }

    fn read_xml(&mut self, entry_name: &str) -> Result<Option<String>, String> {
        let remaining = MAX_TOTAL_XML_READ_BYTES.saturating_sub(self.total_xml_read);
        let limit = MAX_XML_ENTRY_BYTES.min(remaining);
        let entry = self.archive.by_name(entry_name);
        match entry {
            Ok(f) => {
                let mut bytes = Vec::new();
                let mut limited = f.take(limit.saturating_add(1));
                limited
                    .read_to_end(&mut bytes)
                    .map_err(|e| format!("读取 {entry_name} 失败: {e}"))?;
                if (bytes.len() as u64) > limit {
                    return Err(format!("XML 条目 {entry_name} 超出安全解压大小限制"));
                }
                self.total_xml_read = self.total_xml_read.saturating_add(bytes.len() as u64);
                let s = String::from_utf8(bytes)
                    .unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).to_string());
                Ok(Some(s))
            }
            Err(_) => Ok(None),
        }
    }

    fn read_image_bytes(&mut self, entry_name: &str) -> ImageReadOutcome {
        let remaining = MAX_TOTAL_IMAGE_READ_BYTES.saturating_sub(self.total_image_read);
        if remaining == 0 {
            return ImageReadOutcome::TooLarge("超出文档图片总大小上限".to_string());
        }
        let limit = MAX_IMAGE_ENTRY_BYTES.min(remaining);
        let entry = self.archive.by_name(entry_name);
        match entry {
            Ok(f) => {
                if f.size() > limit {
                    return ImageReadOutcome::TooLarge("图片过大未导入".to_string());
                }
                let mut bytes = Vec::new();
                let mut limited = f.take(limit.saturating_add(1));
                if limited.read_to_end(&mut bytes).is_err() {
                    return ImageReadOutcome::ReadError;
                }
                if (bytes.len() as u64) > limit {
                    return ImageReadOutcome::TooLarge("图片过大未导入".to_string());
                }
                self.total_image_read = self.total_image_read.saturating_add(bytes.len() as u64);
                ImageReadOutcome::Ok(bytes)
            }
            Err(_) => ImageReadOutcome::Missing,
        }
    }

    fn peek_image_header(&mut self, entry_name: &str) -> Option<(u64, Vec<u8>)> {
        let f = self.archive.by_name(entry_name).ok()?;
        let declared_size = f.size();
        let mut head = Vec::new();
        let _ = f.take(512).read_to_end(&mut head);
        Some((declared_size, head))
    }
}

#[derive(Default)]
struct DocumentRels {
    images: HashMap<String, String>,
    headers: HashMap<String, String>,
    footers: HashMap<String, String>,
    all_by_id: HashMap<String, String>,
    theme_path: Option<String>,
    styles_path: Option<String>,
    settings_path: Option<String>,
    numbering_path: Option<String>,
}

fn parse_document_rels(rels_xml: &str) -> DocumentRels {
    let mut rels = DocumentRels::default();
    let mut reader = Reader::from_str(rels_xml);
    let mut buf = Vec::new();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                if local_name(e.name().as_ref()) == "Relationship" {
                    let target_mode = attr_val(e, "TargetMode").unwrap_or_default();
                    if target_mode.eq_ignore_ascii_case("external") {
                        buf.clear();
                        continue;
                    }
                    let id = attr_val(e, "Id");
                    let rel_type = attr_val(e, "Type").unwrap_or_default();
                    let target = attr_val(e, "Target");
                    if let (Some(id), Some(target)) = (id, target) {
                        if let Some(zip_path) = resolve_ooxml_target("word", &target) {
                            rels.all_by_id.insert(id.clone(), zip_path.clone());
                            if rel_type.ends_with("/image") {
                                rels.images.insert(id, zip_path);
                            } else if rel_type.ends_with("/header") {
                                rels.headers.insert(id, zip_path);
                            } else if rel_type.ends_with("/footer") {
                                rels.footers.insert(id, zip_path);
                            } else if rel_type.ends_with("/theme") && rels.theme_path.is_none() {
                                rels.theme_path = Some(zip_path);
                            } else if rel_type.ends_with("/styles") && rels.styles_path.is_none() {
                                rels.styles_path = Some(zip_path);
                            } else if rel_type.ends_with("/settings")
                                && rels.settings_path.is_none()
                            {
                                rels.settings_path = Some(zip_path);
                            } else if rel_type.ends_with("/numbering")
                                && rels.numbering_path.is_none()
                            {
                                rels.numbering_path = Some(zip_path);
                            }
                        }
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }

    rels
}

// ---------------------------------------------------------------------------
// 1. Theme Font & Color Resolution (word/theme/theme1.xml)
// ---------------------------------------------------------------------------

#[derive(Default, Clone, Debug)]
struct ThemeInfo {
    loaded: bool,
    major_latin: Option<String>,
    major_ea: Option<String>,
    major_hans: Option<String>,
    minor_latin: Option<String>,
    minor_ea: Option<String>,
    minor_hans: Option<String>,
    colors: HashMap<String, String>,
}

impl ThemeInfo {
    fn major_zh(&self) -> Option<&str> {
        self.major_hans.as_deref().or(self.major_ea.as_deref())
    }

    fn minor_zh(&self) -> Option<&str> {
        self.minor_hans.as_deref().or(self.minor_ea.as_deref())
    }

    fn major_en(&self) -> Option<&str> {
        self.major_latin.as_deref()
    }

    fn minor_en(&self) -> Option<&str> {
        self.minor_latin.as_deref()
    }

    fn resolve_zh_theme(&self, theme_attr: &str) -> Option<String> {
        let key = theme_attr
            .trim()
            .trim_start_matches('+')
            .to_ascii_lowercase();
        if key.starts_with("major") {
            self.major_zh().map(|s| s.to_string())
        } else if key.starts_with("minor") {
            self.minor_zh().map(|s| s.to_string())
        } else {
            None
        }
    }

    fn resolve_en_theme(&self, theme_attr: &str) -> Option<String> {
        let key = theme_attr
            .trim()
            .trim_start_matches('+')
            .to_ascii_lowercase();
        if key.starts_with("major") {
            self.major_en().map(|s| s.to_string())
        } else if key.starts_with("minor") {
            self.minor_en().map(|s| s.to_string())
        } else {
            None
        }
    }

    fn resolve_theme_color_with_mod(
        &self,
        theme_color: &str,
        theme_shade: Option<&str>,
        theme_tint: Option<&str>,
    ) -> Option<String> {
        let lower = theme_color.to_ascii_lowercase();
        let k = match lower.as_str() {
            "dark1" | "text1" | "dk1" => "dk1",
            "light1" | "background1" | "lt1" => "lt1",
            "dark2" | "text2" | "dk2" => "dk2",
            "light2" | "background2" | "lt2" => "lt2",
            "accent1" => "accent1",
            "accent2" => "accent2",
            "accent3" => "accent3",
            "accent4" => "accent4",
            "accent5" => "accent5",
            "accent6" => "accent6",
            "hyperlink" | "hlink" => "hlink",
            "followedhyperlink" | "folhlink" => "folhlink",
            other => other,
        };
        let base = self.colors.get(k)?;
        Some(apply_theme_tint_shade(base, theme_shade, theme_tint))
    }
}

fn parse_theme_xml(xml: &str) -> ThemeInfo {
    let mut info = ThemeInfo {
        loaded: true,
        ..Default::default()
    };
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    let mut in_major = false;
    let mut in_minor = false;
    let mut in_clr_scheme = false;
    let mut cur_clr_slot: Option<String> = None;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(ref ev @ (Event::Start(ref e) | Event::Empty(ref e))) => {
                let is_start = matches!(ev, Event::Start(_));
                let local = local_name(e.name().as_ref());
                match local.as_str() {
                    "majorFont" if is_start => in_major = true,
                    "minorFont" if is_start => in_minor = true,
                    "clrScheme" if is_start => in_clr_scheme = true,
                    "latin" if in_major || in_minor => {
                        if let Some(tf) = attr_val(e, "typeface").filter(|s| !s.trim().is_empty()) {
                            if in_major {
                                info.major_latin = Some(tf);
                            } else if in_minor {
                                info.minor_latin = Some(tf);
                            }
                        }
                    }
                    "ea" if in_major || in_minor => {
                        if let Some(tf) = attr_val(e, "typeface").filter(|s| !s.trim().is_empty()) {
                            if in_major {
                                info.major_ea = Some(tf);
                            } else if in_minor {
                                info.minor_ea = Some(tf);
                            }
                        }
                    }
                    "font" if in_major || in_minor => {
                        let script = attr_val(e, "script").unwrap_or_default();
                        if script.eq_ignore_ascii_case("Hans") {
                            if let Some(tf) =
                                attr_val(e, "typeface").filter(|s| !s.trim().is_empty())
                            {
                                if in_major {
                                    info.major_hans = Some(tf);
                                } else if in_minor {
                                    info.minor_hans = Some(tf);
                                }
                            }
                        }
                    }
                    "dk1" | "lt1" | "dk2" | "lt2" | "accent1" | "accent2" | "accent3"
                    | "accent4" | "accent5" | "accent6" | "hlink" | "folHlink"
                        if in_clr_scheme && is_start =>
                    {
                        cur_clr_slot = Some(local.to_ascii_lowercase());
                    }
                    "srgbClr" if cur_clr_slot.is_some() => {
                        if let Some(hex) = attr_val(e, "val").and_then(|v| normalize_hex_color(&v))
                        {
                            if let Some(ref slot) = cur_clr_slot {
                                info.colors.insert(slot.clone(), hex);
                            }
                        }
                    }
                    "sysClr" if cur_clr_slot.is_some() => {
                        if let Some(hex) = attr_val(e, "lastClr")
                            .or_else(|| attr_val(e, "val"))
                            .and_then(|v| normalize_hex_color(&v))
                        {
                            if let Some(ref slot) = cur_clr_slot {
                                info.colors.insert(slot.clone(), hex);
                            }
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::End(ref e)) => {
                let local = local_name(e.name().as_ref());
                match local.as_str() {
                    "majorFont" => in_major = false,
                    "minorFont" => in_minor = false,
                    "clrScheme" => {
                        in_clr_scheme = false;
                        cur_clr_slot = None;
                    }
                    "dk1" | "lt1" | "dk2" | "lt2" | "accent1" | "accent2" | "accent3"
                    | "accent4" | "accent5" | "accent6" | "hlink" | "folHlink" => {
                        cur_clr_slot = None;
                    }
                    _ => {}
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }

    info
}

fn extract_rfonts(
    e: &BytesStart<'_>,
    theme: &ThemeInfo,
    referenced_theme: &mut bool,
) -> (Option<String>, Option<String>) {
    let mut font_zh: Option<String> = None;
    let mut font_en: Option<String> = None;

    if let Some(ea) = attr_val(e, "w:eastAsia").filter(|s| !s.trim().is_empty()) {
        if ea.trim().starts_with('+') {
            *referenced_theme = true;
            font_zh = theme.resolve_zh_theme(&ea);
        } else {
            font_zh = Some(ea.trim().to_string());
        }
    }
    if font_zh.is_none() {
        if let Some(ea_theme) = attr_val(e, "w:eastAsiaTheme").filter(|s| !s.trim().is_empty()) {
            *referenced_theme = true;
            font_zh = theme.resolve_zh_theme(&ea_theme);
        }
    }

    let raw_en = attr_val(e, "w:ascii")
        .filter(|s| !s.trim().is_empty())
        .or_else(|| attr_val(e, "w:hAnsi").filter(|s| !s.trim().is_empty()));
    if let Some(en) = raw_en {
        if en.trim().starts_with('+') {
            *referenced_theme = true;
            font_en = theme.resolve_en_theme(&en);
        } else if contains_cjk(&en) {
            if font_zh.is_none() {
                font_zh = Some(en.trim().to_string());
            }
        } else {
            font_en = Some(en.trim().to_string());
        }
    }
    if font_en.is_none() {
        let en_theme = attr_val(e, "w:asciiTheme")
            .filter(|s| !s.trim().is_empty())
            .or_else(|| attr_val(e, "w:hAnsiTheme").filter(|s| !s.trim().is_empty()));
        if let Some(t) = en_theme {
            *referenced_theme = true;
            font_en = theme.resolve_en_theme(&t);
        }
    }

    (font_zh, font_en)
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, Default)]
enum ExtractedColor {
    Explicit(String),
    Auto,
    #[default]
    Unset,
}

impl ExtractedColor {
    fn is_set(&self) -> bool {
        !matches!(self, ExtractedColor::Unset)
    }
}

fn extract_color(e: &BytesStart<'_>, theme: &ThemeInfo) -> ExtractedColor {
    // OOXML spec: w:themeColor (with optional w:themeShade/w:themeTint) takes precedence over cached w:val
    if let Some(tc) = attr_val(e, "w:themeColor") {
        let shade = attr_val(e, "w:themeShade");
        let tint = attr_val(e, "w:themeTint");
        if let Some(hex) =
            theme.resolve_theme_color_with_mod(&tc, shade.as_deref(), tint.as_deref())
        {
            return ExtractedColor::Explicit(hex);
        }
    }
    if let Some(val) = attr_val(e, "w:val") {
        if val.trim().eq_ignore_ascii_case("auto") {
            return ExtractedColor::Auto;
        }
        if let Some(hex) = normalize_hex_color(&val) {
            return ExtractedColor::Explicit(hex);
        }
    }
    ExtractedColor::Unset
}

fn extract_shading_fill(e: &BytesStart<'_>, theme: &ThemeInfo) -> Option<String> {
    if let Some(tf) = attr_val(e, "w:themeFill") {
        let shade = attr_val(e, "w:themeFillShade");
        let tint = attr_val(e, "w:themeFillTint");
        if let Some(hex) =
            theme.resolve_theme_color_with_mod(&tf, shade.as_deref(), tint.as_deref())
        {
            return Some(hex);
        }
    }
    attr_val(e, "w:fill").and_then(|v| normalize_hex_color(&v))
}

// ---------------------------------------------------------------------------
// Stylesheet & Numbering Parsers (word/styles.xml, word/numbering.xml)
// ---------------------------------------------------------------------------

#[derive(Default, Clone, Debug)]
struct ParsedBorderEdge {
    visible: bool,
    color: Option<String>,
}

#[derive(Default, Clone, Debug)]
struct ParsedBorders {
    top: Option<ParsedBorderEdge>,
    bottom: Option<ParsedBorderEdge>,
    left: Option<ParsedBorderEdge>,
    right: Option<ParsedBorderEdge>,
    inside_h: Option<ParsedBorderEdge>,
    inside_v: Option<ParsedBorderEdge>,
}

fn parse_border_edge(e: &BytesStart<'_>, theme: &ThemeInfo) -> ParsedBorderEdge {
    let val = attr_val(e, "w:val")
        .unwrap_or_default()
        .to_ascii_lowercase();
    let sz = attr_val(e, "w:sz").and_then(|v| v.parse::<f64>().ok());
    let visible = !val.is_empty() && val != "none" && val != "nil" && sz != Some(0.0);
    let color = if visible {
        attr_val(e, "w:themeColor")
            .and_then(|tc| {
                let shade = attr_val(e, "w:themeShade");
                let tint = attr_val(e, "w:themeTint");
                theme.resolve_theme_color_with_mod(&tc, shade.as_deref(), tint.as_deref())
            })
            .or_else(|| {
                attr_val(e, "w:color").and_then(|c| {
                    if c.eq_ignore_ascii_case("auto") {
                        Some("#000000".to_string())
                    } else {
                        normalize_hex_color(&c)
                    }
                })
            })
    } else {
        None
    };
    ParsedBorderEdge { visible, color }
}

#[derive(Default, Clone, Debug)]
struct ParsedCellMargins {
    top_pt: Option<f64>,
    bottom_pt: Option<f64>,
    left_pt: Option<f64>,
    right_pt: Option<f64>,
}

impl ParsedCellMargins {
    fn effective_padding_pt(&self) -> Option<f64> {
        let mut v_sum = 0.0;
        let mut v_cnt = 0;
        if let Some(t) = self.top_pt.filter(|v| *v > 0.0) {
            v_sum += t;
            v_cnt += 1;
        }
        if let Some(b) = self.bottom_pt.filter(|v| *v > 0.0) {
            v_sum += b;
            v_cnt += 1;
        }
        if v_cnt > 0 {
            return Some(round1(v_sum / v_cnt as f64));
        }
        let mut h_sum = 0.0;
        let mut h_cnt = 0;
        if let Some(l) = self.left_pt.filter(|v| *v > 0.0) {
            h_sum += l;
            h_cnt += 1;
        }
        if let Some(r) = self.right_pt.filter(|v| *v > 0.0) {
            h_sum += r;
            h_cnt += 1;
        }
        if h_cnt > 0 {
            return Some(round1(h_sum / h_cnt as f64));
        }
        None
    }
}

#[derive(Default, Clone, Debug)]
struct ParsedTableStyleDefaults {
    borders: ParsedBorders,
    cell_mar: ParsedCellMargins,
}

#[derive(Default, Clone, Debug)]
struct ParsedStyleProps {
    style_id: String,
    name: String,
    is_default: bool,
    based_on: Option<String>,
    font_zh: Option<String>,
    font_en: Option<String>,
    size_pt: Option<f64>,
    bold: Option<bool>,
    italic: Option<bool>,
    color: ExtractedColor,
    align: Option<String>,
    line_spacing_rule: Option<String>,
    line_spacing_value: Option<f64>,
    space_before_pt: Option<f64>,
    space_before_lines: Option<f64>,
    space_after_pt: Option<f64>,
    space_after_lines: Option<f64>,
    first_line_indent_chars: Option<f64>,
    first_line_twips: Option<f64>,
    left_indent_twips: Option<f64>,
    outline_lvl: Option<u8>,
    keep_with_next: Option<bool>,
    border_bottom: Option<bool>,
    border_left: Option<bool>,
    background_color: Option<String>,
    num_id: Option<String>,
    ilvl: Option<u8>,
}

struct ParsedStylesSheet {
    para_styles: HashMap<String, ParsedStyleProps>,
    default_para_style_id: Option<String>,
    table_styles: HashMap<String, ParsedTableStyleDefaults>,
}

fn merge_style_props(base: &mut ParsedStyleProps, overlay: &ParsedStyleProps) {
    if overlay.font_zh.is_some() {
        base.font_zh = overlay.font_zh.clone();
    }
    if overlay.font_en.is_some() {
        base.font_en = overlay.font_en.clone();
    }
    if overlay.size_pt.is_some() {
        base.size_pt = overlay.size_pt;
    }
    if overlay.bold.is_some() {
        base.bold = overlay.bold;
    }
    if overlay.italic.is_some() {
        base.italic = overlay.italic;
    }
    if overlay.color.is_set() {
        base.color = overlay.color.clone();
    }
    if overlay.align.is_some() {
        base.align = overlay.align.clone();
    }
    if overlay.line_spacing_rule.is_some() {
        base.line_spacing_rule = overlay.line_spacing_rule.clone();
    }
    if overlay.line_spacing_value.is_some() {
        base.line_spacing_value = overlay.line_spacing_value;
    }
    if overlay.space_before_pt.is_some() {
        base.space_before_pt = overlay.space_before_pt;
        base.space_before_lines = None;
    } else if overlay.space_before_lines.is_some() {
        base.space_before_lines = overlay.space_before_lines;
    }
    if overlay.space_after_pt.is_some() {
        base.space_after_pt = overlay.space_after_pt;
        base.space_after_lines = None;
    } else if overlay.space_after_lines.is_some() {
        base.space_after_lines = overlay.space_after_lines;
    }
    if overlay.first_line_indent_chars.is_some() {
        base.first_line_indent_chars = overlay.first_line_indent_chars;
        base.first_line_twips = None;
    } else if overlay.first_line_twips.is_some() {
        base.first_line_twips = overlay.first_line_twips;
    }
    if overlay.left_indent_twips.is_some() {
        base.left_indent_twips = overlay.left_indent_twips;
    }
    if overlay.outline_lvl.is_some() {
        base.outline_lvl = overlay.outline_lvl;
    }
    if overlay.keep_with_next.is_some() {
        base.keep_with_next = overlay.keep_with_next;
    }
    if overlay.border_bottom.is_some() {
        base.border_bottom = overlay.border_bottom;
    }
    if overlay.border_left.is_some() {
        base.border_left = overlay.border_left;
    }
    if overlay.background_color.is_some() {
        base.background_color = overlay.background_color.clone();
    }
    if overlay.num_id.is_some() {
        base.num_id = overlay.num_id.clone();
    }
    if overlay.ilvl.is_some() {
        base.ilvl = overlay.ilvl;
    }
}

fn parse_styles_xml(
    xml: &str,
    theme: &ThemeInfo,
    referenced_theme: &mut bool,
) -> ParsedStylesSheet {
    let mut para_styles = HashMap::new();
    let mut table_styles = HashMap::new();
    let mut default_para_style_id: Option<String> = None;

    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    let mut cur_para: Option<ParsedStyleProps> = None;
    let mut cur_tbl: Option<(String, ParsedTableStyleDefaults)> = None;
    let mut in_doc_defaults = false;
    let mut in_ppr = false;
    let mut in_rpr = false;
    let mut in_pbdr = false;
    let mut in_numpr = false;
    let mut in_tbl_pr = false;
    let mut in_tbl_borders = false;
    let mut in_tbl_cell_mar = false;
    let mut in_tbl_style_pr = false;

    let mut doc_default = ParsedStyleProps {
        style_id: "__doc_default__".to_string(),
        name: "DocDefaults".to_string(),
        ..Default::default()
    };

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(ref ev @ (Event::Start(ref e) | Event::Empty(ref e))) => {
                let is_start = matches!(ev, Event::Start(_));
                let local = local_name(e.name().as_ref());
                match local.as_str() {
                    "docDefaults" if is_start => in_doc_defaults = true,
                    "style" if is_start => {
                        let stype = attr_val(e, "w:type").unwrap_or_default();
                        let sid = attr_val(e, "w:styleId").unwrap_or_default();
                        let is_def = attr_val(e, "w:default")
                            .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
                            .unwrap_or(false);
                        if stype == "paragraph" || stype.is_empty() {
                            if is_def && !sid.is_empty() {
                                default_para_style_id = Some(sid.clone());
                            }
                            cur_para = Some(ParsedStyleProps {
                                style_id: sid,
                                is_default: is_def,
                                ..Default::default()
                            });
                        } else if stype == "table" && !sid.is_empty() {
                            cur_tbl = Some((sid, ParsedTableStyleDefaults::default()));
                        }
                    }
                    "tblStylePr" if is_start && cur_tbl.is_some() => in_tbl_style_pr = true,
                    "tblPr" if is_start && cur_tbl.is_some() && !in_tbl_style_pr => {
                        in_tbl_pr = true;
                    }
                    "tblBorders" if is_start && in_tbl_pr => in_tbl_borders = true,
                    "tblCellMar" if is_start && in_tbl_pr => in_tbl_cell_mar = true,
                    "top" | "bottom" | "left" | "right" | "insideH" | "insideV"
                        if in_tbl_borders =>
                    {
                        if let Some((_, ref mut tdef)) = cur_tbl {
                            let edge = parse_border_edge(e, theme);
                            match local.as_str() {
                                "top" => tdef.borders.top = Some(edge),
                                "bottom" => tdef.borders.bottom = Some(edge),
                                "left" => tdef.borders.left = Some(edge),
                                "right" => tdef.borders.right = Some(edge),
                                "insideH" => tdef.borders.inside_h = Some(edge),
                                "insideV" => tdef.borders.inside_v = Some(edge),
                                _ => {}
                            }
                        }
                    }
                    "top" | "bottom" | "left" | "right" if in_tbl_cell_mar => {
                        if let Some((_, ref mut tdef)) = cur_tbl {
                            if let Some(w) = attr_val(e, "w:w").and_then(|v| v.parse::<f64>().ok())
                            {
                                let pt = twips_to_pt(w);
                                match local.as_str() {
                                    "top" => tdef.cell_mar.top_pt = Some(pt),
                                    "bottom" => tdef.cell_mar.bottom_pt = Some(pt),
                                    "left" => tdef.cell_mar.left_pt = Some(pt),
                                    "right" => tdef.cell_mar.right_pt = Some(pt),
                                    _ => {}
                                }
                            }
                        }
                    }
                    "name" => {
                        if let Some(ref mut s) = cur_para {
                            if let Some(v) = attr_val(e, "w:val") {
                                s.name = v;
                            }
                        }
                    }
                    "basedOn" => {
                        if let Some(ref mut s) = cur_para {
                            s.based_on = attr_val(e, "w:val");
                        }
                    }
                    "pPr" if is_start && (cur_para.is_some() || in_doc_defaults) => in_ppr = true,
                    "rPr" if is_start && (cur_para.is_some() || in_doc_defaults) => in_rpr = true,
                    "pBdr" if is_start && in_ppr => in_pbdr = true,
                    "numPr" if is_start && in_ppr => in_numpr = true,
                    "bottom" if in_pbdr => {
                        if let Some(ref mut s) = cur_para {
                            let edge = parse_border_edge(e, theme);
                            s.border_bottom = Some(edge.visible);
                        }
                    }
                    "left" if in_pbdr => {
                        if let Some(ref mut s) = cur_para {
                            let edge = parse_border_edge(e, theme);
                            s.border_left = Some(edge.visible);
                        }
                    }
                    "shd" if in_ppr && !in_rpr => {
                        if let Some(ref mut s) = cur_para {
                            if let Some(fill) = extract_shading_fill(e, theme) {
                                if !is_white_hex(&fill) {
                                    s.background_color = Some(fill);
                                }
                            }
                        }
                    }
                    "numId" if in_numpr => {
                        if let Some(ref mut s) = cur_para {
                            if let Some(v) = attr_val(e, "w:val") {
                                if v != "0" {
                                    s.num_id = Some(v);
                                }
                            }
                        }
                    }
                    "ilvl" if in_numpr => {
                        if let Some(ref mut s) = cur_para {
                            s.ilvl = attr_val(e, "w:val").and_then(|v| v.parse::<u8>().ok());
                        }
                    }
                    "outlineLvl" if in_ppr => {
                        if let Some(ref mut s) = cur_para {
                            s.outline_lvl = attr_val(e, "w:val").and_then(|v| v.parse::<u8>().ok());
                        }
                    }
                    "keepNext" if in_ppr => {
                        if let Some(ref mut s) = cur_para {
                            s.keep_with_next = Some(parse_on_off_attr(e));
                        }
                    }
                    "rFonts" if in_rpr => {
                        let target = if let Some(ref mut s) = cur_para {
                            Some(s)
                        } else if in_doc_defaults {
                            Some(&mut doc_default)
                        } else {
                            None
                        };
                        if let Some(s) = target {
                            let (zh, en) = extract_rfonts(e, theme, referenced_theme);
                            if zh.is_some() {
                                s.font_zh = zh;
                            }
                            if en.is_some() {
                                s.font_en = en;
                            }
                        }
                    }
                    "sz" if in_rpr => {
                        let target = if let Some(ref mut s) = cur_para {
                            Some(s)
                        } else if in_doc_defaults {
                            Some(&mut doc_default)
                        } else {
                            None
                        };
                        if let Some(s) = target {
                            if let Some(v) =
                                attr_val(e, "w:val").and_then(|x| x.parse::<f64>().ok())
                            {
                                if v > 0.0 {
                                    s.size_pt = Some(round1(v / 2.0));
                                }
                            }
                        }
                    }
                    "b" if in_rpr => {
                        let target = if let Some(ref mut s) = cur_para {
                            Some(s)
                        } else if in_doc_defaults {
                            Some(&mut doc_default)
                        } else {
                            None
                        };
                        if let Some(s) = target {
                            s.bold = Some(parse_on_off_attr(e));
                        }
                    }
                    "i" if in_rpr => {
                        let target = if let Some(ref mut s) = cur_para {
                            Some(s)
                        } else if in_doc_defaults {
                            Some(&mut doc_default)
                        } else {
                            None
                        };
                        if let Some(s) = target {
                            s.italic = Some(parse_on_off_attr(e));
                        }
                    }
                    "color" if in_rpr => {
                        let target = if let Some(ref mut s) = cur_para {
                            Some(s)
                        } else if in_doc_defaults {
                            Some(&mut doc_default)
                        } else {
                            None
                        };
                        if let Some(s) = target {
                            let extracted = extract_color(e, theme);
                            if extracted.is_set() {
                                s.color = extracted;
                            }
                        }
                    }
                    "jc" if in_ppr => {
                        let target = if let Some(ref mut s) = cur_para {
                            Some(s)
                        } else if in_doc_defaults {
                            Some(&mut doc_default)
                        } else {
                            None
                        };
                        if let Some(s) = target {
                            if let Some(v) = attr_val(e, "w:val") {
                                s.align = Some(map_word_align(&v));
                            }
                        }
                    }
                    "spacing" if in_ppr => {
                        let target = if let Some(ref mut s) = cur_para {
                            Some(s)
                        } else if in_doc_defaults {
                            Some(&mut doc_default)
                        } else {
                            None
                        };
                        if let Some(s) = target {
                            if let Some(b) =
                                attr_val(e, "w:before").and_then(|x| x.parse::<f64>().ok())
                            {
                                s.space_before_pt = Some(twips_to_pt(b));
                            } else if let Some(bl) =
                                attr_val(e, "w:beforeLines").and_then(|x| x.parse::<f64>().ok())
                            {
                                s.space_before_lines = Some(bl / 100.0);
                            }
                            if let Some(a) =
                                attr_val(e, "w:after").and_then(|x| x.parse::<f64>().ok())
                            {
                                s.space_after_pt = Some(twips_to_pt(a));
                            } else if let Some(al) =
                                attr_val(e, "w:afterLines").and_then(|x| x.parse::<f64>().ok())
                            {
                                s.space_after_lines = Some(al / 100.0);
                            }
                            if let Some(line) =
                                attr_val(e, "w:line").and_then(|x| x.parse::<f64>().ok())
                            {
                                if line > 0.0 {
                                    let rule =
                                        attr_val(e, "w:lineRule").unwrap_or_else(|| "auto".into());
                                    if rule == "exact" || rule == "atLeast" {
                                        s.line_spacing_rule = Some("exact".to_string());
                                        s.line_spacing_value = Some(twips_to_pt(line));
                                    } else {
                                        s.line_spacing_rule = Some("multiple".to_string());
                                        s.line_spacing_value = Some(round2(line / 240.0));
                                    }
                                }
                            }
                        }
                    }
                    "ind" if in_ppr => {
                        let target = if let Some(ref mut s) = cur_para {
                            Some(s)
                        } else if in_doc_defaults {
                            Some(&mut doc_default)
                        } else {
                            None
                        };
                        if let Some(s) = target {
                            if let Some(chars) =
                                attr_val(e, "w:firstLineChars").and_then(|x| x.parse::<f64>().ok())
                            {
                                s.first_line_indent_chars = Some(round1(chars / 100.0));
                                s.first_line_twips = None;
                            } else if let Some(fl) =
                                attr_val(e, "w:firstLine").and_then(|x| x.parse::<f64>().ok())
                            {
                                s.first_line_twips = Some(fl);
                                s.first_line_indent_chars = None;
                            }
                            if let Some(left) =
                                attr_val(e, "w:left").and_then(|x| x.parse::<f64>().ok())
                            {
                                s.left_indent_twips = Some(left);
                            }
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::End(ref e)) => {
                let local = local_name(e.name().as_ref());
                match local.as_str() {
                    "docDefaults" => {
                        in_doc_defaults = false;
                        in_ppr = false;
                        in_rpr = false;
                    }
                    "pBdr" => in_pbdr = false,
                    "numPr" => in_numpr = false,
                    "pPr" => {
                        in_ppr = false;
                        in_pbdr = false;
                        in_numpr = false;
                    }
                    "rPr" => in_rpr = false,
                    "tblBorders" => in_tbl_borders = false,
                    "tblCellMar" => in_tbl_cell_mar = false,
                    "tblPr" => {
                        in_tbl_pr = false;
                        in_tbl_borders = false;
                        in_tbl_cell_mar = false;
                    }
                    "tblStylePr" => in_tbl_style_pr = false,
                    "style" => {
                        in_ppr = false;
                        in_rpr = false;
                        in_pbdr = false;
                        in_numpr = false;
                        in_tbl_pr = false;
                        in_tbl_borders = false;
                        in_tbl_cell_mar = false;
                        in_tbl_style_pr = false;
                        if let Some(s) = cur_para.take() {
                            if !s.style_id.is_empty() {
                                para_styles.insert(s.style_id.clone(), s);
                            }
                        }
                        if let Some((sid, tdef)) = cur_tbl.take() {
                            table_styles.insert(sid, tdef);
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }

    para_styles.insert("__doc_default__".to_string(), doc_default);
    ParsedStylesSheet {
        para_styles,
        default_para_style_id,
        table_styles,
    }
}

fn resolve_style_from_start(
    map: &HashMap<String, ParsedStyleProps>,
    start: &ParsedStyleProps,
) -> ParsedStyleProps {
    let mut chain = vec![start];
    let mut visited: HashSet<&str> = HashSet::new();
    visited.insert(start.style_id.as_str());
    let mut cur = start;
    for _ in 0..10 {
        if let Some(ref base_id) = cur.based_on {
            if !visited.contains(base_id.as_str()) {
                if let Some(parent) = map.get(base_id) {
                    visited.insert(parent.style_id.as_str());
                    chain.push(parent);
                    cur = parent;
                    continue;
                }
            }
        }
        break;
    }
    if let Some(def) = map.get("__doc_default__") {
        chain.push(def);
    }

    let mut merged = ParsedStyleProps {
        style_id: start.style_id.clone(),
        name: start.name.clone(),
        is_default: start.is_default,
        ..Default::default()
    };
    for node in chain.into_iter().rev() {
        merge_style_props(&mut merged, node);
    }
    merged
}

fn resolve_style_chain(
    map: &HashMap<String, ParsedStyleProps>,
    candidates: &[&str],
) -> Option<ParsedStyleProps> {
    let mut found: Option<&ParsedStyleProps> = None;
    for cand in candidates {
        if let Some(s) = map.get(*cand) {
            found = Some(s);
            break;
        }
        if let Some(s) = map.values().find(|v| v.name.eq_ignore_ascii_case(cand)) {
            found = Some(s);
            break;
        }
    }
    found.map(|start| resolve_style_from_start(map, start))
}

fn resolve_para_base_style(sheet: &ParsedStylesSheet, style_id: Option<&str>) -> ParsedStyleProps {
    if let Some(sid) = style_id {
        if let Some(s) = sheet.para_styles.get(sid) {
            return resolve_style_from_start(&sheet.para_styles, s);
        }
    }
    if let Some(ref def_id) = sheet.default_para_style_id {
        if let Some(s) = sheet.para_styles.get(def_id) {
            return resolve_style_from_start(&sheet.para_styles, s);
        }
    }
    if let Some(s) = resolve_style_chain(&sheet.para_styles, &["Normal", "a", "正文"]) {
        return s;
    }
    sheet
        .para_styles
        .get("__doc_default__")
        .cloned()
        .unwrap_or_default()
}

fn parsed_props_to_spec_with_bg(
    parsed: &ParsedStyleProps,
    theme: &ThemeInfo,
    fallback: &TextStyleSpec,
    prefer_major_theme: bool,
    bg_override: Option<&str>,
) -> TextStyleSpec {
    let mut spec = fallback.clone();
    if let Some(ref f) = parsed.font_zh {
        spec.font_zh = f.clone();
    } else if let Some(tf) = if prefer_major_theme {
        theme.major_zh().or_else(|| theme.minor_zh())
    } else {
        theme.minor_zh()
    } {
        spec.font_zh = tf.to_string();
    }

    if let Some(ref f) = parsed.font_en {
        spec.font_en = f.clone();
    } else if let Some(tf) = if prefer_major_theme {
        theme.major_en().or_else(|| theme.minor_en())
    } else {
        theme.minor_en()
    } {
        spec.font_en = tf.to_string();
    }

    if let Some(sz) = parsed.size_pt {
        spec.size_pt = sz;
    }
    if let Some(b) = parsed.bold {
        spec.bold = b;
    }
    if let Some(i) = parsed.italic {
        spec.italic = i;
    }
    let eff_bg = bg_override.or(parsed.background_color.as_deref());
    match &parsed.color {
        ExtractedColor::Explicit(c) => {
            spec.color = c.clone();
        }
        ExtractedColor::Auto => {
            spec.color = resolve_auto_color_for_bg(eff_bg);
        }
        ExtractedColor::Unset => {
            if is_dark_background(eff_bg) {
                spec.color = "#FFFFFF".to_string();
            }
        }
    }
    if let Some(ref a) = parsed.align {
        spec.align = a.clone();
    }
    if let Some(ref rule) = parsed.line_spacing_rule {
        spec.line_spacing_rule = rule.clone();
    }
    if let Some(val) = parsed.line_spacing_value {
        spec.line_spacing_value = val;
    }
    if let Some(sb) = parsed.space_before_pt {
        spec.space_before_pt = sb;
    } else if let Some(lines) = parsed.space_before_lines {
        spec.space_before_pt = round1(lines * spec.size_pt);
    }
    if let Some(sa) = parsed.space_after_pt {
        spec.space_after_pt = sa;
    } else if let Some(lines) = parsed.space_after_lines {
        spec.space_after_pt = round1(lines * spec.size_pt);
    }
    if let Some(ind) = parsed.first_line_indent_chars {
        spec.first_line_indent_chars = ind;
    } else if let Some(twips) = parsed.first_line_twips {
        let pt = spec.size_pt.max(6.0);
        spec.first_line_indent_chars = round1(twips_to_pt(twips) / pt);
    }
    if parsed.keep_with_next.is_some() {
        spec.keep_with_next = parsed.keep_with_next;
    }
    if parsed.border_bottom.is_some() {
        spec.border_bottom = parsed.border_bottom;
    }
    if parsed.background_color.is_some() {
        spec.background_color = parsed.background_color.clone();
    }
    spec
}

fn parsed_props_to_spec(
    parsed: &ParsedStyleProps,
    theme: &ThemeInfo,
    fallback: &TextStyleSpec,
    prefer_major_theme: bool,
) -> TextStyleSpec {
    parsed_props_to_spec_with_bg(parsed, theme, fallback, prefer_major_theme, None)
}

#[derive(Default)]
struct ParsedNumberingDef {
    abstract_levels: HashMap<(String, u8), (String, String)>,
    num_to_abstract: HashMap<String, String>,
}

impl ParsedNumberingDef {
    fn resolve(&self, num_id: &str, ilvl: u8) -> Option<(&str, &str)> {
        let abs = self.num_to_abstract.get(num_id)?;
        let (fmt, text) = self.abstract_levels.get(&(abs.clone(), ilvl))?;
        Some((fmt.as_str(), text.as_str()))
    }
}

fn parse_numbering_xml(xml: &str) -> ParsedNumberingDef {
    let mut def = ParsedNumberingDef::default();
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    let mut cur_abs: Option<String> = None;
    let mut cur_ilvl: Option<u8> = None;
    let mut cur_fmt: Option<String> = None;
    let mut cur_lvl_text: Option<String> = None;
    let mut cur_num: Option<String> = None;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(ref ev @ (Event::Start(ref e) | Event::Empty(ref e))) => {
                let is_start = matches!(ev, Event::Start(_));
                let local = local_name(e.name().as_ref());
                match local.as_str() {
                    "abstractNum" if is_start => {
                        cur_abs = attr_val(e, "w:abstractNumId");
                    }
                    "lvl" if is_start && cur_abs.is_some() => {
                        cur_ilvl = attr_val(e, "w:ilvl").and_then(|v| v.parse::<u8>().ok());
                        cur_fmt = None;
                        cur_lvl_text = None;
                    }
                    "numFmt" if cur_ilvl.is_some() => {
                        cur_fmt = attr_val(e, "w:val");
                    }
                    "lvlText" if cur_ilvl.is_some() => {
                        cur_lvl_text = attr_val(e, "w:val");
                    }
                    "num" if is_start => {
                        cur_num = attr_val(e, "w:numId");
                    }
                    "abstractNumId" if cur_num.is_some() => {
                        if let (Some(ref nid), Some(abs)) = (&cur_num, attr_val(e, "w:val")) {
                            def.num_to_abstract.insert(nid.clone(), abs);
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::End(ref e)) => {
                let local = local_name(e.name().as_ref());
                match local.as_str() {
                    "lvl" => {
                        if let (Some(ref abs), Some(ilvl)) = (&cur_abs, cur_ilvl.take()) {
                            let fmt = cur_fmt.take().unwrap_or_default();
                            let txt = cur_lvl_text.take().unwrap_or_default();
                            def.abstract_levels.insert((abs.clone(), ilvl), (fmt, txt));
                        }
                    }
                    "abstractNum" => {
                        cur_abs = None;
                        cur_ilvl = None;
                    }
                    "num" => cur_num = None,
                    _ => {}
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }

    def
}

// ---------------------------------------------------------------------------
// 2. Settings, Sections, Headers & Footers Parser
// ---------------------------------------------------------------------------

fn parse_settings_even_odd(xml: &str) -> bool {
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                if local_name(e.name().as_ref()) == "evenAndOddHeaders" {
                    return parse_on_off_attr(e);
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    false
}

#[derive(Default, Clone, Debug)]
struct ParsedSectPr {
    pg_w_mm: Option<f64>,
    pg_h_mm: Option<f64>,
    margin_top_mm: Option<f64>,
    margin_bottom_mm: Option<f64>,
    margin_left_mm: Option<f64>,
    margin_right_mm: Option<f64>,
    title_pg: bool,
    header_refs: HashMap<String, String>, // "default"|"first"|"even" -> rId
    footer_refs: HashMap<String, String>, // "default"|"first"|"even" -> rId
    para_count: usize,
}

#[derive(Default, Debug)]
struct ParsedHeaderFooterPart {
    text: String,
    has_bottom_border: bool,
    has_page_field: bool,
    has_numpages_field: bool,
    page_number_format: Option<String>,
    page_number_align: Option<String>,
}

fn instr_contains_field_token(instr: &str, token: &str) -> bool {
    instr
        .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
        .any(|tok| tok.eq_ignore_ascii_case(token))
}

fn clean_page_field_decorations(annotated: &str) -> String {
    // Strip standard page-number wrappers around \x01PAGE\x01 and \x01NUMPAGES\x01
    let mut s = annotated.to_string();
    // Collapse common Chinese/English wrappers like "第 \x01PAGE\x01 页 / 共 \x01NUMPAGES\x01 页"
    let patterns = [
        "第\x01PAGE\x01页/共\x01NUMPAGES\x01页",
        "第 \x01PAGE\x01 页 / 共 \x01NUMPAGES\x01 页",
        "第\x01PAGE\x01页 共\x01NUMPAGES\x01页",
        "第 \x01PAGE\x01 页 共 \x01NUMPAGES\x01 页",
        "第\x01PAGE\x01页",
        "第 \x01PAGE\x01 页",
        "共\x01NUMPAGES\x01页",
        "共 \x01NUMPAGES\x01 页",
        "Page \x01PAGE\x01 of \x01NUMPAGES\x01",
        "PAGE \x01PAGE\x01 OF \x01NUMPAGES\x01",
        "page \x01PAGE\x01 of \x01NUMPAGES\x01",
        "\x01PAGE\x01 / \x01NUMPAGES\x01",
        "\x01PAGE\x01/\x01NUMPAGES\x01",
        "— \x01PAGE\x01 —",
        "—\x01PAGE\x01—",
        "– \x01PAGE\x01 –",
        "–\x01PAGE\x01–",
        "― \x01PAGE\x01 ―",
        "－ \x01PAGE\x01 －",
        "- \x01PAGE\x01 -",
        "-\x01PAGE\x01-",
        "Page \x01PAGE\x01",
        "\x01PAGE\x01",
        "\x01NUMPAGES\x01",
    ];
    for pat in patterns {
        s = s.replace(pat, " ");
    }
    // Remove any leftover isolated page decoration symbols if only whitespace + decoration remained
    let trimmed = s.trim();
    if trimmed.chars().all(|c| {
        matches!(
            c,
            ' ' | '\t' | '—' | '–' | '―' | '－' | '-' | '/' | '第' | '页' | '共'
        )
    }) {
        return String::new();
    }
    // Trim stray trailing/leading separators left next to stripped page numbers
    let cleaned = trimmed
        .trim_end_matches(|c: char| matches!(c, ' ' | '\t' | '—' | '–' | '-' | '/' | '|'))
        .trim_start_matches(|c: char| matches!(c, ' ' | '\t' | '—' | '–' | '-' | '/' | '|'))
        .trim();
    cleaned.to_string()
}

fn detect_page_num_format(has_page: bool, has_numpages: bool, annotated: &str) -> Option<String> {
    if !has_page && !has_numpages {
        return None;
    }
    if has_numpages {
        return Some("of_total".to_string());
    }
    if annotated.contains('—')
        || annotated.contains('–')
        || annotated.contains('―')
        || annotated.contains('－')
    {
        return Some("dash".to_string());
    }
    if let Some(pos) = annotated.find("\x01PAGE\x01") {
        let before = annotated[..pos].trim_end();
        let after = annotated[pos + "\x01PAGE\x01".len()..].trim_start();
        if before.ends_with('-') && after.starts_with('-') {
            return Some("dash".to_string());
        }
    }
    Some("plain".to_string())
}

fn parse_header_footer_xml(
    xml: &str,
    styles: &ParsedStylesSheet,
    theme: &ThemeInfo,
) -> ParsedHeaderFooterPart {
    let mut part = ParsedHeaderFooterPart::default();
    let mut reader = Reader::from_str(xml);
    let mut buf = Vec::new();

    let mut in_p = false;
    let mut in_ppr = false;
    let mut in_pbdr = false;
    let mut in_t = false;
    let mut in_instr = false;
    let mut cur_p_style: Option<String> = None;
    let mut cur_jc: Option<String> = None;
    let mut cur_ptab_align: Option<String> = None;
    let mut cur_bottom_border = false;

    // Field tracking
    let mut fld_depth: usize = 0;
    let mut fld_in_result = false;
    let mut fld_instr_buf = String::new();
    let mut fld_is_page_related = false;
    let mut simple_fld_page_related = false;

    let mut para_has_page = false;
    let mut para_has_numpages = false;
    let mut para_annotated = String::new();
    let mut text_lines: Vec<String> = Vec::new();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(ref ev @ (Event::Start(ref e) | Event::Empty(ref e))) => {
                let is_start = matches!(ev, Event::Start(_));
                let local = local_name(e.name().as_ref());
                match local.as_str() {
                    "p" if is_start => {
                        in_p = true;
                        in_ppr = false;
                        in_pbdr = false;
                        cur_p_style = None;
                        cur_jc = None;
                        cur_ptab_align = None;
                        cur_bottom_border = false;
                        fld_depth = 0;
                        fld_in_result = false;
                        fld_instr_buf.clear();
                        fld_is_page_related = false;
                        simple_fld_page_related = false;
                        para_has_page = false;
                        para_has_numpages = false;
                        para_annotated.clear();
                    }
                    "pPr" if is_start && in_p => in_ppr = true,
                    "pBdr" if is_start && in_ppr => in_pbdr = true,
                    "pStyle" if in_ppr => {
                        cur_p_style = attr_val(e, "w:val");
                    }
                    "jc" if in_ppr => {
                        if let Some(v) = attr_val(e, "w:val") {
                            cur_jc = Some(match v.to_ascii_lowercase().as_str() {
                                "center" => "center".to_string(),
                                "right" | "end" => "right".to_string(),
                                _ => "left".to_string(),
                            });
                        }
                    }
                    "bottom" if in_pbdr => {
                        if parse_border_edge(e, theme).visible {
                            cur_bottom_border = true;
                        }
                    }
                    "ptab" if in_p => {
                        if let Some(al) = attr_val(e, "w:alignment") {
                            let mapped = match al.to_ascii_lowercase().as_str() {
                                "center" => Some("center".to_string()),
                                "right" => Some("right".to_string()),
                                "left" => Some("left".to_string()),
                                _ => None,
                            };
                            if mapped.is_some() {
                                cur_ptab_align = mapped;
                            }
                        }
                    }
                    "fldSimple" if in_p => {
                        let instr = attr_val(e, "w:instr").unwrap_or_default();
                        let is_page = instr_contains_field_token(&instr, "PAGE");
                        let is_numpages = instr_contains_field_token(&instr, "NUMPAGES")
                            || instr_contains_field_token(&instr, "SECTIONPAGES");
                        if is_page {
                            para_has_page = true;
                            para_annotated.push_str("\x01PAGE\x01");
                        }
                        if is_numpages {
                            para_has_numpages = true;
                            para_annotated.push_str("\x01NUMPAGES\x01");
                        }
                        if is_start {
                            simple_fld_page_related = is_page || is_numpages;
                        }
                    }
                    "fldChar" if in_p => {
                        let ftype = attr_val(e, "w:fldCharType").unwrap_or_default();
                        match ftype.as_str() {
                            "begin" => {
                                fld_depth += 1;
                                if fld_depth == 1 {
                                    fld_in_result = false;
                                    fld_instr_buf.clear();
                                    fld_is_page_related = false;
                                }
                            }
                            "separate" => {
                                if fld_depth == 1 {
                                    fld_in_result = true;
                                    let is_page =
                                        instr_contains_field_token(&fld_instr_buf, "PAGE");
                                    let is_numpages =
                                        instr_contains_field_token(&fld_instr_buf, "NUMPAGES")
                                            || instr_contains_field_token(
                                                &fld_instr_buf,
                                                "SECTIONPAGES",
                                            );
                                    if is_page {
                                        para_has_page = true;
                                        para_annotated.push_str("\x01PAGE\x01");
                                    }
                                    if is_numpages {
                                        para_has_numpages = true;
                                        para_annotated.push_str("\x01NUMPAGES\x01");
                                    }
                                    fld_is_page_related = is_page || is_numpages;
                                }
                            }
                            "end" => {
                                if fld_depth == 1 && !fld_in_result {
                                    let is_page =
                                        instr_contains_field_token(&fld_instr_buf, "PAGE");
                                    let is_numpages =
                                        instr_contains_field_token(&fld_instr_buf, "NUMPAGES")
                                            || instr_contains_field_token(
                                                &fld_instr_buf,
                                                "SECTIONPAGES",
                                            );
                                    if is_page {
                                        para_has_page = true;
                                        para_annotated.push_str("\x01PAGE\x01");
                                    }
                                    if is_numpages {
                                        para_has_numpages = true;
                                        para_annotated.push_str("\x01NUMPAGES\x01");
                                    }
                                }
                                fld_depth = fld_depth.saturating_sub(1);
                                if fld_depth == 0 {
                                    fld_in_result = false;
                                    fld_is_page_related = false;
                                    fld_instr_buf.clear();
                                }
                            }
                            _ => {}
                        }
                    }
                    "instrText" if is_start && in_p => in_instr = true,
                    "t" if is_start && in_p => in_t = true,
                    _ => {}
                }
            }
            Ok(Event::Text(ref e)) => {
                if let Ok(txt) = e.unescape() {
                    if in_instr && fld_depth > 0 && !fld_in_result {
                        fld_instr_buf.push_str(&txt);
                    } else if in_t {
                        let skip =
                            simple_fld_page_related || (fld_depth > 0 && fld_is_page_related);
                        if !skip {
                            para_annotated.push_str(&txt);
                        }
                    }
                }
            }
            Ok(Event::End(ref e)) => {
                let local = local_name(e.name().as_ref());
                match local.as_str() {
                    "t" => in_t = false,
                    "instrText" => in_instr = false,
                    "fldSimple" => simple_fld_page_related = false,
                    "pBdr" => in_pbdr = false,
                    "pPr" => {
                        in_ppr = false;
                        in_pbdr = false;
                    }
                    "p" if in_p => {
                        in_p = false;
                        let style_props = cur_p_style
                            .as_deref()
                            .and_then(|sid| styles.para_styles.get(sid))
                            .map(|s| resolve_style_from_start(&styles.para_styles, s));
                        let has_bdr = cur_bottom_border
                            || style_props
                                .as_ref()
                                .and_then(|s| s.border_bottom)
                                .unwrap_or(false);
                        if has_bdr {
                            part.has_bottom_border = true;
                        }

                        if para_has_page || para_has_numpages {
                            part.has_page_field |= para_has_page;
                            part.has_numpages_field |= para_has_numpages;
                            if let Some(fmt) = detect_page_num_format(
                                para_has_page,
                                para_has_numpages,
                                &para_annotated,
                            ) {
                                // Prefer of_total > dash > plain
                                let should_replace = match part.page_number_format.as_deref() {
                                    None => true,
                                    Some("plain") => fmt == "dash" || fmt == "of_total",
                                    Some("dash") => fmt == "of_total",
                                    _ => false,
                                };
                                if should_replace {
                                    part.page_number_format = Some(fmt);
                                }
                            }
                            let eff_align = cur_ptab_align
                                .clone()
                                .or_else(|| cur_jc.clone())
                                .or_else(|| {
                                    style_props.as_ref().and_then(|s| s.align.clone()).map(|a| {
                                        if a == "justify" {
                                            "left".to_string()
                                        } else {
                                            a
                                        }
                                    })
                                });
                            if eff_align.is_some() {
                                part.page_number_align = eff_align;
                            }
                            let cleaned = clean_page_field_decorations(&para_annotated);
                            if !cleaned.is_empty() {
                                text_lines.push(cleaned);
                            }
                        } else {
                            let t = para_annotated.trim();
                            if !t.is_empty() {
                                text_lines.push(t.to_string());
                            }
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }

    part.text = text_lines.join(" ").trim().to_string();
    part
}

// ---------------------------------------------------------------------------
// 3. Numbering Prefix Classifier (High Precision, Anti-False-Positive)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum NumberingPrefixKind {
    ChapterZh(char),                      // 第X章 / 第X篇 / 第X部
    ChapterArabic(char),                  // 第1章 / 第1篇 / 第1部
    SectionZh,                            // 第X节
    SectionArabic,                        // 第1节
    ZhDunhao,                             // 一、
    ZhParenFull,                          // （一）
    ZhParenHalf,                          // (一)
    MultiLevel4,                          // 1.1.1.1
    MultiLevel3,                          // 1.1.1
    MultiLevel2,                          // 1.1
    ArabicDot { sep: char, space: bool }, // 1. / 1. / 1、
    ArabicSpace,                          // 1 引言
    ArabicParenFull,                      // （1）
    ArabicParenHalf { space: bool },      // (1)
    CircledNum,                           // ①
}

impl NumberingPrefixKind {
    fn to_pattern(&self, level: u8) -> Option<String> {
        let lvl = level.clamp(1, 4);
        match self {
            NumberingPrefixKind::ChapterZh(unit) => Some(format!("第{{zh{lvl}}}{unit} ")),
            NumberingPrefixKind::ChapterArabic(unit) => Some(format!("第{{n{lvl}}}{unit} ")),
            NumberingPrefixKind::SectionZh => Some(format!("第{{zh{lvl}}}节 ")),
            NumberingPrefixKind::SectionArabic => Some(format!("第{{n{lvl}}}节 ")),
            NumberingPrefixKind::ZhDunhao => Some(format!("{{zh{lvl}}}、")),
            NumberingPrefixKind::ZhParenFull => Some(format!("（{{zh{lvl}}}）")),
            NumberingPrefixKind::ZhParenHalf => Some(format!("({{zh{lvl}}})")),
            NumberingPrefixKind::MultiLevel4 => Some("{n1}.{n2}.{n3}.{n4} ".to_string()),
            NumberingPrefixKind::MultiLevel3 => Some("{n1}.{n2}.{n3} ".to_string()),
            NumberingPrefixKind::MultiLevel2 => Some("{n1}.{n2} ".to_string()),
            NumberingPrefixKind::ArabicDot { sep, space } => {
                if *space {
                    Some(format!("{{n{lvl}}}{sep} "))
                } else {
                    Some(format!("{{n{lvl}}}{sep}"))
                }
            }
            NumberingPrefixKind::ArabicSpace => Some(format!("{{n{lvl}}} ")),
            NumberingPrefixKind::ArabicParenFull => Some(format!("（{{n{lvl}}}）")),
            NumberingPrefixKind::ArabicParenHalf { space } => {
                if *space {
                    Some(format!("({{n{lvl}}}) "))
                } else {
                    Some(format!("({{n{lvl}}})"))
                }
            }
            NumberingPrefixKind::CircledNum => None,
        }
    }

    fn natural_rank(&self, has_zh_top: bool, has_chapter: bool) -> f64 {
        match self {
            NumberingPrefixKind::ChapterZh(_) | NumberingPrefixKind::ChapterArabic(_) => 1.0,
            NumberingPrefixKind::ZhDunhao => 1.2,
            NumberingPrefixKind::SectionZh | NumberingPrefixKind::SectionArabic => 2.0,
            NumberingPrefixKind::MultiLevel2 => 2.0,
            NumberingPrefixKind::ZhParenFull | NumberingPrefixKind::ZhParenHalf => 2.2,
            NumberingPrefixKind::MultiLevel3 => 3.0,
            NumberingPrefixKind::ArabicDot { .. } | NumberingPrefixKind::ArabicSpace => {
                if has_zh_top {
                    3.0
                } else if has_chapter {
                    2.0
                } else {
                    1.0
                }
            }
            NumberingPrefixKind::MultiLevel4 => 4.0,
            NumberingPrefixKind::ArabicParenFull | NumberingPrefixKind::ArabicParenHalf { .. } => {
                4.0
            }
            NumberingPrefixKind::CircledNum => 4.5,
        }
    }
}

fn is_zh_num_char(c: char) -> bool {
    matches!(
        c,
        '一' | '二' | '三' | '四' | '五' | '六' | '七' | '八' | '九' | '十' | '百' | '零' | '〇'
    )
}

fn is_unit_or_false_positive_follow(c: char) -> bool {
    matches!(
        c,
        '年' | '月'
            | '日'
            | '时'
            | '分'
            | '秒'
            | '亿'
            | '万'
            | '千'
            | '百'
            | '元'
            | '倍'
            | '个'
            | '项'
            | '条'
            | '次'
            | '家'
            | '人'
            | '名'
            | '岁'
            | '米'
            | '吨'
            | '斤'
            | '%'
            | '％'
    )
}

fn split_numbering_prefix(text: &str) -> Option<(NumberingPrefixKind, String, String)> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    let chars: Vec<char> = trimmed.chars().collect();
    let len = chars.len();

    let build_split = |kind: NumberingPrefixKind,
                       prefix_end: usize|
     -> Option<(NumberingPrefixKind, String, String)> {
        let mut split_at = prefix_end;
        while split_at < len && chars[split_at].is_whitespace() {
            split_at += 1;
        }
        if split_at >= len {
            return None;
        }
        let prefix: String = chars[..split_at].iter().collect();
        let rest: String = chars[split_at..].iter().collect();
        if rest.trim().is_empty() {
            return None;
        }
        Some((kind, prefix, rest))
    };

    // 1. 第X章 / 第X篇 / 第X部 / 第X节 (Chinese or Arabic)
    if chars[0] == '第' && len >= 4 {
        // Chinese numerals
        let mut i = 1;
        while i < len && i <= 4 && is_zh_num_char(chars[i]) {
            i += 1;
        }
        if i > 1 && i < len {
            let unit = chars[i];
            if matches!(unit, '章' | '篇' | '部') {
                return build_split(NumberingPrefixKind::ChapterZh(unit), i + 1);
            }
            if unit == '节' {
                return build_split(NumberingPrefixKind::SectionZh, i + 1);
            }
        }
        // Arabic numerals (1..99)
        let mut j = 1;
        while j < len && j <= 3 && chars[j].is_ascii_digit() {
            j += 1;
        }
        if j > 1 && j - 1 <= 2 && j < len {
            let unit = chars[j];
            if matches!(unit, '章' | '篇' | '部') {
                return build_split(NumberingPrefixKind::ChapterArabic(unit), j + 1);
            }
            if unit == '节' {
                return build_split(NumberingPrefixKind::SectionArabic, j + 1);
            }
        }
    }

    // 2. 一、 / 二、 / 十二、 (requires explicit 、 so "一带一路建设" NEVER matches)
    if is_zh_num_char(chars[0]) {
        let mut i = 0;
        while i < len && i < 3 && is_zh_num_char(chars[i]) {
            i += 1;
        }
        if i >= 1 && i < len && chars[i] == '、' {
            return build_split(NumberingPrefixKind::ZhDunhao, i + 1);
        }
    }

    // 3. （一） / （1） / (一) / (1)
    if (chars[0] == '（' || chars[0] == '(') && len >= 4 {
        let close_ch = if chars[0] == '（' { '）' } else { ')' };
        let is_full = chars[0] == '（';
        if let Some(close_rel) = chars[1..len.min(6)].iter().position(|&c| c == close_ch) {
            let inner = &chars[1..1 + close_rel];
            let after_idx = 1 + close_rel + 1;
            if !inner.is_empty() && after_idx < len {
                if inner.len() <= 3 && inner.iter().all(|&c| is_zh_num_char(c)) {
                    let kind = if is_full {
                        NumberingPrefixKind::ZhParenFull
                    } else {
                        NumberingPrefixKind::ZhParenHalf
                    };
                    return build_split(kind, after_idx);
                }
                if inner.len() <= 2 && inner.iter().all(|c| c.is_ascii_digit()) {
                    let has_space = chars
                        .get(after_idx)
                        .map(|c| c.is_whitespace())
                        .unwrap_or(false);
                    let kind = if is_full {
                        NumberingPrefixKind::ArabicParenFull
                    } else {
                        NumberingPrefixKind::ArabicParenHalf { space: has_space }
                    };
                    return build_split(kind, after_idx);
                }
            }
        }
    }

    // 4. Multi-level decimal: 1.1.1.1 / 1.1.1 / 1.1 / 1. / 1、 / 1 引言
    if chars[0].is_ascii_digit() {
        let mut idx = 0usize;
        let mut segments: Vec<usize> = Vec::new();
        while idx < len {
            let start = idx;
            while idx < len && chars[idx].is_ascii_digit() {
                idx += 1;
            }
            let digit_len = idx - start;
            if digit_len == 0 || digit_len > 2 {
                // Reject 3+ digit numbers like "2024年工作总结" or "1000..."
                return None;
            }
            let num_str: String = chars[start..idx].iter().collect();
            let val = num_str.parse::<usize>().ok()?;
            if val == 0 && segments.is_empty() {
                return None;
            }
            segments.push(val);
            if idx < len && (chars[idx] == '.' || chars[idx] == '．') {
                if idx + 1 < len && chars[idx + 1].is_ascii_digit() {
                    idx += 1;
                    continue;
                }
            }
            break;
        }

        if segments.len() >= 2 && segments.len() <= 4 && idx < len {
            let mut rest_idx = idx;
            if chars[rest_idx] == '.' || chars[rest_idx] == '．' {
                rest_idx += 1;
            }
            if rest_idx < len {
                let first_after = chars[rest_idx];
                if is_unit_or_false_positive_follow(first_after) {
                    return None;
                }
                let valid_sep = first_after.is_whitespace()
                    || contains_cjk(&first_after.to_string())
                    || first_after.is_ascii_alphabetic();
                if valid_sep {
                    let kind = match segments.len() {
                        2 => NumberingPrefixKind::MultiLevel2,
                        3 => NumberingPrefixKind::MultiLevel3,
                        _ => NumberingPrefixKind::MultiLevel4,
                    };
                    return build_split(kind, rest_idx);
                }
            }
        } else if segments.len() == 1 && idx < len {
            let sep = chars[idx];
            if matches!(sep, '.' | '．' | '、') {
                let after_idx = idx + 1;
                if after_idx < len {
                    let first_after = chars[after_idx];
                    if first_after.is_ascii_digit() {
                        return None;
                    }
                    let norm_sep = if sep == '．' { '.' } else { sep };
                    let has_space = first_after.is_whitespace();
                    return build_split(
                        NumberingPrefixKind::ArabicDot {
                            sep: norm_sep,
                            space: has_space,
                        },
                        after_idx,
                    );
                }
            } else if sep.is_whitespace() && segments[0] <= 30 && len <= 45 {
                let mut rest_idx = idx;
                while rest_idx < len && chars[rest_idx].is_whitespace() {
                    rest_idx += 1;
                }
                if rest_idx < len {
                    let next_ch = chars[rest_idx];
                    if !next_ch.is_ascii_digit()
                        && !is_unit_or_false_positive_follow(next_ch)
                        && (contains_cjk(&next_ch.to_string()) || next_ch.is_ascii_alphabetic())
                    {
                        return build_split(NumberingPrefixKind::ArabicSpace, idx);
                    }
                }
            }
        }
    }

    // 5. Circled numerals ①..⑳
    if ('\u{2460}'..='\u{2473}').contains(&chars[0]) && len >= 2 {
        return build_split(NumberingPrefixKind::CircledNum, 1);
    }

    None
}

fn detect_numbering_prefix(text: &str) -> Option<NumberingPrefixKind> {
    split_numbering_prefix(text).map(|(kind, _, _)| kind)
}

fn infer_numbering_kind_from_word_num(
    num_fmt: &str,
    lvl_text: &str,
) -> Option<NumberingPrefixKind> {
    let fmt = num_fmt.to_ascii_lowercase();
    let txt = lvl_text.trim();
    if txt.contains("章") {
        return Some(if fmt.contains("chinese") || fmt.contains("ideograph") {
            NumberingPrefixKind::ChapterZh('章')
        } else {
            NumberingPrefixKind::ChapterArabic('章')
        });
    }
    if txt.contains("节") {
        return Some(if fmt.contains("chinese") || fmt.contains("ideograph") {
            NumberingPrefixKind::SectionZh
        } else {
            NumberingPrefixKind::SectionArabic
        });
    }
    if fmt.contains("chinese") || fmt.contains("ideograph") {
        if txt.contains('、') {
            return Some(NumberingPrefixKind::ZhDunhao);
        }
        if txt.contains('（') && txt.contains('）') {
            return Some(NumberingPrefixKind::ZhParenFull);
        }
        if txt.contains('(') && txt.contains(')') {
            return Some(NumberingPrefixKind::ZhParenHalf);
        }
    }
    if fmt == "decimal" {
        let placeholder_cnt = txt.matches('%').count();
        if placeholder_cnt >= 4 {
            return Some(NumberingPrefixKind::MultiLevel4);
        }
        if placeholder_cnt == 3 {
            return Some(NumberingPrefixKind::MultiLevel3);
        }
        if placeholder_cnt == 2 {
            return Some(NumberingPrefixKind::MultiLevel2);
        }
        if txt.contains('（') && txt.contains('）') {
            return Some(NumberingPrefixKind::ArabicParenFull);
        }
        if txt.contains('(') && txt.contains(')') {
            return Some(NumberingPrefixKind::ArabicParenHalf { space: false });
        }
        if txt.contains('.') {
            return Some(NumberingPrefixKind::ArabicDot {
                sep: '.',
                space: true,
            });
        }
        if txt.contains('、') {
            return Some(NumberingPrefixKind::ArabicDot {
                sep: '、',
                space: false,
            });
        }
    }
    None
}

fn is_caption_text(text: &str) -> bool {
    let trimmed = text.trim();
    let char_len = trimmed.chars().count();
    if char_len < 2 || char_len > 70 {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("figure ")
        || lower.starts_with("fig.")
        || lower.starts_with("fig ")
        || lower.starts_with("table ")
    {
        return true;
    }
    let mut chars = trimmed.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if first == '图' || first == '表' {
        let rest: String = chars.collect();
        let rest_t = rest.trim_start();
        if let Some(next_ch) = rest_t.chars().next() {
            return next_ch.is_ascii_digit() || is_zh_num_char(next_ch);
        }
    }
    false
}

fn ends_with_sentence_punct(text: &str) -> bool {
    matches!(
        text.trim_end().chars().last(),
        Some('。' | '！' | '？' | '；' | ';' | '!')
    )
}

fn is_heiti_like(font: &str) -> bool {
    let l = font.to_ascii_lowercase();
    font.contains("黑")
        || font.contains("雅黑")
        || font.contains("标宋")
        || font.contains("等线")
        || l.contains("hei")
        || l.contains("yahei")
        || l.contains("sans")
        || l.contains("arial")
}

fn is_kaiti_like(font: &str) -> bool {
    let l = font.to_ascii_lowercase();
    font.contains("楷") || l.contains("kai")
}

fn detect_explicit_style_role(
    style_id: Option<&str>,
    style_name: Option<&str>,
    outline_lvl: Option<u8>,
) -> Option<&'static str> {
    let sid_l = style_id.unwrap_or("").trim().to_ascii_lowercase();
    let name_l = style_name.unwrap_or("").trim().to_ascii_lowercase();

    for candidate in [sid_l.as_str(), name_l.as_str()] {
        if candidate.is_empty() {
            continue;
        }
        if candidate.contains("subtitle") || candidate == "副标题" {
            return Some("subtitle");
        }
        if (candidate == "title" || candidate == "onedoctitle" || candidate == "标题")
            && !candidate.contains("sub")
        {
            return Some("title");
        }
        if candidate.contains("heading1")
            || candidate == "heading 1"
            || candidate == "标题 1"
            || candidate == "标题1"
            || (candidate == "1"
                && (name_l.contains("heading") || name_l.contains("标题") || name_l.is_empty()))
        {
            return Some("h1");
        }
        if candidate.contains("heading2")
            || candidate == "heading 2"
            || candidate == "标题 2"
            || candidate == "标题2"
            || (candidate == "2"
                && (name_l.contains("heading") || name_l.contains("标题") || name_l.is_empty()))
        {
            return Some("h2");
        }
        if candidate.contains("heading3")
            || candidate == "heading 3"
            || candidate == "标题 3"
            || candidate == "标题3"
            || (candidate == "3"
                && (name_l.contains("heading") || name_l.contains("标题") || name_l.is_empty()))
        {
            return Some("h3");
        }
        if candidate.contains("heading4")
            || candidate == "heading 4"
            || candidate == "标题 4"
            || candidate == "标题4"
            || (candidate == "4"
                && (name_l.contains("heading") || name_l.contains("标题") || name_l.is_empty()))
        {
            return Some("h4");
        }
        if candidate.contains("quote") || candidate == "引文" || candidate == "引用" {
            return Some("quote");
        }
        if candidate == "onedoccaption" || candidate == "caption" || candidate == "题注" {
            return Some("caption");
        }
    }

    match outline_lvl {
        Some(0) => Some("h1"),
        Some(1) => Some("h2"),
        Some(2) => Some("h3"),
        Some(3) => Some("h4"),
        _ => None,
    }
}

// ---------------------------------------------------------------------------
// 4. Unified Document.xml Stream Parser (Paragraphs, Tables, Sections, Images)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
struct ParsedImageInfo {
    rid: String,
    alt: Option<String>,
    width_mm: Option<f64>,
}

#[derive(Clone, Debug)]
struct RunSample {
    char_weight: usize,
    font_zh: Option<String>,
    font_en: Option<String>,
    size_pt: Option<f64>,
    bold: Option<bool>,
    italic: Option<bool>,
    color: ExtractedColor,
}

#[derive(Clone, Debug)]
struct ParsedParagraph {
    para_index: usize,
    text: String,
    runs: Vec<TextRun>,
    direct_align: Option<String>,
    explicit_role: Option<&'static str>,
    effective_spec: TextStyleSpec,
    prefix_kind: Option<NumberingPrefixKind>,
    is_caption_text: bool,
    is_quote_styled: bool,
    is_list_item: bool,
    list_ordered: bool,
    is_toc_entry: bool,
    is_page_break: bool,
    image: Option<ParsedImageInfo>,
}

#[derive(Clone, Debug)]
struct ParsedTableCell {
    text: String,
    shd_fill: Option<String>,
    borders: ParsedBorders,
    cell_mar: ParsedCellMargins,
    run_samples: Vec<RunSample>,
    align: Option<String>,
    line_spacing_rule: Option<String>,
    line_spacing_value: Option<f64>,
    grid_span: usize,
}

#[derive(Clone, Debug)]
struct ParsedTableRow {
    is_tbl_header: bool,
    cells: Vec<ParsedTableCell>,
}

#[derive(Clone, Debug)]
struct ParsedTable {
    tbl_style_id: Option<String>,
    borders: ParsedBorders,
    cell_mar: ParsedCellMargins,
    rows: Vec<ParsedTableRow>,
    has_merged_cells: bool,
}

enum ParsedBodyElement {
    Paragraph(ParsedParagraph),
    Table(ParsedTable),
}

struct ParsedDocument {
    elements: Vec<ParsedBodyElement>,
    sections: Vec<ParsedSectPr>,
    used_style_ids: HashSet<String>,
}

fn dominant_string(items: &[(String, usize)]) -> Option<String> {
    let mut scores: HashMap<&str, usize> = HashMap::new();
    let mut first_order: HashMap<&str, usize> = HashMap::new();
    for (idx, (val, w)) in items.iter().enumerate() {
        *scores.entry(val.as_str()).or_insert(0) += *w;
        first_order.entry(val.as_str()).or_insert(idx);
    }
    scores
        .into_iter()
        .max_by(|(k1, w1), (k2, w2)| {
            w1.cmp(w2)
                .then_with(|| first_order[k2].cmp(&first_order[k1]))
        })
        .map(|(k, _)| k.to_string())
}

fn dominant_bool(items: &[(bool, usize)]) -> Option<bool> {
    let mut t = 0usize;
    let mut f = 0usize;
    for &(b, w) in items {
        if b {
            t += w;
        } else {
            f += w;
        }
    }
    if t == 0 && f == 0 {
        None
    } else {
        Some(t > f)
    }
}

fn dominant_f64_half(items: &[(f64, usize)]) -> Option<f64> {
    let mut scores: HashMap<i64, usize> = HashMap::new();
    for &(v, w) in items {
        let bucket = (v * 10.0).round() as i64;
        *scores.entry(bucket).or_insert(0) += w;
    }
    scores
        .into_iter()
        .max_by(|(k1, w1), (k2, w2)| w1.cmp(w2).then_with(|| k1.cmp(k2)))
        .map(|(k, _)| k as f64 / 10.0)
}

fn dominant_extracted_color(items: &[(ExtractedColor, usize)]) -> Option<ExtractedColor> {
    let mut scores: HashMap<&ExtractedColor, usize> = HashMap::new();
    let mut first_order: HashMap<&ExtractedColor, usize> = HashMap::new();
    for (idx, (val, w)) in items.iter().enumerate() {
        *scores.entry(val).or_insert(0) += *w;
        first_order.entry(val).or_insert(idx);
    }
    scores
        .into_iter()
        .max_by(|(k1, w1), (k2, w2)| {
            w1.cmp(w2)
                .then_with(|| first_order[k2].cmp(&first_order[k1]))
        })
        .map(|(k, _)| k.clone())
}

fn aggregate_run_samples_with_bg(
    samples: &[RunSample],
    base_props: &ParsedStyleProps,
    theme: &ThemeInfo,
    fallback: &TextStyleSpec,
    prefer_major_theme: bool,
    effective_bg: Option<&str>,
) -> TextStyleSpec {
    let mut merged = base_props.clone();
    if !samples.is_empty() {
        let mut zhs = Vec::new();
        let mut ens = Vec::new();
        let mut szs = Vec::new();
        let mut bolds = Vec::new();
        let mut italics = Vec::new();
        let mut colors = Vec::new();

        for s in samples {
            let w = s.char_weight.max(1);
            if let Some(ref f) = s.font_zh {
                zhs.push((f.clone(), w));
            } else if let Some(ref f) = base_props.font_zh {
                zhs.push((f.clone(), w));
            }
            if let Some(ref f) = s.font_en {
                ens.push((f.clone(), w));
            } else if let Some(ref f) = base_props.font_en {
                ens.push((f.clone(), w));
            }
            if let Some(sz) = s.size_pt.or(base_props.size_pt) {
                szs.push((sz, w));
            }
            let eff_b = s.bold.or(base_props.bold).unwrap_or(false);
            bolds.push((eff_b, w));
            let eff_i = s.italic.or(base_props.italic).unwrap_or(false);
            italics.push((eff_i, w));
            let eff_c = if s.color.is_set() {
                &s.color
            } else {
                &base_props.color
            };
            if eff_c.is_set() {
                colors.push((eff_c.clone(), w));
            }
        }

        if let Some(f) = dominant_string(&zhs) {
            merged.font_zh = Some(f);
        }
        if let Some(f) = dominant_string(&ens) {
            merged.font_en = Some(f);
        }
        if let Some(sz) = dominant_f64_half(&szs) {
            merged.size_pt = Some(sz);
        }
        if let Some(b) = dominant_bool(&bolds) {
            merged.bold = Some(b);
        }
        if let Some(i) = dominant_bool(&italics) {
            merged.italic = Some(i);
        }
        if let Some(c) = dominant_extracted_color(&colors) {
            merged.color = c;
        }
    }
    parsed_props_to_spec_with_bg(&merged, theme, fallback, prefer_major_theme, effective_bg)
}

fn aggregate_run_samples(
    samples: &[RunSample],
    base_props: &ParsedStyleProps,
    theme: &ThemeInfo,
    fallback: &TextStyleSpec,
    prefer_major_theme: bool,
) -> TextStyleSpec {
    aggregate_run_samples_with_bg(
        samples,
        base_props,
        theme,
        fallback,
        prefer_major_theme,
        None,
    )
}

fn default_fallback_spec() -> TextStyleSpec {
    TextStyleSpec {
        font_zh: "宋体".to_string(),
        font_en: "Calibri".to_string(),
        size_pt: 10.5,
        bold: false,
        italic: false,
        color: "#000000".to_string(),
        align: "left".to_string(),
        line_spacing_rule: "multiple".to_string(),
        line_spacing_value: 1.15,
        space_before_pt: 0.0,
        space_after_pt: 0.0,
        first_line_indent_chars: 0.0,
        keep_with_next: None,
        border_bottom: None,
        background_color: None,
    }
}

fn parse_document_xml(
    doc_xml: &str,
    styles: &ParsedStylesSheet,
    numbering: &ParsedNumberingDef,
    theme: &ThemeInfo,
    referenced_theme: &mut bool,
) -> Result<ParsedDocument, String> {
    let mut reader = Reader::from_str(doc_xml);
    let mut buf = Vec::new();

    let mut elements: Vec<ParsedBodyElement> = Vec::new();
    let mut sections: Vec<ParsedSectPr> = Vec::new();
    let mut used_style_ids: HashSet<String> = HashSet::new();
    let mut paras_in_current_section: usize = 0;
    let mut next_para_index: usize = 0;

    // Nesting guards
    let mut del_depth: usize = 0;
    let mut txbx_depth: usize = 0;
    let mut fallback_depth: usize = 0;
    let mut tbl_depth: usize = 0;

    // Section state
    let mut in_sect_pr = false;
    let mut cur_sect = ParsedSectPr::default();

    // TOC field tracking across body paragraphs
    let mut toc_fld_depth: usize = 0;
    let mut in_toc_field = false;
    let mut cur_fld_instr = String::new();
    let mut in_instr_text = false;
    let mut doc_fld_depth: usize = 0;

    // Top-level paragraph state (tbl_depth == 0 && txbx_depth == 0)
    let mut in_p = false;
    let mut in_ppr = false;
    let mut in_ppr_rpr = false;
    let mut in_pbdr = false;
    let mut in_numpr = false;
    let mut in_r = false;
    let mut in_r_rpr = false;
    let mut in_t = false;

    let mut cur_p_props = ParsedStyleProps::default();
    let mut cur_p_style: Option<String> = None;
    let mut cur_direct_align: Option<String> = None;
    let mut cur_runs: Vec<(TextRun, ExtractedColor)> = Vec::new();
    let mut cur_run_samples: Vec<RunSample> = Vec::new();
    let mut cur_run_text = String::new();
    let mut cur_r_font_zh: Option<String> = None;
    let mut cur_r_font_en: Option<String> = None;
    let mut cur_r_size_pt: Option<f64> = None;
    let mut cur_r_bold: Option<bool> = None;
    let mut cur_r_italic: Option<bool> = None;
    let mut cur_r_underline = false;
    let mut cur_r_color: ExtractedColor = ExtractedColor::Unset;
    let mut cur_image_rid: Option<String> = None;
    let mut cur_image_alt: Option<String> = None;
    let mut cur_image_width_mm: Option<f64> = None;
    let mut cur_is_page_break = false;
    let mut cur_p_in_toc = false;

    // Top-level table state (tbl_depth == 1)
    let mut cur_tbl: Option<ParsedTable> = None;
    let mut in_tbl_pr = false;
    let mut in_tbl_borders = false;
    let mut in_tbl_cell_mar = false;
    let mut cur_row: Option<ParsedTableRow> = None;
    let mut in_tr_pr = false;
    let mut cur_cell: Option<ParsedTableCell> = None;
    let mut in_tc_pr = false;
    let mut in_tc_borders = false;
    let mut in_tc_mar = false;
    let mut in_cell_p = false;
    let mut in_cell_ppr = false;
    let mut in_cell_r = false;
    let mut in_cell_rpr = false;
    let mut cell_p_text = String::new();
    let mut cell_paragraphs: Vec<String> = Vec::new();
    let mut cell_r_text = String::new();
    let mut cell_r_font_zh: Option<String> = None;
    let mut cell_r_font_en: Option<String> = None;
    let mut cell_r_size_pt: Option<f64> = None;
    let mut cell_r_bold: Option<bool> = None;
    let mut cell_r_italic: Option<bool> = None;
    let mut cell_r_color: ExtractedColor = ExtractedColor::Unset;

    let fallback_spec = default_fallback_spec();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(ref ev @ (Event::Start(ref e) | Event::Empty(ref e))) => {
                let is_start = matches!(ev, Event::Start(_));
                let local = local_name(e.name().as_ref());

                if local == "del" && is_start {
                    del_depth += 1;
                    buf.clear();
                    continue;
                }
                if del_depth > 0 {
                    buf.clear();
                    continue;
                }

                if local == "txbxContent" && is_start {
                    txbx_depth += 1;
                    buf.clear();
                    continue;
                }
                if txbx_depth > 0 {
                    buf.clear();
                    continue;
                }

                if local == "Fallback" && is_start {
                    fallback_depth += 1;
                    buf.clear();
                    continue;
                }
                if fallback_depth > 0 {
                    buf.clear();
                    continue;
                }

                // Section properties (can appear inside body or inside pPr)
                if local == "sectPr" && is_start && tbl_depth == 0 {
                    in_sect_pr = true;
                    cur_sect = ParsedSectPr {
                        para_count: paras_in_current_section,
                        ..Default::default()
                    };
                    buf.clear();
                    continue;
                }
                if in_sect_pr {
                    match local.as_str() {
                        "pgSz" => {
                            if let Some(w) = attr_val(e, "w:w").and_then(|v| v.parse::<f64>().ok())
                            {
                                if w > 0.0 {
                                    cur_sect.pg_w_mm = Some(twips_to_mm(w));
                                }
                            }
                            if let Some(h) = attr_val(e, "w:h").and_then(|v| v.parse::<f64>().ok())
                            {
                                if h > 0.0 {
                                    cur_sect.pg_h_mm = Some(twips_to_mm(h));
                                }
                            }
                        }
                        "pgMar" => {
                            if let Some(v) =
                                attr_val(e, "w:top").and_then(|v| v.parse::<f64>().ok())
                            {
                                cur_sect.margin_top_mm = Some(twips_to_mm(v));
                            }
                            if let Some(v) =
                                attr_val(e, "w:bottom").and_then(|v| v.parse::<f64>().ok())
                            {
                                cur_sect.margin_bottom_mm = Some(twips_to_mm(v));
                            }
                            if let Some(v) =
                                attr_val(e, "w:left").and_then(|v| v.parse::<f64>().ok())
                            {
                                cur_sect.margin_left_mm = Some(twips_to_mm(v));
                            }
                            if let Some(v) =
                                attr_val(e, "w:right").and_then(|v| v.parse::<f64>().ok())
                            {
                                cur_sect.margin_right_mm = Some(twips_to_mm(v));
                            }
                        }
                        "titlePg" => {
                            cur_sect.title_pg = parse_on_off_attr(e);
                        }
                        "headerReference" => {
                            let htype = attr_val(e, "w:type")
                                .unwrap_or_else(|| "default".to_string())
                                .to_ascii_lowercase();
                            if let Some(rid) = attr_val(e, "r:id").or_else(|| attr_val(e, "id")) {
                                cur_sect.header_refs.insert(htype, rid);
                            }
                        }
                        "footerReference" => {
                            let ftype = attr_val(e, "w:type")
                                .unwrap_or_else(|| "default".to_string())
                                .to_ascii_lowercase();
                            if let Some(rid) = attr_val(e, "r:id").or_else(|| attr_val(e, "id")) {
                                cur_sect.footer_refs.insert(ftype, rid);
                            }
                        }
                        _ => {}
                    }
                    buf.clear();
                    continue;
                }

                // Tables
                if local == "tbl" && is_start {
                    tbl_depth += 1;
                    if tbl_depth == 1 {
                        cur_tbl = Some(ParsedTable {
                            tbl_style_id: None,
                            borders: ParsedBorders::default(),
                            cell_mar: ParsedCellMargins::default(),
                            rows: Vec::new(),
                            has_merged_cells: false,
                        });
                    }
                    buf.clear();
                    continue;
                }

                if tbl_depth > 0 {
                    if tbl_depth == 1 {
                        match local.as_str() {
                            "tblPr" if is_start && cur_row.is_none() => in_tbl_pr = true,
                            "tblStyle" if in_tbl_pr => {
                                if let Some(ref mut tbl) = cur_tbl {
                                    tbl.tbl_style_id = attr_val(e, "w:val");
                                }
                            }
                            "tblBorders" if is_start && in_tbl_pr => in_tbl_borders = true,
                            "tblCellMar" if is_start && in_tbl_pr => in_tbl_cell_mar = true,
                            "top" | "bottom" | "left" | "right" | "insideH" | "insideV"
                                if in_tbl_borders =>
                            {
                                if let Some(ref mut tbl) = cur_tbl {
                                    let edge = parse_border_edge(e, theme);
                                    match local.as_str() {
                                        "top" => tbl.borders.top = Some(edge),
                                        "bottom" => tbl.borders.bottom = Some(edge),
                                        "left" => tbl.borders.left = Some(edge),
                                        "right" => tbl.borders.right = Some(edge),
                                        "insideH" => tbl.borders.inside_h = Some(edge),
                                        "insideV" => tbl.borders.inside_v = Some(edge),
                                        _ => {}
                                    }
                                }
                            }
                            "top" | "bottom" | "left" | "right" if in_tbl_cell_mar => {
                                if let Some(ref mut tbl) = cur_tbl {
                                    if let Some(w) =
                                        attr_val(e, "w:w").and_then(|v| v.parse::<f64>().ok())
                                    {
                                        let pt = twips_to_pt(w);
                                        match local.as_str() {
                                            "top" => tbl.cell_mar.top_pt = Some(pt),
                                            "bottom" => tbl.cell_mar.bottom_pt = Some(pt),
                                            "left" => tbl.cell_mar.left_pt = Some(pt),
                                            "right" => tbl.cell_mar.right_pt = Some(pt),
                                            _ => {}
                                        }
                                    }
                                }
                            }
                            "tr" if is_start => {
                                cur_row = Some(ParsedTableRow {
                                    is_tbl_header: false,
                                    cells: Vec::new(),
                                });
                            }
                            "trPr" if is_start && cur_row.is_some() => in_tr_pr = true,
                            "tblHeader" if in_tr_pr => {
                                if let Some(ref mut row) = cur_row {
                                    row.is_tbl_header = parse_on_off_attr(e);
                                }
                            }
                            "tc" if is_start && cur_row.is_some() => {
                                cur_cell = Some(ParsedTableCell {
                                    text: String::new(),
                                    shd_fill: None,
                                    borders: ParsedBorders::default(),
                                    cell_mar: ParsedCellMargins::default(),
                                    run_samples: Vec::new(),
                                    align: None,
                                    line_spacing_rule: None,
                                    line_spacing_value: None,
                                    grid_span: 1,
                                });
                                cell_paragraphs.clear();
                            }
                            "tcPr" if is_start && cur_cell.is_some() => in_tc_pr = true,
                            "tcBorders" if is_start && in_tc_pr => in_tc_borders = true,
                            "tcMar" if is_start && in_tc_pr => in_tc_mar = true,
                            "gridSpan" if in_tc_pr => {
                                if let Some(ref mut cell) = cur_cell {
                                    if let Some(span) = attr_val(e, "w:val")
                                        .and_then(|v| v.parse::<usize>().ok())
                                        .filter(|&n| n >= 2 && n <= 64)
                                    {
                                        cell.grid_span = span;
                                        if let Some(ref mut tbl) = cur_tbl {
                                            tbl.has_merged_cells = true;
                                        }
                                    }
                                }
                            }
                            "vMerge" if in_tc_pr => {
                                if let Some(ref mut tbl) = cur_tbl {
                                    tbl.has_merged_cells = true;
                                }
                            }
                            "shd" if in_tc_pr => {
                                if let Some(ref mut cell) = cur_cell {
                                    if let Some(fill) = extract_shading_fill(e, theme) {
                                        cell.shd_fill = Some(fill);
                                    }
                                }
                            }
                            "top" | "bottom" | "left" | "right" if in_tc_borders => {
                                if let Some(ref mut cell) = cur_cell {
                                    let edge = parse_border_edge(e, theme);
                                    match local.as_str() {
                                        "top" => cell.borders.top = Some(edge),
                                        "bottom" => cell.borders.bottom = Some(edge),
                                        "left" => cell.borders.left = Some(edge),
                                        "right" => cell.borders.right = Some(edge),
                                        _ => {}
                                    }
                                }
                            }
                            "top" | "bottom" | "left" | "right" if in_tc_mar => {
                                if let Some(ref mut cell) = cur_cell {
                                    if let Some(w) =
                                        attr_val(e, "w:w").and_then(|v| v.parse::<f64>().ok())
                                    {
                                        let pt = twips_to_pt(w);
                                        match local.as_str() {
                                            "top" => cell.cell_mar.top_pt = Some(pt),
                                            "bottom" => cell.cell_mar.bottom_pt = Some(pt),
                                            "left" => cell.cell_mar.left_pt = Some(pt),
                                            "right" => cell.cell_mar.right_pt = Some(pt),
                                            _ => {}
                                        }
                                    }
                                }
                            }
                            "p" if is_start && cur_cell.is_some() => {
                                in_cell_p = true;
                                cell_p_text.clear();
                            }
                            "pPr" if is_start && in_cell_p => in_cell_ppr = true,
                            "jc" if in_cell_ppr => {
                                if let Some(ref mut cell) = cur_cell {
                                    if cell.align.is_none() {
                                        if let Some(v) = attr_val(e, "w:val") {
                                            cell.align = Some(map_word_align(&v));
                                        }
                                    }
                                }
                            }
                            "spacing" if in_cell_ppr => {
                                if let Some(ref mut cell) = cur_cell {
                                    if cell.line_spacing_value.is_none() {
                                        if let Some(line) = attr_val(e, "w:line")
                                            .and_then(|x| x.parse::<f64>().ok())
                                        {
                                            if line > 0.0 {
                                                let rule = attr_val(e, "w:lineRule")
                                                    .unwrap_or_else(|| "auto".into());
                                                if rule == "exact" || rule == "atLeast" {
                                                    cell.line_spacing_rule =
                                                        Some("exact".to_string());
                                                    cell.line_spacing_value =
                                                        Some(twips_to_pt(line));
                                                } else {
                                                    cell.line_spacing_rule =
                                                        Some("multiple".to_string());
                                                    cell.line_spacing_value =
                                                        Some(round2(line / 240.0));
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                            "r" if is_start && in_cell_p => {
                                in_cell_r = true;
                                cell_r_text.clear();
                                cell_r_font_zh = None;
                                cell_r_font_en = None;
                                cell_r_size_pt = None;
                                cell_r_bold = None;
                                cell_r_italic = None;
                                cell_r_color = ExtractedColor::Unset;
                            }
                            "rPr" if is_start && in_cell_r => in_cell_rpr = true,
                            "rFonts" if in_cell_rpr => {
                                let (zh, en) = extract_rfonts(e, theme, referenced_theme);
                                if zh.is_some() {
                                    cell_r_font_zh = zh;
                                }
                                if en.is_some() {
                                    cell_r_font_en = en;
                                }
                            }
                            "sz" if in_cell_rpr => {
                                if let Some(v) =
                                    attr_val(e, "w:val").and_then(|x| x.parse::<f64>().ok())
                                {
                                    if v > 0.0 {
                                        cell_r_size_pt = Some(round1(v / 2.0));
                                    }
                                }
                            }
                            "b" if in_cell_rpr => {
                                cell_r_bold = Some(parse_on_off_attr(e));
                            }
                            "i" if in_cell_rpr => {
                                cell_r_italic = Some(parse_on_off_attr(e));
                            }
                            "color" if in_cell_rpr => {
                                let extracted = extract_color(e, theme);
                                if extracted.is_set() {
                                    cell_r_color = extracted;
                                }
                            }
                            "t" if is_start && in_cell_r => in_t = true,
                            "br" if in_cell_r => {
                                cell_r_text.push('\n');
                            }
                            _ => {}
                        }
                    }
                    buf.clear();
                    continue;
                }

                // Body paragraphs (tbl_depth == 0)
                match local.as_str() {
                    "p" if is_start => {
                        in_p = true;
                        in_ppr = false;
                        in_ppr_rpr = false;
                        in_pbdr = false;
                        in_numpr = false;
                        cur_p_props = ParsedStyleProps::default();
                        cur_p_style = None;
                        cur_direct_align = None;
                        cur_runs.clear();
                        cur_run_samples.clear();
                        cur_image_rid = None;
                        cur_image_alt = None;
                        cur_image_width_mm = None;
                        cur_is_page_break = false;
                        cur_p_in_toc = in_toc_field;
                    }
                    "pPr" if is_start && in_p => in_ppr = true,
                    "rPr" if is_start && in_ppr && !in_r => in_ppr_rpr = true,
                    "pBdr" if is_start && in_ppr => in_pbdr = true,
                    "numPr" if is_start && in_ppr => in_numpr = true,
                    "pStyle" if in_ppr => {
                        cur_p_style = attr_val(e, "w:val");
                    }
                    "jc" if in_ppr => {
                        if let Some(v) = attr_val(e, "w:val") {
                            let mapped = map_word_align(&v);
                            cur_direct_align = Some(mapped.clone());
                            cur_p_props.align = Some(mapped);
                        }
                    }
                    "outlineLvl" if in_ppr => {
                        cur_p_props.outline_lvl =
                            attr_val(e, "w:val").and_then(|v| v.parse::<u8>().ok());
                    }
                    "keepNext" if in_ppr => {
                        cur_p_props.keep_with_next = Some(parse_on_off_attr(e));
                    }
                    "bottom" if in_pbdr => {
                        cur_p_props.border_bottom = Some(parse_border_edge(e, theme).visible);
                    }
                    "left" if in_pbdr => {
                        cur_p_props.border_left = Some(parse_border_edge(e, theme).visible);
                    }
                    "shd" if in_ppr && !in_ppr_rpr => {
                        if let Some(fill) = extract_shading_fill(e, theme) {
                            if !is_white_hex(&fill) {
                                cur_p_props.background_color = Some(fill);
                            }
                        }
                    }
                    "numId" if in_numpr => {
                        if let Some(v) = attr_val(e, "w:val") {
                            if v != "0" {
                                cur_p_props.num_id = Some(v);
                            }
                        }
                    }
                    "ilvl" if in_numpr => {
                        cur_p_props.ilvl = attr_val(e, "w:val").and_then(|v| v.parse::<u8>().ok());
                    }
                    "spacing" if in_ppr => {
                        if let Some(b) = attr_val(e, "w:before").and_then(|x| x.parse::<f64>().ok())
                        {
                            cur_p_props.space_before_pt = Some(twips_to_pt(b));
                        } else if let Some(bl) =
                            attr_val(e, "w:beforeLines").and_then(|x| x.parse::<f64>().ok())
                        {
                            cur_p_props.space_before_lines = Some(bl / 100.0);
                        }
                        if let Some(a) = attr_val(e, "w:after").and_then(|x| x.parse::<f64>().ok())
                        {
                            cur_p_props.space_after_pt = Some(twips_to_pt(a));
                        } else if let Some(al) =
                            attr_val(e, "w:afterLines").and_then(|x| x.parse::<f64>().ok())
                        {
                            cur_p_props.space_after_lines = Some(al / 100.0);
                        }
                        if let Some(line) =
                            attr_val(e, "w:line").and_then(|x| x.parse::<f64>().ok())
                        {
                            if line > 0.0 {
                                let rule =
                                    attr_val(e, "w:lineRule").unwrap_or_else(|| "auto".into());
                                if rule == "exact" || rule == "atLeast" {
                                    cur_p_props.line_spacing_rule = Some("exact".to_string());
                                    cur_p_props.line_spacing_value = Some(twips_to_pt(line));
                                } else {
                                    cur_p_props.line_spacing_rule = Some("multiple".to_string());
                                    cur_p_props.line_spacing_value = Some(round2(line / 240.0));
                                }
                            }
                        }
                    }
                    "ind" if in_ppr => {
                        if let Some(chars) =
                            attr_val(e, "w:firstLineChars").and_then(|x| x.parse::<f64>().ok())
                        {
                            cur_p_props.first_line_indent_chars = Some(round1(chars / 100.0));
                            cur_p_props.first_line_twips = None;
                        } else if let Some(fl) =
                            attr_val(e, "w:firstLine").and_then(|x| x.parse::<f64>().ok())
                        {
                            cur_p_props.first_line_twips = Some(fl);
                            cur_p_props.first_line_indent_chars = None;
                        }
                        if let Some(left) =
                            attr_val(e, "w:left").and_then(|x| x.parse::<f64>().ok())
                        {
                            cur_p_props.left_indent_twips = Some(left);
                        }
                    }
                    "r" if is_start && in_p => {
                        in_r = true;
                        in_r_rpr = false;
                        cur_run_text.clear();
                        cur_r_font_zh = None;
                        cur_r_font_en = None;
                        cur_r_size_pt = None;
                        cur_r_bold = None;
                        cur_r_italic = None;
                        cur_r_underline = false;
                        cur_r_color = ExtractedColor::Unset;
                    }
                    "rPr" if is_start && in_r => in_r_rpr = true,
                    "rFonts" if in_r_rpr => {
                        let (zh, en) = extract_rfonts(e, theme, referenced_theme);
                        if zh.is_some() {
                            cur_r_font_zh = zh;
                        }
                        if en.is_some() {
                            cur_r_font_en = en;
                        }
                    }
                    "sz" if in_r_rpr => {
                        if let Some(v) = attr_val(e, "w:val").and_then(|x| x.parse::<f64>().ok()) {
                            if v > 0.0 {
                                cur_r_size_pt = Some(round1(v / 2.0));
                            }
                        }
                    }
                    "b" if in_r_rpr => {
                        cur_r_bold = Some(parse_on_off_attr(e));
                    }
                    "i" if in_r_rpr => {
                        cur_r_italic = Some(parse_on_off_attr(e));
                    }
                    "u" if in_r_rpr => {
                        let val = attr_val(e, "w:val").unwrap_or_default();
                        cur_r_underline = !val.eq_ignore_ascii_case("none");
                    }
                    "color" if in_r_rpr => {
                        let extracted = extract_color(e, theme);
                        if extracted.is_set() {
                            cur_r_color = extracted;
                        }
                    }
                    "fldChar" if in_r => {
                        let ftype = attr_val(e, "w:fldCharType").unwrap_or_default();
                        match ftype.as_str() {
                            "begin" => {
                                doc_fld_depth += 1;
                                if doc_fld_depth == 1 {
                                    cur_fld_instr.clear();
                                }
                            }
                            "separate" => {
                                if instr_contains_field_token(&cur_fld_instr, "TOC") {
                                    in_toc_field = true;
                                    toc_fld_depth = doc_fld_depth;
                                    cur_p_in_toc = true;
                                }
                            }
                            "end" => {
                                if in_toc_field && doc_fld_depth == toc_fld_depth {
                                    in_toc_field = false;
                                    toc_fld_depth = 0;
                                    cur_p_in_toc = true;
                                }
                                doc_fld_depth = doc_fld_depth.saturating_sub(1);
                                if doc_fld_depth == 0 {
                                    cur_fld_instr.clear();
                                }
                            }
                            _ => {}
                        }
                    }
                    "instrText" if is_start && in_r => in_instr_text = true,
                    "docPr" | "cNvPr" if in_p => {
                        if cur_image_alt.is_none() {
                            cur_image_alt = attr_val(e, "descr").filter(|s| !s.trim().is_empty());
                        }
                    }
                    "extent" if in_p => {
                        if cur_image_width_mm.is_none() {
                            cur_image_width_mm = attr_val(e, "cx")
                                .and_then(|v| v.parse::<f64>().ok())
                                .filter(|cx| *cx > 0.0)
                                .map(|cx| round1(cx / 36000.0));
                        }
                    }
                    "blip" if in_p => {
                        cur_image_rid = attr_val(e, "r:embed").or_else(|| attr_val(e, "embed"));
                    }
                    "t" if is_start && in_r => in_t = true,
                    "br" if in_r => {
                        if attr_val(e, "w:type").as_deref() == Some("page") {
                            cur_is_page_break = true;
                        } else {
                            cur_run_text.push('\n');
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Text(ref e)) => {
                if del_depth > 0 || txbx_depth > 0 || fallback_depth > 0 {
                    buf.clear();
                    continue;
                }
                if let Ok(txt) = e.unescape() {
                    if in_instr_text && doc_fld_depth > 0 {
                        cur_fld_instr.push_str(&txt);
                    } else if in_t {
                        if tbl_depth == 1 && in_cell_r {
                            cell_r_text.push_str(&txt);
                        } else if tbl_depth == 0 && in_r {
                            cur_run_text.push_str(&txt);
                        }
                    }
                }
            }
            Ok(Event::End(ref e)) => {
                let local = local_name(e.name().as_ref());
                if local == "del" && del_depth > 0 {
                    del_depth -= 1;
                    buf.clear();
                    continue;
                }
                if del_depth > 0 {
                    buf.clear();
                    continue;
                }
                if local == "txbxContent" && txbx_depth > 0 {
                    txbx_depth -= 1;
                    buf.clear();
                    continue;
                }
                if txbx_depth > 0 {
                    buf.clear();
                    continue;
                }
                if local == "Fallback" && fallback_depth > 0 {
                    fallback_depth -= 1;
                    buf.clear();
                    continue;
                }
                if fallback_depth > 0 {
                    buf.clear();
                    continue;
                }

                if in_sect_pr && local == "sectPr" {
                    in_sect_pr = false;
                    sections.push(std::mem::take(&mut cur_sect));
                    paras_in_current_section = 0;
                    buf.clear();
                    continue;
                }
                if in_sect_pr {
                    buf.clear();
                    continue;
                }

                if tbl_depth > 0 {
                    match local.as_str() {
                        "tbl" => {
                            if tbl_depth == 1 {
                                if let Some(tbl) = cur_tbl.take() {
                                    if !tbl.rows.is_empty() {
                                        elements.push(ParsedBodyElement::Table(tbl));
                                    }
                                }
                                in_tbl_pr = false;
                                in_tbl_borders = false;
                                in_tbl_cell_mar = false;
                                cur_row = None;
                                cur_cell = None;
                            }
                            tbl_depth -= 1;
                        }
                        "tblBorders" if tbl_depth == 1 => in_tbl_borders = false,
                        "tblCellMar" if tbl_depth == 1 => in_tbl_cell_mar = false,
                        "tblPr" if tbl_depth == 1 => {
                            in_tbl_pr = false;
                            in_tbl_borders = false;
                            in_tbl_cell_mar = false;
                        }
                        "trPr" if tbl_depth == 1 => in_tr_pr = false,
                        "tcBorders" if tbl_depth == 1 => in_tc_borders = false,
                        "tcMar" if tbl_depth == 1 => in_tc_mar = false,
                        "tcPr" if tbl_depth == 1 => {
                            in_tc_pr = false;
                            in_tc_borders = false;
                            in_tc_mar = false;
                        }
                        "t" if tbl_depth == 1 => in_t = false,
                        "rPr" if tbl_depth == 1 && in_cell_rpr => in_cell_rpr = false,
                        "r" if tbl_depth == 1 && in_cell_r => {
                            in_cell_r = false;
                            in_cell_rpr = false;
                            if !cell_r_text.is_empty() {
                                let w = cell_r_text.chars().filter(|c| !c.is_whitespace()).count();
                                if w > 0 {
                                    if let Some(ref mut cell) = cur_cell {
                                        let resolved_color = if cell_r_color == ExtractedColor::Auto
                                        {
                                            if let Some(ref fill) = cell.shd_fill {
                                                ExtractedColor::Explicit(resolve_auto_color_for_bg(
                                                    Some(fill),
                                                ))
                                            } else {
                                                ExtractedColor::Auto
                                            }
                                        } else {
                                            cell_r_color.clone()
                                        };
                                        cell.run_samples.push(RunSample {
                                            char_weight: w,
                                            font_zh: cell_r_font_zh.clone(),
                                            font_en: cell_r_font_en.clone(),
                                            size_pt: cell_r_size_pt,
                                            bold: cell_r_bold,
                                            italic: cell_r_italic,
                                            color: resolved_color,
                                        });
                                    }
                                }
                                cell_p_text.push_str(&cell_r_text);
                            }
                        }
                        "pPr" if tbl_depth == 1 && in_cell_ppr => in_cell_ppr = false,
                        "p" if tbl_depth == 1 && in_cell_p => {
                            in_cell_p = false;
                            in_cell_ppr = false;
                            let trimmed = cell_p_text.trim();
                            if !trimmed.is_empty() {
                                cell_paragraphs.push(trimmed.to_string());
                            }
                        }
                        "tc" if tbl_depth == 1 => {
                            if let Some(mut cell) = cur_cell.take() {
                                cell.text = cell_paragraphs.join("\n").trim().to_string();
                                if let Some(ref mut row) = cur_row {
                                    row.cells.push(cell);
                                }
                            }
                            cell_paragraphs.clear();
                        }
                        "tr" if tbl_depth == 1 => {
                            if let Some(row) = cur_row.take() {
                                if !row.cells.is_empty() {
                                    if let Some(ref mut tbl) = cur_tbl {
                                        tbl.rows.push(row);
                                    }
                                }
                            }
                        }
                        _ => {}
                    }
                    buf.clear();
                    continue;
                }

                // Body paragraph end events
                match local.as_str() {
                    "t" => in_t = false,
                    "instrText" => in_instr_text = false,
                    "pBdr" => in_pbdr = false,
                    "numPr" => in_numpr = false,
                    "rPr" => {
                        if in_r_rpr {
                            in_r_rpr = false;
                        } else if in_ppr_rpr {
                            in_ppr_rpr = false;
                        }
                    }
                    "pPr" if in_p => {
                        in_ppr = false;
                        in_ppr_rpr = false;
                        in_pbdr = false;
                        in_numpr = false;
                    }
                    "r" if in_r => {
                        in_r = false;
                        in_r_rpr = false;
                        if !cur_run_text.is_empty() {
                            let w = cur_run_text.chars().filter(|c| !c.is_whitespace()).count();
                            if w > 0 {
                                cur_run_samples.push(RunSample {
                                    char_weight: w,
                                    font_zh: cur_r_font_zh.clone(),
                                    font_en: cur_r_font_en.clone(),
                                    size_pt: cur_r_size_pt,
                                    bold: cur_r_bold,
                                    italic: cur_r_italic,
                                    color: cur_r_color.clone(),
                                });
                            }
                            cur_runs.push((
                                TextRun {
                                    text: cur_run_text.clone(),
                                    bold: if cur_r_bold == Some(true) {
                                        Some(true)
                                    } else {
                                        None
                                    },
                                    italic: if cur_r_italic == Some(true) {
                                        Some(true)
                                    } else {
                                        None
                                    },
                                    underline: if cur_r_underline { Some(true) } else { None },
                                    code: None,
                                    color: None,
                                },
                                cur_r_color.clone(),
                            ));
                        }
                    }
                    "p" if in_p => {
                        in_p = false;
                        in_ppr = false;
                        in_ppr_rpr = false;
                        in_pbdr = false;
                        in_numpr = false;

                        let full_text: String =
                            cur_runs.iter().map(|(r, _)| r.text.as_str()).collect();
                        let trimmed = full_text.trim().to_string();
                        let has_image = cur_image_rid.is_some();

                        if trimmed.is_empty() && !has_image && !cur_is_page_break {
                            buf.clear();
                            continue;
                        }

                        // Resolve effective paragraph props: docDefaults -> style chain -> direct pPr
                        let mut base_props =
                            resolve_para_base_style(styles, cur_p_style.as_deref());
                        let style_name = if base_props.name.is_empty() {
                            None
                        } else {
                            Some(base_props.name.clone())
                        };
                        merge_style_props(&mut base_props, &cur_p_props);

                        if !cur_p_in_toc && (!trimmed.is_empty() || has_image) {
                            if let Some(ref sid) = cur_p_style {
                                let s = sid.trim();
                                if !s.is_empty() {
                                    used_style_ids.insert(s.to_string());
                                }
                                if !base_props.style_id.is_empty()
                                    && base_props.style_id != "__doc_default__"
                                {
                                    used_style_ids.insert(base_props.style_id.clone());
                                }
                            }
                        }

                        let p_bg = base_props.background_color.as_deref();
                        let settled_runs: Vec<TextRun> = cur_runs
                            .drain(..)
                            .map(|(mut r, col)| {
                                r.color = match col {
                                    ExtractedColor::Explicit(hex) => Some(hex),
                                    ExtractedColor::Auto => Some(resolve_auto_color_for_bg(p_bg)),
                                    ExtractedColor::Unset => None,
                                };
                                r
                            })
                            .collect();

                        let explicit_role = detect_explicit_style_role(
                            cur_p_style.as_deref(),
                            style_name.as_deref(),
                            base_props.outline_lvl,
                        );
                        let prefer_major =
                            matches!(explicit_role, Some("title" | "h1" | "h2" | "h3" | "h4"));
                        let effective_spec = aggregate_run_samples(
                            &cur_run_samples,
                            &base_props,
                            theme,
                            &fallback_spec,
                            prefer_major,
                        );

                        // Numbering / list detection
                        let mut is_list_item = false;
                        let mut list_ordered = false;
                        let mut prefix_kind = detect_numbering_prefix(&trimmed);
                        if let Some(ref num_id) = base_props.num_id {
                            let ilvl = base_props.ilvl.unwrap_or(0);
                            if let Some((num_fmt, lvl_text)) = numbering.resolve(num_id, ilvl) {
                                if explicit_role
                                    .map(|r| matches!(r, "h1" | "h2" | "h3" | "h4"))
                                    .unwrap_or(false)
                                {
                                    if prefix_kind.is_none() {
                                        prefix_kind =
                                            infer_numbering_kind_from_word_num(num_fmt, lvl_text);
                                    }
                                } else {
                                    is_list_item = true;
                                    list_ordered = !num_fmt.eq_ignore_ascii_case("bullet");
                                }
                            } else if explicit_role.is_none() {
                                is_list_item = true;
                                list_ordered = false;
                            }
                        }

                        let is_quote_styled = explicit_role == Some("quote")
                            || base_props.border_left == Some(true)
                            || (base_props.background_color.is_some()
                                && explicit_role.is_none()
                                && trimmed.chars().count() >= 4);

                        let caption_flag = explicit_role == Some("caption")
                            || (!trimmed.is_empty()
                                && explicit_role.is_none()
                                && is_caption_text(&trimmed));

                        let image = cur_image_rid.take().map(|rid| ParsedImageInfo {
                            rid,
                            alt: cur_image_alt.take(),
                            width_mm: cur_image_width_mm.take(),
                        });

                        let para_index = next_para_index;
                        if !trimmed.is_empty() && !cur_p_in_toc {
                            next_para_index += 1;
                            paras_in_current_section += 1;
                        }

                        elements.push(ParsedBodyElement::Paragraph(ParsedParagraph {
                            para_index,
                            text: trimmed,
                            runs: settled_runs,
                            direct_align: cur_direct_align.clone(),
                            explicit_role,
                            effective_spec,
                            prefix_kind,
                            is_caption_text: caption_flag,
                            is_quote_styled,
                            is_list_item,
                            list_ordered,
                            is_toc_entry: cur_p_in_toc,
                            is_page_break: cur_is_page_break,
                            image,
                        }));
                    }
                    _ => {}
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("解析文档 XML 出错: {e}")),
            _ => {}
        }
        buf.clear();
    }

    Ok(ParsedDocument {
        elements,
        sections,
        used_style_ids,
    })
}

// ---------------------------------------------------------------------------
// 5. Table Style Inference Engine
// ---------------------------------------------------------------------------

struct InferredTableInfo {
    style: String,
    border_color: Option<String>,
    header_bg: Option<String>,
    header_text_color: Option<String>,
    zebra_bg: Option<String>,
    repeat_header: bool,
    cell_padding_pt: Option<f64>,
    header_spec: Option<TextStyleSpec>,
    cell_spec: Option<TextStyleSpec>,
    table_count: usize,
}

struct SingleTableMetrics {
    kind: &'static str,
    border_colors: Vec<(String, usize)>,
    header_bg: Option<String>,
    zebra_bg: Option<String>,
    repeat_header: bool,
    cell_padding_pt: Option<f64>,
    header_run_samples: Vec<RunSample>,
    header_aligns: Vec<(String, usize)>,
    header_line_rules: Vec<(String, usize)>,
    header_line_vals: Vec<(f64, usize)>,
    cell_run_samples: Vec<RunSample>,
    cell_aligns: Vec<(String, usize)>,
    cell_line_rules: Vec<(String, usize)>,
    cell_line_vals: Vec<(f64, usize)>,
}

fn infer_table_styles(
    tables: &[&ParsedTable],
    styles: &ParsedStylesSheet,
    theme: &ThemeInfo,
    base_profile: &StyleProfile,
) -> Option<InferredTableInfo> {
    if tables.is_empty() {
        return None;
    }

    let normal_props = resolve_para_base_style(styles, None);
    let mut style_votes: HashMap<&'static str, usize> = HashMap::new();
    let mut per_table: Vec<SingleTableMetrics> = Vec::with_capacity(tables.len());

    for tbl in tables {
        let style_def = tbl
            .tbl_style_id
            .as_deref()
            .and_then(|sid| styles.table_styles.get(sid));

        let resolve_edge =
            |inline: &Option<ParsedBorderEdge>,
             def: Option<&ParsedBorderEdge>|
             -> Option<ParsedBorderEdge> { inline.clone().or_else(|| def.cloned()) };

        let top_b = resolve_edge(
            &tbl.borders.top,
            style_def.and_then(|d| d.borders.top.as_ref()),
        );
        let bottom_b = resolve_edge(
            &tbl.borders.bottom,
            style_def.and_then(|d| d.borders.bottom.as_ref()),
        );
        let left_b = resolve_edge(
            &tbl.borders.left,
            style_def.and_then(|d| d.borders.left.as_ref()),
        );
        let right_b = resolve_edge(
            &tbl.borders.right,
            style_def.and_then(|d| d.borders.right.as_ref()),
        );
        let inside_h_b = resolve_edge(
            &tbl.borders.inside_h,
            style_def.and_then(|d| d.borders.inside_h.as_ref()),
        );
        let inside_v_b = resolve_edge(
            &tbl.borders.inside_v,
            style_def.and_then(|d| d.borders.inside_v.as_ref()),
        );

        let mut border_colors: Vec<(String, usize)> = Vec::new();
        for edge in [
            &top_b,
            &bottom_b,
            &left_b,
            &right_b,
            &inside_h_b,
            &inside_v_b,
        ] {
            if let Some(ref e) = edge {
                if e.visible {
                    if let Some(ref c) = e.color {
                        border_colors.push((c.clone(), 2));
                    }
                }
            }
        }

        // Cell padding from tblCellMar -> table style -> cell tcMar
        let cell_padding_pt = tbl
            .cell_mar
            .effective_padding_pt()
            .or_else(|| style_def.and_then(|d| d.cell_mar.effective_padding_pt()))
            .or_else(|| {
                let mut tc_pads = Vec::new();
                for row in &tbl.rows {
                    for cell in &row.cells {
                        if let Some(p) = cell.cell_mar.effective_padding_pt() {
                            tc_pads.push(p);
                        }
                    }
                }
                if tc_pads.is_empty() {
                    None
                } else {
                    Some(round1(tc_pads.iter().sum::<f64>() / tc_pads.len() as f64))
                }
            });

        let mut row0_has_top = false;
        let mut row0_has_bottom = false;
        let mut last_row_has_bottom = false;
        let mut any_cell_vert = false;
        let mut repeat_header = false;
        let mut row0_fills: Vec<(String, usize)> = Vec::new();

        let mut header_run_samples: Vec<RunSample> = Vec::new();
        let mut header_aligns: Vec<(String, usize)> = Vec::new();
        let mut header_line_rules: Vec<(String, usize)> = Vec::new();
        let mut header_line_vals: Vec<(f64, usize)> = Vec::new();

        let mut cell_run_samples: Vec<RunSample> = Vec::new();
        let mut cell_aligns: Vec<(String, usize)> = Vec::new();
        let mut cell_line_rules: Vec<(String, usize)> = Vec::new();
        let mut cell_line_vals: Vec<(f64, usize)> = Vec::new();

        if let Some(row0) = tbl.rows.first() {
            repeat_header = row0.is_tbl_header;
            for cell in &row0.cells {
                if cell
                    .borders
                    .top
                    .as_ref()
                    .map(|b| b.visible)
                    .unwrap_or(false)
                {
                    row0_has_top = true;
                }
                if let Some(ref b) = cell.borders.bottom {
                    if b.visible {
                        row0_has_bottom = true;
                        if let Some(ref c) = b.color {
                            border_colors.push((c.clone(), 1));
                        }
                    }
                }
                if cell
                    .borders
                    .left
                    .as_ref()
                    .map(|b| b.visible)
                    .unwrap_or(false)
                    || cell
                        .borders
                        .right
                        .as_ref()
                        .map(|b| b.visible)
                        .unwrap_or(false)
                {
                    any_cell_vert = true;
                }
                if let Some(ref f) = cell.shd_fill {
                    if !is_white_hex(f) {
                        row0_fills.push((f.clone(), 1));
                    }
                }
                header_run_samples.extend(cell.run_samples.iter().cloned());
                if let Some(ref a) = cell.align {
                    header_aligns.push((a.clone(), 1));
                }
                if let Some(ref r) = cell.line_spacing_rule {
                    header_line_rules.push((r.clone(), 1));
                }
                if let Some(v) = cell.line_spacing_value {
                    header_line_vals.push((v, 1));
                }
            }
        }

        let mut even_data_fills: Vec<Option<String>> = Vec::new();
        let mut odd_data_fills: Vec<Option<String>> = Vec::new();
        let last_idx = tbl.rows.len().saturating_sub(1);

        for (r_idx, row) in tbl.rows.iter().enumerate().skip(1) {
            let mut row_fills: Vec<(String, usize)> = Vec::new();
            for cell in &row.cells {
                if r_idx == last_idx {
                    if let Some(ref b) = cell.borders.bottom {
                        if b.visible {
                            last_row_has_bottom = true;
                            if let Some(ref c) = b.color {
                                border_colors.push((c.clone(), 1));
                            }
                        }
                    }
                }
                if cell
                    .borders
                    .left
                    .as_ref()
                    .map(|b| b.visible)
                    .unwrap_or(false)
                    || cell
                        .borders
                        .right
                        .as_ref()
                        .map(|b| b.visible)
                        .unwrap_or(false)
                {
                    any_cell_vert = true;
                }
                if let Some(ref f) = cell.shd_fill {
                    if !is_white_hex(f) {
                        row_fills.push((f.clone(), 1));
                    }
                }
                cell_run_samples.extend(cell.run_samples.iter().cloned());
                if let Some(ref a) = cell.align {
                    cell_aligns.push((a.clone(), 1));
                }
                if let Some(ref r) = cell.line_spacing_rule {
                    cell_line_rules.push((r.clone(), 1));
                }
                if let Some(v) = cell.line_spacing_value {
                    cell_line_vals.push((v, 1));
                }
            }
            let dom_row_fill = dominant_string(&row_fills);
            let data_idx = r_idx - 1;
            if data_idx % 2 == 0 {
                even_data_fills.push(dom_row_fill);
            } else {
                odd_data_fills.push(dom_row_fill);
            }
        }

        let tbl_header_bg = dominant_string(&row0_fills);

        let mut tbl_zebra_bg: Option<String> = None;
        if !even_data_fills.is_empty() && !odd_data_fills.is_empty() {
            let even_non_empty: Vec<(String, usize)> = even_data_fills
                .iter()
                .filter_map(|o| o.as_ref().map(|s| (s.clone(), 1)))
                .collect();
            let odd_non_empty: Vec<(String, usize)> = odd_data_fills
                .iter()
                .filter_map(|o| o.as_ref().map(|s| (s.clone(), 1)))
                .collect();
            let even_dom = dominant_string(&even_non_empty);
            let odd_dom = dominant_string(&odd_non_empty);
            let even_ratio = even_non_empty.len() as f64 / even_data_fills.len() as f64;
            let odd_ratio = odd_non_empty.len() as f64 / odd_data_fills.len() as f64;

            if odd_ratio >= 0.5 && even_ratio < 0.5 {
                tbl_zebra_bg = odd_dom;
            } else if even_ratio >= 0.5 && odd_ratio < 0.5 {
                tbl_zebra_bg = even_dom;
            } else if odd_dom.is_some() && even_dom.is_some() && odd_dom != even_dom {
                tbl_zebra_bg = odd_dom;
            }
        }

        let has_top = top_b.as_ref().map(|b| b.visible).unwrap_or(false) || row0_has_top;
        let has_bottom =
            bottom_b.as_ref().map(|b| b.visible).unwrap_or(false) || last_row_has_bottom;
        let has_vert = left_b.as_ref().map(|b| b.visible).unwrap_or(false)
            || right_b.as_ref().map(|b| b.visible).unwrap_or(false)
            || inside_v_b.as_ref().map(|b| b.visible).unwrap_or(false)
            || any_cell_vert;
        let has_inside_h = inside_h_b.as_ref().map(|b| b.visible).unwrap_or(false);

        let kind = if tbl_zebra_bg.is_some() {
            "zebra"
        } else if !has_vert && has_top && has_bottom && !has_inside_h && tbl_header_bg.is_none() {
            "three_line"
        } else if !has_vert && has_top && has_bottom && row0_has_bottom && !has_inside_h {
            "three_line"
        } else if !has_vert && has_inside_h && tbl_header_bg.is_some() {
            "zebra"
        } else if has_vert {
            "grid"
        } else if has_top && has_bottom && !has_inside_h {
            "three_line"
        } else {
            "grid"
        };

        *style_votes.entry(kind).or_insert(0) += 1;
        per_table.push(SingleTableMetrics {
            kind,
            border_colors,
            header_bg: tbl_header_bg,
            zebra_bg: tbl_zebra_bg,
            repeat_header,
            cell_padding_pt,
            header_run_samples,
            header_aligns,
            header_line_rules,
            header_line_vals,
            cell_run_samples,
            cell_aligns,
            cell_line_rules,
            cell_line_vals,
        });
    }

    let dominant_style = style_votes
        .into_iter()
        .max_by(|(k1, v1), (k2, v2)| v1.cmp(v2).then_with(|| k1.cmp(k2)))
        .map(|(k, _)| k)
        .unwrap_or("grid");

    // Aggregate metrics strictly from tables matching dominant_style so mixed tables don't cross-contaminate
    let matching: Vec<&SingleTableMetrics> = per_table
        .iter()
        .filter(|m| m.kind == dominant_style)
        .collect();

    let mut border_colors: Vec<(String, usize)> = Vec::new();
    let mut header_bgs: Vec<(String, usize)> = Vec::new();
    let mut zebra_bgs: Vec<(String, usize)> = Vec::new();
    let mut repeat_header_true = 0usize;
    let mut paddings: Vec<f64> = Vec::new();

    let mut header_run_samples: Vec<RunSample> = Vec::new();
    let mut header_aligns: Vec<(String, usize)> = Vec::new();
    let mut header_line_rules: Vec<(String, usize)> = Vec::new();
    let mut header_line_vals: Vec<(f64, usize)> = Vec::new();

    let mut cell_run_samples: Vec<RunSample> = Vec::new();
    let mut cell_aligns: Vec<(String, usize)> = Vec::new();
    let mut cell_line_rules: Vec<(String, usize)> = Vec::new();
    let mut cell_line_vals: Vec<(f64, usize)> = Vec::new();

    for m in &matching {
        border_colors.extend(m.border_colors.iter().cloned());
        if let Some(ref bg) = m.header_bg {
            header_bgs.push((bg.clone(), 1));
        }
        if let Some(ref zb) = m.zebra_bg {
            zebra_bgs.push((zb.clone(), 1));
        }
        if m.repeat_header {
            repeat_header_true += 1;
        }
        if let Some(pad) = m.cell_padding_pt {
            paddings.push(pad);
        }
        header_run_samples.extend(m.header_run_samples.iter().cloned());
        header_aligns.extend(m.header_aligns.iter().cloned());
        header_line_rules.extend(m.header_line_rules.iter().cloned());
        header_line_vals.extend(m.header_line_vals.iter().cloned());
        cell_run_samples.extend(m.cell_run_samples.iter().cloned());
        cell_aligns.extend(m.cell_aligns.iter().cloned());
        cell_line_rules.extend(m.cell_line_rules.iter().cloned());
        cell_line_vals.extend(m.cell_line_vals.iter().cloned());
    }

    let border_color = dominant_string(&border_colors);
    let header_bg = dominant_string(&header_bgs).or_else(|| Some("transparent".to_string()));
    let zebra_bg = dominant_string(&zebra_bgs).or_else(|| Some("transparent".to_string()));
    let repeat_header = repeat_header_true * 2 >= matching.len() && repeat_header_true > 0;
    let cell_padding_pt = if !paddings.is_empty() {
        Some(round1(paddings.iter().sum::<f64>() / paddings.len() as f64))
    } else {
        None
    };

    let header_bg_eff = header_bg.as_deref().filter(|s| *s != "transparent");
    let header_spec = if !header_run_samples.is_empty() {
        let mut s = aggregate_run_samples_with_bg(
            &header_run_samples,
            &normal_props,
            theme,
            &base_profile.typography.table_header,
            false,
            header_bg_eff,
        );
        if let Some(a) = dominant_string(&header_aligns) {
            s.align = a;
        }
        if let Some(r) = dominant_string(&header_line_rules) {
            s.line_spacing_rule = r;
        }
        if let Some(v) = dominant_f64_half(&header_line_vals) {
            s.line_spacing_value = v;
        }
        s.first_line_indent_chars = 0.0;
        s.space_before_pt = 0.0;
        s.space_after_pt = 0.0;
        Some(s)
    } else {
        None
    };

    let cell_bg_eff = zebra_bg.as_deref().filter(|s| *s != "transparent");
    let cell_spec = if !cell_run_samples.is_empty() {
        let mut s = aggregate_run_samples_with_bg(
            &cell_run_samples,
            &normal_props,
            theme,
            &base_profile.typography.table_cell,
            false,
            cell_bg_eff,
        );
        if let Some(a) = dominant_string(&cell_aligns) {
            s.align = a;
        }
        if let Some(r) = dominant_string(&cell_line_rules) {
            s.line_spacing_rule = r;
        }
        if let Some(v) = dominant_f64_half(&cell_line_vals) {
            s.line_spacing_value = v;
        }
        s.first_line_indent_chars = 0.0;
        s.space_before_pt = 0.0;
        s.space_after_pt = 0.0;
        Some(s)
    } else {
        None
    };

    let header_text_color = header_spec.as_ref().map(|s| s.color.clone());

    Some(InferredTableInfo {
        style: dominant_style.to_string(),
        border_color,
        header_bg,
        header_text_color,
        zebra_bg,
        repeat_header,
        cell_padding_pt,
        header_spec,
        cell_spec,
        table_count: tables.len(),
    })
}

// ---------------------------------------------------------------------------
// 6. Statistical Role Inference Engine (Shared by Style Analysis & AST Import)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct VisualSig {
    font_zh: String,
    size_half_pt: i64,
    bold: bool,
    italic: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum ClusterKey {
    Explicit {
        role: &'static str,
        vis: VisualSig,
    },
    List {
        ordered: bool,
        vis: VisualSig,
    },
    Quote {
        vis: VisualSig,
    },
    Caption {
        vis: VisualSig,
    },
    Visual {
        vis: VisualSig,
        align_bucket: &'static str,
        color: String,
        num_split: Option<NumberingPrefixKind>,
    },
}

struct RawCluster {
    para_indices: Vec<usize>,
    explicit_role: Option<&'static str>,
    is_list: bool,
    is_quote: bool,
    is_caption: bool,
    total_chars: usize,
    max_chars: usize,
    min_para_index: usize,
    sentence_punct_count: usize,
    caption_text_count: usize,
    prefix_counts: HashMap<NumberingPrefixKind, usize>,
    dominant_prefix: Option<NumberingPrefixKind>,
    prefix_ratio: f64,
    spec: TextStyleSpec,
    sample_texts: Vec<String>,
    suggested_role: String,
    confidence: f64,
    detected_numbering_pattern: Option<String>,
    cluster_id: String,
}

struct RoleInferenceOutput {
    clusters: Vec<InferredRoleCluster>,
    para_to_cluster: HashMap<usize, String>,
    cluster_roles: HashMap<String, String>,
    used_direct_heading_inference: bool,
    has_low_confidence_heading: bool,
}

fn visual_sig_of(spec: &TextStyleSpec) -> VisualSig {
    VisualSig {
        font_zh: spec.font_zh.trim().to_string(),
        size_half_pt: (spec.size_pt * 2.0).round() as i64,
        bold: spec.bold,
        italic: spec.italic,
    }
}

fn align_bucket(align: &str) -> &'static str {
    match align {
        "center" => "center",
        "right" => "right",
        _ => "left",
    }
}

fn build_cluster_spec(paras: &[&ParsedParagraph]) -> TextStyleSpec {
    let first = paras[0].effective_spec.clone();
    let mut zhs = Vec::new();
    let mut ens = Vec::new();
    let mut szs = Vec::new();
    let mut bolds = Vec::new();
    let mut italics = Vec::new();
    let mut colors = Vec::new();
    let mut aligns = Vec::new();
    let mut lrules = Vec::new();
    let mut lvals = Vec::new();
    let mut sbs = Vec::new();
    let mut sas = Vec::new();
    let mut inds = Vec::new();
    let mut kwn_true = 0usize;
    let mut bdr_true = 0usize;
    let mut bgs = Vec::new();

    for p in paras {
        let w = p.text.chars().count().max(1);
        let s = &p.effective_spec;
        zhs.push((s.font_zh.clone(), w));
        ens.push((s.font_en.clone(), w));
        szs.push((s.size_pt, w));
        bolds.push((s.bold, w));
        italics.push((s.italic, w));
        colors.push((s.color.clone(), w));
        aligns.push((s.align.clone(), 1));
        lrules.push((s.line_spacing_rule.clone(), 1));
        lvals.push((s.line_spacing_value, 1));
        sbs.push((s.space_before_pt, 1));
        sas.push((s.space_after_pt, 1));
        inds.push((s.first_line_indent_chars, 1));
        if s.keep_with_next == Some(true) {
            kwn_true += 1;
        }
        if s.border_bottom == Some(true) {
            bdr_true += 1;
        }
        if let Some(ref bg) = s.background_color {
            bgs.push((bg.clone(), 1));
        }
    }

    TextStyleSpec {
        font_zh: dominant_string(&zhs).unwrap_or(first.font_zh),
        font_en: dominant_string(&ens).unwrap_or(first.font_en),
        size_pt: dominant_f64_half(&szs).unwrap_or(first.size_pt),
        bold: dominant_bool(&bolds).unwrap_or(first.bold),
        italic: dominant_bool(&italics).unwrap_or(first.italic),
        color: dominant_string(&colors).unwrap_or(first.color),
        align: dominant_string(&aligns).unwrap_or(first.align),
        line_spacing_rule: dominant_string(&lrules).unwrap_or(first.line_spacing_rule),
        line_spacing_value: dominant_f64_half(&lvals).unwrap_or(first.line_spacing_value),
        space_before_pt: dominant_f64_half(&sbs).unwrap_or(first.space_before_pt),
        space_after_pt: dominant_f64_half(&sas).unwrap_or(first.space_after_pt),
        first_line_indent_chars: dominant_f64_half(&inds).unwrap_or(first.first_line_indent_chars),
        keep_with_next: if kwn_true * 2 >= paras.len() && kwn_true > 0 {
            Some(true)
        } else {
            None
        },
        border_bottom: if bdr_true * 2 >= paras.len() && bdr_true > 0 {
            Some(true)
        } else {
            None
        },
        background_color: dominant_string(&bgs),
    }
}

fn role_sort_order(role: &str) -> usize {
    match role {
        "title" => 0,
        "subtitle" => 1,
        "h1" => 2,
        "h2" => 3,
        "h3" => 4,
        "h4" => 5,
        "body" => 6,
        "quote" => 7,
        "caption" => 8,
        _ => 9,
    }
}

fn infer_roles(paragraphs: &[&ParsedParagraph]) -> RoleInferenceOutput {
    let active_paras: Vec<&ParsedParagraph> = paragraphs
        .iter()
        .copied()
        .filter(|p| !p.text.is_empty() && !p.is_toc_entry)
        .collect();

    if active_paras.is_empty() {
        return RoleInferenceOutput {
            clusters: Vec::new(),
            para_to_cluster: HashMap::new(),
            cluster_roles: HashMap::new(),
            used_direct_heading_inference: false,
            has_low_confidence_heading: false,
        };
    }

    // Stage 1: Estimate dominant body visual signature so short numbered headings
    // that share the body font (like GB/T 9704 H4) separate cleanly from body.
    let mut vis_scores: HashMap<VisualSig, (usize, usize, usize)> = HashMap::new(); // (chars, count, non_centered_chars)
    for p in &active_paras {
        if p.explicit_role.is_some() || p.is_list_item || p.is_quote_styled || p.is_caption_text {
            continue;
        }
        let sig = visual_sig_of(&p.effective_spec);
        let len = p.text.chars().count();
        let entry = vis_scores.entry(sig).or_insert((0, 0, 0));
        entry.0 += len;
        entry.1 += 1;
        if p.effective_spec.align != "center" {
            entry.2 += len;
        }
    }
    let approx_body_vis: Option<VisualSig> = vis_scores
        .into_iter()
        .max_by(|(s1, (c1, n1, nc1)), (s2, (c2, n2, nc2))| {
            let score1 = *nc1 as f64 + *c1 as f64 * 0.5 + (*n1 as f64) * 8.0
                - if s1.size_half_pt >= 40 { 200.0 } else { 0.0 };
            let score2 = *nc2 as f64 + *c2 as f64 * 0.5 + (*n2 as f64) * 8.0
                - if s2.size_half_pt >= 40 { 200.0 } else { 0.0 };
            score1
                .partial_cmp(&score2)
                .unwrap_or(std::cmp::Ordering::Equal)
        })
        .map(|(sig, _)| sig);

    // Pre-scan: detect if any non-explicit visual group contains multiple distinct numbering kinds
    // (e.g., H1 and H2 both styled as 14pt bold Heiti, distinguished only by "一、" vs "（一）").
    let mut vis_group_prefixes: HashMap<
        (VisualSig, &'static str, String),
        HashSet<NumberingPrefixKind>,
    > = HashMap::new();
    for p in &active_paras {
        if p.explicit_role.is_some() || p.is_list_item || p.is_quote_styled || p.is_caption_text {
            continue;
        }
        let len = p.text.chars().count();
        if len <= 50 && !ends_with_sentence_punct(&p.text) {
            if let Some(ref pk) = p.prefix_kind {
                let key = (
                    visual_sig_of(&p.effective_spec),
                    align_bucket(&p.effective_spec.align),
                    p.effective_spec.color.clone(),
                );
                vis_group_prefixes
                    .entry(key)
                    .or_default()
                    .insert(pk.clone());
            }
        }
    }

    // Stage 2: Group paragraphs into feature clusters
    let mut key_order: Vec<ClusterKey> = Vec::new();
    let mut grouped: HashMap<ClusterKey, Vec<&ParsedParagraph>> = HashMap::new();

    for p in &active_paras {
        let vis = visual_sig_of(&p.effective_spec);
        let key = if let Some(role) = p.explicit_role {
            ClusterKey::Explicit { role, vis }
        } else if p.is_list_item {
            ClusterKey::List {
                ordered: p.list_ordered,
                vis,
            }
        } else if p.is_quote_styled {
            ClusterKey::Quote { vis }
        } else if p.is_caption_text {
            ClusterKey::Caption { vis }
        } else {
            let ab = align_bucket(&p.effective_spec.align);
            let col = p.effective_spec.color.clone();
            let len = p.text.chars().count();
            let is_body_vis = approx_body_vis.as_ref() == Some(&vis);
            let multi_prefix_in_group = vis_group_prefixes
                .get(&(vis.clone(), ab, col.clone()))
                .map(|set| set.len() >= 2)
                .unwrap_or(false);

            let num_split = if (is_body_vis || multi_prefix_in_group)
                && len <= 45
                && !ends_with_sentence_punct(&p.text)
            {
                p.prefix_kind.clone()
            } else {
                None
            };

            ClusterKey::Visual {
                vis,
                align_bucket: ab,
                color: col,
                num_split,
            }
        };

        if !grouped.contains_key(&key) {
            key_order.push(key.clone());
        }
        grouped.entry(key).or_default().push(p);
    }

    // Build RawClusters
    let mut clusters: Vec<RawCluster> = Vec::with_capacity(key_order.len());
    let total_doc_chars: usize = active_paras.iter().map(|p| p.text.chars().count()).sum();

    for key in key_order {
        let Some(paras) = grouped.remove(&key) else {
            continue;
        };
        let para_indices: Vec<usize> = paras.iter().map(|p| p.para_index).collect();
        let total_chars: usize = paras.iter().map(|p| p.text.chars().count()).sum();
        let max_chars = paras
            .iter()
            .map(|p| p.text.chars().count())
            .max()
            .unwrap_or(0);
        let min_para_index = paras
            .iter()
            .map(|p| p.para_index)
            .min()
            .unwrap_or(usize::MAX);
        let sentence_punct_count = paras
            .iter()
            .filter(|p| ends_with_sentence_punct(&p.text))
            .count();
        let caption_text_count = paras.iter().filter(|p| p.is_caption_text).count();

        let mut prefix_counts: HashMap<NumberingPrefixKind, usize> = HashMap::new();
        let mut prefix_total = 0usize;
        for p in &paras {
            if let Some(ref pk) = p.prefix_kind {
                *prefix_counts.entry(pk.clone()).or_insert(0) += 1;
                prefix_total += 1;
            }
        }
        let dominant_prefix = prefix_counts
            .iter()
            .max_by(|(_, c1), (_, c2)| c1.cmp(c2))
            .filter(|(_, &c)| c * 2 >= paras.len())
            .map(|(k, _)| k.clone());
        let prefix_ratio = prefix_total as f64 / paras.len() as f64;

        let spec = build_cluster_spec(&paras);
        let sample_texts: Vec<String> = paras
            .iter()
            .take(3)
            .map(|p| {
                let chars: Vec<char> = p.text.chars().collect();
                if chars.len() > 60 {
                    format!("{}…", chars[..60].iter().collect::<String>())
                } else {
                    p.text.clone()
                }
            })
            .collect();

        let (explicit_role, is_list, is_quote, is_caption) = match key {
            ClusterKey::Explicit { role, .. } => {
                (Some(role), false, role == "quote", role == "caption")
            }
            ClusterKey::List { .. } => (None, true, false, false),
            ClusterKey::Quote { .. } => (None, false, true, false),
            ClusterKey::Caption { .. } => (None, false, false, true),
            ClusterKey::Visual { .. } => (None, false, false, false),
        };

        clusters.push(RawCluster {
            para_indices,
            explicit_role,
            is_list,
            is_quote,
            is_caption,
            total_chars,
            max_chars,
            min_para_index,
            sentence_punct_count,
            caption_text_count,
            prefix_counts,
            dominant_prefix,
            prefix_ratio,
            spec,
            sample_texts,
            suggested_role: String::new(),
            confidence: 0.0,
            detected_numbering_pattern: None,
            cluster_id: String::new(),
        });
    }

    // Stage 3: Assign roles
    let mut used_direct_heading_inference = false;
    let mut assigned_roles: HashSet<String> = HashSet::new();

    // 3a. Explicit style roles first
    for c in &mut clusters {
        if let Some(role) = c.explicit_role {
            c.suggested_role = role.to_string();
            c.confidence = if matches!(role, "title" | "h1" | "h2" | "h3" | "h4") {
                0.97
            } else {
                0.95
            };
            assigned_roles.insert(role.to_string());
        } else if c.is_list {
            c.suggested_role = "ignore".to_string();
            c.confidence = 0.85;
        } else if c.is_quote {
            c.suggested_role = "quote".to_string();
            c.confidence = 0.86;
            assigned_roles.insert("quote".to_string());
        } else if c.is_caption {
            c.suggested_role = "caption".to_string();
            c.confidence = 0.86;
            assigned_roles.insert("caption".to_string());
        }
    }

    // 3b. Identify Body cluster (highest character + paragraph score among unassigned)
    let body_idx = clusters
        .iter()
        .enumerate()
        .filter(|(_, c)| c.suggested_role.is_empty())
        .max_by(|(_, a), (_, b)| {
            let score = |c: &RawCluster| -> f64 {
                let n = c.para_indices.len() as f64;
                let avg_len = c.total_chars as f64 / n.max(1.0);
                let mut s = c.total_chars as f64 + n * 12.0;
                if c.spec.align == "center" {
                    s *= 0.15;
                }
                if c.spec.size_pt >= 20.0 {
                    s *= 0.25;
                }
                if c.prefix_ratio >= 0.6 && avg_len < 30.0 {
                    s *= 0.15;
                }
                if avg_len >= 25.0 {
                    s *= 1.5;
                }
                if c.spec.first_line_indent_chars >= 1.5 {
                    s *= 1.15;
                }
                if c.spec.align == "justify" {
                    s *= 1.1;
                }
                s
            };
            score(a)
                .partial_cmp(&score(b))
                .unwrap_or(std::cmp::Ordering::Equal)
        })
        .map(|(i, _)| i);

    let (body_size_pt, body_font_zh, body_bold, body_color) = if let Some(bi) = body_idx {
        let share = if total_doc_chars > 0 {
            clusters[bi].total_chars as f64 / total_doc_chars as f64
        } else {
            0.5
        };
        clusters[bi].suggested_role = "body".to_string();
        clusters[bi].confidence = round2((0.65 + 0.30 * share).clamp(0.65, 0.97));
        assigned_roles.insert("body".to_string());
        (
            clusters[bi].spec.size_pt,
            clusters[bi].spec.font_zh.clone(),
            clusters[bi].spec.bold,
            clusters[bi].spec.color.clone(),
        )
    } else {
        (12.0, "宋体".to_string(), false, "#000000".to_string())
    };

    // 3c. Identify Title & Subtitle (if not explicitly assigned)
    let mut title_para_pos: Option<usize> = None;
    let mut title_size_pt: Option<f64> = None;
    let mut title_align: Option<String> = None;

    if let Some(existing_title) = clusters.iter().find(|c| c.suggested_role == "title") {
        title_para_pos = Some(existing_title.min_para_index);
        title_size_pt = Some(existing_title.spec.size_pt);
        title_align = Some(existing_title.spec.align.clone());
    } else {
        let title_cand = clusters
            .iter()
            .enumerate()
            .filter(|(_, c)| {
                if !c.suggested_role.is_empty() {
                    return false;
                }
                let n = c.para_indices.len();
                let avg_len = c.total_chars as f64 / n.max(1) as f64;
                if c.min_para_index > 2 || n > 2 || avg_len > 60.0 || c.prefix_ratio >= 0.5 {
                    return false;
                }
                let size_prominent = c.spec.size_pt >= body_size_pt + 2.0;
                let center_prominent = c.spec.align == "center"
                    && (c.spec.size_pt >= body_size_pt + 1.0
                        || (c.spec.bold && !body_bold)
                        || c.spec.font_zh != body_font_zh);
                size_prominent || center_prominent
            })
            .max_by(|(_, a), (_, b)| {
                let score = |c: &RawCluster| -> f64 {
                    let mut s = (c.spec.size_pt - body_size_pt) * 10.0;
                    if c.spec.align == "center" {
                        s += 25.0;
                    }
                    if c.min_para_index == 0 {
                        s += 20.0;
                    }
                    if c.spec.bold {
                        s += 5.0;
                    }
                    s
                };
                score(a)
                    .partial_cmp(&score(b))
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
            .map(|(i, _)| i);

        if let Some(ti) = title_cand {
            let c = &mut clusters[ti];
            c.suggested_role = "title".to_string();
            c.confidence = if c.spec.align == "center" && c.spec.size_pt >= body_size_pt + 4.0 {
                0.92
            } else if c.spec.size_pt >= body_size_pt + 2.0 {
                0.84
            } else {
                0.76
            };
            assigned_roles.insert("title".to_string());
            title_para_pos = Some(c.min_para_index);
            title_size_pt = Some(c.spec.size_pt);
            title_align = Some(c.spec.align.clone());
        }
    }

    if !assigned_roles.contains("subtitle") {
        if let (Some(t_pos), Some(t_sz)) = (title_para_pos, title_size_pt) {
            let sub_cand = clusters
                .iter()
                .enumerate()
                .filter(|(_, c)| {
                    if !c.suggested_role.is_empty() {
                        return false;
                    }
                    let n = c.para_indices.len();
                    let avg_len = c.total_chars as f64 / n.max(1) as f64;
                    if n > 2 || avg_len > 70.0 || c.prefix_ratio >= 0.5 {
                        return false;
                    }
                    let right_after = c.min_para_index > t_pos && c.min_para_index <= t_pos + 2;
                    let smaller_than_title = c.spec.size_pt < t_sz;
                    let styled_like_sub = c.spec.align == "center"
                        || title_align.as_deref() == Some(c.spec.align.as_str())
                        || c.spec.italic
                        || c.spec.border_bottom == Some(true)
                        || c.spec.color != body_color
                        || c.spec.font_zh != body_font_zh;
                    right_after && smaller_than_title && styled_like_sub
                })
                .min_by_key(|(_, c)| c.min_para_index)
                .map(|(i, _)| i);

            if let Some(si) = sub_cand {
                clusters[si].suggested_role = "subtitle".to_string();
                clusters[si].confidence = 0.78;
                assigned_roles.insert("subtitle".to_string());
            }
        }
    }

    // 3d. Identify H1 ~ H4 candidates among remaining unassigned clusters
    let mut heading_candidates: Vec<usize> = Vec::new();
    for (idx, c) in clusters.iter().enumerate() {
        if !c.suggested_role.is_empty() {
            continue;
        }
        let n = c.para_indices.len() as f64;
        let avg_len = c.total_chars as f64 / n.max(1.0);
        let punct_ratio = c.sentence_punct_count as f64 / n.max(1.0);
        let caption_ratio = c.caption_text_count as f64 / n.max(1.0);
        if caption_ratio >= 0.6 {
            continue;
        }
        if avg_len > 55.0 || c.max_chars > 95 {
            continue;
        }
        let has_prefix = c.prefix_ratio >= 0.5 && c.dominant_prefix.is_some();
        if punct_ratio >= 0.6 && !has_prefix {
            continue;
        }

        let size_diff = c.spec.size_pt >= body_size_pt + 0.9;
        let bold_diff = c.spec.bold && !body_bold;
        let font_diff = !c.spec.font_zh.is_empty() && c.spec.font_zh != body_font_zh;
        let structural_diff =
            c.spec.keep_with_next == Some(true) || c.spec.border_bottom == Some(true);
        let color_diff = c.spec.color != body_color && is_chromatic_color(&c.spec.color);

        if has_prefix || size_diff || bold_diff || font_diff || structural_diff || color_diff {
            heading_candidates.push(idx);
        }
    }

    // Sort heading candidates from highest level (H1) to lowest (H4)
    let has_zh_top = heading_candidates.iter().any(|&i| {
        matches!(
            clusters[i].dominant_prefix,
            Some(NumberingPrefixKind::ZhDunhao) | Some(NumberingPrefixKind::ZhParenFull)
        )
    });
    let has_chapter = heading_candidates.iter().any(|&i| {
        matches!(
            clusters[i].dominant_prefix,
            Some(NumberingPrefixKind::ChapterZh(_)) | Some(NumberingPrefixKind::ChapterArabic(_))
        )
    });

    let visual_prominence = |c: &RawCluster| -> f64 {
        let mut s = c.spec.size_pt * 10.0;
        if c.spec.bold {
            s += 15.0;
        }
        if c.spec.border_bottom == Some(true) {
            s += 8.0;
        }
        if c.spec.align == "center" {
            s += 5.0;
        }
        if c.spec.space_before_pt >= 10.0 {
            s += 4.0;
        }
        if is_heiti_like(&c.spec.font_zh) {
            s += 6.0;
        } else if is_kaiti_like(&c.spec.font_zh) {
            s += 3.0;
        }
        s
    };

    heading_candidates.sort_by(|&ia, &ib| {
        let a = &clusters[ia];
        let b = &clusters[ib];

        // If both have explicit numbering prefixes:
        if let (Some(ref pa), Some(ref pb)) = (&a.dominant_prefix, &b.dominant_prefix) {
            let ra = pa.natural_rank(has_zh_top, has_chapter);
            let rb = pb.natural_rank(has_zh_top, has_chapter);
            let multi_pair = matches!(
                pa,
                NumberingPrefixKind::MultiLevel2
                    | NumberingPrefixKind::MultiLevel3
                    | NumberingPrefixKind::MultiLevel4
            ) && matches!(
                pb,
                NumberingPrefixKind::MultiLevel2
                    | NumberingPrefixKind::MultiLevel3
                    | NumberingPrefixKind::MultiLevel4
            );
            // If sizes are close (< 1.5pt) or both are dotted multi-level numbers, numbering rank decides!
            if multi_pair || (a.spec.size_pt - b.spec.size_pt).abs() < 1.5 {
                if (ra - rb).abs() > 0.01 {
                    return ra.partial_cmp(&rb).unwrap_or(std::cmp::Ordering::Equal);
                }
            }
        }

        // Visual prominence descending
        let va = visual_prominence(a);
        let vb = visual_prominence(b);
        if (va - vb).abs() > 0.5 {
            return vb.partial_cmp(&va).unwrap_or(std::cmp::Ordering::Equal);
        }

        // Document order tie-breaker
        a.min_para_index.cmp(&b.min_para_index)
    });

    let available_heading_slots: Vec<&'static str> = ["h1", "h2", "h3", "h4"]
        .into_iter()
        .filter(|r| !assigned_roles.contains(*r))
        .collect();

    let mut has_low_confidence_heading = false;
    for (slot_idx, cand_idx) in heading_candidates.into_iter().enumerate() {
        if let Some(&role) = available_heading_slots.get(slot_idx) {
            let c = &mut clusters[cand_idx];
            c.suggested_role = role.to_string();
            let mut conf: f64 = 0.55;
            if c.prefix_ratio >= 0.5 && c.dominant_prefix.is_some() {
                conf += 0.25;
            }
            if c.spec.size_pt >= body_size_pt + 1.5 {
                conf += 0.12;
            }
            if (c.spec.bold && !body_bold) || c.spec.font_zh != body_font_zh {
                conf += 0.08;
            }
            if c.spec.keep_with_next == Some(true) || c.spec.border_bottom == Some(true) {
                conf += 0.05;
            }
            c.confidence = round2(conf.clamp(0.50, 0.94));
            if c.confidence < 0.70 {
                has_low_confidence_heading = true;
            }
            assigned_roles.insert(role.to_string());
            used_direct_heading_inference = true;
        }
    }

    // 3e. Remaining unassigned clusters -> caption (if caption-like) or ignore
    for c in &mut clusters {
        if c.suggested_role.is_empty() {
            let n = c.para_indices.len().max(1) as f64;
            if c.caption_text_count as f64 / n >= 0.5 && !assigned_roles.contains("caption") {
                c.suggested_role = "caption".to_string();
                c.confidence = 0.80;
                assigned_roles.insert("caption".to_string());
            } else {
                c.suggested_role = "ignore".to_string();
                c.confidence = 0.45;
            }
        }
    }

    // 3f. Populate detected_numbering_pattern on heading clusters (and any numbered clusters)
    for c in &mut clusters {
        if let Some(ref pk) = c.dominant_prefix {
            let level = match c.suggested_role.as_str() {
                "h1" => 1,
                "h2" => 2,
                "h3" => 3,
                "h4" => 4,
                _ => 1,
            };
            c.detected_numbering_pattern = pk.to_pattern(level);
        } else if !c.prefix_counts.is_empty()
            && matches!(c.suggested_role.as_str(), "h1" | "h2" | "h3" | "h4")
        {
            // Even if some H1s are unnumbered (like "摘要"/"参考文献"), if >= 1/3 share a pattern, capture it
            if let Some((pk, &cnt)) = c.prefix_counts.iter().max_by_key(|(_, v)| *v) {
                if cnt * 3 >= c.para_indices.len() {
                    let level = match c.suggested_role.as_str() {
                        "h1" => 1,
                        "h2" => 2,
                        "h3" => 3,
                        "h4" => 4,
                        _ => 1,
                    };
                    c.detected_numbering_pattern = pk.to_pattern(level);
                }
            }
        }
    }

    // Deterministic ordering & stable cluster IDs
    clusters.sort_by(|a, b| {
        role_sort_order(&a.suggested_role)
            .cmp(&role_sort_order(&b.suggested_role))
            .then_with(|| a.min_para_index.cmp(&b.min_para_index))
            .then_with(|| b.para_indices.len().cmp(&a.para_indices.len()))
    });

    let mut para_to_cluster: HashMap<usize, String> = HashMap::new();
    let mut cluster_roles: HashMap<String, String> = HashMap::new();
    let mut out_clusters: Vec<InferredRoleCluster> = Vec::with_capacity(clusters.len());

    for (idx, c) in clusters.iter_mut().enumerate() {
        let cid = format!("cluster-{}", idx + 1);
        c.cluster_id = cid.clone();
        for &pidx in &c.para_indices {
            para_to_cluster.insert(pidx, cid.clone());
        }
        cluster_roles.insert(cid.clone(), c.suggested_role.clone());
        out_clusters.push(InferredRoleCluster {
            cluster_id: cid,
            suggested_role: c.suggested_role.clone(),
            confidence: c.confidence,
            paragraph_count: c.para_indices.len(),
            sample_texts: c.sample_texts.clone(),
            spec: c.spec.clone(),
            detected_numbering_pattern: c.detected_numbering_pattern.clone(),
        });
    }

    RoleInferenceOutput {
        clusters: out_clusters,
        para_to_cluster,
        cluster_roles,
        used_direct_heading_inference,
        has_low_confidence_heading,
    }
}

fn retarget_pattern_level(pattern: &str, target_level: u8) -> String {
    let lvl = target_level.clamp(1, 4);
    // Keep multi-level dotted patterns like "{n1}.{n2} " untouched
    if pattern.contains("{n1}.{n2}") {
        return pattern.to_string();
    }
    let mut out = pattern.to_string();
    for from in 1..=4 {
        let zh_from = format!("{{zh{from}}}");
        let n_from = format!("{{n{from}}}");
        if out.contains(&zh_from) {
            out = out.replace(&zh_from, &format!("{{zh{lvl}}}"));
        }
        if out.contains(&n_from) {
            out = out.replace(&n_from, &format!("{{n{lvl}}}"));
        }
    }
    out
}

fn summarize_spec(label: &str, spec: &TextStyleSpec) -> String {
    let unit = if spec.line_spacing_rule == "exact" {
        "pt"
    } else {
        "倍"
    };
    let mut parts = vec![
        format!("中文字体 {}", spec.font_zh),
        format!("西文字体 {}", spec.font_en),
        format!("字号 {}pt", spec.size_pt),
        format!("行距 {}{}", spec.line_spacing_value, unit),
    ];
    if spec.bold {
        parts.push("加粗".to_string());
    }
    if spec.first_line_indent_chars > 0.0 {
        parts.push(format!("首行缩进 {}字符", spec.first_line_indent_chars));
    }
    format!("{}：{}", label, parts.join(" · "))
}

// ---------------------------------------------------------------------------
// 7. Public Style Analysis & Role Mapping APIs
// ---------------------------------------------------------------------------

fn finalize_heading_colors_and_primary(
    profile: &mut StyleProfile,
    observed_roles: &HashSet<&str>,
) -> Option<String> {
    let role_names = ["h1", "h2", "h3", "h4"];
    let display_names = ["H1", "H2", "H3", "H4"];
    let initial_colors = [
        profile.typography.h1.color.clone(),
        profile.typography.h2.color.clone(),
        profile.typography.h3.color.clone(),
        profile.typography.h4.color.clone(),
    ];
    let observed: [bool; 4] = [
        observed_roles.contains(role_names[0]),
        observed_roles.contains(role_names[1]),
        observed_roles.contains(role_names[2]),
        observed_roles.contains(role_names[3]),
    ];

    let mut inherited_records: Vec<(&'static str, &'static str, String)> = Vec::new();
    for i in 0..4 {
        if observed[i] {
            continue;
        }
        let nearest = (0..4)
            .filter(|&j| observed[j])
            .min_by_key(|&j| (i.abs_diff(j), j));
        let (target_color, source_label) = match nearest {
            Some(j) => (initial_colors[j].clone(), display_names[j]),
            None => (profile.typography.body.color.clone(), "正文"),
        };
        match i {
            0 => profile.typography.h1.color = target_color.clone(),
            1 => profile.typography.h2.color = target_color.clone(),
            2 => profile.typography.h3.color = target_color.clone(),
            _ => profile.typography.h4.color = target_color.clone(),
        }
        inherited_records.push((display_names[i], source_label, target_color));
    }

    let h1_color = &profile.typography.h1.color;
    if is_chromatic_color(h1_color) || observed[0] {
        profile.colors.primary = h1_color.clone();
    } else {
        profile.colors.primary = profile.typography.body.color.clone();
    }

    if inherited_records.is_empty() {
        return None;
    }

    let mut groups: Vec<(&'static str, String, Vec<&'static str>)> = Vec::new();
    for (lvl_name, src_label, col) in inherited_records {
        if let Some(g) = groups
            .iter_mut()
            .find(|(s, c, _)| *s == src_label && *c == col)
        {
            g.2.push(lvl_name);
        } else {
            groups.push((src_label, col, vec![lvl_name]));
        }
    }
    let parts: Vec<String> = groups
        .into_iter()
        .map(|(src, col, lvls)| {
            if src == "正文" {
                format!("{} 沿用正文颜色 ({})", lvls.join("、"), col)
            } else {
                format!("{} 沿用 {} 颜色 ({})", lvls.join("、"), src, col)
            }
        })
        .collect();
    Some(format!("未观测标题层级颜色继承：{}", parts.join("；")))
}

fn resolve_effective_role_map<'a>(
    clusters: &'a [InferredRoleCluster],
    mapping: Option<&HashMap<String, String>>,
) -> (
    HashMap<&'static str, &'a InferredRoleCluster>,
    [Option<String>; 4],
    bool,
) {
    let mut candidates: Vec<(&str, bool, &InferredRoleCluster)> = Vec::new();
    for cluster in clusters {
        if let Some(override_role) = mapping.and_then(|m| m.get(&cluster.cluster_id)) {
            candidates.push((override_role.as_str(), true, cluster));
        } else {
            candidates.push((cluster.suggested_role.as_str(), false, cluster));
        }
    }

    candidates.sort_by(|a, b| {
        b.1.cmp(&a.1)
            .then_with(|| b.2.paragraph_count.cmp(&a.2.paragraph_count))
            .then_with(|| {
                b.2.confidence
                    .partial_cmp(&a.2.confidence)
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
    });

    let mut role_map: HashMap<&'static str, &'a InferredRoleCluster> = HashMap::new();
    let mut mapped_patterns: [Option<String>; 4] = [None, None, None, None];
    for (role, _, cluster) in candidates {
        let canonical = match role {
            "title" => "title",
            "subtitle" => "subtitle",
            "h1" => "h1",
            "h2" => "h2",
            "h3" => "h3",
            "h4" => "h4",
            "body" => "body",
            "quote" => "quote",
            "caption" => "caption",
            _ => continue,
        };
        if role_map.contains_key(canonical) {
            continue;
        }
        role_map.insert(canonical, cluster);
        match canonical {
            "h1" => {
                if let Some(ref pat) = cluster.detected_numbering_pattern {
                    mapped_patterns[0] = Some(retarget_pattern_level(pat, 1));
                }
            }
            "h2" => {
                if let Some(ref pat) = cluster.detected_numbering_pattern {
                    mapped_patterns[1] = Some(retarget_pattern_level(pat, 2));
                }
            }
            "h3" => {
                if let Some(ref pat) = cluster.detected_numbering_pattern {
                    mapped_patterns[2] = Some(retarget_pattern_level(pat, 3));
                }
            }
            "h4" => {
                if let Some(ref pat) = cluster.detected_numbering_pattern {
                    mapped_patterns[3] = Some(retarget_pattern_level(pat, 4));
                }
            }
            _ => {}
        }
    }

    let has_consistent_h1_h2 = mapped_patterns[0].is_some() || mapped_patterns[1].is_some();
    (role_map, mapped_patterns, has_consistent_h1_h2)
}

pub fn analyze_docx_styles(
    path: &str,
    mut base_profile: StyleProfile,
) -> Result<DocxStyleAnalysis, String> {
    let file_stem = Path::new(path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("提取模板");

    let mut summary: Vec<String> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();

    base_profile.id = format!("custom-{}", &Uuid::new_v4().to_string()[..8]);
    base_profile.name = format!("{} (范文提取)", file_stem);
    base_profile.description = format!("从范文《{}》自动解析提取的版式与样式规范", file_stem);
    base_profile.category = "custom".to_string();
    // Always enforce contract-only heading numbering (auto-injection disabled)
    base_profile.numbering.enabled = false;

    let mut pkg = DocxPackage::open(path)?;

    // 1. Parse relationships
    let rels = match pkg.read_xml("word/_rels/document.xml.rels")? {
        Some(xml) => parse_document_rels(&xml),
        None => DocumentRels::default(),
    };

    // 2. Parse theme1.xml
    let theme_path = rels
        .theme_path
        .as_deref()
        .unwrap_or("word/theme/theme1.xml");
    let theme = match pkg.read_xml(theme_path)? {
        Some(xml) => parse_theme_xml(&xml),
        None => ThemeInfo::default(),
    };
    if theme.loaded {
        let mut theme_parts = Vec::new();
        if let Some(zh) = theme.major_zh() {
            theme_parts.push(format!("标题中文 {}", zh));
        }
        if let Some(zh) = theme.minor_zh() {
            theme_parts.push(format!("正文中文 {}", zh));
        }
        if let Some(en) = theme.minor_en() {
            theme_parts.push(format!("西文 {}", en));
        }
        if !theme_parts.is_empty() {
            summary.push(format!("主题字体：{}", theme_parts.join(" · ")));
        }
    }

    // 3. Parse word/styles.xml
    let mut referenced_theme = false;
    let styles_path = rels.styles_path.as_deref().unwrap_or("word/styles.xml");
    let styles = match pkg.read_xml(styles_path)? {
        Some(xml) => parse_styles_xml(&xml, &theme, &mut referenced_theme),
        None => {
            warnings.push("文档缺少 word/styles.xml，已基于段落直接格式推断".to_string());
            ParsedStylesSheet {
                para_styles: HashMap::new(),
                default_para_style_id: None,
                table_styles: HashMap::new(),
            }
        }
    };

    // 4. Parse word/numbering.xml & word/settings.xml
    let numbering_path = rels
        .numbering_path
        .as_deref()
        .unwrap_or("word/numbering.xml");
    let numbering = match pkg.read_xml(numbering_path)? {
        Some(xml) => parse_numbering_xml(&xml),
        None => ParsedNumberingDef::default(),
    };

    let settings_path = rels.settings_path.as_deref().unwrap_or("word/settings.xml");
    let even_and_odd = pkg
        .read_xml(settings_path)?
        .map(|xml| parse_settings_even_odd(&xml))
        .unwrap_or(false);

    // 5. Parse word/document.xml
    let doc_xml = pkg
        .read_xml("word/document.xml")?
        .ok_or_else(|| "文件中缺少 word/document.xml".to_string())?;
    let parsed_doc =
        parse_document_xml(&doc_xml, &styles, &numbering, &theme, &mut referenced_theme)?;

    if referenced_theme && !theme.loaded {
        warnings
            .push("样式引用了主题字体，但缺少 word/theme/theme1.xml，已回退为默认字体".to_string());
    }

    // Apply stylesheet priors ONLY for styles actually referenced in document body (except Normal/default)
    let apply_prior =
        |candidates: &[&str], target: &mut TextStyleSpec, prefer_major: bool, always: bool| {
            if let Some(s) = resolve_style_chain(&styles.para_styles, candidates) {
                if always || parsed_doc.used_style_ids.contains(&s.style_id) {
                    *target = parsed_props_to_spec(&s, &theme, target, prefer_major);
                }
            }
        };
    if let Some(ref def_id) = styles.default_para_style_id {
        apply_prior(
            &[def_id.as_str(), "Normal", "a", "正文"],
            &mut base_profile.typography.body,
            false,
            true,
        );
    } else {
        apply_prior(
            &["Normal", "a", "正文"],
            &mut base_profile.typography.body,
            false,
            true,
        );
    }
    apply_prior(
        &["OneDocTitle", "Title", "标题"],
        &mut base_profile.typography.title,
        true,
        false,
    );
    apply_prior(
        &["OneDocSubtitle", "Subtitle", "副标题"],
        &mut base_profile.typography.subtitle,
        false,
        false,
    );
    apply_prior(
        &["Heading1", "1", "heading 1", "标题 1"],
        &mut base_profile.typography.h1,
        true,
        false,
    );
    apply_prior(
        &["Heading2", "2", "heading 2", "标题 2"],
        &mut base_profile.typography.h2,
        true,
        false,
    );
    apply_prior(
        &["Heading3", "3", "heading 3", "标题 3"],
        &mut base_profile.typography.h3,
        true,
        false,
    );
    apply_prior(
        &["Heading4", "4", "heading 4", "标题 4"],
        &mut base_profile.typography.h4,
        true,
        false,
    );
    apply_prior(
        &["OneDocQuote", "Quote", "引文", "引用"],
        &mut base_profile.typography.quote,
        false,
        false,
    );
    apply_prior(
        &["OneDocCaption", "Caption", "题注"],
        &mut base_profile.typography.caption,
        false,
        false,
    );

    // 6. Apply primary section page size, margins, and headers/footers
    let primary_sect = parsed_doc
        .sections
        .iter()
        .enumerate()
        .max_by(|(i1, s1), (i2, s2)| s1.para_count.cmp(&s2.para_count).then_with(|| i1.cmp(i2)))
        .map(|(_, s)| s);

    if let Some(sect) = primary_sect {
        let new_w = sect.pg_w_mm.unwrap_or(base_profile.page.width_mm);
        let new_h = sect.pg_h_mm.unwrap_or(base_profile.page.height_mm);
        if new_w > 0.0 && new_h > 0.0 {
            base_profile.page.width_mm = new_w;
            base_profile.page.height_mm = new_h;
            base_profile.page.size = infer_page_size_name(new_w, new_h);
        }
        let mt = sect
            .margin_top_mm
            .unwrap_or(base_profile.page.margin_top_mm);
        let mb = sect
            .margin_bottom_mm
            .unwrap_or(base_profile.page.margin_bottom_mm);
        let ml = sect
            .margin_left_mm
            .unwrap_or(base_profile.page.margin_left_mm);
        let mr = sect
            .margin_right_mm
            .unwrap_or(base_profile.page.margin_right_mm);
        if mt >= 0.0 && mb >= 0.0 && mt + mb < base_profile.page.height_mm {
            base_profile.page.margin_top_mm = mt;
            base_profile.page.margin_bottom_mm = mb;
        }
        if ml >= 0.0 && mr >= 0.0 && ml + mr < base_profile.page.width_mm {
            base_profile.page.margin_left_mm = ml;
            base_profile.page.margin_right_mm = mr;
        }
        if sect.pg_w_mm.is_some() || sect.margin_top_mm.is_some() {
            summary.push(format!(
                "页面与边距：{} {}×{}mm（上{} 下{} 左{} 右{}mm）",
                base_profile.page.size,
                base_profile.page.width_mm,
                base_profile.page.height_mm,
                base_profile.page.margin_top_mm,
                base_profile.page.margin_bottom_mm,
                base_profile.page.margin_left_mm,
                base_profile.page.margin_right_mm
            ));
        }
    }

    // Headers & Footers extraction
    let different_first_page = parsed_doc.sections.iter().any(|s| s.title_pg);
    let resolve_ref_part = |pkg: &mut DocxPackage,
                            rid: &str,
                            is_header: bool|
     -> Result<Option<ParsedHeaderFooterPart>, String> {
        let zip_path = if is_header {
            rels.headers.get(rid).or_else(|| rels.all_by_id.get(rid))
        } else {
            rels.footers.get(rid).or_else(|| rels.all_by_id.get(rid))
        };
        if let Some(p) = zip_path {
            if let Some(xml) = pkg.read_xml(p)? {
                return Ok(Some(parse_header_footer_xml(&xml, &styles, &theme)));
            }
        }
        Ok(None)
    };

    let find_ref = |kind: &str, is_header: bool| -> Option<String> {
        if let Some(sect) = primary_sect {
            let map = if is_header {
                &sect.header_refs
            } else {
                &sect.footer_refs
            };
            if let Some(rid) = map.get(kind) {
                return Some(rid.clone());
            }
        }
        for sect in &parsed_doc.sections {
            let map = if is_header {
                &sect.header_refs
            } else {
                &sect.footer_refs
            };
            if let Some(rid) = map.get(kind) {
                return Some(rid.clone());
            }
        }
        None
    };

    let default_hdr = match find_ref("default", true) {
        Some(rid) => resolve_ref_part(&mut pkg, &rid, true)?,
        None => None,
    };
    let first_hdr = match find_ref("first", true) {
        Some(rid) => resolve_ref_part(&mut pkg, &rid, true)?,
        None => None,
    };
    let even_hdr = match find_ref("even", true) {
        Some(rid) => resolve_ref_part(&mut pkg, &rid, true)?,
        None => None,
    };
    let default_ftr = match find_ref("default", false) {
        Some(rid) => resolve_ref_part(&mut pkg, &rid, false)?,
        None => None,
    };
    let first_ftr = match find_ref("first", false) {
        Some(rid) => resolve_ref_part(&mut pkg, &rid, false)?,
        None => None,
    };

    let mut hf_summary_parts = Vec::new();
    if let Some(ref hdr) = default_hdr {
        if !hdr.text.is_empty() {
            base_profile.header_footer.show_header = true;
            base_profile.header_footer.header_text = hdr.text.clone();
            base_profile.header_footer.header_border_bottom = hdr.has_bottom_border;
            hf_summary_parts.push(format!(
                "页眉「{}」{}",
                hdr.text,
                if hdr.has_bottom_border {
                    "(带底线)"
                } else {
                    ""
                }
            ));
        } else {
            base_profile.header_footer.show_header = false;
            base_profile.header_footer.header_text.clear();
            base_profile.header_footer.header_border_bottom = false;
        }
    }

    if let Some(ref ftr) = default_ftr {
        let has_pn = ftr.has_page_field || ftr.has_numpages_field;
        if has_pn || !ftr.text.is_empty() {
            base_profile.header_footer.show_footer = true;
            base_profile.header_footer.footer_text = ftr.text.clone();
            base_profile.header_footer.show_page_number = has_pn;
            if let Some(ref fmt) = ftr.page_number_format {
                base_profile.header_footer.page_number_format = fmt.clone();
            }
            if let Some(ref al) = ftr.page_number_align {
                base_profile.header_footer.page_number_align = al.clone();
            }
            if has_pn {
                hf_summary_parts.push(format!(
                    "页码({}/{})",
                    base_profile.header_footer.page_number_format,
                    base_profile.header_footer.page_number_align
                ));
            }
            if !ftr.text.is_empty() {
                hf_summary_parts.push(format!("页脚「{}」", ftr.text));
            }
        } else {
            base_profile.header_footer.show_footer = false;
            base_profile.header_footer.footer_text.clear();
            base_profile.header_footer.show_page_number = false;
        }
    }

    if different_first_page {
        base_profile.header_footer.different_first_page = Some(true);
        hf_summary_parts.push("首页不同".to_string());
        if let Some(ref fh) = first_hdr {
            if !fh.text.is_empty() {
                base_profile.header_footer.first_page_header_text = Some(fh.text.clone());
            }
        }
        if let Some(ref ff) = first_ftr {
            if !ff.text.is_empty() {
                base_profile.header_footer.first_page_footer_text = Some(ff.text.clone());
            }
        }
    }
    if even_and_odd {
        base_profile.header_footer.different_odd_even = Some(true);
        hf_summary_parts.push("奇偶页不同".to_string());
        if let Some(ref eh) = even_hdr {
            if !eh.text.is_empty() {
                base_profile.header_footer.even_header_text = Some(eh.text.clone());
            }
        }
    }
    if !hf_summary_parts.is_empty() {
        summary.push(format!("页眉页脚：{}", hf_summary_parts.join(" · ")));
    }

    // 7. Extract table styles & check merged/uneven tables
    let tables: Vec<&ParsedTable> = parsed_doc
        .elements
        .iter()
        .filter_map(|el| match el {
            ParsedBodyElement::Table(t) => Some(t),
            _ => None,
        })
        .collect();
    let merged_table_count = tables
        .iter()
        .filter(|t| {
            if t.has_merged_cells {
                return true;
            }
            let first_cols = t
                .rows
                .first()
                .map(|r| r.cells.iter().map(|c| c.grid_span.max(1)).sum::<usize>())
                .unwrap_or(0);
            t.rows.iter().skip(1).any(|r| {
                let cols: usize = r.cells.iter().map(|c| c.grid_span.max(1)).sum();
                cols != first_cols
            })
        })
        .count();
    if merged_table_count > 0 {
        warnings.push(format!(
            "文档包含 {} 个含合并单元格或列数不齐的表格，当前数据模型暂不支持合并单元格，导入时将按表头列数自动补齐/截断",
            merged_table_count
        ));
    }
    if let Some(tinfo) = infer_table_styles(&tables, &styles, &theme, &base_profile) {
        base_profile.table.style = tinfo.style.clone();
        if let Some(ref bc) = tinfo.border_color {
            base_profile.table.border_color = bc.clone();
            base_profile.colors.border = bc.clone();
        }
        if let Some(ref hb) = tinfo.header_bg {
            base_profile.table.header_bg = hb.clone();
            base_profile.colors.table_header_bg = hb.clone();
        }
        if let Some(ref htc) = tinfo.header_text_color {
            base_profile.table.header_text_color = htc.clone();
        }
        if let Some(ref zb) = tinfo.zebra_bg {
            base_profile.table.zebra_bg = zb.clone();
            base_profile.colors.table_zebra_bg = zb.clone();
        }
        base_profile.table.repeat_header = tinfo.repeat_header;
        if let Some(pad) = tinfo.cell_padding_pt {
            base_profile.table.cell_padding_pt = pad;
        }
        if let Some(hs) = tinfo.header_spec {
            base_profile.typography.table_header = hs;
        }
        if let Some(cs) = tinfo.cell_spec {
            base_profile.typography.table_cell = cs;
        }
        summary.push(format!(
            "表格风格（{}个表）：{} · 边框 {} · 表头底色 {} · 内边距 {}pt{}",
            tinfo.table_count,
            base_profile.table.style,
            base_profile.table.border_color,
            base_profile.table.header_bg,
            base_profile.table.cell_padding_pt,
            if base_profile.table.repeat_header {
                " · 跨页重复表头"
            } else {
                ""
            }
        ));
    }

    // 7b. Pre-inspect referenced images (EMF/WMF, SVG, or oversized) for upfront warnings
    let mut emf_wmf_count = 0usize;
    let mut svg_count = 0usize;
    let mut oversized_img_count = 0usize;
    let mut seen_rids: HashSet<&str> = HashSet::new();
    for el in &parsed_doc.elements {
        if let ParsedBodyElement::Paragraph(p) = el {
            if let Some(ref img) = p.image {
                if !seen_rids.insert(img.rid.as_str()) {
                    continue;
                }
                if let Some(zip_path) = rels.images.get(&img.rid) {
                    if let Some(kind) = unsupported_ext_kind(zip_path) {
                        match kind {
                            ImageClassification::EmfWmf => emf_wmf_count += 1,
                            ImageClassification::Svg => svg_count += 1,
                            _ => {}
                        }
                    } else if let Some((declared_sz, head)) = pkg.peek_image_header(zip_path) {
                        if declared_sz > MAX_IMAGE_ENTRY_BYTES {
                            oversized_img_count += 1;
                        } else {
                            match classify_image(zip_path, &head) {
                                ImageClassification::EmfWmf => emf_wmf_count += 1,
                                ImageClassification::Svg => svg_count += 1,
                                _ => {}
                            }
                        }
                    }
                }
            }
        }
    }
    if emf_wmf_count > 0 {
        warnings.push(format!(
            "文档包含 {} 张 EMF/WMF 矢量图（常见于 Visio/公式对象），Web 预览不支持，导入时将转为占位块",
            emf_wmf_count
        ));
    }
    if svg_count > 0 {
        warnings.push(format!(
            "文档包含 {} 张 SVG 图片，出于安全策略导入时将转为占位块",
            svg_count
        ));
    }
    if oversized_img_count > 0 {
        warnings.push(format!(
            "文档包含 {} 张超出单图 24MB 限制的超大图片，导入时将跳过并保留占位块",
            oversized_img_count
        ));
    }

    // 8. Statistical role inference on non-table body paragraphs
    let paragraphs: Vec<&ParsedParagraph> = parsed_doc
        .elements
        .iter()
        .filter_map(|el| match el {
            ParsedBodyElement::Paragraph(p) => Some(p),
            _ => None,
        })
        .collect();

    let inference = infer_roles(&paragraphs);
    if inference.used_direct_heading_inference {
        warnings.push(
            "文档包含未显式使用 Word 标题样式的直接格式标题，已基于字体/字号/编号自动推断层级，建议核对角色映射"
                .to_string(),
        );
    }
    if inference.has_low_confidence_heading {
        warnings.push("部分推断标题角色置信度偏低，建议在导入前手动确认映射".to_string());
    }

    // Apply inferred clusters onto profile
    let mut numbering_notes = Vec::new();
    let mut applied_roles: HashSet<&str> = HashSet::new();
    let mut detected_patterns: [Option<String>; 4] = [None, None, None, None];
    for cluster in &inference.clusters {
        let role = cluster.suggested_role.as_str();
        if role == "ignore" || applied_roles.contains(role) {
            continue;
        }
        applied_roles.insert(role);
        match role {
            "title" => {
                base_profile.typography.title = cluster.spec.clone();
                summary.push(summarize_spec("主标题", &cluster.spec));
            }
            "subtitle" => {
                base_profile.typography.subtitle = cluster.spec.clone();
                summary.push(summarize_spec("副标题", &cluster.spec));
            }
            "h1" => {
                base_profile.typography.h1 = cluster.spec.clone();
                if let Some(ref pat) = cluster.detected_numbering_pattern {
                    detected_patterns[0] = Some(pat.clone());
                    numbering_notes.push(format!("H1「{}」", pat));
                }
                summary.push(summarize_spec("一级标题", &cluster.spec));
            }
            "h2" => {
                base_profile.typography.h2 = cluster.spec.clone();
                if let Some(ref pat) = cluster.detected_numbering_pattern {
                    detected_patterns[1] = Some(pat.clone());
                    numbering_notes.push(format!("H2「{}」", pat));
                }
                summary.push(summarize_spec("二级标题", &cluster.spec));
            }
            "h3" => {
                base_profile.typography.h3 = cluster.spec.clone();
                if let Some(ref pat) = cluster.detected_numbering_pattern {
                    detected_patterns[2] = Some(pat.clone());
                    numbering_notes.push(format!("H3「{}」", pat));
                }
                summary.push(summarize_spec("三级标题", &cluster.spec));
            }
            "h4" => {
                base_profile.typography.h4 = cluster.spec.clone();
                if let Some(ref pat) = cluster.detected_numbering_pattern {
                    detected_patterns[3] = Some(pat.clone());
                    numbering_notes.push(format!("H4「{}」", pat));
                }
                summary.push(summarize_spec("四级标题", &cluster.spec));
            }
            "body" => {
                base_profile.typography.body = cluster.spec.clone();
                base_profile.colors.text = cluster.spec.color.clone();
                summary.push(summarize_spec("正文", &cluster.spec));
            }
            "quote" => {
                base_profile.typography.quote = cluster.spec.clone();
                if let Some(ref bg) = cluster.spec.background_color {
                    base_profile.colors.callout_bg = bg.clone();
                }
                summary.push(summarize_spec("引文", &cluster.spec));
            }
            "caption" => {
                base_profile.typography.caption = cluster.spec.clone();
                summary.push(summarize_spec("题注", &cluster.spec));
            }
            _ => {}
        }
    }

    if let Some(inherit_note) =
        finalize_heading_colors_and_primary(&mut base_profile, &applied_roles)
    {
        summary.push(inherit_note);
    }

    // Updated semantics (#18): `numbering.enabled` controls AI/Lint/renumber management
    // (compilation/rendering NEVER auto-injects prefixes). Enable only when a consistent
    // h1 or h2 numbering pattern was detected; leave undetected levels empty (unmanaged).
    let has_consistent_h1_h2 = detected_patterns[0].is_some() || detected_patterns[1].is_some();
    base_profile.numbering.enabled = has_consistent_h1_h2;
    if has_consistent_h1_h2 {
        base_profile.numbering.h1_pattern = detected_patterns[0].clone().unwrap_or_default();
        base_profile.numbering.h2_pattern = detected_patterns[1].clone().unwrap_or_default();
        base_profile.numbering.h3_pattern = detected_patterns[2].clone().unwrap_or_default();
        base_profile.numbering.h4_pattern = detected_patterns[3].clone().unwrap_or_default();
        summary.push(format!(
            "标题编号规范（已启用 AI/Lint/重排管理，编译不自动注入）：{}",
            numbering_notes.join(" · ")
        ));
    } else if !numbering_notes.is_empty() {
        if let Some(ref p) = detected_patterns[2] {
            base_profile.numbering.h3_pattern = p.clone();
        }
        if let Some(ref p) = detected_patterns[3] {
            base_profile.numbering.h4_pattern = p.clone();
        }
    }

    if summary.is_empty() {
        summary.push("未检测到显式样式表或正文段落，已保留基准模板配置".to_string());
    }

    Ok(DocxStyleAnalysis {
        profile: base_profile,
        summary,
        clusters: inference.clusters,
        warnings,
    })
}

pub fn apply_role_mapping_to_profile(
    analysis: &DocxStyleAnalysis,
    mapping: &HashMap<String, String>,
) -> StyleProfile {
    let mut profile = analysis.profile.clone();
    let (role_map, mapped_patterns, has_consistent_h1_h2) =
        resolve_effective_role_map(&analysis.clusters, Some(mapping));

    let mut applied: HashSet<&str> = HashSet::new();
    for (&role, &cluster) in &role_map {
        applied.insert(role);
        match role {
            "title" => profile.typography.title = cluster.spec.clone(),
            "subtitle" => profile.typography.subtitle = cluster.spec.clone(),
            "h1" => profile.typography.h1 = cluster.spec.clone(),
            "h2" => profile.typography.h2 = cluster.spec.clone(),
            "h3" => profile.typography.h3 = cluster.spec.clone(),
            "h4" => profile.typography.h4 = cluster.spec.clone(),
            "body" => {
                profile.typography.body = cluster.spec.clone();
                profile.colors.text = cluster.spec.color.clone();
            }
            "quote" => {
                profile.typography.quote = cluster.spec.clone();
                if let Some(ref bg) = cluster.spec.background_color {
                    profile.colors.callout_bg = bg.clone();
                }
            }
            "caption" => profile.typography.caption = cluster.spec.clone(),
            _ => {}
        }
    }

    let _ = finalize_heading_colors_and_primary(&mut profile, &applied);

    profile.numbering.enabled = has_consistent_h1_h2;
    if has_consistent_h1_h2 {
        profile.numbering.h1_pattern = mapped_patterns[0].clone().unwrap_or_default();
        profile.numbering.h2_pattern = mapped_patterns[1].clone().unwrap_or_default();
        profile.numbering.h3_pattern = mapped_patterns[2].clone().unwrap_or_default();
        profile.numbering.h4_pattern = mapped_patterns[3].clone().unwrap_or_default();
    }
    profile
}

pub fn extract_docx_style_profile(
    path: &str,
    base_profile: StyleProfile,
) -> Result<ExtractedStyleResult, String> {
    let analysis = analyze_docx_styles(path, base_profile)?;
    Ok(ExtractedStyleResult {
        profile: analysis.profile,
        summary: analysis.summary,
    })
}

// ---------------------------------------------------------------------------
// 8. AST Importer (Reuses Statistical Role Inference & Optional Mapping)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ImageClassification {
    Raster(&'static str),
    EmfWmf,
    Svg,
    Unknown,
}

fn unsupported_ext_kind(entry_path: &str) -> Option<ImageClassification> {
    match Path::new(entry_path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("emf") | Some("wmf") => Some(ImageClassification::EmfWmf),
        Some("svg") | Some("svgz") => Some(ImageClassification::Svg),
        _ => None,
    }
}

fn classify_image(entry_path: &str, bytes: &[u8]) -> ImageClassification {
    // Magic bytes first (never trust extension alone)
    if bytes.len() >= 8 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n" {
        return ImageClassification::Raster("image/png");
    }
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return ImageClassification::Raster("image/jpeg");
    }
    if bytes.len() >= 6 && (&bytes[0..6] == b"GIF87a" || &bytes[0..6] == b"GIF89a") {
        return ImageClassification::Raster("image/gif");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return ImageClassification::Raster("image/webp");
    }
    if bytes.len() >= 2 && &bytes[0..2] == b"BM" {
        return ImageClassification::Raster("image/bmp");
    }
    // EMF: header record type 1 + signature " EMF" at offset 40..44
    if bytes.len() >= 44 && &bytes[0..4] == b"\x01\x00\x00\x00" && &bytes[40..44] == b" EMF" {
        return ImageClassification::EmfWmf;
    }
    // WMF: Aldus placeable header or standard memory/disk WMF header
    if (bytes.len() >= 4 && &bytes[0..4] == b"\xD7\xCD\xC6\x9A")
        || (bytes.len() >= 6
            && (&bytes[0..6] == b"\x01\x00\x09\x00\x00\x03"
                || &bytes[0..6] == b"\x02\x00\x09\x00\x00\x03"))
    {
        return ImageClassification::EmfWmf;
    }
    // SVG sniffing (first 512 bytes)
    let sniff_len = bytes.len().min(512);
    if let Ok(head_str) = std::str::from_utf8(&bytes[..sniff_len]) {
        let lower = head_str.trim_start_matches('\u{feff}').to_ascii_lowercase();
        if lower.contains("<svg") {
            return ImageClassification::Svg;
        }
    }

    if let Some(unsup) = unsupported_ext_kind(entry_path) {
        return unsup;
    }
    match Path::new(entry_path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => ImageClassification::Raster("image/png"),
        Some("jpg") | Some("jpeg") => ImageClassification::Raster("image/jpeg"),
        Some("gif") => ImageClassification::Raster("image/gif"),
        Some("webp") => ImageClassification::Raster("image/webp"),
        Some("bmp") => ImageClassification::Raster("image/bmp"),
        _ => ImageClassification::Unknown,
    }
}

enum LoadedImage {
    DataUri(String),
    Placeholder { reason: String },
}

/// Deterministic per-type short block ID allocator aligned with `.od` prefix table:
/// `ttl`/`sub`/`s`/`p`/`l`/`q`/`c`/`t`/`img`/`toc`/`sb`/`hr`/`pb`.
#[derive(Default)]
struct BlockIdAlloc {
    counters: HashMap<&'static str, usize>,
}

impl BlockIdAlloc {
    fn next(&mut self, prefix: &'static str) -> String {
        let n = self.counters.entry(prefix).or_insert(0);
        *n += 1;
        format!("{prefix}{n}")
    }
}

fn is_alnum_or_zh_num_seq(s: &str) -> bool {
    !s.is_empty()
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || is_zh_num_char(c))
}

fn is_unnumbered_heading_title(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return false;
    }
    let compact_zh: String = trimmed.chars().filter(|c| !c.is_whitespace()).collect();
    if matches!(
        compact_zh.as_str(),
        "摘要"
            | "中英文摘要"
            | "中文摘要"
            | "英文摘要"
            | "内容摘要"
            | "目录"
            | "参考文献"
            | "致谢"
            | "鸣谢"
            | "谢辞"
            | "前言"
            | "序言"
            | "引言"
            | "后记"
    ) {
        return true;
    }

    let compact_en: String = trimmed
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase();
    if matches!(
        compact_en.as_str(),
        "abstract"
            | "executive summary"
            | "contents"
            | "table of contents"
            | "references"
            | "bibliography"
            | "acknowledgement"
            | "acknowledgements"
            | "acknowledgment"
            | "acknowledgments"
            | "preface"
            | "foreword"
    ) {
        return true;
    }

    if let Some(rest) = compact_zh.strip_prefix("附录") {
        if rest.is_empty() || rest.starts_with(':') || rest.starts_with('：') {
            return true;
        }
        if let Some(sep_idx) = rest.find(|c| c == ':' || c == '：') {
            return is_alnum_or_zh_num_seq(&rest[..sep_idx]);
        }
        return is_alnum_or_zh_num_seq(rest);
    }

    if let Some(rest) = compact_zh.strip_prefix("附件") {
        if rest.is_empty() || rest.starts_with(':') || rest.starts_with('：') {
            return true;
        }
        if let Some(sep_idx) = rest.find(|c| c == ':' || c == '：') {
            let prefix = &rest[..sep_idx];
            return !prefix.is_empty() && prefix.chars().all(|c| c.is_ascii_digit());
        }
        return rest.chars().all(|c| c.is_ascii_digit());
    }

    if compact_en == "appendix"
        || compact_en.starts_with("appendix ")
        || compact_en.starts_with("appendix:")
        || compact_en.starts_with("appendix：")
    {
        let rest = compact_en["appendix".len()..].trim_start();
        if rest.is_empty() || rest.starts_with(':') || rest.starts_with('：') {
            return true;
        }
        if let Some(sep_idx) = rest.find(|c| c == ':' || c == '：') {
            let prefix = rest[..sep_idx].trim();
            return !prefix.is_empty() && prefix.chars().all(|c| c.is_ascii_alphanumeric());
        }
        return rest.chars().all(|c| c.is_ascii_alphanumeric());
    }

    false
}

fn clean_delta_align(direct_align: Option<&str>, target_align: Option<&str>) -> Option<String> {
    match (direct_align, target_align) {
        (Some(d), Some(t)) if d.eq_ignore_ascii_case(t) => None,
        (Some(d), _) => Some(d.to_string()),
        (None, _) => None,
    }
}

fn clean_delta_runs(runs: &[TextRun], role_default_color: &str) -> Vec<TextRun> {
    let role_is_black = is_near_black_color(role_default_color);
    let mut cleaned: Vec<TextRun> = Vec::with_capacity(runs.len());
    for run in runs {
        let mut r = run.clone();
        if let Some(ref c) = r.color {
            if c.eq_ignore_ascii_case(role_default_color)
                || (role_is_black && is_near_black_color(c))
            {
                r.color = None;
            }
        }
        if let Some(prev) = cleaned.last_mut() {
            if prev.bold == r.bold
                && prev.italic == r.italic
                && prev.underline == r.underline
                && prev.code == r.code
                && prev.color == r.color
            {
                prev.text.push_str(&r.text);
                continue;
            }
        }
        cleaned.push(r);
    }
    cleaned
}

fn expand_table_row(row: &ParsedTableRow) -> Vec<String> {
    let mut out = Vec::new();
    for cell in &row.cells {
        out.push(cell.text.clone());
        for _ in 1..cell.grid_span.max(1) {
            out.push(String::new());
        }
    }
    out
}

pub fn import_docx_to_ast_with_mapping(
    path: &str,
    style_profile_id: &str,
    role_overrides: Option<&HashMap<String, String>>,
) -> Result<DocDocument, String> {
    let mut pkg = DocxPackage::open(path)?;

    // 1. Read ALL XML parts FIRST under dedicated XML budget (images never starve XML!)
    let rels = match pkg.read_xml("word/_rels/document.xml.rels")? {
        Some(xml) => parse_document_rels(&xml),
        None => DocumentRels::default(),
    };

    let theme_path = rels
        .theme_path
        .as_deref()
        .unwrap_or("word/theme/theme1.xml");
    let theme = match pkg.read_xml(theme_path)? {
        Some(xml) => parse_theme_xml(&xml),
        None => ThemeInfo::default(),
    };

    let mut referenced_theme = false;
    let styles_path = rels.styles_path.as_deref().unwrap_or("word/styles.xml");
    let styles = match pkg.read_xml(styles_path)? {
        Some(xml) => parse_styles_xml(&xml, &theme, &mut referenced_theme),
        None => ParsedStylesSheet {
            para_styles: HashMap::new(),
            default_para_style_id: None,
            table_styles: HashMap::new(),
        },
    };

    let numbering_path = rels
        .numbering_path
        .as_deref()
        .unwrap_or("word/numbering.xml");
    let numbering = match pkg.read_xml(numbering_path)? {
        Some(xml) => parse_numbering_xml(&xml),
        None => ParsedNumberingDef::default(),
    };

    let doc_xml = pkg
        .read_xml("word/document.xml")?
        .ok_or_else(|| "文件中缺少 word/document.xml".to_string())?;
    let parsed_doc =
        parse_document_xml(&doc_xml, &styles, &numbering, &theme, &mut referenced_theme)?;

    // 2. Load ONLY images actually referenced by body paragraphs under independent image budget.
    // Oversized, EMF/WMF, or SVG images degrade to placeholder blocks instead of failing import.
    let mut loaded_images: HashMap<String, LoadedImage> = HashMap::new();
    for elem in &parsed_doc.elements {
        if let ParsedBodyElement::Paragraph(p) = elem {
            if let Some(ref img) = p.image {
                if loaded_images.contains_key(&img.rid) {
                    continue;
                }
                let loaded = match rels.images.get(&img.rid) {
                    None => LoadedImage::Placeholder {
                        reason: "图片资源缺失未导入".to_string(),
                    },
                    Some(zip_path) => match unsupported_ext_kind(zip_path) {
                        Some(ImageClassification::EmfWmf) => LoadedImage::Placeholder {
                            reason: "EMF/WMF 矢量图暂不支持，未导入".to_string(),
                        },
                        Some(ImageClassification::Svg) => LoadedImage::Placeholder {
                            reason: "SVG 图片出于安全策略未导入".to_string(),
                        },
                        _ => match pkg.read_image_bytes(zip_path) {
                            ImageReadOutcome::Ok(bytes) => match classify_image(zip_path, &bytes) {
                                ImageClassification::Raster(mime) => {
                                    let b64 = STANDARD.encode(&bytes);
                                    LoadedImage::DataUri(format!("data:{};base64,{}", mime, b64))
                                }
                                ImageClassification::EmfWmf => LoadedImage::Placeholder {
                                    reason: "EMF/WMF 矢量图暂不支持，未导入".to_string(),
                                },
                                ImageClassification::Svg => LoadedImage::Placeholder {
                                    reason: "SVG 图片出于安全策略未导入".to_string(),
                                },
                                ImageClassification::Unknown => LoadedImage::Placeholder {
                                    reason: "不支持的图片格式未导入".to_string(),
                                },
                            },
                            ImageReadOutcome::TooLarge(msg) => {
                                LoadedImage::Placeholder { reason: msg }
                            }
                            ImageReadOutcome::Missing | ImageReadOutcome::ReadError => {
                                LoadedImage::Placeholder {
                                    reason: "图片读取失败未导入".to_string(),
                                }
                            }
                        },
                    },
                };
                loaded_images.insert(img.rid.clone(), loaded);
            }
        }
    }

    let paragraphs: Vec<&ParsedParagraph> = parsed_doc
        .elements
        .iter()
        .filter_map(|el| match el {
            ParsedBodyElement::Paragraph(p) => Some(p),
            _ => None,
        })
        .collect();
    let inference = infer_roles(&paragraphs);
    let (role_map, _, _) = resolve_effective_role_map(&inference.clusters, role_overrides);

    let title_fallback = Path::new(path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("导入的文档")
        .to_string();

    let mut id_alloc = BlockIdAlloc::default();
    let mut blocks: Vec<DocBlock> = Vec::new();
    let mut seen_title = false;
    let mut pending_table_caption: Option<(String, Vec<TextRun>, Option<String>)> = None;

    for (el_idx, elem) in parsed_doc.elements.iter().enumerate() {
        match elem {
            ParsedBodyElement::Table(tbl) => {
                let mut rows: Vec<Vec<String>> = tbl
                    .rows
                    .iter()
                    .map(expand_table_row)
                    .filter(|r| !r.is_empty())
                    .collect();
                if !rows.is_empty() {
                    let headers = rows.remove(0);
                    let target_cols = headers.len().max(1);
                    // Normalize every body row to header column count so merged cells never misalign columns
                    for row in &mut rows {
                        if row.len() < target_cols {
                            row.resize(target_cols, String::new());
                        } else if row.len() > target_cols {
                            row.truncate(target_cols);
                        }
                    }
                    blocks.push(DocBlock::Table {
                        id: id_alloc.next("t"),
                        caption: pending_table_caption.take().map(|(text, _, _)| text),
                        headers,
                        rows,
                        col_widths: None,
                        col_aligns: None,
                        header_runs: None,
                        row_runs: None,
                    });
                } else {
                    pending_table_caption = None;
                }
            }
            ParsedBodyElement::Paragraph(p) => {
                if p.is_toc_entry {
                    continue;
                }

                let img_align = p
                    .direct_align
                    .as_deref()
                    .filter(|a| !a.eq_ignore_ascii_case("center"))
                    .map(str::to_string);

                if let Some(ref img) = p.image {
                    if let Some(loaded) = loaded_images.get(&img.rid) {
                        match loaded {
                            LoadedImage::DataUri(data_uri) => {
                                blocks.push(DocBlock::Image {
                                    id: id_alloc.next("img"),
                                    src: data_uri.clone(),
                                    alt: img.alt.clone(),
                                    caption: None,
                                    width_mm: img.width_mm,
                                    align: img_align.clone(),
                                });
                            }
                            LoadedImage::Placeholder { reason } => {
                                let alt_label = match img.alt.as_deref().map(str::trim) {
                                    Some(orig) if !orig.is_empty() => {
                                        format!("{}（{}）", orig, reason)
                                    }
                                    _ => reason.clone(),
                                };
                                blocks.push(DocBlock::Image {
                                    id: id_alloc.next("img"),
                                    src: String::new(),
                                    alt: Some(alt_label),
                                    caption: None,
                                    width_mm: img.width_mm,
                                    align: img_align,
                                });
                            }
                        }
                    }
                }

                if p.is_page_break && p.runs.is_empty() {
                    blocks.push(DocBlock::PageBreak {
                        id: id_alloc.next("pb"),
                    });
                    continue;
                }
                if p.text.is_empty() {
                    continue;
                }

                let cluster_id = inference.para_to_cluster.get(&p.para_index);
                let overridden_role = role_overrides
                    .and_then(|ov| cluster_id.and_then(|cid| ov.get(cid)))
                    .map(|s| s.as_str());
                let effective_role = overridden_role
                    .or_else(|| {
                        cluster_id
                            .and_then(|cid| inference.cluster_roles.get(cid))
                            .map(|s| s.as_str())
                    })
                    .unwrap_or("body");

                let role_spec = role_map
                    .get(effective_role)
                    .or_else(|| role_map.get("body"))
                    .map(|c| &c.spec);

                if effective_role == "caption" {
                    let next_is_table = matches!(
                        parsed_doc.elements.get(el_idx + 1),
                        Some(ParsedBodyElement::Table(_))
                    );
                    if !p.text.starts_with('表')
                        && !p.text.to_ascii_lowercase().starts_with("table")
                    {
                        if let Some(DocBlock::Image { caption, .. }) = blocks.last_mut() {
                            if caption.is_none() {
                                *caption = Some(p.text.clone());
                                continue;
                            }
                        }
                    }
                    let cap_target_align = role_map
                        .get("caption")
                        .map(|c| c.spec.align.as_str())
                        .unwrap_or("center");
                    let cap_target_color = role_map
                        .get("caption")
                        .map(|c| c.spec.color.as_str())
                        .unwrap_or("#000000");
                    let cap_runs = clean_delta_runs(&p.runs, cap_target_color);
                    let cap_align =
                        clean_delta_align(p.direct_align.as_deref(), Some(cap_target_align));
                    if next_is_table {
                        pending_table_caption = Some((p.text.clone(), cap_runs, cap_align));
                        continue;
                    }
                    blocks.push(DocBlock::Paragraph {
                        id: id_alloc.next("p"),
                        runs: cap_runs,
                        indent: Some(false),
                        align: cap_align,
                    });
                    continue;
                }

                // Clear dangling pending_table_caption if a non-table paragraph appears
                if let Some((_, dangling_runs, dangling_align)) = pending_table_caption.take() {
                    blocks.push(DocBlock::Paragraph {
                        id: id_alloc.next("p"),
                        runs: dangling_runs,
                        indent: Some(false),
                        align: dangling_align,
                    });
                }

                match effective_role {
                    "title" if !seen_title || overridden_role == Some("title") => {
                        seen_title = true;
                        blocks.push(DocBlock::Title {
                            id: id_alloc.next("ttl"),
                            text: p.text.clone(),
                        });
                    }
                    "subtitle" => {
                        blocks.push(DocBlock::Subtitle {
                            id: id_alloc.next("sub"),
                            text: p.text.clone(),
                        });
                    }
                    "h1" | "h2" | "h3" | "h4" => {
                        let lvl = match effective_role {
                            "h1" => 1,
                            "h2" => 2,
                            "h3" => 3,
                            _ => 4,
                        };
                        let split = split_numbering_prefix(&p.text);
                        let has_source_numbering = split.is_some() || p.prefix_kind.is_some();
                        let (num_prefix, pure_text) = match split {
                            Some((_, pref, rest)) => (Some(pref), rest),
                            None => (None, p.text.clone()),
                        };
                        let numbered = if num_prefix.is_some() {
                            Some(true)
                        } else if !has_source_numbering && is_unnumbered_heading_title(&pure_text) {
                            Some(false)
                        } else {
                            None
                        };
                        blocks.push(DocBlock::Heading {
                            id: id_alloc.next("s"),
                            level: lvl,
                            text: pure_text,
                            num_prefix,
                            numbered,
                        });
                    }
                    "quote" => {
                        blocks.push(DocBlock::Quote {
                            id: id_alloc.next("q"),
                            title: None,
                            text: p.text.clone(),
                            variant: None,
                        });
                    }
                    _ => {
                        let body_color = role_spec.map(|s| s.color.as_str()).unwrap_or("#000000");
                        let cleaned_runs = clean_delta_runs(&p.runs, body_color);
                        if p.is_list_item && overridden_role.is_none() {
                            if let Some(DocBlock::List { ordered, items, .. }) = blocks.last_mut() {
                                if *ordered == p.list_ordered {
                                    items.push(cleaned_runs);
                                    continue;
                                }
                            }
                            blocks.push(DocBlock::List {
                                id: id_alloc.next("l"),
                                ordered: p.list_ordered,
                                items: vec![cleaned_runs],
                            });
                        } else {
                            let target_align = role_spec.map(|s| s.align.as_str());
                            blocks.push(DocBlock::Paragraph {
                                id: id_alloc.next("p"),
                                runs: cleaned_runs,
                                indent: None,
                                align: clean_delta_align(p.direct_align.as_deref(), target_align),
                            });
                        }
                    }
                }
            }
        }
    }

    if let Some((_, dangling_runs, dangling_align)) = pending_table_caption.take() {
        blocks.push(DocBlock::Paragraph {
            id: id_alloc.next("p"),
            runs: dangling_runs,
            indent: Some(false),
            align: dangling_align,
        });
    }

    let doc_title = blocks
        .iter()
        .find_map(|b| match b {
            DocBlock::Title { text, .. } => Some(text.clone()),
            _ => None,
        })
        .unwrap_or(title_fallback);

    Ok(DocDocument {
        id: format!("doc-{}", &Uuid::new_v4().to_string()[..8]),
        title: doc_title,
        style_profile_id: style_profile_id.to_string(),
        blocks,
        updated_at: String::new(),
    })
}

pub fn import_docx_to_ast(path: &str, style_profile_id: &str) -> Result<DocDocument, String> {
    import_docx_to_ast_with_mapping(path, style_profile_id, None)
}

pub fn extract_docx_text(path: &str) -> Result<String, String> {
    let doc = import_docx_to_ast(path, "default")?;
    let mut out = Vec::new();
    for block in doc.blocks {
        match block {
            DocBlock::Title { text, .. } => out.push(format!("# {}", text)),
            DocBlock::Subtitle { text, .. } => out.push(text),
            DocBlock::Heading {
                level,
                text,
                num_prefix,
                ..
            } => out.push(format!(
                "{} {}{}",
                "#".repeat(level as usize),
                num_prefix.as_deref().unwrap_or(""),
                text
            )),
            DocBlock::Paragraph { runs, .. } => {
                let s: String = runs.into_iter().map(|r| r.text).collect();
                out.push(s);
            }
            DocBlock::Quote { text, .. } => out.push(format!("> {}", text)),
            DocBlock::Table { headers, rows, .. } => {
                out.push(format!("| {} |", headers.join(" | ")));
                for r in rows {
                    out.push(format!("| {} |", r.join(" | ")));
                }
            }
            DocBlock::CodeBlock { code, .. } => out.push(code),
            DocBlock::List { items, .. } => {
                for item in items {
                    let s: String = item.into_iter().map(|r| r.text).collect();
                    out.push(format!("- {}", s));
                }
            }
            DocBlock::Image {
                alt, caption, src, ..
            } => {
                let label = caption
                    .as_deref()
                    .or(alt.as_deref())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| {
                        if src.starts_with("data:") {
                            "embedded-image"
                        } else {
                            src.as_str()
                        }
                    });
                out.push(format!("[图片: {}]", label));
            }
            DocBlock::Toc { title, .. } => {
                out.push(title.unwrap_or_else(|| "目录".to_string()));
            }
            DocBlock::SectionBreak { label, .. } => {
                if let Some(l) = label {
                    if !l.trim().is_empty() {
                        out.push(format!("--- {} ---", l));
                    }
                }
            }
            DocBlock::Divider { .. } | DocBlock::PageBreak { .. } => {}
        }
    }
    Ok(out.join("\n\n"))
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::docx_compiler::{compile_docx_to_file, sample_gbt9704_style};
    use std::io::Write;
    use zip::write::SimpleFileOptions;
    use zip::{CompressionMethod, ZipWriter};

    fn write_synthetic_docx(path: &Path, entries: &[(&str, &str)]) {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }
        let file = File::create(path).expect("create synthetic docx");
        let mut zip = ZipWriter::new(file);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (name, content) in entries {
            zip.start_file(*name, opts).unwrap();
            zip.write_all(content.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
    }

    #[test]
    fn test_round_trip_style_extraction_and_ast_import() {
        let style = sample_gbt9704_style();
        let doc = DocDocument {
            id: "doc-rt".to_string(),
            title: "年度工作总结报告".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-23".to_string(),
            blocks: vec![
                DocBlock::Title {
                    id: "t1".to_string(),
                    text: "年度工作总结报告".to_string(),
                },
                DocBlock::Heading {
                    id: "h1".to_string(),
                    level: 1,
                    text: "工作成效".to_string(),
                    num_prefix: Some("一、".to_string()),
                    numbered: Some(true),
                },
                DocBlock::Paragraph {
                    id: "p1".to_string(),
                    runs: vec![TextRun::plain("全年核心指标圆满完成。")],
                    indent: None,
                    align: None,
                },
                DocBlock::Table {
                    id: "tb1".to_string(),
                    caption: None,
                    headers: vec!["指标".to_string(), "数值".to_string()],
                    rows: vec![vec!["完成率".to_string(), "99.5%".to_string()]],
                    col_widths: None,
                    col_aligns: None,
                    header_runs: None,
                    row_runs: None,
                },
            ],
        };

        let tmp_dir = std::env::temp_dir().join("onedoc_inspector_test");
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let file_path = tmp_dir.join("roundtrip_test.docx");
        let path_str = file_path.to_string_lossy().to_string();

        compile_docx_to_file(&doc, &style, &path_str).expect("compile failed");

        let mut base = sample_gbt9704_style();
        base.page.margin_top_mm = 20.0;
        base.typography.body.font_zh = "宋体".to_string();
        base.typography.body.size_pt = 12.0;

        let extracted =
            extract_docx_style_profile(&path_str, base).expect("extract_docx_style_profile failed");
        assert!((extracted.profile.page.margin_top_mm - 37.0).abs() < 0.2);
        assert!((extracted.profile.page.margin_left_mm - 28.0).abs() < 0.2);
        assert_eq!(extracted.profile.typography.body.font_zh, "仿宋_GB2312");
        assert!((extracted.profile.typography.body.size_pt - 16.0).abs() < 0.1);
        assert_eq!(extracted.profile.typography.h1.font_zh, "黑体");
        assert!(extracted.profile.numbering.enabled);
        assert_eq!(extracted.profile.numbering.h1_pattern, "{zh1}、");
        assert_eq!(extracted.profile.table.style, "three_line");
        assert_eq!(extracted.profile.header_footer.page_number_format, "dash");
        assert_eq!(extracted.profile.header_footer.page_number_align, "center");

        let imported = import_docx_to_ast(&path_str, "gov-gbt9704").expect("import failed");
        assert_eq!(imported.title, "年度工作总结报告");
        assert!(imported
            .blocks
            .iter()
            .any(|b| matches!(b, DocBlock::Title { id, .. } if id == "ttl1")));
        assert!(imported.blocks.iter().any(|b| matches!(b, DocBlock::Heading { id, level: 1, text, .. } if id == "s1" && text.contains("工作成效"))));
        assert!(imported.blocks.iter().any(|b| matches!(b, DocBlock::Table { id, headers, rows, .. } if id == "t1" && headers == &vec!["指标", "数值"] && rows.len() == 1)));

        let _ = std::fs::remove_file(&file_path);
    }

    #[test]
    fn test_import_embedded_image_and_extract_text_new_variants() {
        let style = sample_gbt9704_style();
        let png_b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
        let data_uri = format!("data:image/png;base64,{}", png_b64);
        let doc = DocDocument {
            id: "doc-img".to_string(),
            title: "含图文档".to_string(),
            style_profile_id: style.id.clone(),
            updated_at: "2026-11-26".to_string(),
            blocks: vec![
                DocBlock::Title {
                    id: "t1".to_string(),
                    text: "含图文档".to_string(),
                },
                DocBlock::Toc {
                    id: "toc1".to_string(),
                    title: Some("文档目录".to_string()),
                    max_level: Some(2),
                },
                DocBlock::SectionBreak {
                    id: "sb1".to_string(),
                    break_type: Some("nextPage".to_string()),
                    orientation: Some("landscape".to_string()),
                    page_number_style: Some("decimal".to_string()),
                    page_number_start: Some(1),
                    different_first_page: None,
                    header_text: None,
                    footer_text: None,
                    label: Some("图表节".to_string()),
                },
                DocBlock::Image {
                    id: "img1".to_string(),
                    src: data_uri,
                    alt: Some("系统架构图".to_string()),
                    caption: Some("图1 系统架构".to_string()),
                    width_mm: Some(90.0),
                    align: Some("center".to_string()),
                },
            ],
        };

        let tmp_dir = std::env::temp_dir().join("onedoc_inspector_img_test");
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let file_path = tmp_dir.join("img_roundtrip.docx");
        let path_str = file_path.to_string_lossy().to_string();
        compile_docx_to_file(&doc, &style, &path_str).expect("compile failed");

        let imported = import_docx_to_ast(&path_str, "gov-gbt9704").expect("import failed");
        let img_block = imported.blocks.iter().find_map(|b| match b {
            DocBlock::Image {
                src,
                alt,
                caption,
                width_mm,
                ..
            } => Some((src, alt, caption, width_mm)),
            _ => None,
        });
        let (src, alt, caption, width_mm) =
            img_block.expect("imported doc should contain Image block");
        assert!(src.starts_with("data:image/png;base64,"));
        assert_eq!(alt.as_deref(), Some("系统架构图"));
        assert_eq!(caption.as_deref(), Some("图1 系统架构"));
        assert!((width_mm.unwrap_or(0.0) - 90.0).abs() < 0.2);

        let extracted_txt = extract_docx_text(&path_str).expect("extract_docx_text failed");
        assert!(extracted_txt.contains("图1 系统架构"));

        let _ = std::fs::remove_file(&file_path);
    }

    #[test]
    fn test_wps_direct_format_inference_theme_and_numbering_contract() {
        // Simulate a real-world Chinese WPS .docx:
        // - All paragraphs use Normal style (no Heading1~4 used at all!)
        // - Body relies on theme1.xml (+minorEastAsia -> 仿宋_GB2312, +minorHAnsi -> Times New Roman)
        // - Title / H1 / H2 use direct run/paragraph formatting (方正小标宋简体 22pt center, 黑体 16pt "一、", 楷体_GB2312 16pt "（一）")
        // - Body contains false-positive trap strings ("2024年工作总结", "一带一路建设", "第一阶段任务")
        let rels_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>
</Relationships>"#;

        let theme_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="WPS-Gov">
  <a:themeElements>
    <a:fontScheme name="Gov">
      <a:majorFont>
        <a:latin typeface="Arial"/>
        <a:ea typeface=""/>
        <a:font script="Hans" typeface="黑体"/>
      </a:majorFont>
      <a:minorFont>
        <a:latin typeface="Times New Roman"/>
        <a:ea typeface=""/>
        <a:font script="Hans" typeface="仿宋_GB2312"/>
      </a:minorFont>
    </a:fontScheme>
  </a:themeElements>
</a:theme>"#;

        let styles_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:asciiTheme="minorHAnsi" w:hAnsiTheme="minorHAnsi" w:eastAsiaTheme="minorEastAsia"/>
        <w:sz w:val="32"/>
        <w:color w:val="000000"/>
      </w:rPr>
    </w:rPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:pPr>
      <w:spacing w:line="560" w:lineRule="exact"/>
      <w:ind w:firstLineChars="200"/>
      <w:jc w:val="both"/>
    </w:pPr>
  </w:style>
</w:styles>"#;

        let document_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Normal"/><w:jc w:val="center"/><w:ind w:firstLineChars="0"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="方正小标宋简体"/><w:sz w:val="44"/></w:rPr><w:t>关于深化数字化办公改革的实施方案</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Normal"/><w:jc w:val="left"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsiaTheme="majorEastAsia"/><w:sz w:val="32"/></w:rPr><w:t>一、总体要求</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Normal"/><w:jc w:val="left"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="楷体_GB2312"/><w:sz w:val="32"/></w:rPr><w:t>（一）指导思想</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Normal"/></w:pPr>
      <w:r><w:t>2024年工作总结表明，全系统围绕一带一路建设与高质量发展大局，持续推进数字化转型，取得了显著成效，为全面深化改革奠定了坚实基础。</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Normal"/><w:jc w:val="left"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="楷体_GB2312"/><w:sz w:val="32"/></w:rPr><w:t>（二）基本原则</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Normal"/></w:pPr>
      <w:r><w:t>第一阶段目标聚焦基础底座建设，统筹标准规范与安全合规，推动业务流与数据流深度融合，提升跨部门协同效率与服务水平。</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Normal"/><w:jc w:val="left"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="黑体"/><w:sz w:val="32"/></w:rPr><w:t>二、重点任务</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Normal"/><w:jc w:val="left"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="楷体_GB2312"/><w:sz w:val="32"/></w:rPr><w:t>（一）完善模板治理体系</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Normal"/></w:pPr>
      <w:r><w:t>建立统一的模板契约库，消除各单位长期依赖手工调格式引发的版式漂移问题，实现从起草到发布全链路规范可控。</w:t></w:r>
    </w:p>
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="2098" w:bottom="1984" w:left="1587" w:right="1474"/>
    </w:sectPr>
  </w:body>
</w:document>"#;

        let tmp_dir = std::env::temp_dir().join("onedoc_inspector_wps_test");
        let file_path = tmp_dir.join("wps_direct_format.docx");
        write_synthetic_docx(
            &file_path,
            &[
                ("word/_rels/document.xml.rels", rels_xml),
                ("word/theme/theme1.xml", theme_xml),
                ("word/styles.xml", styles_xml),
                ("word/document.xml", document_xml),
            ],
        );
        let path_str = file_path.to_string_lossy().to_string();

        // Start from a deliberately different base profile
        let mut base = sample_gbt9704_style();
        base.numbering.enabled = true;
        base.numbering.h1_pattern = "{n1}. ".to_string();
        base.numbering.h2_pattern = "{n1}.{n2} ".to_string();
        base.typography.body.font_zh = "微软雅黑".to_string();
        base.typography.body.size_pt = 10.5;
        base.typography.h1.font_zh = "微软雅黑".to_string();
        base.typography.h2.font_zh = "微软雅黑".to_string();

        let analysis = analyze_docx_styles(&path_str, base).expect("analyze_docx_styles failed");

        // Verify theme font resolution & statistical role inference
        assert_eq!(analysis.profile.typography.title.font_zh, "方正小标宋简体");
        assert!((analysis.profile.typography.title.size_pt - 22.0).abs() < 0.1);
        assert_eq!(analysis.profile.typography.title.align, "center");

        assert_eq!(analysis.profile.typography.h1.font_zh, "黑体");
        assert!((analysis.profile.typography.h1.size_pt - 16.0).abs() < 0.1);

        assert_eq!(analysis.profile.typography.h2.font_zh, "楷体_GB2312");
        assert!((analysis.profile.typography.h2.size_pt - 16.0).abs() < 0.1);

        // Body resolved from theme1.xml minorFont Hans -> 仿宋_GB2312 & latin -> Times New Roman
        assert_eq!(analysis.profile.typography.body.font_zh, "仿宋_GB2312");
        assert_eq!(analysis.profile.typography.body.font_en, "Times New Roman");
        assert!((analysis.profile.typography.body.size_pt - 16.0).abs() < 0.1);
        assert_eq!(analysis.profile.typography.body.line_spacing_rule, "exact");
        assert!((analysis.profile.typography.body.line_spacing_value - 28.0).abs() < 0.2);

        // Numbering patterns inferred; per #18 semantics enabled=true when consistent h1/h2 patterns exist,
        // and undetected h3/h4 levels are cleared to "" (unmanaged).
        assert!(analysis.profile.numbering.enabled);
        assert_eq!(analysis.profile.numbering.h1_pattern, "{zh1}、");
        assert_eq!(analysis.profile.numbering.h2_pattern, "（{zh2}）");
        assert_eq!(analysis.profile.numbering.h3_pattern, "");
        assert_eq!(analysis.profile.numbering.h4_pattern, "");

        // Clusters & warnings populated and serializable as camelCase JSON
        let h1_cluster = analysis
            .clusters
            .iter()
            .find(|c| c.suggested_role == "h1")
            .expect("should have h1 cluster");
        assert_eq!(h1_cluster.paragraph_count, 2);
        assert_eq!(
            h1_cluster.detected_numbering_pattern.as_deref(),
            Some("{zh1}、")
        );
        let h2_cluster = analysis
            .clusters
            .iter()
            .find(|c| c.suggested_role == "h2")
            .expect("should have h2 cluster");
        assert_eq!(h2_cluster.paragraph_count, 3);
        assert_eq!(
            h2_cluster.detected_numbering_pattern.as_deref(),
            Some("（{zh2}）")
        );
        assert!(!analysis.warnings.is_empty());

        let json_str = serde_json::to_string(&analysis).expect("serialize DocxStyleAnalysis");
        assert!(json_str.contains("\"clusterId\""));
        assert!(json_str.contains("\"suggestedRole\""));
        assert!(json_str.contains("\"paragraphCount\""));
        assert!(json_str.contains("\"sampleTexts\""));
        assert!(json_str.contains("\"detectedNumberingPattern\""));

        // Test apply_role_mapping_to_profile (swap h1 and h2 explicitly -> still numbered => enabled=true)
        let mut swap_map = HashMap::new();
        swap_map.insert(h1_cluster.cluster_id.clone(), "h2".to_string());
        swap_map.insert(h2_cluster.cluster_id.clone(), "h1".to_string());
        let remapped_profile = apply_role_mapping_to_profile(&analysis, &swap_map);
        assert!(remapped_profile.numbering.enabled);
        assert_eq!(remapped_profile.typography.h1.font_zh, "楷体_GB2312");
        assert_eq!(remapped_profile.typography.h2.font_zh, "黑体");
        assert_eq!(remapped_profile.numbering.h1_pattern, "（{zh1}）");
        assert_eq!(remapped_profile.numbering.h2_pattern, "{zh2}、");

        // Remapping numbered clusters away from h1/h2 disables numbering management
        let mut unnumbered_map = HashMap::new();
        unnumbered_map.insert(h1_cluster.cluster_id.clone(), "ignore".to_string());
        unnumbered_map.insert(h2_cluster.cluster_id.clone(), "ignore".to_string());
        let disabled_profile = apply_role_mapping_to_profile(&analysis, &unnumbered_map);
        assert!(!disabled_profile.numbering.enabled);

        // Verify import_docx_to_ast imports direct-formatted headings as DocBlock::Heading!
        let imported = import_docx_to_ast(&path_str, "gov-gbt9704").expect("import failed");
        assert_eq!(imported.title, "关于深化数字化办公改革的实施方案");
        let h1s: Vec<(Option<&str>, Option<bool>, &str)> = imported
            .blocks
            .iter()
            .filter_map(|b| match b {
                DocBlock::Heading {
                    level: 1,
                    text,
                    num_prefix,
                    numbered,
                    ..
                } => Some((num_prefix.as_deref(), *numbered, text.as_str())),
                _ => None,
            })
            .collect();
        let h2s: Vec<(Option<&str>, Option<bool>, &str)> = imported
            .blocks
            .iter()
            .filter_map(|b| match b {
                DocBlock::Heading {
                    level: 2,
                    text,
                    num_prefix,
                    numbered,
                    ..
                } => Some((num_prefix.as_deref(), *numbered, text.as_str())),
                _ => None,
            })
            .collect();
        let paras: Vec<String> = imported
            .blocks
            .iter()
            .filter_map(|b| match b {
                DocBlock::Paragraph { runs, .. } => {
                    Some(runs.iter().map(|r| r.text.as_str()).collect::<String>())
                }
                _ => None,
            })
            .collect();
        assert_eq!(
            h1s,
            vec![
                (Some("一、"), Some(true), "总体要求"),
                (Some("二、"), Some(true), "重点任务"),
            ]
        );
        assert_eq!(
            h2s,
            vec![
                (Some("（一）"), Some(true), "指导思想"),
                (Some("（二）"), Some(true), "基本原则"),
                (Some("（一）"), Some(true), "完善模板治理体系"),
            ]
        );
        assert_eq!(paras.len(), 3);
        assert!(paras[0].contains("2024年工作总结"));

        // Verify import_docx_to_ast_with_mapping respects explicit user role overrides!
        let mut override_map = HashMap::new();
        override_map.insert(h2_cluster.cluster_id.clone(), "h3".to_string());
        let imported_override =
            import_docx_to_ast_with_mapping(&path_str, "gov-gbt9704", Some(&override_map))
                .expect("import with mapping failed");
        let h3_count = imported_override
            .blocks
            .iter()
            .filter(|b| matches!(b, DocBlock::Heading { level: 3, .. }))
            .count();
        assert_eq!(h3_count, 3);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_headers_footers_and_table_styles_three_line_and_zebra() {
        let tmp_dir = std::env::temp_dir().join("onedoc_inspector_hf_tbl_test");

        // Fixture A: Header with bottom border, odd/even & titlePg, dash page number footer, three-line table
        let rels_a = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>
</Relationships>"#;

        let settings_a = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:evenAndOddHeaders/>
</w:settings>"#;

        let hdr_default_a = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p>
    <w:pPr>
      <w:pBdr><w:bottom w:val="single" w:sz="6" w:space="4" w:color="334155"/></w:pBdr>
      <w:jc w:val="right"/>
    </w:pPr>
    <w:r><w:t>学术研究规范模板</w:t></w:r>
  </w:p>
</w:hdr>"#;

        let hdr_even_a = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p><w:r><w:t>偶数页眉文本</w:t></w:r></w:p>
</w:hdr>"#;

        let ftr_dash_a = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p>
    <w:pPr><w:jc w:val="center"/></w:pPr>
    <w:r><w:t xml:space="preserve">— </w:t></w:r>
    <w:r><w:fldChar w:fldCharType="begin"/></w:r>
    <w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>
    <w:r><w:fldChar w:fldCharType="separate"/></w:r>
    <w:r><w:t>1</w:t></w:r>
    <w:r><w:fldChar w:fldCharType="end"/></w:r>
    <w:r><w:t xml:space="preserve"> —</w:t></w:r>
  </w:p>
</w:ftr>"#;

        let doc_three_line = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p><w:r><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="24"/></w:rPr><w:t>正文测试段落内容如下表所示。</w:t></w:r></w:p>
    <w:tbl>
      <w:tblPr>
        <w:tblBorders>
          <w:top w:val="single" w:sz="12" w:space="0" w:color="111111"/>
          <w:left w:val="none"/>
          <w:bottom w:val="single" w:sz="12" w:space="0" w:color="111111"/>
          <w:right w:val="none"/>
          <w:insideH w:val="none"/>
          <w:insideV w:val="none"/>
        </w:tblBorders>
        <w:tblCellMar>
          <w:top w:w="80" w:type="dxa"/>
          <w:bottom w:w="80" w:type="dxa"/>
          <w:left w:w="120" w:type="dxa"/>
          <w:right w:w="120" w:type="dxa"/>
        </w:tblCellMar>
      </w:tblPr>
      <w:tr>
        <w:trPr><w:tblHeader/></w:trPr>
        <w:tc>
          <w:tcPr><w:tcBorders><w:bottom w:val="single" w:sz="6" w:color="111111"/></w:tcBorders></w:tcPr>
          <w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="21"/><w:color w:val="111111"/></w:rPr><w:t>模型</w:t></w:r></w:p>
        </w:tc>
        <w:tc>
          <w:tcPr><w:tcBorders><w:bottom w:val="single" w:sz="6" w:color="111111"/></w:tcBorders></w:tcPr>
          <w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="21"/><w:color w:val="111111"/></w:rPr><w:t>准确率</w:t></w:r></w:p>
        </w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/></w:rPr><w:t>Baseline</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/></w:rPr><w:t>91.2%</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/></w:rPr><w:t>Ours</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/></w:rPr><w:t>96.8%</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:sectPr>
      <w:headerReference w:type="default" r:id="rId1"/>
      <w:headerReference w:type="even" r:id="rId2"/>
      <w:footerReference w:type="default" r:id="rId3"/>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1417" w:bottom="1417" w:left="1701" w:right="1417"/>
      <w:titlePg/>
    </w:sectPr>
  </w:body>
</w:document>"#;

        let path_a = tmp_dir.join("three_line_hf.docx");
        write_synthetic_docx(
            &path_a,
            &[
                ("word/_rels/document.xml.rels", rels_a),
                ("word/settings.xml", settings_a),
                ("word/header1.xml", hdr_default_a),
                ("word/header2.xml", hdr_even_a),
                ("word/footer1.xml", ftr_dash_a),
                ("word/document.xml", doc_three_line),
            ],
        );

        let res_a = analyze_docx_styles(path_a.to_str().unwrap(), sample_gbt9704_style())
            .expect("analyze three_line failed");
        assert!(res_a.profile.header_footer.show_header);
        assert_eq!(res_a.profile.header_footer.header_text, "学术研究规范模板");
        assert!(res_a.profile.header_footer.header_border_bottom);
        assert!(res_a.profile.header_footer.show_footer);
        assert_eq!(res_a.profile.header_footer.footer_text, "");
        assert!(res_a.profile.header_footer.show_page_number);
        assert_eq!(res_a.profile.header_footer.page_number_format, "dash");
        assert_eq!(res_a.profile.header_footer.page_number_align, "center");
        assert_eq!(res_a.profile.header_footer.different_first_page, Some(true));
        assert_eq!(res_a.profile.header_footer.different_odd_even, Some(true));
        assert_eq!(
            res_a.profile.header_footer.even_header_text.as_deref(),
            Some("偶数页眉文本")
        );

        assert_eq!(res_a.profile.table.style, "three_line");
        assert_eq!(res_a.profile.table.border_color, "#111111");
        assert_eq!(res_a.profile.table.header_bg, "transparent");
        assert!(res_a.profile.table.repeat_header);
        assert!((res_a.profile.table.cell_padding_pt - 4.0).abs() < 0.1);
        assert_eq!(res_a.profile.typography.table_header.font_zh, "黑体");
        assert!(res_a.profile.typography.table_header.bold);
        assert_eq!(res_a.profile.typography.table_cell.font_zh, "宋体");

        // Fixture B: of_total right-aligned footer + zebra table with colored header & alternating rows
        let rels_b = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
</Relationships>"#;

        let ftr_total_b = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p>
    <w:pPr><w:jc w:val="right"/></w:pPr>
    <w:r><w:t xml:space="preserve">内部技术资料    </w:t></w:r>
    <w:r><w:fldChar w:fldCharType="begin"/></w:r>
    <w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>
    <w:r><w:fldChar w:fldCharType="separate"/></w:r>
    <w:r><w:t>1</w:t></w:r>
    <w:r><w:fldChar w:fldCharType="end"/></w:r>
    <w:r><w:t xml:space="preserve"> / </w:t></w:r>
    <w:r><w:fldChar w:fldCharType="begin"/></w:r>
    <w:r><w:instrText xml:space="preserve"> NUMPAGES </w:instrText></w:r>
    <w:r><w:fldChar w:fldCharType="separate"/></w:r>
    <w:r><w:t>5</w:t></w:r>
    <w:r><w:fldChar w:fldCharType="end"/></w:r>
  </w:p>
</w:ftr>"#;

        let doc_zebra = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p><w:r><w:t>商务报告数据明细表。</w:t></w:r></w:p>
    <w:tbl>
      <w:tblPr>
        <w:tblBorders>
          <w:top w:val="single" w:sz="6" w:color="CBD5E1"/>
          <w:left w:val="none"/>
          <w:bottom w:val="single" w:sz="6" w:color="CBD5E1"/>
          <w:right w:val="none"/>
          <w:insideH w:val="single" w:sz="4" w:color="CBD5E1"/>
          <w:insideV w:val="none"/>
        </w:tblBorders>
        <w:tblCellMar>
          <w:top w:w="90" w:type="dxa"/>
          <w:bottom w:w="90" w:type="dxa"/>
        </w:tblCellMar>
      </w:tblPr>
      <w:tr>
        <w:trPr><w:tblHeader/></w:trPr>
        <w:tc>
          <w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="1E3A8A"/></w:tcPr>
          <w:p><w:r><w:rPr><w:rFonts w:eastAsia="微软雅黑"/><w:b/><w:sz w:val="20"/><w:color w:val="FFFFFF"/></w:rPr><w:t>模块</w:t></w:r></w:p>
        </w:tc>
        <w:tc>
          <w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="1E3A8A"/></w:tcPr>
          <w:p><w:r><w:rPr><w:rFonts w:eastAsia="微软雅黑"/><w:b/><w:sz w:val="20"/><w:color w:val="FFFFFF"/></w:rPr><w:t>状态</w:t></w:r></w:p>
        </w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:rPr><w:rFonts w:eastAsia="微软雅黑"/><w:sz w:val="19"/><w:color w:val="1E293B"/></w:rPr><w:t>核心引擎</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:rPr><w:rFonts w:eastAsia="微软雅黑"/><w:sz w:val="19"/><w:color w:val="1E293B"/></w:rPr><w:t>已完成</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc>
          <w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="F8FAFC"/></w:tcPr>
          <w:p><w:r><w:rPr><w:rFonts w:eastAsia="微软雅黑"/><w:sz w:val="19"/><w:color w:val="1E293B"/></w:rPr><w:t>前端集成</w:t></w:r></w:p>
        </w:tc>
        <w:tc>
          <w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="F8FAFC"/></w:tcPr>
          <w:p><w:r><w:rPr><w:rFonts w:eastAsia="微软雅黑"/><w:sz w:val="19"/><w:color w:val="1E293B"/></w:rPr><w:t>进行中</w:t></w:r></w:p>
        </w:tc>
      </w:tr>
    </w:tbl>
    <w:sectPr>
      <w:footerReference w:type="default" r:id="rId1"/>
      <w:pgSz w:w="11906" w:h="16838"/>
    </w:sectPr>
  </w:body>
</w:document>"#;

        let path_b = tmp_dir.join("zebra_tbl.docx");
        write_synthetic_docx(
            &path_b,
            &[
                ("word/_rels/document.xml.rels", rels_b),
                ("word/footer1.xml", ftr_total_b),
                ("word/document.xml", doc_zebra),
            ],
        );

        let res_b = analyze_docx_styles(path_b.to_str().unwrap(), sample_gbt9704_style())
            .expect("analyze zebra failed");
        assert!(res_b.profile.header_footer.show_footer);
        assert_eq!(res_b.profile.header_footer.footer_text, "内部技术资料");
        assert!(res_b.profile.header_footer.show_page_number);
        assert_eq!(res_b.profile.header_footer.page_number_format, "of_total");
        assert_eq!(res_b.profile.header_footer.page_number_align, "right");

        assert_eq!(res_b.profile.table.style, "zebra");
        assert_eq!(res_b.profile.table.border_color, "#CBD5E1");
        assert_eq!(res_b.profile.table.header_bg, "#1E3A8A");
        assert_eq!(res_b.profile.table.header_text_color, "#FFFFFF");
        assert_eq!(res_b.profile.table.zebra_bg, "#F8FAFC");
        assert!(res_b.profile.table.repeat_header);
        assert!((res_b.profile.table.cell_padding_pt - 4.5).abs() < 0.1);
        assert_eq!(res_b.profile.typography.table_header.font_zh, "微软雅黑");
        assert_eq!(res_b.profile.typography.table_cell.font_zh, "微软雅黑");

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_numbering_prefix_false_positive_guards_and_path_safety() {
        // Must NOT false-positive on year / idioms / decimal amounts
        assert_eq!(detect_numbering_prefix("2024年工作总结"), None);
        assert_eq!(detect_numbering_prefix("一带一路建设规划"), None);
        assert_eq!(detect_numbering_prefix("第一阶段工作任务"), None);
        assert_eq!(detect_numbering_prefix("3.5亿元专项资金"), None);
        assert_eq!(detect_numbering_prefix("1.5倍行距设置说明"), None);

        // Must accurately recognize real heading prefixes
        assert_eq!(
            detect_numbering_prefix("第一章 总则"),
            Some(NumberingPrefixKind::ChapterZh('章'))
        );
        assert_eq!(
            detect_numbering_prefix("一、总体要求"),
            Some(NumberingPrefixKind::ZhDunhao)
        );
        assert_eq!(
            detect_numbering_prefix("（一）指导思想"),
            Some(NumberingPrefixKind::ZhParenFull)
        );
        assert_eq!(
            detect_numbering_prefix("1. 总体目标"),
            Some(NumberingPrefixKind::ArabicDot {
                sep: '.',
                space: true
            })
        );
        assert_eq!(
            detect_numbering_prefix("1.1 项目背景"),
            Some(NumberingPrefixKind::MultiLevel2)
        );
        assert_eq!(
            detect_numbering_prefix("1.1.1 核心指标"),
            Some(NumberingPrefixKind::MultiLevel3)
        );

        // Path traversal / external scheme guards for OOXML targets
        assert_eq!(
            resolve_ooxml_target("word", "header1.xml").as_deref(),
            Some("word/header1.xml")
        );
        assert_eq!(
            resolve_ooxml_target("word", "/word/theme/theme1.xml").as_deref(),
            Some("word/theme/theme1.xml")
        );
        assert_eq!(resolve_ooxml_target("word", "../../etc/passwd"), None);
        assert_eq!(
            resolve_ooxml_target("word", "https://evil.example/a.xml"),
            None
        );
        assert_eq!(resolve_ooxml_target("word", "C:\\Windows\\win.ini"), None);
    }

    #[test]
    fn test_multilevel_numeric_same_font_split_quote_grid_and_resilience() {
        let tmp_dir = std::env::temp_dir().join("onedoc_inspector_edge_test");

        // Circular basedOn in styles.xml, missing theme1.xml, fldSimple PAGE,
        // same visual font (14pt bold) for H1 & H2 split by numbering prefix, Quote, Grid table, <w:del> ignored
        let rels_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
</Relationships>"#;

        let styles_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:basedOn w:val="LoopA"/>
    <w:rPr>
      <w:rFonts w:eastAsiaTheme="minorEastAsia"/>
      <w:sz w:val="21"/>
    </w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="LoopA">
    <w:name w:val="LoopA"/>
    <w:basedOn w:val="Normal"/>
  </w:style>
</w:styles>"#;

        let ftr_simple = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p>
    <w:pPr><w:jc w:val="center"/></w:pPr>
    <w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple>
  </w:p>
</w:ftr>"#;

        let doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p>
      <w:pPr><w:jc w:val="center"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="微软雅黑"/><w:b/><w:sz w:val="44"/></w:rPr><w:t>系统架构设计说明书</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:jc w:val="center"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="微软雅黑"/><w:sz w:val="24"/><w:color w:val="64748B"/></w:rPr><w:t>技术评审版 V1.0</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:rPr><w:rFonts w:eastAsia="微软雅黑"/><w:b/><w:sz w:val="28"/></w:rPr><w:t>1. 总体架构</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:rPr><w:rFonts w:eastAsia="微软雅黑"/><w:b/><w:sz w:val="28"/></w:rPr><w:t>1.1 核心组件</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/></w:rPr><w:t>系统采用分层解耦设计，</w:t></w:r>
      <w:del><w:r><w:t>已删除的旧描述</w:t></w:r></w:del>
      <w:r><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/></w:rPr><w:t>支持本地零依赖编译与高保真排版预览。</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:rPr><w:rFonts w:eastAsia="微软雅黑"/><w:b/><w:sz w:val="24"/></w:rPr><w:t>1.1.1 安全边界</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr>
        <w:pBdr><w:left w:val="single" w:sz="24" w:color="1D4ED8"/></w:pBdr>
        <w:shd w:val="clear" w:fill="EFF6FF"/>
      </w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="楷体"/><w:sz w:val="20"/></w:rPr><w:t>注意：所有外部输入压缩包必须校验路径穿越与解压大小上限。</w:t></w:r>
    </w:p>
    <w:tbl>
      <w:tblPr>
        <w:tblBorders>
          <w:top w:val="single" w:sz="4" w:color="94A3B8"/>
          <w:left w:val="single" w:sz="4" w:color="94A3B8"/>
          <w:bottom w:val="single" w:sz="4" w:color="94A3B8"/>
          <w:right w:val="single" w:sz="4" w:color="94A3B8"/>
          <w:insideH w:val="single" w:sz="4" w:color="94A3B8"/>
          <w:insideV w:val="single" w:sz="4" w:color="94A3B8"/>
        </w:tblBorders>
      </w:tblPr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>项</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>值</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>上限</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>64MB</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:sectPr>
      <w:footerReference w:type="default" r:id="rId2"/>
      <w:pgSz w:w="11906" w:h="16838"/>
    </w:sectPr>
  </w:body>
</w:document>"#;

        let path = tmp_dir.join("edge_cases.docx");
        write_synthetic_docx(
            &path,
            &[
                ("word/_rels/document.xml.rels", rels_xml),
                ("word/styles.xml", styles_xml),
                ("word/footer1.xml", ftr_simple),
                ("word/document.xml", doc_xml),
            ],
        );

        let analysis = analyze_docx_styles(path.to_str().unwrap(), sample_gbt9704_style())
            .expect("edge analysis failed");
        assert!(analysis.profile.numbering.enabled);
        assert_eq!(analysis.profile.numbering.h1_pattern, "{n1}. ");
        assert_eq!(analysis.profile.numbering.h2_pattern, "{n1}.{n2} ");
        assert_eq!(analysis.profile.numbering.h3_pattern, "{n1}.{n2}.{n3} ");
        assert_eq!(analysis.profile.numbering.h4_pattern, "");
        assert_eq!(analysis.profile.header_footer.page_number_format, "plain");
        assert_eq!(analysis.profile.header_footer.page_number_align, "center");
        assert_eq!(analysis.profile.table.style, "grid");
        assert_eq!(analysis.profile.table.border_color, "#94A3B8");
        assert!(analysis.warnings.iter().any(|w| w.contains("theme1.xml")));

        let imported = import_docx_to_ast(path.to_str().unwrap(), "modern-report")
            .expect("edge import failed");
        let imported2 = import_docx_to_ast(path.to_str().unwrap(), "modern-report")
            .expect("second import failed");
        // Verify deterministic short IDs across repeated imports
        let ids1: Vec<&str> = imported
            .blocks
            .iter()
            .map(|b| match b {
                DocBlock::Title { id, .. }
                | DocBlock::Subtitle { id, .. }
                | DocBlock::Heading { id, .. }
                | DocBlock::Paragraph { id, .. }
                | DocBlock::Quote { id, .. }
                | DocBlock::Table { id, .. }
                | DocBlock::Image { id, .. }
                | DocBlock::List { id, .. }
                | DocBlock::CodeBlock { id, .. }
                | DocBlock::Divider { id, .. }
                | DocBlock::PageBreak { id, .. }
                | DocBlock::Toc { id, .. }
                | DocBlock::SectionBreak { id, .. } => id.as_str(),
            })
            .collect();
        let ids2: Vec<&str> = imported2
            .blocks
            .iter()
            .map(|b| match b {
                DocBlock::Title { id, .. }
                | DocBlock::Subtitle { id, .. }
                | DocBlock::Heading { id, .. }
                | DocBlock::Paragraph { id, .. }
                | DocBlock::Quote { id, .. }
                | DocBlock::Table { id, .. }
                | DocBlock::Image { id, .. }
                | DocBlock::List { id, .. }
                | DocBlock::CodeBlock { id, .. }
                | DocBlock::Divider { id, .. }
                | DocBlock::PageBreak { id, .. }
                | DocBlock::Toc { id, .. }
                | DocBlock::SectionBreak { id, .. } => id.as_str(),
            })
            .collect();
        assert_eq!(ids1, ids2);
        assert_eq!(
            ids1,
            vec!["ttl1", "sub1", "s1", "s2", "p1", "s3", "q1", "t1"]
        );
        assert!(imported
            .blocks
            .iter()
            .any(|b| matches!(b, DocBlock::Title { text, .. } if text == "系统架构设计说明书")));
        assert!(imported
            .blocks
            .iter()
            .any(|b| matches!(b, DocBlock::Subtitle { text, .. } if text == "技术评审版 V1.0")));
        assert!(imported.blocks.iter().any(|b| matches!(b, DocBlock::Heading { level: 1, num_prefix, numbered, text, .. } if num_prefix.as_deref() == Some("1. ") && *numbered == Some(true) && text == "总体架构")));
        assert!(imported.blocks.iter().any(|b| matches!(b, DocBlock::Heading { level: 2, num_prefix, numbered, text, .. } if num_prefix.as_deref() == Some("1.1 ") && *numbered == Some(true) && text == "核心组件")));
        assert!(imported.blocks.iter().any(|b| matches!(b, DocBlock::Heading { level: 3, num_prefix, numbered, text, .. } if num_prefix.as_deref() == Some("1.1.1 ") && *numbered == Some(true) && text == "安全边界")));
        assert!(imported
            .blocks
            .iter()
            .any(|b| matches!(b, DocBlock::Quote { text, .. } if text.contains("路径穿越"))));

        // Deleted tracked-change text must NOT appear in imported AST or extracted text
        let extracted = extract_docx_text(path.to_str().unwrap()).expect("extract text failed");
        assert!(!extracted.contains("已删除的旧描述"));
        assert!(extracted.contains("支持本地零依赖编译"));

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_image_budget_isolation_emf_svg_placeholders_merged_table_and_unnumbered_flag() {
        let tmp_dir = std::env::temp_dir().join("onedoc_inspector_review_fixes_test");
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let path = tmp_dir.join("budget_emf_svg_merged.docx");

        // Test split_numbering_prefix structured extraction
        let (_, p1, t1) = split_numbering_prefix("一、总体要求").expect("split zh dunhao");
        assert_eq!(p1, "一、");
        assert_eq!(t1, "总体要求");
        let (_, p2, t2) = split_numbering_prefix("1.1 核心组件").expect("split multi2");
        assert_eq!(p2, "1.1 ");
        assert_eq!(t2, "核心组件");
        assert!(split_numbering_prefix("2024年工作总结").is_none());

        let rels_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rImgUnused" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/unused_huge.png"/>
  <Relationship Id="rImgHuge" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/huge_ref.png"/>
  <Relationship Id="rImgOk" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/ok.png"/>
  <Relationship Id="rImgEmf" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/diagram.emf"/>
  <Relationship Id="rImgSvg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/icon.svg"/>
</Relationships>"#;

        // Unnumbered headings -> numbering.enabled MUST be false!
        // Contains 4 referenced images (huge, ok PNG, EMF, SVG) + 1 merged-cell table
        let doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:jc w:val="center"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="40"/></w:rPr><w:t>无编号产品方案</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="30"/></w:rPr><w:t>背景与目标</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="22"/></w:rPr><w:t>本方案重点验证大图预算隔离、EMF/SVG 安全占位与合并单元格列数归一化处理能力。</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:drawing><wp:inline><wp:docPr id="1" name="Huge" descr="超大图纸"/><a:blip r:embed="rImgHuge"/></wp:inline></w:drawing></w:r>
    </w:p>
    <w:p>
      <w:r><w:drawing><wp:inline><wp:docPr id="2" name="Ok" descr="正常截图"/><a:blip r:embed="rImgOk"/></wp:inline></w:drawing></w:r>
    </w:p>
    <w:p>
      <w:r><w:drawing><wp:inline><wp:docPr id="3" name="Visio" descr="流程图"/><a:blip r:embed="rImgEmf"/></wp:inline></w:drawing></w:r>
    </w:p>
    <w:p>
      <w:r><w:drawing><wp:inline><wp:docPr id="4" name="Icon" descr="矢量图标"/><a:blip r:embed="rImgSvg"/></wp:inline></w:drawing></w:r>
    </w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>阶段</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>负责人</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>备注</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>跨两列汇总</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>完成</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>二期</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>研发组</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>"#;

        let png_1x1 = STANDARD
            .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
            .unwrap();
        // 25MB zero-padded fake PNG (exceeds 24MB single-image limit, compresses to ~25KB in zip)
        let mut huge_png = vec![0u8; 25 * 1024 * 1024];
        huge_png[..8].copy_from_slice(b"\x89PNG\r\n\x1a\n");
        let mut emf_bytes = vec![0u8; 48];
        emf_bytes[0..4].copy_from_slice(b"\x01\x00\x00\x00");
        emf_bytes[40..44].copy_from_slice(b" EMF");
        let svg_bytes =
            b"<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>";

        {
            let file = File::create(&path).unwrap();
            let mut zip = ZipWriter::new(file);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            zip.start_file("word/_rels/document.xml.rels", opts)
                .unwrap();
            zip.write_all(rels_xml.as_bytes()).unwrap();
            zip.start_file("word/document.xml", opts).unwrap();
            zip.write_all(doc_xml.as_bytes()).unwrap();
            zip.start_file("word/media/unused_huge.png", opts).unwrap();
            zip.write_all(&huge_png).unwrap();
            zip.start_file("word/media/huge_ref.png", opts).unwrap();
            zip.write_all(&huge_png).unwrap();
            zip.start_file("word/media/ok.png", opts).unwrap();
            zip.write_all(&png_1x1).unwrap();
            zip.start_file("word/media/diagram.emf", opts).unwrap();
            zip.write_all(&emf_bytes).unwrap();
            zip.start_file("word/media/icon.svg", opts).unwrap();
            zip.write_all(svg_bytes).unwrap();
            zip.finish().unwrap();
        }

        let path_str = path.to_str().unwrap();

        // 1. Style analysis succeeds, numbering.enabled == false (no numbering prefixes),
        //    and warnings surface EMF, SVG, oversized image, and merged table!
        let analysis =
            analyze_docx_styles(path_str, sample_gbt9704_style()).expect("analysis should succeed");
        assert!(!analysis.profile.numbering.enabled);
        assert!(analysis.warnings.iter().any(|w| w.contains("EMF/WMF")));
        assert!(analysis.warnings.iter().any(|w| w.contains("SVG")));
        assert!(analysis.warnings.iter().any(|w| w.contains("24MB")));
        assert!(analysis.warnings.iter().any(|w| w.contains("合并单元格")));

        // 2. AST import succeeds despite >50MB of images in zip; XML was parsed first!
        let imported = import_docx_to_ast(path_str, "modern-report")
            .expect("import should not fail on huge images");
        let imgs: Vec<(&str, &str, Option<&str>)> = imported
            .blocks
            .iter()
            .filter_map(|b| match b {
                DocBlock::Image { id, src, alt, .. } => {
                    Some((id.as_str(), src.as_str(), alt.as_deref()))
                }
                _ => None,
            })
            .collect();
        assert_eq!(imgs.len(), 4);
        assert_eq!(imgs[0].0, "img1");
        assert_eq!(imgs[0].1, "");
        assert!(imgs[0].2.unwrap_or("").contains("图片过大未导入"));

        assert_eq!(imgs[1].0, "img2");
        assert!(imgs[1].1.starts_with("data:image/png;base64,"));

        assert_eq!(imgs[2].0, "img3");
        assert_eq!(imgs[2].1, "");
        assert!(imgs[2].2.unwrap_or("").contains("EMF/WMF"));

        assert_eq!(imgs[3].0, "img4");
        assert_eq!(imgs[3].1, "");
        assert!(imgs[3].2.unwrap_or("").contains("SVG"));

        // 3. Merged table normalized to 3 columns (gridSpan=2 expanded, short vMerge row padded)
        let tbl = imported
            .blocks
            .iter()
            .find_map(|b| match b {
                DocBlock::Table { headers, rows, .. } => Some((headers, rows)),
                _ => None,
            })
            .expect("should import table");
        assert_eq!(tbl.0, &vec!["阶段", "负责人", "备注"]);
        assert_eq!(tbl.1.len(), 2);
        assert_eq!(tbl.1[0], vec!["跨两列汇总", "", "完成"]);
        assert_eq!(tbl.1[1], vec!["二期", "研发组", ""]);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_auto_color_overrides_parent_blue_and_theme_shade_precedence() {
        let tmp_dir = std::env::temp_dir().join("onedoc_inspector_auto_theme_test");
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();

        let rels_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>
</Relationships>"#;

        let theme_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office">
  <a:themeElements>
    <a:clrScheme name="Office">
      <a:dk1><a:srgbClr val="000000"/></a:dk1>
      <a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
      <a:accent1><a:srgbClr val="C0504D"/></a:accent1>
      <a:accent2><a:srgbClr val="2F5496"/></a:accent2>
    </a:clrScheme>
    <a:fontScheme name="Office">
      <a:majorFont><a:latin typeface="Calibri"/><a:ea typeface="黑体"/></a:majorFont>
      <a:minorFont><a:latin typeface="Calibri"/><a:ea typeface="宋体"/></a:minorFont>
    </a:fontScheme>
  </a:themeElements>
</a:theme>"#;

        // Heading1 uses themeColor="accent1" + themeShade="BF" (stale w:val="000000" must NOT win)
        // Heading2 is basedOn HeadingBlue (#2F5496) and overrides with w:val="auto" -> must become #000000!
        // Heading3 is blue (#2F5496) on style, overridden at run level with w:val="auto" -> must become #000000!
        let styles_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/><w:color w:val="auto"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="32"/><w:color w:val="000000" w:themeColor="accent1" w:themeShade="BF"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="ParentBlue">
    <w:name w:val="ParentBlue"/>
    <w:basedOn w:val="Normal"/>
    <w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="28"/><w:color w:val="2F5496"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:basedOn w:val="ParentBlue"/>
    <w:rPr><w:color w:val="auto"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading3">
    <w:name w:val="heading 3"/>
    <w:basedOn w:val="Normal"/>
    <w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="24"/><w:color w:val="2F5496"/></w:rPr>
  </w:style>
</w:styles>"#;

        let doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>一、主题深红标题</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>（一）样式auto覆盖父级蓝</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Heading3"/></w:pPr><w:r><w:rPr><w:color w:val="auto"/></w:rPr><w:t>1. run级别auto覆盖父级蓝</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:t>正文内容段，用于验证常规背景下 auto 结算为纯黑色。</w:t></w:r></w:p>
    <w:p>
      <w:pPr><w:pBdr><w:left w:val="single" w:sz="24" w:color="1D4ED8"/></w:pBdr><w:shd w:val="clear" w:fill="1E3A8A"/></w:pPr>
      <w:r><w:rPr><w:color w:val="auto"/></w:rPr><w:t>深色底纹引文里的自动颜色应当变为白色</w:t></w:r>
    </w:p>
    <w:tbl>
      <w:tr>
        <w:trPr><w:tblHeader/></w:trPr>
        <w:tc>
          <w:tcPr><w:shd w:val="clear" w:fill="1E3A8A"/></w:tcPr>
          <w:p><w:r><w:rPr><w:b/><w:color w:val="auto"/></w:rPr><w:t>深蓝表头</w:t></w:r></w:p>
        </w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:rPr><w:color w:val="auto"/></w:rPr><w:t>浅底单元格</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>"#;

        let path = tmp_dir.join("auto_theme.docx");
        write_synthetic_docx(
            &path,
            &[
                ("word/_rels/document.xml.rels", rels_xml),
                ("word/theme/theme1.xml", theme_xml),
                ("word/styles.xml", styles_xml),
                ("word/document.xml", doc_xml),
            ],
        );

        let analysis = analyze_docx_styles(path.to_str().unwrap(), sample_gbt9704_style())
            .expect("analyze failed");
        // accent1 (#C0504D) + themeShade="BF" (191/255) -> ~#943634 (must NOT fall back to w:val="000000")
        assert!(
            is_chromatic_color(&analysis.profile.typography.h1.color),
            "H1 should resolve themeColor+themeShade, got {}",
            analysis.profile.typography.h1.color
        );
        assert_ne!(analysis.profile.typography.h1.color, "#000000");
        assert_eq!(analysis.profile.typography.h2.color, "#000000");
        assert_eq!(analysis.profile.typography.h3.color, "#000000");
        assert_eq!(analysis.profile.typography.body.color, "#000000");
        assert_eq!(analysis.profile.typography.quote.color, "#FFFFFF");
        assert_eq!(analysis.profile.typography.table_header.color, "#FFFFFF");
        assert_eq!(analysis.profile.typography.table_cell.color, "#000000");

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_unobserved_headings_never_turn_blue_and_sync_primary_color() {
        let tmp_dir = std::env::temp_dir().join("onedoc_inspector_unobserved_headings_test");
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();

        let rels_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>"#;

        // Unused Word built-in Heading1..4 in styles.xml are all blue (#2F5496 / #1F3763)
        let styles_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/><w:color w:val="000000"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:rPr><w:color w:val="2F5496"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:rPr><w:color w:val="2F5496"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading3">
    <w:name w:val="heading 3"/>
    <w:rPr><w:color w:val="1F3763"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading4">
    <w:name w:val="heading 4"/>
    <w:rPr><w:color w:val="2F5496"/></w:rPr>
  </w:style>
</w:styles>"#;

        // Document body only uses Normal + direct formatting for H1 (#000000) and H2 (#111111); H3 & H4 are absent!
        let doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="32"/></w:rPr><w:t>一、总体目标</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:rPr><w:rFonts w:eastAsia="楷体"/><w:b/><w:sz w:val="28"/><w:color w:val="111111"/></w:rPr><w:t>（一）实施路径</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:t>这是一段纯黑正文内容，用于验证未出现的三四级标题不会回落成蓝色。</w:t></w:r></w:p>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>"#;

        let path = tmp_dir.join("h1_h2_only.docx");
        write_synthetic_docx(
            &path,
            &[
                ("word/_rels/document.xml.rels", rels_xml),
                ("word/styles.xml", styles_xml),
                ("word/document.xml", doc_xml),
            ],
        );

        // Give base_profile preset blues (like modern-report)
        let mut base = sample_gbt9704_style();
        base.colors.primary = "#1D4ED8".to_string();
        base.typography.h1.color = "#1E3A8A".to_string();
        base.typography.h2.color = "#1E293B".to_string();
        base.typography.h3.color = "#2563EB".to_string();
        base.typography.h4.color = "#3B82F6".to_string();

        let analysis =
            analyze_docx_styles(path.to_str().unwrap(), base.clone()).expect("analyze failed");
        assert_eq!(analysis.profile.typography.h1.color, "#000000");
        assert_eq!(analysis.profile.typography.h2.color, "#111111");
        assert_eq!(analysis.profile.typography.h3.color, "#111111");
        assert_eq!(analysis.profile.typography.h4.color, "#111111");
        assert_eq!(analysis.profile.colors.primary, "#000000");
        assert!(analysis
            .summary
            .iter()
            .any(|s| s.contains("未观测标题层级颜色继承")
                && s.contains("H3、H4")
                && s.contains("H2")));

        // Body-only document (zero headings observed) -> H1..H4 fall back to body color & primary syncs
        let body_only_doc = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:t>只有纯黑正文的文档，没有出现任何标题样式或直接格式标题。</w:t></w:r></w:p>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>"#;
        let body_path = tmp_dir.join("body_only.docx");
        write_synthetic_docx(
            &body_path,
            &[
                ("word/_rels/document.xml.rels", rels_xml),
                ("word/styles.xml", styles_xml),
                ("word/document.xml", body_only_doc),
            ],
        );
        let body_analysis = analyze_docx_styles(body_path.to_str().unwrap(), base)
            .expect("body-only analyze failed");
        assert_eq!(body_analysis.profile.typography.h1.color, "#000000");
        assert_eq!(body_analysis.profile.typography.h2.color, "#000000");
        assert_eq!(body_analysis.profile.typography.h3.color, "#000000");
        assert_eq!(body_analysis.profile.typography.h4.color, "#000000");
        assert_eq!(body_analysis.profile.colors.primary, "#000000");
        assert!(body_analysis
            .summary
            .iter()
            .any(|s| s.contains("未观测标题层级颜色继承") && s.contains("正文")));

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_import_delta_only_cleanup_align_color_and_numbered_headings() {
        let tmp_dir = std::env::temp_dir().join("onedoc_inspector_delta_cleanup_test");
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();

        let rels_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/ok.png"/>
</Relationships>"#;

        let doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:jc w:val="left"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="32"/></w:rPr><w:t>摘要</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:jc w:val="left"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="32"/></w:rPr><w:t>1. 总体方案</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:jc w:val="left"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="楷体"/><w:b/><w:sz w:val="28"/></w:rPr><w:t>1.1 技术架构</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:jc w:val="both"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/><w:color w:val="000000"/></w:rPr><w:t>普通黑字，</w:t></w:r>
      <w:r><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/><w:color w:val="1E293B"/></w:rPr><w:t>近黑文字，</w:t></w:r>
      <w:r><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/><w:color w:val="CC0000"/></w:rPr><w:t>重点红字</w:t></w:r>
      <w:r><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/><w:color w:val="000000"/></w:rPr><w:t>。</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:jc w:val="both"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/><w:color w:val="000000"/></w:rPr><w:t>第二段同样是两端对齐，包含足够的文本长度以稳定聚类为正文角色。</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:jc w:val="right"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="21"/><w:color w:val="000000"/></w:rPr><w:t>2026年11月29日</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:jc w:val="center"/></w:pPr>
      <w:r><w:drawing><wp:inline><wp:docPr id="1" name="Img1"/><a:blip r:embed="rImg"/></wp:inline></w:drawing></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:jc w:val="right"/></w:pPr>
      <w:r><w:drawing><wp:inline><wp:docPr id="2" name="Img2"/><a:blip r:embed="rImg"/></wp:inline></w:drawing></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:jc w:val="left"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="32"/></w:rPr><w:t>参考文献</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:jc w:val="center"/></w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="黑体"/><w:sz w:val="19"/><w:color w:val="000000"/></w:rPr><w:t>图1 独立题注</w:t></w:r>
    </w:p>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>
  </w:body>
</w:document>"#;

        let png_1x1 = STANDARD
            .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
            .unwrap();
        let path = tmp_dir.join("delta_cleanup.docx");
        {
            let file = File::create(&path).unwrap();
            let mut zip = ZipWriter::new(file);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            zip.start_file("word/_rels/document.xml.rels", opts)
                .unwrap();
            zip.write_all(rels_xml.as_bytes()).unwrap();
            zip.start_file("word/document.xml", opts).unwrap();
            zip.write_all(doc_xml.as_bytes()).unwrap();
            zip.start_file("word/media/ok.png", opts).unwrap();
            zip.write_all(&png_1x1).unwrap();
            zip.finish().unwrap();
        }

        let imported =
            import_docx_to_ast(path.to_str().unwrap(), "modern-report").expect("import failed");

        // 1. Headings preserve raw num_prefix + numbered=Some(true) (TS handles template-side cleanup);
        // unnumbered titles without source numbering get numbered=Some(false); IDs use "s" prefix.
        assert!(imported.blocks.iter().any(|b| matches!(
            b,
            DocBlock::Heading { id, level: 1, text, num_prefix: None, numbered: Some(false), .. }
                if id == "s1" && text == "摘要"
        )));
        assert!(imported.blocks.iter().any(|b| matches!(
            b,
            DocBlock::Heading { id, level: 1, text, num_prefix, numbered, .. }
                if id == "s2" && num_prefix.as_deref() == Some("1. ") && *numbered == Some(true) && text == "总体方案"
        )));
        assert!(imported.blocks.iter().any(|b| matches!(
            b,
            DocBlock::Heading { id, level: 2, text, num_prefix, numbered, .. }
                if id == "s3" && num_prefix.as_deref() == Some("1.1 ") && *numbered == Some(true) && text == "技术架构"
        )));
        assert!(imported.blocks.iter().any(|b| matches!(
            b,
            DocBlock::Heading { id, level: 1, text, num_prefix: None, numbered: Some(false), .. }
                if id == "s4" && text == "参考文献"
        )));

        // 2. Body paragraph matching spec.align ("justify") has align = None; deviating right-align kept
        let body_p = imported
            .blocks
            .iter()
            .find_map(|b| match b {
                DocBlock::Paragraph { runs, align, .. }
                    if runs.iter().any(|r| r.text.contains("重点红字")) =>
                {
                    Some((runs, align))
                }
                _ => None,
            })
            .expect("should find body paragraph");
        assert_eq!(*body_p.1, None);
        // Black/near-black runs stripped to color = None (and coalesced); chromatic #CC0000 preserved!
        assert_eq!(body_p.0.len(), 3);
        assert_eq!(body_p.0[0].text, "普通黑字，近黑文字，");
        assert_eq!(body_p.0[0].color, None);
        assert_eq!(body_p.0[1].text, "重点红字");
        assert_eq!(body_p.0[1].color.as_deref(), Some("#CC0000"));
        assert_eq!(body_p.0[2].text, "。");
        assert_eq!(body_p.0[2].color, None);

        let date_p = imported
            .blocks
            .iter()
            .find_map(|b| match b {
                DocBlock::Paragraph { runs, align, .. }
                    if runs.iter().any(|r| r.text.contains("2026年11月29日")) =>
                {
                    Some(align)
                }
                _ => None,
            })
            .expect("should find right-aligned date paragraph");
        assert_eq!(date_p.as_deref(), Some("right"));

        // 3. Images: center -> None, right -> Some("right")
        let img_aligns: Vec<Option<&str>> = imported
            .blocks
            .iter()
            .filter_map(|b| match b {
                DocBlock::Image { align, .. } => Some(align.as_deref()),
                _ => None,
            })
            .collect();
        assert_eq!(img_aligns, vec![None, Some("right")]);

        // 4. Standalone caption with default center align -> align = None, black run color = None
        let cap_p = imported
            .blocks
            .iter()
            .find_map(|b| match b {
                DocBlock::Paragraph { runs, align, .. }
                    if runs.iter().any(|r| r.text.contains("图1 独立题注")) =>
                {
                    Some((runs, align))
                }
                _ => None,
            })
            .expect("should find standalone caption paragraph");
        assert_eq!(*cap_p.1, None);
        assert_eq!(cap_p.0[0].color, None);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
}
