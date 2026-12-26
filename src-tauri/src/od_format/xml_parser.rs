use super::span::{parse_typography, typography_key, SpanContext};
use super::xml_parser_active::ActiveBlock;
use super::xml_parser_state::{
    prescan_declared_block_ids, read_attrs, sanitize_loose_ampersands, BlockIdAllocator,
    InlineRunBuilder,
};
use super::xml_parser_table::TableParseState;
use crate::models::DocBlock;
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::{BTreeMap, HashMap};

#[derive(Debug, Clone)]
pub struct ParsedOdDocument {
    pub blocks: Vec<DocBlock>,
    pub fields: BTreeMap<String, String>,
    pub warnings: Vec<String>,
}

struct ActiveFieldEntry {
    key: Option<String>,
    value: String,
    nested_depth: usize,
}

struct ActiveFieldsSection {
    active_field: Option<ActiveFieldEntry>,
    unexpected_child_depth: usize,
}

fn record_parsed_field(
    fields: &mut BTreeMap<String, String>,
    key: Option<String>,
    value: String,
    warnings: &mut Vec<String>,
) {
    if let Some(k) = key {
        if fields.contains_key(&k) {
            warnings.push(format!("存在重复文档字段 key=\"{k}\"，已使用后者覆盖"));
        }
        fields.insert(k, value);
    }
}

fn parse_section_break(id: String, attrs: &HashMap<String, String>) -> DocBlock {
    DocBlock::SectionBreak {
        id,
        break_type: attrs
            .get("break-type")
            .cloned()
            .filter(|s| !s.trim().is_empty()),
        orientation: attrs
            .get("orientation")
            .cloned()
            .filter(|s| !s.trim().is_empty()),
        page_number_style: attrs
            .get("page-number-style")
            .cloned()
            .filter(|s| !s.trim().is_empty()),
        page_number_start: attrs
            .get("page-number-start")
            .and_then(|v| v.parse::<u32>().ok()),
        different_first_page: attrs
            .get("different-first-page")
            .and_then(|v| match v.as_str() {
                "true" => Some(true),
                "false" => Some(false),
                _ => None,
            }),
        header_text: attrs.get("header-text").cloned(),
        footer_text: attrs.get("footer-text").cloned(),
        label: attrs.get("label").cloned().filter(|s| !s.trim().is_empty()),
    }
}

fn parse_void_top_level_block(
    tag: &str,
    attrs: &HashMap<String, String>,
    ids: &mut BlockIdAllocator,
    warnings: &mut Vec<String>,
) -> Option<DocBlock> {
    match tag {
        "od-toc" => {
            let id = ids.alloc(attrs.get("id").map(String::as_str), "toc", warnings);
            Some(DocBlock::Toc {
                id,
                title: attrs.get("title").cloned().filter(|s| !s.trim().is_empty()),
                max_level: attrs
                    .get("max-level")
                    .and_then(|v| v.parse::<u8>().ok())
                    .map(|v| v.clamp(1, 4)),
            })
        }
        "od-section-break" => {
            let id = ids.alloc(attrs.get("id").map(String::as_str), "sb", warnings);
            Some(parse_section_break(id, attrs))
        }
        "hr" => {
            let id = ids.alloc(attrs.get("id").map(String::as_str), "hr", warnings);
            Some(DocBlock::Divider {
                id,
                style: attrs
                    .get("data-style")
                    .cloned()
                    .filter(|s| !s.trim().is_empty()),
            })
        }
        "od-page-break" => {
            let id = ids.alloc(attrs.get("id").map(String::as_str), "pb", warnings);
            Some(DocBlock::PageBreak {
                id,
                layout_ref: attrs.get("layoutRef").cloned(),
            })
        }
        _ => None,
    }
}

