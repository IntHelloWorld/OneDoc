use super::super::theme::ThemeInfo;
use super::xml::attr;
use crate::models::SourceFormatProperty;
use crate::ooxml::color::normalize_hex_color;
use quick_xml::events::BytesStart;
use std::collections::HashMap;

pub(super) const RUN_KEYS: [&str; 6] = ["fontZh", "fontEn", "sizePt", "bold", "italic", "color"];
pub(super) const PARAGRAPH_KEYS: [&str; 23] = [
    "align",
    "firstLineIndentChars",
    "firstLineIndent",
    "leftIndent",
    "rightIndent",
    "hangingIndent",
    "lineSpacingRule",
    "lineSpacingValue",
    "spaceBeforePt",
    "spaceAfterPt",
    "spaceBeforeLines",
    "spaceAfterLines",
    "keepWithNext",
    "keepLines",
    "pageBreakBefore",
    "widowControl",
    "snapToGrid",
    "gridType",
    "gridLinePitch",
    "numId",
    "ilvl",
    "numFormat",
    "numText",
];

pub(super) type Values = HashMap<&'static str, SourceFormatProperty>;

pub(super) fn missing(key: &str, why: &str) -> SourceFormatProperty {
    SourceFormatProperty {
        key: key.to_string(),
        status: "unknown".into(),
        raw: None,
        unit: None,
        origin: None,
        style_id: None,
        theme_ref: None,
        reason: Some(why.into()),
    }
}

pub(super) fn on_off(value: &str) -> Option<bool> {
    match value {
        "1" | "true" | "on" => Some(true),
        "0" | "false" | "off" => Some(false),
        _ => None,
    }
}

/// Each source layer keeps native strings until the final line rule and
/// attributes are known. Never round or apply a template preset here.
#[derive(Default)]
pub(super) struct Layer {
    pub origin: &'static str,
    pub style_id: Option<String>,
    pub values: Values,
    spacing_seen: bool,
}

impl Layer {
    pub fn new(origin: &'static str, id: Option<&str>) -> Self {
        Self {
            origin,
            style_id: id.map(String::from),
            values: Values::new(),
            spacing_seen: false,
        }
    }

    pub fn set(
        &mut self,
        key: &'static str,
        raw: Option<String>,
        unit: Option<&str>,
    ) -> &mut SourceFormatProperty {
        let mut value = missing(key, "属性值缺失或无法识别");
        value.origin = Some(self.origin.into());
        value.style_id = self.style_id.clone();
        value.unit = unit.map(String::from);
        if let Some(raw) = raw.filter(|s| !s.trim().is_empty()) {
            let valid = match unit {
                Some("twip" | "hundredthChar" | "hundredthLine" | "line240") => {
                    raw.parse::<i64>().is_ok()
                }
                Some("halfPoint") => raw.parse::<u32>().is_ok_and(|n| n > 0),
                _ if key == "lineSpacingRule" => {
                    matches!(raw.as_str(), "exact" | "atLeast" | "auto")
                }
                _ if key == "lineSpacingValue" => raw.parse::<i64>().is_ok(),
                _ if key == "numId" => raw.parse::<u32>().is_ok(),
                _ if key == "ilvl" => raw.parse::<u8>().is_ok_and(|n| n <= 8),
                _ => true,
            };
            if valid {
                value.status = "known".into();
                value.reason = None;
            } else {
                value.reason = Some(format!("无法识别原值 {raw}"));
            }
            value.raw = Some(raw);
        }
        self.values.insert(key, value);
        self.values.get_mut(key).expect("property inserted above")
    }

    fn read_flag(&mut self, key: &'static str, e: &BytesStart<'_>) {
        let raw = attr(e, "val").map_or(Some(true), |s| on_off(&s));
        self.set(key, raw.map(|v| v.to_string()), Some("boolean"));
    }

