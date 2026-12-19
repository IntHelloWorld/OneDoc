use super::xml_parser_state::{sanitize_img_src, InlineRunBuilder};
use super::xml_parser_table::TableParseState;
use crate::common::text::{has_rich_runs, runs_plain_text};
use crate::models::{DocBlock, RunTypography, TextRun};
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
        src: String,
        alt: Option<String>,
        in_figcaption: bool,
        caption_buf: String,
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
                layout_ref,
                indent,
                align,
                mut inline,
            } => DocBlock::Paragraph {
                id,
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
                src,
                alt,
                caption_buf,
                ..
            } => DocBlock::Image {
                id,
                src,
                alt: alt.filter(|s| !s.trim().is_empty()),
                caption: if caption_buf.trim().is_empty() {
                    None
                } else {
                    Some(caption_buf)
                },
                width_mm,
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
                src,
                alt,
                in_figcaption,
                caption_buf,
                ..
            } => match tag {
                "img" => {
                    if let Some(s) = attrs.get("src") {
                        *src = sanitize_img_src(s, warnings);
                    }
                    if let Some(a) = attrs.get("alt") {
                        *alt = Some(a.clone());
                    }
                }
                "figcaption" => {
                    *in_figcaption = true;
                    caption_buf.clear();
                }
                _ => {}
            },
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
            ActiveBlock::Figure { src, alt, .. } => {
                if tag == "img" {
                    if let Some(s) = attrs.get("src") {
                        *src = sanitize_img_src(s, warnings);
                    }
                    if let Some(a) = attrs.get("alt") {
                        *alt = Some(a.clone());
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
                in_figcaption,
                caption_buf,
                ..
            } => {
                if *in_figcaption {
                    caption_buf.push_str(txt);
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
            | ActiveBlock::Quote { .. } => self.handle_text(txt)?,
            ActiveBlock::Table(table) => table.handle_text(txt)?,
            ActiveBlock::Title { .. }
            | ActiveBlock::Subtitle { .. }
            | ActiveBlock::List { .. }
            | ActiveBlock::Figure { .. } => {}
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