fn open_top_level_block(
    tag: &str,
    attrs: &HashMap<String, String>,
    ids: &mut BlockIdAllocator,
    blocks: &mut Vec<DocBlock>,
    warnings: &mut Vec<String>,
) -> Result<Option<ActiveBlock>, String> {
    if let Some(void_block) = parse_void_top_level_block(tag, attrs, ids, warnings) {
        blocks.push(void_block);
        return Ok(None);
    }

    Ok(match tag {
        "od-title" => {
            let id = ids.alloc(attrs.get("id").map(String::as_str), "ttl", warnings);
            Some(ActiveBlock::Title {
                id,
                text: String::new(),
            })
        }
        "od-subtitle" => {
            let id = ids.alloc(attrs.get("id").map(String::as_str), "sub", warnings);
            Some(ActiveBlock::Subtitle {
                id,
                text: String::new(),
            })
        }
        "h1" | "h2" | "h3" | "h4" => {
            let level = tag.as_bytes()[1] - b'0';
            let id = ids.alloc(attrs.get("id").map(String::as_str), "s", warnings);
            let numbered = attrs.get("numbered").and_then(|v| match v.as_str() {
                "false" => Some(false),
                "true" => Some(true),
                _ => None,
            });
            Some(ActiveBlock::Heading {
                id,
                level,
                layout_ref: attrs.get("layoutRef").cloned(),
                numbered,
                in_num: false,
                num_prefix: None,
                inline: InlineRunBuilder::default(),
            })
        }
        "p" => {
            let id = ids.alloc(attrs.get("id").map(String::as_str), "p", warnings);
            let align = attrs.get("align").cloned().filter(|s| !s.trim().is_empty());
            let indent = attrs.get("indent").and_then(|v| match v.as_str() {
                "true" => Some(true),
                "false" => Some(false),
                _ => None,
            });
            Some(ActiveBlock::Paragraph {
                id,
                artwork: attrs.get("artwork").cloned(),
                layout_ref: attrs.get("layoutRef").cloned(),
                indent,
                align,
                inline: InlineRunBuilder::default(),
            })
        }
        "ul" | "ol" => {
            let ordered = tag == "ol";
            let id = ids.alloc(attrs.get("id").map(String::as_str), "l", warnings);
            Some(ActiveBlock::List {
                id,
                ordered,
                in_li: false,
                inline: InlineRunBuilder::default(),
                items: Vec::new(),
            })
        }
        "blockquote" => {
            let id = ids.alloc(attrs.get("id").map(String::as_str), "q", warnings);
            Some(ActiveBlock::Quote {
                id,
                title: attrs
                    .get("data-title")
                    .cloned()
                    .filter(|s| !s.trim().is_empty()),
                variant: attrs
                    .get("data-variant")
                    .cloned()
                    .filter(|s| !s.trim().is_empty()),
                text: String::new(),
                seen_para: false,
            })
        }
        "pre" => {
            let id = ids.alloc(attrs.get("id").map(String::as_str), "c", warnings);
            Some(ActiveBlock::CodeBlock {
                id,
                language: attrs
                    .get("data-lang")
                    .cloned()
                    .filter(|s| !s.trim().is_empty()),
                in_code: false,
                code: String::new(),
            })
        }
        "table" => {
            let id = ids.alloc(attrs.get("id").map(String::as_str), "t", warnings);
            let col_widths = attrs.get("data-col-widths").and_then(|s| {
                let nums: Vec<f64> = s
                    .split(',')
                    .filter_map(|part| part.trim().parse::<f64>().ok())
                    .filter(|v| v.is_finite() && *v > 0.0)
                    .collect();
                if nums.is_empty() {
                    None
                } else {
                    Some(nums)
                }
            });
            let col_aligns = attrs.get("data-col-aligns").and_then(|s| {
                let items: Vec<String> = s
                    .split(',')
                    .map(|part| part.trim().to_string())
                    .filter(|part| !part.is_empty())
                    .collect();
                if items.is_empty() {
                    None
                } else {
                    Some(items)
                }
            });
            Some(ActiveBlock::Table(Box::new(TableParseState::new(
                id,
                col_widths,
                col_aligns,
                attrs.contains_key("data-grid"),
                attrs.get("data-layout-ref").cloned(),
                attrs.get("data-repeat-rows").cloned(),
            ))))
        }
        "figure" => {
            let id = ids.alloc(attrs.get("id").map(String::as_str), "img", warnings);
            let align = attrs
                .get("data-align")
                .cloned()
                .filter(|s| !s.trim().is_empty());
            let width_mm = attrs
                .get("data-width-mm")
                .and_then(|s| s.trim().parse::<f64>().ok())
                .filter(|w| w.is_finite() && *w > 0.0);
            Some(ActiveBlock::Figure {
                id,
                align,
                width_mm,
                layout: super::picture::parse_layout(attrs)?,
                src: None,
                alt: None,
                in_figcaption: false,
                caption_buf: None,
            })
        }
        other => {
            warnings.push(format!("忽略未识别的块级元素 <{other}>"));
            None
        }
    })
}