    fn read_font(
        &mut self,
        key: &'static str,
        direct: &str,
        reference: &str,
        e: &BytesStart<'_>,
        theme: &ThemeInfo,
    ) {
        let name = attr(e, direct);
        // In a single rFonts element a theme reference supersedes a cached
        // literal face. At higher cascade layers, a direct face wins normally.
        let token = attr(e, reference).or_else(|| name.clone().filter(|s| s.starts_with('+')));
        if let Some(token) = token {
            let resolved = match token.trim_start_matches('+').to_ascii_lowercase().as_str() {
                "majoreastasia" | "minoreastasia" => theme.resolve_zh_theme(&token),
                "majorascii" | "minorascii" | "majorhansi" | "minorhansi" => {
                    theme.resolve_en_theme(&token)
                }
                _ => None,
            };
            let property = self.set(key, resolved, None);
            if property.raw.is_none() {
                property.reason = Some(if !theme.loaded {
                    format!("范文缺少字体主题，无法解析 {token}")
                } else if token.to_ascii_lowercase().ends_with("eastasia") {
                    format!("{token} 无法匹配唯一的东亚字体，请检查主题语言和字体表")
                } else {
                    format!("主题中未能确定字体 {token}")
                });
            }
            property.theme_ref = Some(token);
        } else if name.is_some() {
            self.set(key, name, None);
        }
    }

    pub fn run(&mut self, tag: &str, e: &BytesStart<'_>, theme: &ThemeInfo) {
        match tag {
            "highlight" => {
                let value = (!self.values.contains_key("highlight"))
                    .then(|| attr(e, "val"))
                    .flatten();
                self.set("highlight", value, None);
            }
            "rFonts" => {
                self.read_font("fontZh", "eastAsia", "eastAsiaTheme", e, theme);
                // Keep the two Latin slots independent through every cascade layer.
                self.read_font("fontEn", "ascii", "asciiTheme", e, theme);
                self.read_font("hAnsi", "hAnsi", "hAnsiTheme", e, theme);
            }
            "sz" => {
                self.set("sizePt", attr(e, "val"), Some("halfPoint"));
            }
            "b" | "bCs" | "i" | "iCs" => {
                let key = match tag {
                    "b" => "bold",
                    "bCs" => "boldCs",
                    "i" => "italic",
                    _ => "italicCs",
                };
                if self.values.contains_key(key) {
                    self.set(key, None, Some("boolean"));
                } else {
                    self.read_flag(key, e);
                }
            }
            "color" => {
                if let Some(reference) = attr(e, "themeColor") {
                    let color = theme.resolve_theme_color_with_mod(
                        &reference,
                        attr(e, "themeShade").as_deref(),
                        attr(e, "themeTint").as_deref(),
                    );
                    let property = self.set("color", color, None);
                    if property.raw.is_none() {
                        property.reason = Some(format!("主题中未能确定颜色 {reference}"));
                    }
                    property.theme_ref = Some(reference);
                } else {
                    let color = attr(e, "val").and_then(|s| {
                        if s == "auto" {
                            Some(s)
                        } else {
                            normalize_hex_color(&s)
                        }
                    });
                    let property = self.set("color", color, None);
                    if property.raw.as_deref() == Some("auto") {
                        property.reason = Some("自动颜色由 Word 根据背景确定".into());
                    }
                }
            }
            "snapToGrid" => self.read_flag("runGrid", e),
            _ => {}
        }
    }

    // The XML scanner checked attributes and escapes. Only qualified Word
    // attributes can supply measurements. Mark a bad layer for conversion
    // without making an unrelated, unused style block the whole import.
    fn read_spacing(&mut self, e: &BytesStart<'_>) {
        let mut invalid = self.spacing_seen || e.name().as_ref() != b"w:spacing";
        self.spacing_seen = true;
        for attribute in e.attributes() {
            let a = attribute.expect("scan validates XML attributes");
            let raw = a
                .unescape_value()
                .expect("scan validates XML attribute escapes");
            let (key, unit) = match a.key.as_ref() {
                b"w:before" => ("spaceBeforePt", Some("twip")),
                b"w:after" => ("spaceAfterPt", Some("twip")),
                b"w:beforeLines" => ("spaceBeforeLines", Some("hundredthLine")),
                b"w:afterLines" => ("spaceAfterLines", Some("hundredthLine")),
                b"w:line" => ("lineSpacingValue", None),
                b"w:lineRule" => {
                    self.set("lineSpacingRule", Some(raw.into_owned()), None);
                    continue;
                }
                b"w:beforeAutospacing" | b"w:afterAutospacing" => {
                    let key = if a.key.as_ref() == b"w:beforeAutospacing" {
                        "autoBefore"
                    } else {
                        "autoAfter"
                    };
                    let flag = on_off(&raw);
                    invalid |= flag.is_none();
                    self.set(key, flag.map(|v| v.to_string()), Some("boolean"));
                    continue;
                }
                b"xmlns:w" if raw == crate::ooxml::spec::W_NS => continue,
                _ => {
                    invalid = true;
                    continue;
                }
            };
            invalid |= raw.is_empty() || !raw.bytes().all(|b| b.is_ascii_digit());
            self.set(key, Some(raw.into_owned()), unit);
        }
        if invalid {
            self.set("invalidSpacing", None, None);
        }
    }

