use super::super::theme::{parse_theme_for_script, ThemeInfo};
use crate::common::xml::{attr_val, local_name_str};
use crate::ooxml::package::{parse_document_rels, MAX_TOTAL_XML_READ_BYTES, MAX_XML_ENTRY_BYTES};
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use std::io::{Cursor, Read};
use zip::result::ZipError;
use zip::ZipArchive;

pub(super) struct Parts {
    pub styles: Option<String>,
    pub numbering: Option<String>,
    pub theme: ThemeInfo,
}

impl Parts {
    // Read only these small parts from the session's bytes. Loading all entries
    // would inflate embedded images for every paragraph selection.
    pub fn load(bytes: &[u8]) -> Result<Self, String> {
        let mut archive =
            ZipArchive::new(Cursor::new(bytes)).map_err(|e| format!("无法打开范文压缩包: {e}"))?;
        let mut remaining = MAX_TOTAL_XML_READ_BYTES;
        let mut read = |name: &str| -> Result<Option<String>, String> {
            let file = match archive.by_name(name) {
                Ok(file) => file,
                Err(ZipError::FileNotFound) => return Ok(None),
                Err(e) => return Err(format!("无法打开 {name}: {e}")),
            };
            let limit = remaining.min(MAX_XML_ENTRY_BYTES);
            let mut xml = String::new();
            file.take(limit + 1)
                .read_to_string(&mut xml)
                .map_err(|e| format!("无法读取 {name}: {e}"))?;
            if xml.len() as u64 > limit {
                return Err(format!("{name} 超出 XML 大小限制"));
            }
            remaining -= xml.len() as u64;
            Ok(Some(xml))
        };
        let rels = if let Some(xml) = read("word/_rels/document.xml.rels")? {
            scan(&xml, "Relationships", |_, _, _| {})?;
            parse_document_rels(&xml)
        } else {
            Default::default()
        };
        let theme = if let Some(xml) = read(
            rels.theme_path
                .as_deref()
                .unwrap_or("word/theme/theme1.xml"),
        )? {
            let settings = read(rels.settings_path.as_deref().unwrap_or("word/settings.xml"))?;
            source_theme(&xml, settings.as_deref())?
        } else {
            ThemeInfo::default()
        };
        Ok(Self {
            theme,
            styles: read(rels.styles_path.as_deref().unwrap_or("word/styles.xml"))?,
            numbering: read(
                rels.numbering_path
                    .as_deref()
                    .unwrap_or("word/numbering.xml"),
            )?,
        })
    }
}

// A theme often contains different Japanese, Korean and Chinese faces.
// Select the script declared by the package, never one inferred from a preset.
fn source_theme(xml: &str, settings: Option<&str>) -> Result<ThemeInfo, String> {
    let mut language = None;
    if let Some(settings) = settings {
        scan(settings, "settings", |parent, tag, e| {
            if parent == "/settings" && tag == "themeFontLang" {
                language = attr(e, "eastAsia").map(|s| s.to_ascii_lowercase());
            }
        })?;
    }
    let mut scripts = std::collections::HashSet::new();
    scan(xml, "theme", |parent, tag, e| {
        if tag == "font" && (parent.ends_with("/majorFont") || parent.ends_with("/minorFont")) {
            if let Some(script) = attr(e, "script") {
                if matches!(script.as_str(), "Hans" | "Hant" | "Jpan" | "Hang") {
                    scripts.insert(script);
                }
            }
        }
    })?;
    let script = match language.as_deref() {
        Some("zh-cn" | "zh-sg" | "zh-hans" | "zh-hans-cn" | "zh-hans-sg") => Some("Hans"),
        Some(
            "zh-tw" | "zh-hk" | "zh-mo" | "zh-hant" | "zh-hant-tw" | "zh-hant-hk" | "zh-hant-mo",
        ) => Some("Hant"),
        Some("ja" | "ja-jp") => Some("Jpan"),
        Some("ko" | "ko-kr") => Some("Hang"),
        None if scripts.len() == 1 => scripts.iter().next().map(String::as_str),
        _ => None,
    };
    let mut theme = parse_theme_for_script(xml, script);
    for name in [
        &mut theme.major_latin,
        &mut theme.minor_latin,
        &mut theme.major_ea,
        &mut theme.minor_ea,
        &mut theme.major_script,
        &mut theme.minor_script,
    ]
    .into_iter()
    .flatten()
    {
        *name = quick_xml::escape::unescape(name)
            .map_err(|err| err.to_string())?
            .into_owned();
    }
    Ok(theme)
}