fn validate_numeric_references(raw: &[u8], source: &str) -> Result<(), String> {
    let text = std::str::from_utf8(raw).map_err(|e| e.to_string())?;
    for suffix in text.split("&#").skip(1) {
        let error = || format!("{source}中存在无效的数字字符引用");
        let n = suffix
            .split_once(';')
            .map(|(n, _)| n)
            .filter(|n| n.len() <= 11)
            .ok_or_else(error)?;
        let (radix, digits) = n.strip_prefix('x').map_or((10, n), |s| (16, s));
        if digits.starts_with('+')
            || u32::from_str_radix(digits, radix)
                .ok()
                .and_then(char::from_u32)
                .is_none()
        {
            return Err(error());
        }
    }
    Ok(())
}

// Reject malformed scalar references before the general ODXML reader
// repairs bare ampersands in prose.
fn validate_character_references(xml: &str) -> Result<(), String> {
    let mut reader = Reader::from_str(xml);
    let mut math = false;
    loop {
        match reader
            .read_event()
            .map_err(|err| format!("doc.xml 解析失败: {err}"))?
        {
            Event::Start(e) | Event::Empty(e)
                if matches!(e.name().as_ref(), b"span" | b"figure") =>
            {
                for attr in e.attributes() {
                    let attr = attr.map_err(|e| format!("行内属性无效：{e}"))?;
                    let key = std::str::from_utf8(attr.key.as_ref()).map_err(|e| e.to_string())?;
                    if typography_key(key).is_some()
                        || super::picture::picture_key(key).is_some()
                        || key.eq_ignore_ascii_case("artwork")
                    {
                        validate_numeric_references(attr.value.as_ref(), key)?;
                    }
                }
            }
            Event::Start(e) => math = e.name().as_ref() == b"math",
            Event::End(_) => math = false,
            Event::Text(t) if math => validate_numeric_references(t.as_ref(), "公式")?,
            Event::Eof => return Ok(()),
            _ => {}
        }
    }
}

/// Styled breaks must remain one standalone block. Consume a paired form
/// here so its content cannot be discarded or promoted to sibling blocks.
fn read_empty_page_break(reader: &mut Reader<&[u8]>) -> Result<(), String> {
    let whitespace = |bytes: &[u8]| {
        bytes
            .iter()
            .all(|&b| matches!(b, b' ' | b'\t' | b'\n' | b'\r'))
    };
    loop {
        match reader
            .read_event()
            .map_err(|err| format!("分页符解析失败: {err}"))?
        {
            Event::End(e) if e.name().as_ref() == b"od-page-break" => return Ok(()),
            Event::Comment(_) | Event::PI(_) => {}
            Event::Text(t) if whitespace(t.unescape().map_err(|e| e.to_string())?.as_bytes()) => {}
            Event::CData(t) if whitespace(t.as_ref()) => {}
            _ => return Err("指定版式的分页符不能包含文字或子元素".into()),
        }
    }
}

fn read_equation(reader: &mut Reader<&[u8]>) -> Result<String, String> {
    let mut text = String::new();
    loop {
        match reader
            .read_event()
            .map_err(|err| format!("公式解析失败: {err}"))?
        {
            Event::Text(t) => {
                text.push_str(&t.unescape().map_err(|err| format!("公式转义无效: {err}"))?)
            }
            Event::End(e) if e.name().as_ref() == b"math" => return Ok(text),
            _ => return Err("行内公式只允许使用转义后的文字".into()),
        }
    }
}