    pub fn paragraph(&mut self, tag: &str, e: &BytesStart<'_>) {
        match tag {
            "tabs" if self.origin != "paragraph" => {
                self.set("inheritedTabs", Some("true".into()), Some("boolean"));
            }
            "pBdr" if self.origin != "paragraph" => {
                self.set("inheritedBorders", Some("true".into()), Some("boolean"));
            }
            "jc" => {
                self.set("align", attr(e, "val"), None);
            }
            "keepNext" => self.read_flag("keepWithNext", e),
            "keepLines" => self.read_flag("keepLines", e),
            "pageBreakBefore" => self.read_flag("pageBreakBefore", e),
            "widowControl" => self.read_flag("widowControl", e),
            "snapToGrid" => self.read_flag("snapToGrid", e),
            "ind" => {
                for (name, key, unit) in [
                    ("left", "leftIndent", "twip"),
                    ("start", "leftIndent", "twip"),
                    ("right", "rightIndent", "twip"),
                    ("end", "rightIndent", "twip"),
                    ("leftChars", "leftIndent", "hundredthChar"),
                    ("startChars", "leftIndent", "hundredthChar"),
                    ("rightChars", "rightIndent", "hundredthChar"),
                    ("endChars", "rightIndent", "hundredthChar"),
                    ("hanging", "hangingIndent", "twip"),
                    ("hangingChars", "hangingIndent", "hundredthChar"),
                    ("firstLine", "firstLineIndent", "twip"),
                    ("firstLineChars", "firstLineIndentChars", "hundredthChar"),
                ] {
                    if let Some(raw) = attr(e, name) {
                        self.set(key, Some(raw), Some(unit));
                    }
                }
            }
            "spacing" => self.read_spacing(e),
            _ => {}
        }
    }

    pub fn num_pr(&mut self, tag: &str, e: &BytesStart<'_>) {
        match tag {
            "numId" => {
                self.set("numId", attr(e, "val"), None);
            }
            "ilvl" => {
                self.set("ilvl", attr(e, "val"), None);
            }
            _ => {}
        }
    }

    pub fn apply(&self, out: &mut Values) {
        let indent = ["firstLineIndent", "firstLineIndentChars", "hangingIndent"];
        if indent.iter().any(|key| self.values.contains_key(key)) {
            for key in indent {
                out.remove(key);
            }
        }
        // MS-OI29500 2.1.60: only nonzero line counts survive a later
        // twip-only override. A new line count starts a fresh pair.
        for (twips, lines) in [
            ("spaceBeforePt", "spaceBeforeLines"),
            ("spaceAfterPt", "spaceAfterLines"),
        ] {
            if self.values.contains_key(lines) {
                out.remove(twips);
            } else if self.values.contains_key(twips)
                && known(out, lines).and_then(|raw| raw.parse::<u16>().ok()) == Some(0)
            {
                out.remove(lines);
            }
        }
        for (&key, value) in &self.values {
            let mut next = value.clone();
            if self.style_id.is_some()
                && matches!(key, "bold" | "italic" | "boldCs" | "italicCs")
                && value.status == "known"
            {
                // Style switches toggle each script independently. Direct values are absolute.
                if value.raw.as_deref() == Some("false") {
                    continue;
                }
                if let Some(prior) = out.get(key) {
                    if prior.status == "unknown" {
                        next.status = "unknown".into();
                        next.raw = None;
                        next.reason = Some("样式开关依赖未确定的继承值".into());
                    } else if prior.raw.as_deref() == Some("true") {
                        next.raw = Some("false".into());
                        next.reason = Some("此样式反转了继承的开关值".into());
                    }
                }
            }
            out.insert(key, next);
        }
    }
}

pub(super) fn known<'a>(values: &'a Values, key: &str) -> Option<&'a str> {
    values
        .get(key)
        .filter(|p| p.status == "known")?
        .raw
        .as_deref()
}