pub(super) fn attr(element: &BytesStart<'_>, key: &str) -> Option<String> {
    attr_val(element, key).map(|raw| {
        quick_xml::escape::unescape(&raw)
            .expect("scan validates XML attribute escapes")
            .into_owned()
    })
}

// Exact parent paths keep revision history, nested drawings and paragraph
// marks out of the selected run. Reject a partial tree instead of displaying
// the properties that happened to precede a malformed closing tag.
pub(super) fn scan(
    xml: &str,
    root: &str,
    visit: impl FnMut(&str, &str, &BytesStart<'_>),
) -> Result<(), String> {
    scan_with_run_text(xml, root, visit, |_| {})
}

// These are the paragraph layers the resolver actually reads. Checking only
// the last local name would allow a foreign or nested pPr to supply or hide
// measurements that cannot be represented on the selected paragraph.
fn paragraph_spacing_host(parent: &str) -> bool {
    matches!(
        parent,
        "/p/pPr"
            | "/styles/docDefaults/pPrDefault/pPr"
            | "/styles/style/pPr"
            | "/styles/style/tblStylePr/pPr"
            | "/numbering/abstractNum/lvl/pPr"
            | "/numbering/num/lvlOverride/lvl/pPr"
    )
}

// Style layers read local names after scanning. Do not let a foreign val or
// even xmlns:val mask the actual Word value before inheritance is resolved.
fn style_run_switch(
    parent: &str,
    word: bool,
    e: &BytesStart<'_>,
    highlight: bool,
) -> Result<(), String> {
    if !word
        || !matches!(
            parent,
            "/styles/docDefaults/rPrDefault/rPr"
                | "/styles/style/rPr"
                | "/styles/style/tblStylePr/rPr"
        )
    {
        return Err("样式高亮、粗体或斜体的命名空间或位置无效".into());
    }
    let mut seen = false;
    for a in e.attributes() {
        let a = a.expect("scan validates XML attributes");
        match a.key.as_ref() {
            b"w:val" if !seen => seen = true,
            key if key.starts_with(b"xmlns:")
                && !key[6..].contains(&b':')
                && key != b"xmlns:val" => {}
            _ => return Err("样式高亮、粗体或斜体属性无效".into()),
        }
    }
    if highlight && !seen {
        return Err("样式高亮缺少 Word 属性值".into());
    }
    Ok(())
}

pub(super) fn scan_with_run_text(
    xml: &str,
    root: &str,
    mut visit: impl FnMut(&str, &str, &BytesStart<'_>),
    mut run_text: impl FnMut(&str),
) -> Result<(), String> {
    let mut reader = Reader::from_str(xml);
    let mut parent = String::new();
    let mut found = false;
    let mut styles_bound = false;
    let mut inside_style_switch = false;
    // Direct paragraph fragments inherit w: from the checked document root.
    // The stack tracks every ancestor, including namespace rebindings.
    let mut word_path = Vec::new();
    let mut table_style = false;
    loop {
        let event = reader
            .read_event()
            .map_err(|e| format!("解析 {root} 失败: {e}"))?;
        if inside_style_switch {
            if !matches!(event, Event::End(_)) {
                return Err("样式高亮、粗体和斜体必须是空元素".into());
            }
            inside_style_switch = false;
        }
        match &event {
            Event::Start(e) | Event::Empty(e) => {
                let name = local_name_str(e.name().as_ref());
                if parent.ends_with("/pPr/spacing") {
                    return Err("段距属性不能包含子元素".into());
                }
                if parent.is_empty() {
                    if found || name != root {
                        return Err(format!("范文中的 {root} 元素无效"));
                    }
                    found = true;
                }
                let mut word = word_path.last().copied().unwrap_or(true)
                    && e.name().as_ref().strip_prefix(b"w:") == Some(name.as_bytes());
                // Table parents have their own validator, which identifies
                // the offending table in the source document.
                let reference = matches!(name.as_str(), "rStyle" | "pStyle")
                    || (name == "basedOn" && parent == "/styles/style" && !table_style);
                let mut paragraph_units = false;
                for attribute in e.attributes() {
                    let item = attribute.map_err(|err| format!("{root} 属性无效: {err}"))?;
                    if reference
                        && crate::common::xml::local_name_bytes(item.key.as_ref()) == b"val"
                        && item.key.as_ref() != b"w:val"
                    {
                        return Err("样式引用的值必须属于 Word 命名空间".into());
                    }
                    paragraph_units |= matches!(
                        item.key.local_name().as_ref(),
                        b"beforeLines" | b"afterLines" | b"beforeAutospacing" | b"afterAutospacing"
                    );
                    if item.key.as_ref() == b"xmlns:w" {
                        let bound = item.value.as_ref() == crate::ooxml::spec::W_NS.as_bytes();
                        word &= bound;
                        if parent.is_empty() {
                            styles_bound = bound;
                        }
                    }
                    item.unescape_value()
                        .map_err(|err| format!("{root} 属性值无效: {err}"))?;
                }
                if parent == "/styles" && name == "style" {
                    table_style = attr(e, "type").as_deref() == Some("table");
                }
                if reference && !word {
                    return Err("样式引用不属于 Word 命名空间".into());
                }
                if paragraph_units
                    && (!word || name != "spacing" || !paragraph_spacing_host(&parent))
                {
                    return Err("按行或自动设置的段距位置无效".into());
                }
                if root == "styles"
                    && matches!(name.as_str(), "highlight" | "b" | "i" | "bCs" | "iCs")
                {
                    style_run_switch(&parent, word && styles_bound, e, name == "highlight")?;
                    inside_style_switch = matches!(event, Event::Start(_));
                }
                visit(&parent, &name, e);
                if matches!(event, Event::Start(_)) {
                    word_path.push(word);
                    if word_path.len() > 256 {
                        return Err(format!("{root} 的 XML 嵌套过深"));
                    }
                    parent.push('/');
                    parent.push_str(&name);
                }
            }
            Event::Text(t)
                if parent.ends_with("/pPr/spacing") && !t.iter().all(u8::is_ascii_whitespace) =>
            {
                return Err("段距属性不能包含文字".into());
            }
            Event::CData(_) if parent.ends_with("/pPr/spacing") => {
                return Err("段距属性不能包含文字".into());
            }
            Event::Text(text) if parent == "/r/t" => {
                let text = text
                    .unescape()
                    .map_err(|err| format!("文字内容无效: {err}"))?;
                run_text(&text);
            }
            Event::CData(text) if parent == "/r/t" => {
                let text = text
                    .decode()
                    .map_err(|err| format!("文字内容无效: {err}"))?;
                run_text(&text);
            }
            Event::End(_) => {
                let pos = parent
                    .rfind('/')
                    .ok_or_else(|| format!("{root} 结束标记无效"))?;
                parent.truncate(pos);
                word_path.pop();
            }
            Event::DocType(_) => return Err(format!("{root} 包含不支持的文档类型声明")),
            Event::Eof if found && parent.is_empty() => return Ok(()),
            Event::Eof => return Err(format!("范文中的 {root} 不完整")),
            _ => {}
        }
    }
}
