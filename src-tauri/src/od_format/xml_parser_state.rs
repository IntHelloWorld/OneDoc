use crate::common::image::{classify_safe_img_src, ImageSrcKind};
use crate::common::text::{has_rich_runs, runs_plain_text};
use crate::common::xml::is_safe_color_value;
use crate::models::{DocBlock, TextRun};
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
    colors: Vec<Option<String>>,
    runs: Vec<TextRun>,
}

impl InlineRunBuilder {
    pub(super) fn reset(&mut self) {
        self.bold = 0;
        self.italic = 0;
        self.underline = 0;
        self.superscript = 0;
        self.code = 0;
        self.colors.clear();
        self.runs.clear();
    }

    fn current_color(&self) -> Option<String> {
        self.colors.iter().rev().find_map(|c| c.clone())
    }

    pub(super) fn push_equation(&mut self, text: String) -> Result<(), String> {
        self.runs.push(TextRun::equation(text)?);
        Ok(())
    }

    pub(super) fn push_text(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }
        let bold = if self.bold > 0 { Some(true) } else { None };
        let italic = if self.italic > 0 { Some(true) } else { None };
        let underline = if self.underline > 0 { Some(true) } else { None };
        let superscript = if self.superscript > 0 {
            Some(true)
        } else {
            None
        };
        let code = if self.code > 0 { Some(true) } else { None };
        let color = self.current_color();

        if let Some(last) = self.runs.last_mut() {
            if last.math.is_none()
                && last.bold == bold
                && last.italic == italic
                && last.underline == underline
                && last.superscript == superscript
                && last.code == code
                && last.color == color
            {
                last.text.push_str(text);
                return;
            }
        }
        self.runs.push(TextRun {
            math: None,
            text: text.to_string(),
            bold,
            italic,
            underline,
            superscript,
            code,
            color,
        });
    }

    pub(super) fn enter_inline(
        &mut self,
        tag: &str,
        attrs: &HashMap<String, String>,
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
                self.colors.push(col);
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
                self.colors.pop();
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
) -> Result<HashMap<String, String>, String> {
    let mut map = HashMap::new();
    for attr in e.attributes() {
        let attr = attr.map_err(|err| format!("doc.xml 元素 <{tag}> 的属性无效：{err}"))?;
        let key = String::from_utf8_lossy(attr.key.as_ref()).to_string();
        let val = attr
            .unescape_value()
            .map(|c| c.into_owned())
            .unwrap_or_else(|_| String::from_utf8_lossy(&attr.value).to_string());
        if key.eq_ignore_ascii_case("layoutRef") {
            if depth != 2 || !matches!(tag, "h1" | "h2" | "h3" | "h4") {
                return Err("layoutRef 仅可用于正文顶层标题".into());
            }
            crate::models::validate_layout_id(&val)?;
            if map.insert("layoutRef".to_string(), val).is_some() {
                return Err("标题的 layoutRef 重复".into());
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

pub(super) struct TableParseState {
    pub(super) id: String,
    caption: Option<String>,
    in_caption: bool,
    caption_buf: String,
    col_widths: Option<Vec<f64>>,
    col_aligns: Option<Vec<String>>,
    in_thead: bool,
    in_tbody: bool,
    in_tr: bool,
    row_has_th: bool,
    cur_cell_kind: Option<bool>, // Some(true) = th, Some(false) = td
    inline: InlineRunBuilder,
    cur_row_cells: Vec<Vec<TextRun>>,
    header_cells: Vec<Vec<TextRun>>,
    body_rows: Vec<Vec<Vec<TextRun>>>,
}

impl TableParseState {
    pub(super) fn new(
        id: String,
        col_widths: Option<Vec<f64>>,
        col_aligns: Option<Vec<String>>,
    ) -> Self {
        Self {
            id,
            caption: None,
            in_caption: false,
            caption_buf: String::new(),
            col_widths,
            col_aligns,
            in_thead: false,
            in_tbody: false,
            in_tr: false,
            row_has_th: false,
            cur_cell_kind: None,
            inline: InlineRunBuilder::default(),
            cur_row_cells: Vec::new(),
            header_cells: Vec::new(),
            body_rows: Vec::new(),
        }
    }

    pub(super) fn handle_start(
        &mut self,
        tag: &str,
        attrs: &HashMap<String, String>,
        warnings: &mut Vec<String>,
    ) {
        match tag {
            "caption" => {
                self.in_caption = true;
                self.caption_buf.clear();
            }
            "thead" => self.in_thead = true,
            "tbody" => self.in_tbody = true,
            "tr" => {
                self.in_tr = true;
                self.row_has_th = false;
                self.cur_row_cells.clear();
            }
            "th" if self.in_tr => {
                self.row_has_th = true;
                self.cur_cell_kind = Some(true);
                self.inline.reset();
            }
            "td" if self.in_tr => {
                self.cur_cell_kind = Some(false);
                self.inline.reset();
            }
            _ if self.cur_cell_kind.is_some() => self.inline.enter_inline(tag, attrs, warnings),
            _ => {}
        }
    }

    pub(super) fn handle_empty(&mut self, tag: &str) {
        if self.in_tr && (tag == "th" || tag == "td") {
            if tag == "th" {
                self.row_has_th = true;
            }
            self.cur_row_cells.push(Vec::new());
        } else if self.cur_cell_kind.is_some() && tag == "br" {
            self.inline.push_text("\n");
        }
    }

    pub(super) fn handle_text(&mut self, txt: &str) {
        if self.in_caption {
            self.caption_buf.push_str(txt);
        } else if self.cur_cell_kind.is_some() {
            self.inline.push_text(txt);
        }
    }

    pub(super) fn handle_end(&mut self, tag: &str) -> bool {
        match tag {
            "caption" => {
                self.in_caption = false;
                self.caption = Some(std::mem::take(&mut self.caption_buf));
                false
            }
            "th" | "td" => {
                self.cur_cell_kind = None;
                self.cur_row_cells.push(self.inline.take_runs());
                false
            }
            "tr" => {
                self.in_tr = false;
                let row = std::mem::take(&mut self.cur_row_cells);
                if self.in_thead || (self.row_has_th && self.header_cells.is_empty()) {
                    self.header_cells = row;
                } else {
                    self.body_rows.push(row);
                }
                self.row_has_th = false;
                false
            }
            "thead" => {
                self.in_thead = false;
                false
            }
            "tbody" => {
                self.in_tbody = false;
                false
            }
            "table" => true,
            _ if self.cur_cell_kind.is_some() => {
                self.inline.leave_inline(tag);
                false
            }
            _ => false,
        }
    }

    pub(super) fn finalize(self) -> DocBlock {
        let headers: Vec<String> = self
            .header_cells
            .iter()
            .map(|r| runs_plain_text(r))
            .collect();
        let header_runs = self
            .header_cells
            .iter()
            .any(|r| has_rich_runs(r))
            .then_some(self.header_cells);
        let rows: Vec<Vec<String>> = self
            .body_rows
            .iter()
            .map(|row| row.iter().map(|c| runs_plain_text(c)).collect())
            .collect();
        let row_runs = self
            .body_rows
            .iter()
            .any(|row| row.iter().any(|c| has_rich_runs(c)))
            .then_some(self.body_rows);
        DocBlock::Table {
            id: self.id,
            caption: self.caption.filter(|s| !s.trim().is_empty()),
            headers,
            rows,
            col_widths: self.col_widths,
            col_aligns: self.col_aligns,
            header_runs,
            row_runs,
        }
    }
}
