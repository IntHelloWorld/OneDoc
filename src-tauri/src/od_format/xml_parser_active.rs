use super::xml_parser_state::{sanitize_img_src, InlineRunBuilder, TableParseState};
use crate::models::{DocBlock, TextRun};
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
        text: String,
    },
    Paragraph {
        id: String,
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
    Table(TableParseState),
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
    pub(super) fn finalize(self) -> DocBlock {
        match self {
            ActiveBlock::Title { id, text } => DocBlock::Title { id, text },
            ActiveBlock::Subtitle { id, text } => DocBlock::Subtitle { id, text },
            ActiveBlock::Heading {
                id,
                level,
                numbered,
                layout_ref,
                num_prefix,
                text,
                ..
            } => DocBlock::Heading {
                id,
                level,
                text,
                num_prefix: num_prefix.filter(|s| !s.trim().is_empty()),
                numbered,
                layout_ref,
            },
            ActiveBlock::Paragraph {
                id,
                indent,
                align,
                mut inline,
            } => DocBlock::Paragraph {
                id,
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
            ActiveBlock::Table(table) => table.finalize(),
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
        }
    }

    pub(super) fn handle_start(
        &mut self,
        tag: &str,
        attrs: &HashMap<String, String>,
        warnings: &mut Vec<String>,
    ) {
        match self {
            ActiveBlock::Heading { in_num, .. } => {
                if tag == "num" {
                    *in_num = true;
                }
            }
            ActiveBlock::Paragraph { inline, .. } => {
                inline.enter_inline(tag, attrs, warnings);
            }
            ActiveBlock::List { in_li, inline, .. } => {
                if tag == "li" {
                    *in_li = true;
                    inline.reset();
                } else if *in_li {
                    inline.enter_inline(tag, attrs, warnings);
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
            ActiveBlock::Table(table) => table.handle_start(tag, attrs, warnings),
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
    }

    pub(super) fn handle_empty(
        &mut self,
        tag: &str,
        attrs: &HashMap<String, String>,
        warnings: &mut Vec<String>,
    ) {
        match self {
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
            ActiveBlock::Table(table) => table.handle_empty(tag),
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
            | ActiveBlock::Heading { .. }
            | ActiveBlock::CodeBlock { .. } => {}
        }
    }

    pub(super) fn handle_text(&mut self, txt: &str) {
        match self {
            ActiveBlock::Title { text, .. } | ActiveBlock::Subtitle { text, .. } => {
                text.push_str(txt);
            }
            ActiveBlock::Heading {
                in_num,
                num_prefix,
                text,
                ..
            } => {
                if *in_num {
                    num_prefix.get_or_insert_with(String::new).push_str(txt);
                } else {
                    text.push_str(txt);
                }
            }
            ActiveBlock::Paragraph { inline, .. } => {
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
            ActiveBlock::Table(table) => table.handle_text(txt),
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
    }

    pub(super) fn handle_cdata(&mut self, txt: &str) {
        match self {
            ActiveBlock::CodeBlock { code, .. } => code.push_str(txt),
            ActiveBlock::Paragraph { inline, .. } => inline.push_text(txt),
            ActiveBlock::Quote { text, .. } => text.push_str(txt),
            ActiveBlock::Title { .. }
            | ActiveBlock::Subtitle { .. }
            | ActiveBlock::Heading { .. }
            | ActiveBlock::List { .. }
            | ActiveBlock::Table(_)
            | ActiveBlock::Figure { .. } => {}
        }
    }

    /// Returns `true` when the closing tag closes this active block.
    pub(super) fn handle_end(&mut self, tag: &str) -> bool {
        match self {
            ActiveBlock::Title { .. } => tag == "od-title",
            ActiveBlock::Subtitle { .. } => tag == "od-subtitle",
            ActiveBlock::Heading { level, in_num, .. } => {
                if tag == "num" {
                    *in_num = false;
                    false
                } else {
                    tag == format!("h{}", level)
                }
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
