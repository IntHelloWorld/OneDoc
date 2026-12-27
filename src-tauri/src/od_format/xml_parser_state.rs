use super::span::{typography_key, SpanStyle};
use crate::common::image::{classify_safe_img_src, ImageSrcKind};
use crate::common::xml::is_safe_color_value;
use crate::models::{RunTypography, TextRun};
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use std::collections::{HashMap, HashSet};

/// Sanitize bare `&` outside CDATA blocks so forgiving XML inputs like `R&D` parse cleanly.
pub(super) fn sanitize_loose_ampersands(xml: &str) -> String {
    let bytes = xml.as_bytes();
    let mut out = String::with_capacity(xml.len());
    let mut i = 0usize;

    while i < bytes.len() {
        if xml[i..].starts_with("<![CDATA[") {
            if let Some(end_rel) = xml[i + 9..].find("]]>") {
                let end = i + 9 + end_rel + 3;
                out.push_str(&xml[i..end]);
                i = end;
                continue;
            } else {
                out.push_str(&xml[i..]);
                break;
            }
        }
        if bytes[i] == b'&' {
            let rest = &xml[i + 1..];
            if rest.starts_with("nbsp;") {
                out.push_str("&#160;");
                i += 6;
                continue;
            }
            let valid_entity = if let Some(semi) = rest.find(';') {
                let ent = &rest[..semi];
                if semi > 0 && semi <= 12 {
                    if let Some(hex) = ent.strip_prefix("#x").or_else(|| ent.strip_prefix("#X")) {
                        !hex.is_empty() && hex.bytes().all(|b| b.is_ascii_hexdigit())
                    } else if let Some(dec) = ent.strip_prefix('#') {
                        !dec.is_empty() && dec.bytes().all(|b| b.is_ascii_digit())
                    } else {
                        matches!(ent, "amp" | "lt" | "gt" | "quot" | "apos")
                    }
                } else {
                    false
                }
            } else {
                false
            };
            if valid_entity {
                out.push('&');
            } else {
                out.push_str("&amp;");
            }
            i += 1;
        } else {
            let ch = xml[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

pub(super) fn sanitize_img_src(raw: &str, warnings: &mut Vec<String>) -> String {
    match classify_safe_img_src(raw) {
        Ok(ImageSrcKind::Empty) => String::new(),
        Ok(ImageSrcKind::Asset(s))
        | Ok(ImageSrcKind::RasterDataUri(s))
        | Ok(ImageSrcKind::HttpUrl(s)) => s,
        Ok(ImageSrcKind::LegacyAsset(s)) => {
            warnings.push(format!(
                "检测到存量多段资产路径 ({s})，仅读侧兼容；规范写侧要求单段 assets/<filename>"
            ));
            s
        }
        Err(reason) => {
            warnings.push(reason);
            String::new()
        }
    }
}

#[derive(Default)]
pub(super) struct InlineRunBuilder {
    bold: usize,
    italic: usize,
    underline: usize,
    superscript: usize,
    code: usize,
    spans: Vec<SpanStyle>,
    runs: Vec<TextRun>,
}

impl InlineRunBuilder {
    pub(super) fn reset(&mut self) {
        self.bold = 0;
        self.italic = 0;
        self.underline = 0;
        self.superscript = 0;
        self.code = 0;
        self.spans.clear();
        self.runs.clear();
    }

    pub(super) fn push_equation(&mut self, text: String) -> Result<(), String> {
        self.runs.push(TextRun::equation(text)?);
        Ok(())
    }

    pub(super) fn push_text(&mut self, text: &str) {
        self.push_fragment(text, None);
    }

    pub(super) fn push_ref(&mut self, id: String) {
        self.push_fragment("\u{fffc}", Some(id));
    }

    fn push_fragment(&mut self, text: &str, field_ref: Option<String>) {
        if text.is_empty() {
            return;
        }
        let SpanStyle {
            color,
            typography,
            bold_reset,
            italic_reset,
        } = self.spans.last().cloned().unwrap_or_default();
        let mark = |depth: usize, reset: Option<usize>| match reset {
            Some(start) => Some(depth > start),
            None => (depth > 0).then_some(true),
        };
        let bold = mark(self.bold, bold_reset);
        let italic = mark(self.italic, italic_reset);
        let underline = if self.underline > 0 { Some(true) } else { None };
        let superscript = if self.superscript > 0 {
            Some(true)
        } else {
            None
        };
        let code = if self.code > 0 { Some(true) } else { None };

        if let Some(last) = self.runs.last_mut() {
            if last.math.is_none()
                && last.field_ref.is_none()
                && field_ref.is_none()
                && last.bold == bold
                && last.italic == italic
                && last.underline == underline
                && last.superscript == superscript
                && last.code == code
                && last.color == color
                && last.typography == typography
            {
                last.text.push_str(text);
                return;
            }
        }
        self.runs.push(TextRun {
            field_ref,
            math: None,
            text: text.to_string(),
            bold,
            italic,
            underline,
            superscript,
            code,
            color,
            typography,
        });
    }

    pub(super) fn enter_inline(
        &mut self,
        tag: &str,
        attrs: &HashMap<String, String>,
        typography: Option<Box<RunTypography>>,
        warnings: &mut Vec<String>,
    ) {
        match tag {
            "b" | "strong" => self.bold += 1,
            "i" | "em" => self.italic += 1,
            "u" => self.underline += 1,
            "sup" => self.superscript += 1,
            "code" => self.code += 1,
            "span" => {
                let col = match attrs.get("color") {
                    Some(raw) => {
                        let trimmed = raw.trim();
                        if is_safe_color_value(trimmed) {
                            Some(trimmed.to_string())
                        } else {
                            warnings.push(format!(
                                "已剥离不合法颜色值 color=\"{trimmed}\" (元素 <span>)"
                            ));
                            None
                        }
                    }
                    None => None,
                };
                let mut style = self.spans.last().cloned().unwrap_or_default();
                if attrs.contains_key("bold") {
                    style.bold_reset = Some(self.bold);
                }
                if attrs.contains_key("italic") {
                    style.italic_reset = Some(self.italic);
                }
                style.overlay(col, typography);
                self.spans.push(style);
            }
            "br" => self.push_text("\n"),
            "font" | "center" | "big" | "small" | "strike" | "s" | "mark" => {
                warnings.push(format!("已剥离禁用样式标签 <{tag}>"));
            }
            _ => {}
        }
    }

    pub(super) fn leave_inline(&mut self, tag: &str) {
        match tag {
            "b" | "strong" => self.bold = self.bold.saturating_sub(1),
            "i" | "em" => self.italic = self.italic.saturating_sub(1),
            "u" => self.underline = self.underline.saturating_sub(1),
            "sup" => self.superscript = self.superscript.saturating_sub(1),
            "code" => self.code = self.code.saturating_sub(1),
            "span" => {
                self.spans.pop();
            }
            _ => {}
        }
    }

    pub(super) fn take_runs(&mut self) -> Vec<TextRun> {
        let out = std::mem::take(&mut self.runs);
        self.reset();
        out
    }
}

pub(super) fn read_attrs(
    e: &BytesStart<'_>,
    tag: &str,
    warnings: &mut Vec<String>,
    depth: usize,
    in_table: bool,
) -> Result<HashMap<String, String>, String> {
    let mut map = HashMap::new();
    for attr in e.attributes() {
        let attr = attr.map_err(|err| format!("doc.xml 元素 <{tag}> 的属性无效：{err}"))?;
        let key = String::from_utf8_lossy(attr.key.as_ref()).to_string();
        if key.eq_ignore_ascii_case("data-repeat-rows") {
            if depth != 2
                || tag != "table"
                || key != "data-repeat-rows"
                || attr.value.contains(&b'<')
            {
                return Err("data-repeat-rows 仅可用于顶层表格".into());
            }
            let value = attr
                .unescape_value()
                .map_err(|e| format!("表格增行属性无效：{e}"))?;
            if map.insert(key, value.into_owned()).is_some() {
                return Err("表格增行属性重复".into());
            }
            continue;
        }
        if key.eq_ignore_ascii_case("artwork") {
            if depth != 2 || tag != "p" || attr.value.contains(&b'<') {
                return Err("artwork 仅可在顶层段落使用，属性值必须转义".into());
            }
            let value = attr
                .unescape_value()
                .map_err(|err| format!("静态绘图属性无效：{err}"))?;
            if map.insert("artwork".into(), value.into_owned()).is_some() {
                return Err("静态绘图属性重复".into());
            }
            continue;
        }
        if let Some(name) = super::picture::picture_key(&key) {
            if tag != "figure" || depth != 2 {
                return Err(format!("图片属性 {name} 仅可用于顶层 <figure>"));
            }
            if attr.value.contains(&b'<') {
                return Err(format!("图片属性 {name} 含有未转义的字符"));
            }
            let value = attr
                .unescape_value()
                .map_err(|e| format!("图片属性 {name} 无效：{e}"))?;
            if map.insert(name.into(), value.into_owned()).is_some() {
                return Err(format!("图片属性 {name} 重复"));
            }
            continue;
        }
        if let Some(name) = typography_key(&key) {
            let value = attr
                .unescape_value()
                .map_err(|e| format!("行内属性 {key} 无效：{e}"))?;
            if map.insert(name.to_string(), value.into_owned()).is_some() {
                return Err(format!("行内属性 {name} 重复"));
            }
            continue;
        }
        let val = attr
            .unescape_value()
            .map(|c| c.into_owned())
            .unwrap_or_else(|_| String::from_utf8_lossy(&attr.value).to_string());
        if let Some(grid_key) = ["data-grid-before", "data-grid-after", "colspan", "rowspan"]
            .into_iter()
            .find(|k| key.eq_ignore_ascii_case(k))
        {
            let valid = if grid_key.starts_with("data-") {
                tag == "tr"
            } else {
                matches!(tag, "td" | "th")
            };
            if !in_table || !valid {
                return Err(format!("表格属性 {key} 不能用于 <{tag}>"));
            }
            if map.insert(grid_key.to_string(), val).is_some() {
                return Err(format!("表格属性 {key} 重复"));
            }
            continue;
        }
        if key.eq_ignore_ascii_case("data-grid") {
            if depth != 2
                || tag != "table"
                || val != "true"
                || map.insert("data-grid".into(), val).is_some()
            {
                return Err("data-grid 仅可在顶层表格使用一次，且值须为 true".into());
            }
            continue;
        }
        if key.eq_ignore_ascii_case("data-layout-ref") {
            if depth != 2 || tag != "table" {
                return Err("data-layout-ref 仅可用于顶层表格".into());
            }
            crate::models::validate_layout_id(&val)?;
            if map.insert("data-layout-ref".into(), val).is_some() {
                return Err("表格的 data-layout-ref 重复".into());
            }
            continue;
        }
        if key.eq_ignore_ascii_case("layoutRef") {
            if depth != 2 || !matches!(tag, "p" | "h1" | "h2" | "h3" | "h4" | "od-page-break") {
                return Err("layoutRef 仅可用于正文顶层段落、标题或分页符".into());
            }
            crate::models::validate_layout_id(&val)?;
            if map.insert("layoutRef".to_string(), val).is_some() {
                return Err("layoutRef 重复".into());
            }
            continue;
        }
        let is_forbidden = match key.as_str() {
            "style" | "class" | "font" | "face" | "size" | "bgcolor" | "background" | "border"
            | "cellpadding" | "cellspacing" | "valign" | "width" | "height" => true,
            "color" => tag != "span",
            "align" => tag != "p",
            _ => false,
        };
        if is_forbidden {
            warnings.push(format!("已剥离禁用样式属性 {key} (元素 <{tag}>)"));
            continue;
        }
        map.insert(key, val);
    }
    Ok(map)
}

pub(super) fn prescan_declared_block_ids(cleaned_xml: &str) -> HashSet<String> {
    let mut reserved = HashSet::new();
    let mut reader = Reader::from_str(cleaned_xml);
    reader.config_mut().trim_text(false);
    let mut buf = Vec::new();
    let mut depth: usize = 0;
    let mut fields_skip_depth: Option<usize> = None;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) => {
                if fields_skip_depth.is_none() && depth == 1 {
                    if e.name().as_ref() == b"od-fields" {
                        fields_skip_depth = Some(depth);
                    } else {
                        for attr in e.attributes().flatten() {
                            if attr.key.as_ref() == b"id" {
                                let val = attr
                                    .unescape_value()
                                    .map(|c| c.into_owned())
                                    .unwrap_or_else(|_| {
                                        String::from_utf8_lossy(&attr.value).to_string()
                                    });
                                let trimmed = val.trim();
                                if !trimmed.is_empty() {
                                    reserved.insert(trimmed.to_string());
                                }
                            }
                        }
                    }
                }
                depth += 1;
            }
            Ok(Event::Empty(ref e)) => {
                if fields_skip_depth.is_none() && depth == 1 && e.name().as_ref() != b"od-fields" {
                    for attr in e.attributes().flatten() {
                        if attr.key.as_ref() == b"id" {
                            let val = attr
                                .unescape_value()
                                .map(|c| c.into_owned())
                                .unwrap_or_else(|_| {
                                    String::from_utf8_lossy(&attr.value).to_string()
                                });
                            let trimmed = val.trim();
                            if !trimmed.is_empty() {
                                reserved.insert(trimmed.to_string());
                            }
                        }
                    }
                }
            }
            Ok(Event::End(_)) => {
                depth = depth.saturating_sub(1);
                if fields_skip_depth == Some(depth) {
                    fields_skip_depth = None;
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    reserved
}

/// Two-pass block ID allocator aligned 100% with TS `odXmlCodec.ts`:
/// Pass 1 reserves all declared top-level block IDs so an earlier id-less block
/// never steals an ID belonging to a later block; counters are independent per prefix.
pub(super) struct BlockIdAllocator {
    reserved_ids: HashSet<String>,
    assigned_ids: HashSet<String>,
    prefix_counters: HashMap<&'static str, usize>,
}

impl BlockIdAllocator {
    pub(super) fn new(reserved_ids: HashSet<String>) -> Self {
        Self {
            reserved_ids,
            assigned_ids: HashSet::new(),
            prefix_counters: HashMap::new(),
        }
    }

    pub(super) fn alloc(
        &mut self,
        raw_id: Option<&str>,
        prefix: &'static str,
        warnings: &mut Vec<String>,
    ) -> String {
        if let Some(id) = raw_id.map(str::trim).filter(|s| !s.is_empty()) {
            if self.assigned_ids.insert(id.to_string()) {
                return id.to_string();
            }
            warnings.push(format!("检测到重复块 ID \"{id}\"，已自动重新分配"));
        }
        let counter = self.prefix_counters.entry(prefix).or_insert(0);
        loop {
            *counter += 1;
            let cand = format!("{prefix}{}", *counter);
            if !self.reserved_ids.contains(&cand) && self.assigned_ids.insert(cand.clone()) {
                return cand;
            }
        }
    }
}