pub fn od_xml_to_blocks(xml: &str) -> Result<(Vec<DocBlock>, Vec<String>), String> {
    od_xml_to_document(xml).map(|doc| (doc.blocks, doc.warnings))
}

pub fn od_xml_to_document(xml: &str) -> Result<ParsedOdDocument, String> {
    let xml = xml.trim_start_matches('\u{feff}');
    if xml.contains("&#")
        && (xml.contains("<math")
            || xml.contains("<span")
            || xml.contains("<figure")
            || xml.contains("<p"))
    {
        validate_character_references(xml)?;
    }
    let cleaned = sanitize_loose_ampersands(xml);
    let mut ids = BlockIdAllocator::new(prescan_declared_block_ids(&cleaned));
    let mut reader = Reader::from_str(&cleaned);
    reader.config_mut().trim_text(false);

    let mut buf = Vec::new();
    let mut blocks: Vec<DocBlock> = Vec::new();
    let mut fields: BTreeMap<String, String> = BTreeMap::new();
    let mut warnings: Vec<String> = Vec::new();

    let mut depth = 0usize;
    let mut seen_root = false;
    let mut closed_root = false;
    let mut active: Option<ActiveBlock> = None;
    let mut active_fields: Option<ActiveFieldsSection> = None;
    let mut parents = vec![SpanContext::Root];

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) => {
                if e.name().as_ref() == b"od-ref" {
                    return Err("填写项引用必须是自闭合元素".into());
                }
                if e.name().as_ref() == b"math" {
                    if e.attributes().next().is_some() {
                        return Err("行内公式不支持属性".into());
                    }
                    let inline = match (&mut active, depth) {
                        (Some(ActiveBlock::Paragraph { inline, .. }), 2)
                        | (
                            Some(ActiveBlock::List {
                                inline,
                                in_li: true,
                                ..
                            }),
                            3,
                        ) => inline,
                        _ => return Err("行内公式需直接位于段落或列表项中".into()),
                    };
                    inline.push_equation(read_equation(&mut reader)?)?;
                    buf.clear();
                    continue;
                }
                depth += 1;
                let tag = String::from_utf8_lossy(e.name().as_ref()).to_string();
                let attrs = read_attrs(
                    e,
                    &tag,
                    &mut warnings,
                    depth,
                    matches!(active, Some(ActiveBlock::Table(_))),
                )?;
                let parent = *parents.last().expect("root context");
                if attrs.contains_key("artwork")
                    && (closed_root || !matches!(parent, SpanContext::Document))
                {
                    return Err("静态绘图需要位于文档的顶层段落中".into());
                }
                if tag == "figure"
                    && (closed_root || !matches!(parent, SpanContext::Document))
                    && super::picture::has_layout(&attrs)
                {
                    return Err("指定精确版式的 <figure> 必须直接位于 <od-doc> 中".into());
                }
                let typography = parse_typography(parent, &tag, &attrs)?;
                if tag == "od-page-break" && attrs.contains_key("layoutRef") {
                    if closed_root || !matches!(parent, SpanContext::Document) {
                        return Err("指定版式的分页符必须直接位于 <od-doc> 中".into());
                    }
                    read_empty_page_break(&mut reader)?;
                    depth -= 1;
                } else {
                    parents.push(parent.child(&tag));
                }

                if !seen_root {
                    if tag == "od-doc" {
                        seen_root = true;
                        buf.clear();
                        continue;
                    } else {
                        return Err(format!("doc.xml 根元素必须为 <od-doc>，实际为 <{tag}>"));
                    }
                }

                if let Some(ref mut sec) = active_fields {
                    if sec.unexpected_child_depth > 0 {
                        sec.unexpected_child_depth += 1;
                    } else if let Some(ref mut entry) = sec.active_field {
                        entry.nested_depth += 1;
                        if entry.nested_depth == 1 {
                            warnings.push(format!("<od-field> 不允许嵌套元素 <{tag}>，已忽略"));
                        }
                    } else if tag == "od-field" {
                        let key = attrs
                            .get("key")
                            .map(|k| k.trim().to_string())
                            .filter(|k| !k.is_empty());
                        if key.is_none() {
                            warnings.push("忽略缺少或空 key 的 <od-field> 元素".to_string());
                        }
                        sec.active_field = Some(ActiveFieldEntry {
                            key,
                            value: String::new(),
                            nested_depth: 0,
                        });
                    } else {
                        sec.unexpected_child_depth = 1;
                        warnings.push(format!("<od-fields> 内仅允许 <od-field>，已忽略 <{tag}>"));
                    }
                } else if let Some(ref mut blk) = active {
                    blk.handle_start(&tag, &attrs, typography, &mut warnings, depth)?;
                } else if tag == "od-fields" {
                    active_fields = Some(ActiveFieldsSection {
                        active_field: None,
                        unexpected_child_depth: 0,
                    });
                } else {
                    active =
                        open_top_level_block(&tag, &attrs, &mut ids, &mut blocks, &mut warnings)?;
                }
            }
            Ok(Event::Empty(ref e)) => {
                if e.name().as_ref() == b"od-ref" {
                    let mut attrs = e.attributes();
                    let id = attrs
                        .next()
                        .transpose()
                        .map_err(|e| e.to_string())?
                        .filter(|a| a.key.as_ref() == b"id" && attrs.next().is_none())
                        .ok_or("填写项引用只能有一个 id 属性")?;
                    let id = std::str::from_utf8(&id.value).map_err(|e| e.to_string())?;
                    if !crate::models::studio_form::valid_occurrence_id(id)
                        || !matches!(parents.last(), Some(SpanContext::Text | SpanContext::Cell))
                    {
                        return Err("填写项引用标识或位置无效".into());
                    }
                    match &mut active {
                        Some(ActiveBlock::Paragraph {
                            inline,
                            artwork: None,
                            ..
                        }) => inline.push_ref(id.into()),
                        Some(ActiveBlock::Table(table)) => table.push_ref(id.into())?,
                        _ => return Err("填写项仅能位于普通段落或表格单元格中".into()),
                    }
                    buf.clear();
                    continue;
                }
                if e.name().as_ref() == b"math" {
                    return Err("行内公式不能为空".into());
                }
                let tag = String::from_utf8_lossy(e.name().as_ref()).to_string();
                let attrs = read_attrs(
                    e,
                    &tag,
                    &mut warnings,
                    depth + 1,
                    matches!(active, Some(ActiveBlock::Table(_))),
                )?;
                parse_typography(*parents.last().expect("root context"), &tag, &attrs)?;

                if tag == "od-page-break"
                    && attrs.contains_key("layoutRef")
                    && (closed_root || !matches!(parents.last(), Some(SpanContext::Document)))
                {
                    return Err("指定版式的分页符必须直接位于 <od-doc> 中".into());
                }
                if attrs.contains_key("artwork")
                    && (closed_root || !matches!(parents.last(), Some(SpanContext::Document)))
                {
                    return Err("静态绘图需要位于文档的顶层段落中".into());
                }
                if tag == "figure" && super::picture::has_layout(&attrs) {
                    return Err("指定精确版式的 <figure> 必须包含图片".into());
                }
                if tag == "table"
                    && (attrs.contains_key("data-grid")
                        || attrs.contains_key("data-layout-ref")
                        || attrs.contains_key("data-repeat-rows"))
                {
                    return Err("网格表格必须包含行".into());
                }
                if !seen_root {
                    if tag == "od-doc" {
                        seen_root = true;
                        closed_root = true;
                        buf.clear();
                        continue;
                    } else {
                        return Err(format!("doc.xml 根元素必须为 <od-doc>，实际为 <{tag}/>"));
                    }
                }

                if let Some(ref mut sec) = active_fields {
                    if sec.unexpected_child_depth > 0 {
                        // inside skipped unexpected sibling
                    } else if sec.active_field.is_some() {
                        warnings.push(format!("<od-field> 不允许嵌套元素 <{tag}/>，已忽略"));
                    } else if tag == "od-field" {
                        let key = attrs
                            .get("key")
                            .map(|k| k.trim().to_string())
                            .filter(|k| !k.is_empty());
                        if key.is_some() {
                            record_parsed_field(&mut fields, key, String::new(), &mut warnings);
                        } else {
                            warnings.push("忽略缺少或空 key 的 <od-field> 元素".to_string());
                        }
                    } else {
                        warnings.push(format!("<od-fields> 内仅允许 <od-field>，已忽略 <{tag}/>"));
                    }
                } else if let Some(ref mut blk) = active {
                    blk.handle_empty(&tag, &attrs, &mut warnings, depth + 1)?;
                } else if tag == "od-fields" {
                    // Self-closing <od-fields/> is valid and represents zero fields.
                } else if let Some(void_block) =
                    parse_void_top_level_block(&tag, &attrs, &mut ids, &mut warnings)
                {
                    blocks.push(void_block);
                } else if matches!(tag.as_str(), "p" | "h1" | "h2" | "h3" | "h4") {
                    let block =
                        open_top_level_block(&tag, &attrs, &mut ids, &mut blocks, &mut warnings)?
                            .expect("recognized paragraph or heading tag");
                    blocks.push(block.finalize()?);
                }
            }
            Ok(Event::Text(ref e)) => {
                let txt = e
                    .unescape()
                    .map_err(|err| format!("解析 doc.xml 文本实体失败: {err}"))?;
                if let Some(ref mut sec) = active_fields {
                    if sec.unexpected_child_depth == 0 {
                        if let Some(ref mut entry) = sec.active_field {
                            if entry.nested_depth == 0 {
                                entry.value.push_str(&txt);
                            }
                        } else if !txt.trim().is_empty() {
                            warnings.push("<od-fields> 内包含非空白自由文本，已忽略".to_string());
                        }
                    }
                } else if let Some(ref mut blk) = active {
                    blk.handle_text(&txt)?;
                }
            }
            Ok(Event::CData(ref e)) => {
                let txt = String::from_utf8_lossy(e.as_ref()).to_string();
                if let Some(ref mut sec) = active_fields {
                    if sec.unexpected_child_depth == 0 {
                        if let Some(ref mut entry) = sec.active_field {
                            if entry.nested_depth == 0 {
                                entry.value.push_str(&txt);
                            }
                        } else if !txt.trim().is_empty() {
                            warnings.push("<od-fields> 内包含非空白自由文本，已忽略".to_string());
                        }
                    }
                } else if let Some(ref mut blk) = active {
                    blk.handle_cdata(&txt)?;
                }
            }
            Ok(Event::End(ref e)) => {
                depth = depth.checked_sub(1).ok_or("doc.xml 标签未配对")?;
                parents.pop();
                let tag = String::from_utf8_lossy(e.name().as_ref()).to_string();
                if let Some(ref mut sec) = active_fields {
                    if sec.unexpected_child_depth > 0 {
                        sec.unexpected_child_depth -= 1;
                    } else if let Some(mut entry) = sec.active_field.take() {
                        if entry.nested_depth > 0 {
                            entry.nested_depth -= 1;
                            sec.active_field = Some(entry);
                        } else {
                            record_parsed_field(&mut fields, entry.key, entry.value, &mut warnings);
                        }
                    } else if tag == "od-fields" {
                        active_fields = None;
                    }
                } else {
                    let should_close_active = active
                        .as_mut()
                        .map(|blk| blk.handle_end(&tag, depth + 1))
                        .unwrap_or(false);

                    if should_close_active {
                        if let Some(blk) = active.take() {
                            blocks.push(blk.finalize()?);
                        }
                    } else if active.is_none() && tag == "od-doc" {
                        closed_root = true;
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => {
                return Err(format!(
                    "解析 doc.xml 语法错误（字节位置 {}）: {e}",
                    reader.error_position()
                ));
            }
            _ => {}
        }
        buf.clear();
    }

    if !seen_root {
        return Err("doc.xml 缺少根元素 <od-doc>".to_string());
    }
    if active.is_some() || active_fields.is_some() || !closed_root {
        return Err("解析 doc.xml 语法错误：存在未闭合的 XML 标签".to_string());
    }

    crate::models::validate_paragraph_artwork(&blocks)?;
    Ok(ParsedOdDocument {
        blocks,
        fields,
        warnings,
    })
}
