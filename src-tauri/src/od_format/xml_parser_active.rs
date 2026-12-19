use super::xml_parser_state::{sanitize_img_src, InlineRunBuilder};
use super::xml_parser_table::TableParseState;
use crate::common::text::{has_rich_runs, runs_plain_text};
use crate::models::{DocBlock, PictureLayout, RunTypography, TextRun};
use std::collections::HashMap;

pub(super) enum ActiveBlock {
    Title {
        id: String,
        text: String,
    },
    Subtitle {
        id: String,
        text: String,
    },
    Heading {
        id: String,
        level: u8,
        numbered: Option<bool>,
        layout_ref: Option<String>,
        in_num: bool,
        num_prefix: Option<String>,
        inline: InlineRunBuilder,
    },
    Paragraph {
        id: String,
        artwork: Option<String>,
        layout_ref: Option<String>,
        indent: Option<bool>,
        align: Option<String>,
        inline: InlineRunBuilder,
    },
    List {
        id: String,
        ordered: bool,
        in_li: bool,
        inline: InlineRunBuilder,
        items: Vec<Vec<TextRun>>,
    },
    Quote {
        id: String,
        title: Option<String>,
        variant: Option<String>,
        text: String,
        seen_para: bool,
    },
    CodeBlock {
        id: String,
        language: Option<String>,
        in_code: bool,
        code: String,
    },
    Table(Box<TableParseState>),
    Figure {
        id: String,
        align: Option<String>,
        width_mm: Option<f64>,
        layout: Option<Box<PictureLayout>>,
        src: Option<String>,
        alt: Option<String>,
        in_figcaption: bool,
        caption_buf: Option<String>,
    },
}

impl ActiveBlock {
    pub(super) fn finalize(self) -> Result<DocBlock, String> {
        Ok(match self {
            ActiveBlock::Title { id, text } => DocBlock::Title { id, text },
            ActiveBlock::Subtitle { id, text } => DocBlock::Subtitle { id, text },
            ActiveBlock::Heading {
                id,
                level,
                numbered,
                layout_ref,
                num_prefix,
                mut inline,
                ..
            } => {
                let runs = inline.take_runs();
                DocBlock::Heading {
                    id,
                    level,
                    text: runs_plain_text(&runs),
                    runs: has_rich_runs(&runs).then_some(runs),
                    num_prefix: num_prefix.filter(|s| !s.trim().is_empty()),
                    numbered,
                    layout_ref,
                }
            }
            ActiveBlock::Paragraph {
                id,
                artwork,
                layout_ref,
                indent,
                align,
                mut inline,
            } => DocBlock::Paragraph {
                id,
                artwork: artwork
                    .as_deref()
                    .map(crate::models::ParagraphArtwork::parse_odxml)
                    .transpose()?
                    .map(Box::new),
                layout_ref,
                runs: inline.take_runs(),
                indent,
                align,
            },
            ActiveBlock::List {
                id, ordered, items, ..
            } => DocBlock::List { id, ordered, items },
            ActiveBlock::Quote {
                id,
                title,
                variant,
                text,
                ..
            } => DocBlock::Quote {
                id,
                title,
                text,
                variant,
            },
            ActiveBlock::CodeBlock {
                id, language, code, ..
            } => DocBlock::CodeBlock { id, language, code },
            ActiveBlock::Table(table) => return table.finalize(),
            ActiveBlock::Figure {
                id,
                align,
                width_mm,
                layout,
                src,
                alt,
                caption_buf,
                ..
            } => DocBlock::Image {
                id,
                src: match src {
                    Some(src) => src,
                    None if layout.is_none() => String::new(),
                    None => return Err("指定精确版式的 <figure> 必须包含图片".into()),
                },
                alt: alt.filter(|s| !s.trim().is_empty()),
                caption: caption_buf.filter(|s| !s.trim().is_empty()),
                width_mm,
                layout,
                align,
            },
        })
    }