pub(super) fn finalize_paragraph(values: &mut Values) {
    let unit = match known(values, "lineSpacingRule") {
        Some("exact" | "atLeast") => Some("twip"),
        Some("auto") => Some("line240"),
        _ => None,
    };
    if let Some(line) = values.get_mut("lineSpacingValue") {
        if let Some(unit) = unit {
            line.unit = Some(unit.into());
        } else {
            line.status = "unknown".into();
            line.reason = Some("未确定行距规则，无法判断原值单位".into());
        }
    }
    for (auto, points, lines) in [
        ("autoBefore", "spaceBeforePt", "spaceBeforeLines"),
        ("autoAfter", "spaceAfterPt", "spaceAfterLines"),
    ] {
        if known(values, auto) == Some("true") {
            for key in [points, lines] {
                let mut unknown = values[auto].clone();
                unknown.key = key.into();
                unknown.status = "unknown".into();
                unknown.raw = None;
                unknown.unit = None;
                unknown.reason = Some("已启用自动段距，由 Word 决定实际间距".into());
                values.insert(key, unknown);
            }
        } else if values.contains_key(lines) {
            if let Some(value) = values.get_mut(points) {
                value.reason = Some("同时设置了行数，Word 优先使用行数".into());
            }
        }
    }
    if values.contains_key("hangingIndent") {
        for key in ["firstLineIndent", "firstLineIndentChars"] {
            if let Some(value) = values.get_mut(key) {
                value.reason = Some("同时设置了悬挂缩进，首行缩进不生效".into());
            }
        }
    } else if values.contains_key("firstLineIndentChars") {
        if let Some(value) = values.get_mut("firstLineIndent") {
            value.reason = Some("同时指定了字符缩进，Word 优先使用字符数".into());
        }
    }
}

#[derive(Default)]
pub(super) struct LatinSlots {
    ascii: bool,
    high_ansi: bool,
}

impl LatinSlots {
    pub fn observe(&mut self, text: &str) {
        for ch in text.chars().filter(|ch| !ch.is_whitespace()) {
            if ch.is_ascii() {
                self.ascii = true;
            } else if matches!(ch, '\u{00c0}'..='\u{024f}' | '\u{1e00}'..='\u{1eff}' | '\u{a720}'..='\u{a7ff}' | '\u{ab30}'..='\u{ab6f}')
            {
                self.high_ansi = true;
            }
        }
    }

    // The UI has one Latin row. Resolve that projection only after applying
    // character styles and direct properties to the independent Word slots.
    pub fn project(&self, values: &mut Values) {
        let ascii = values.remove("fontEn");
        let high = values.remove("hAnsi");
        if ascii.is_none() && high.is_none() {
            return;
        }
        let mut result = match (self.ascii, self.high_ansi, ascii, high) {
            (true, false, Some(mut a), Some(h)) if a.raw != h.raw && a.status == "known" => {
                a.reason = Some(format!(
                    "本段文字使用 ASCII 字体，扩展拉丁字体为 {}",
                    h.raw.as_deref().unwrap_or("未知")
                ));
                a
            }
            (false, true, Some(a), Some(mut h)) if a.raw != h.raw && h.status == "known" => {
                h.reason = Some(format!(
                    "本段文字使用扩展拉丁字体，ASCII 字体为 {}",
                    a.raw.as_deref().unwrap_or("未知")
                ));
                h
            }
            (true, false, Some(a), _) | (false, true, _, Some(a)) => a,
            (true, _, None, _) => {
                missing("fontEn", "范文未指定 ASCII 字体，扩展拉丁字体不能代替它")
            }
            (_, true, _, None) => missing("fontEn", "范文未指定扩展拉丁字体，ASCII 字体不能代替它"),
            (_, _, Some(mut a), Some(h)) => {
                if a.status != "known" || h.status != "known" {
                    missing("fontEn", "无法同时确定 ASCII 和扩展拉丁字体")
                } else if a.raw != h.raw {
                    let mut mixed = missing(
                        "fontEn",
                        &format!(
                            "ASCII 和扩展拉丁字体不同，分别为 {} 和 {}",
                            a.raw.as_deref().unwrap(),
                            h.raw.as_deref().unwrap()
                        ),
                    );
                    mixed.status = "mixed".into();
                    mixed
                } else {
                    if a.origin != h.origin
                        || a.style_id != h.style_id
                        || a.theme_ref != h.theme_ref
                    {
                        a.origin = None;
                        a.style_id = None;
                        a.theme_ref = None;
                        a.reason = Some("ASCII 和扩展拉丁字体相同，来源不同".into());
                    }
                    a
                }
            }
            (_, _, Some(a), None) | (_, _, None, Some(a)) => a,
            (_, _, None, None) => unreachable!("both slots absent was handled above"),
        };
        result.key = "fontEn".into();
        values.insert("fontEn", result);
    }
}