    pub(super) fn handle_start(
        &mut self,
        tag: &str,
        attrs: &HashMap<String, String>,
        typography: Option<Box<RunTypography>>,
        warnings: &mut Vec<String>,
        depth: usize,
    ) -> Result<(), String> {
        match self {
            ActiveBlock::Heading {
                in_num,
                num_prefix,
                inline,
                ..
            } => {
                // Only the first direct <num> is a prefix. Its text has no styling.
                if depth == 3 && tag == "num" && num_prefix.is_none() {
                    *num_prefix = Some(String::new());
                    *in_num = true;
                } else if *in_num && tag == "br" {
                    num_prefix.as_mut().expect("active number").push('\n');
                } else if !*in_num {
                    inline.enter_inline(tag, attrs, typography, warnings);
                }
            }
            ActiveBlock::Paragraph { inline, .. } => {
                inline.enter_inline(tag, attrs, typography, warnings);
            }
            ActiveBlock::List { in_li, inline, .. } => {
                if tag == "li" {
                    *in_li = true;
                    inline.reset();
                } else if *in_li {
                    inline.enter_inline(tag, attrs, typography, warnings);
                }
            }
            ActiveBlock::Quote {
                text, seen_para, ..
            } => {
                if tag == "p" {
                    if *seen_para {
                        text.push('\n');
                    }
                    *seen_para = true;
                } else if tag == "br" {
                    text.push('\n');
                }
            }
            ActiveBlock::CodeBlock { in_code, .. } => {
                if tag == "code" {
                    *in_code = true;
                }
            }
            ActiveBlock::Table(table) => table.handle_start(tag, attrs, typography, warnings)?,
            ActiveBlock::Figure {
                layout,
                src,
                alt,
                in_figcaption,
                caption_buf,
                ..
            } => {
                if layout.is_some() {
                    if depth != 3 || !matches!(tag, "img" | "figcaption") {
                        return Err(
                            "指定精确版式的 <figure> 仅支持直接子元素 <img> 和 <figcaption>".into(),
                        );
                    }
                    super::picture::check_attributes(attrs)?;
                }
                if tag == "img" {
                    if layout.is_some() && (src.is_some() || !attrs.contains_key("src")) {
                        return Err("指定精确版式的 <figure> 仅支持一张带 src 属性的图片".into());
                    }
                    if let Some(s) = attrs.get("src") {
                        *src = Some(sanitize_img_src(s, warnings));
                    }
                    if let Some(a) = attrs.get("alt") {
                        *alt = Some(a.clone());
                    }
                } else if tag == "figcaption" {
                    if layout.is_some() && caption_buf.is_some() {
                        return Err("指定精确版式的 <figure> 只能包含一个图注".into());
                    }
                    *in_figcaption = true;
                    *caption_buf = Some(String::new());
                }
            }
            ActiveBlock::Title { .. } | ActiveBlock::Subtitle { .. } => {}
        }
        Ok(())
    }

    pub(super) fn handle_empty(
        &mut self,
        tag: &str,
        attrs: &HashMap<String, String>,
        warnings: &mut Vec<String>,
        depth: usize,
    ) -> Result<(), String> {
        match self {
            ActiveBlock::Heading { num_prefix, .. } => {
                if depth == 3 && tag == "num" && num_prefix.is_none() {
                    *num_prefix = Some(String::new());
                } else if tag == "br" {
                    self.handle_text("\n")?;
                }
            }
            ActiveBlock::Paragraph { inline, .. } => {
                if tag == "br" {
                    inline.push_text("\n");
                }
            }
            ActiveBlock::List {
                in_li,
                inline,
                items,
                ..
            } => {
                if tag == "li" {
                    items.push(Vec::new());
                } else if *in_li && tag == "br" {
                    inline.push_text("\n");
                }
            }
            ActiveBlock::Quote { text, .. } => {
                if tag == "br" {
                    text.push('\n');
                }
            }
            ActiveBlock::Table(table) => table.handle_empty(tag, attrs, warnings)?,
            ActiveBlock::Figure { layout, .. } => {
                if tag == "img" || layout.is_some() {
                    self.handle_start(tag, attrs, None, warnings, depth)?;
                    if tag == "figcaption" {
                        self.handle_end(tag, depth);
                    }
                }
            }
            ActiveBlock::Title { .. }
            | ActiveBlock::Subtitle { .. }
            | ActiveBlock::CodeBlock { .. } => {}
        }
        Ok(())
    }

    pub(super) fn handle_text(&mut self, txt: &str) -> Result<(), String> {
        match self {
            ActiveBlock::Title { text, .. } | ActiveBlock::Subtitle { text, .. } => {
                text.push_str(txt);
            }
            ActiveBlock::Heading {
                in_num: true,
                num_prefix,
                ..
            } => {
                num_prefix.as_mut().expect("active number").push_str(txt);
            }
            ActiveBlock::Heading { inline, .. } | ActiveBlock::Paragraph { inline, .. } => {
                inline.push_text(txt);
            }
            ActiveBlock::List { in_li, inline, .. } => {
                if *in_li {
                    inline.push_text(txt);
                }
            }
            ActiveBlock::Quote { text, .. } => {
                text.push_str(txt);
            }
            ActiveBlock::CodeBlock { in_code, code, .. } => {
                if *in_code {
                    code.push_str(txt);
                }
            }
            ActiveBlock::Table(table) => table.handle_text(txt)?,
            ActiveBlock::Figure {
                layout,
                in_figcaption,
                caption_buf,
                ..
            } => {
                if *in_figcaption {
                    caption_buf.as_mut().expect("open caption").push_str(txt);
                } else if layout.is_some() && !txt.trim().is_empty() {
                    return Err("图片同段文字请使用 data-anchor-text".into());
                }
            }
        }
        Ok(())
    }

    pub(super) fn handle_cdata(&mut self, txt: &str) -> Result<(), String> {
        match self {
            ActiveBlock::CodeBlock { code, .. } => code.push_str(txt),
            ActiveBlock::Heading { .. }
            | ActiveBlock::Paragraph { .. }
            | ActiveBlock::Figure {
                layout: Some(_), ..
            }
            | ActiveBlock::Quote { .. } => self.handle_text(txt)?,
            ActiveBlock::Table(table) => table.handle_text(txt)?,
            ActiveBlock::Title { .. }
            | ActiveBlock::Subtitle { .. }
            | ActiveBlock::List { .. }
            | ActiveBlock::Figure { layout: None, .. } => {}
        }
        Ok(())
    }

    /// Returns `true` when the closing tag closes this active block.
    pub(super) fn handle_end(&mut self, tag: &str, depth: usize) -> bool {
        match self {
            ActiveBlock::Title { .. } => tag == "od-title",
            ActiveBlock::Subtitle { .. } => tag == "od-subtitle",
            ActiveBlock::Heading {
                level,
                in_num,
                inline,
                ..
            } => {
                if depth == 2 && tag == format!("h{level}") {
                    return true;
                }
                if *in_num {
                    if depth == 3 && tag == "num" {
                        *in_num = false;
                    }
                } else {
                    inline.leave_inline(tag);
                }
                false
            }
            ActiveBlock::Paragraph { inline, .. } => {
                if tag == "p" {
                    true
                } else {
                    inline.leave_inline(tag);
                    false
                }
            }
            ActiveBlock::List {
                ordered,
                in_li,
                inline,
                items,
                ..
            } => {
                if tag == "li" {
                    *in_li = false;
                    items.push(inline.take_runs());
                    false
                } else if (*ordered && tag == "ol") || (!*ordered && tag == "ul") {
                    true
                } else {
                    if *in_li {
                        inline.leave_inline(tag);
                    }
                    false
                }
            }
            ActiveBlock::Quote { .. } => tag == "blockquote",
            ActiveBlock::CodeBlock { in_code, .. } => {
                if tag == "code" {
                    *in_code = false;
                    false
                } else {
                    tag == "pre"
                }
            }
            ActiveBlock::Table(table) => table.handle_end(tag),
            ActiveBlock::Figure { in_figcaption, .. } => {
                if tag == "figcaption" {
                    *in_figcaption = false;
                    false
                } else {
                    tag == "figure"
                }
            }
        }
    }
}
