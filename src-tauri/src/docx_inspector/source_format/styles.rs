use super::super::numbering_parse::parse_numbering_xml;
use super::super::styles_xml::style_identity;
use super::super::theme::ThemeInfo;
use super::properties::{known, missing, Layer, Values, PARAGRAPH_KEYS, RUN_KEYS};
use super::xml::{attr, scan};
use std::collections::{HashMap, HashSet};

#[derive(Default)]
struct Style {
    based_on: Option<String>,
    layer: Layer,
    whole_table: Layer,
    conditional: Layer,
}

#[derive(Default)]
pub(super) struct Styles {
    pub defaults: Layer,
    named: HashMap<String, Style>,
    default_ids: HashMap<&'static str, String>,
}

fn warn_once(warnings: &mut Vec<String>, reason: &str) {
    if !warnings.iter().any(|item| item == reason) {
        warnings.push(reason.into());
    }
}

impl Styles {
    pub fn parse(xml: Option<&str>, theme: &ThemeInfo) -> Result<Self, String> {
        let mut styles = Styles {
            defaults: Layer::new("docDefaults", None),
            ..Default::default()
        };
        let Some(xml) = xml else { return Ok(styles) };
        let mut current = None;
        let mut whole_table = false;
        scan(xml, "styles", |parent, name, e| match parent {
            "/styles/docDefaults/rPrDefault/rPr" => styles.defaults.run(name, e, theme),
            "/styles/docDefaults/pPrDefault/pPr" => styles.defaults.paragraph(name, e),
            "/styles/docDefaults/pPrDefault/pPr/numPr" => styles.defaults.num_pr(name, e),
            "/styles" if name == "style" => {
                let (kind, id, default) = style_identity(e);
                let origin = match kind.as_str() {
                    "paragraph" | "" => "paragraphStyle",
                    "character" => "characterStyle",
                    "table" => "tableStyle",
                    _ => {
                        current = None;
                        return;
                    }
                };
                let id = quick_xml::escape::unescape(&id)
                    .expect("validated style ID")
                    .into_owned();
                if default {
                    styles.default_ids.insert(origin, id.clone());
                }
                styles.named.insert(
                    id.clone(),
                    Style {
                        layer: Layer::new(origin, Some(&id)),
                        whole_table: Layer::new(origin, Some(&id)),
                        ..Default::default()
                    },
                );
                current = Some(id);
            }
            _ => {
                let Some(style) = current.as_ref().and_then(|id| styles.named.get_mut(id)) else {
                    return;
                };
                match parent {
                    "/styles/style" if name == "basedOn" => style.based_on = attr(e, "val"),
                    "/styles/style" if name == "tblStylePr" => {
                        whole_table = attr(e, "type").as_deref() == Some("wholeTable")
                    }
                    "/styles/style/rPr" => style.layer.run(name, e, theme),
                    "/styles/style/pPr" => style.layer.paragraph(name, e),
                    "/styles/style/pPr/numPr" => style.layer.num_pr(name, e),
                    "/styles/style/tblStylePr/pPr" | "/styles/style/tblStylePr/rPr" => {
                        let layer = if whole_table {
                            &mut style.whole_table
                        } else {
                            &mut style.conditional
                        };
                        if parent.ends_with("/pPr") {
                            layer.paragraph(name, e);
                        } else {
                            layer.run(name, e, theme);
                        }
                    }
                    _ => {}
                }
            }
        })?;
        Ok(styles)
    }

    pub fn paragraph_style<'a>(&'a self, selected: Option<&'a str>) -> Option<&'a str> {
        selected.or_else(|| self.default_ids.get("paragraphStyle").map(String::as_str))
    }

    pub fn apply(
        &self,
        origin: &'static str,
        id: Option<&str>,
        out: &mut Values,
        warnings: &mut Vec<String>,
    ) {
        let mut next = id.or_else(|| self.default_ids.get(origin).map(String::as_str));
        let mut chain = Vec::new();
        let mut seen = HashSet::new();
        while let Some(id) = next {
            let style = self.named.get(id).filter(|s| s.layer.origin == origin);
            let problem = if !seen.insert(id) {
                Some(format!("样式 {id} 的继承存在循环"))
            } else if style.is_none() {
                Some(format!("缺少可用的样式 {id}"))
            } else {
                None
            };
            if let Some(reason) = problem {
                warn_once(warnings, &reason);
                for key in RUN_KEYS.into_iter().chain(["hAnsi"]).chain(PARAGRAPH_KEYS) {
                    if origin == "characterStyle" && PARAGRAPH_KEYS.contains(&key) {
                        continue;
                    }
                    let mut property = missing(key, &reason);
                    property.origin = Some(origin.to_string());
                    property.style_id = Some(id.to_string());
                    out.insert(key, property);
                }
                break;
            }
            let style = style.expect("style checked above");
            chain.push(style);
            next = style.based_on.as_deref();
        }
        for style in chain.into_iter().rev() {
            style.layer.apply(out);
            if origin == "tableStyle" {
                style.whole_table.apply(out);
                if !style.conditional.values.is_empty() {
                    let reason = "表格含条件样式，无法确认当前单元格启用的条件";
                    warn_once(warnings, reason);
                    for &key in style.conditional.values.keys() {
                        let mut property = missing(key, reason);
                        property.origin = Some("tableStyle".into());
                        property.style_id = style.layer.style_id.clone();
                        out.insert(key, property);
                    }
                }
            }
        }
    }
}

// A list level contributes paragraph formatting below paragraph styles.
// Its marker's rPr does not change the font of the authored text.
pub(super) fn numbering(
    xml: Option<&str>,
    paragraph: &Values,
    selected_style: Option<&str>,
    warnings: &mut Vec<String>,
) -> Result<Layer, String> {
    let mut layer = Layer::new("numbering", None);
    let Some(num_id) = known(paragraph, "numId").filter(|id| *id != "0") else {
        return Ok(layer);
    };
    let Some(xml) = xml else {
        warn_once(warnings, "未找到编号定义，无法确定编号格式及其缩进");
        return Ok(layer);
    };
    let numbering = parse_numbering_xml(xml);
    // The applied paragraph style can select a level in its own list,
    // even when the numId comes from its parent or from the paragraph.
    let style_level = selected_style.and_then(|id| numbering.style_level(num_id, id));
    let level = known(paragraph, "ilvl")
        .and_then(|raw| raw.parse().ok())
        .or(style_level);
    if level.is_none() && paragraph.contains_key("ilvl") {
        return Ok(layer);
    }
    let level = level.unwrap_or(0);
    if !paragraph.contains_key("ilvl") {
        let value = layer.set("ilvl", Some(level.to_string()), None);
        if style_level.is_none() {
            value.reason = Some("编号未指定级别，使用 Word 的首级编号".into());
        }
    }
    if let Some((fmt, pattern)) = numbering.resolve(num_id, level) {
        layer.set("numFormat", Some(fmt.into()), None);
        layer.set(
            "numText",
            Some(
                quick_xml::escape::unescape(pattern)
                    .map_err(|err| err.to_string())?
                    .into_owned(),
            ),
            None,
        );
    }
    let abstract_id = numbering.abstract_id(num_id);
    let mut instance = false;
    let mut abstract_num = false;
    let mut matching = false;
    let mut override_level = false;
    let mut overrides = Layer::new("numbering", None);
    scan(xml, "numbering", |parent, tag, e| match (parent, tag) {
        ("/numbering", "abstractNum") => {
            abstract_num =
                abstract_id.is_some() && attr(e, "abstractNumId").as_deref() == abstract_id;
        }
        ("/numbering/abstractNum", "lvl") => {
            matching =
                abstract_num && attr(e, "ilvl").and_then(|s| s.parse::<u8>().ok()) == Some(level);
        }
        ("/numbering/abstractNum/lvl/pPr", _) if matching => layer.paragraph(tag, e),
        ("/numbering", "num") => instance = attr(e, "numId").as_deref() == Some(num_id),
        ("/numbering/num", "lvlOverride") => {
            override_level =
                instance && attr(e, "ilvl").and_then(|s| s.parse::<u8>().ok()) == Some(level);
        }
        ("/numbering/num/lvlOverride/lvl", "numFmt") if override_level => {
            overrides.set("numFormat", attr(e, "val"), None);
        }
        ("/numbering/num/lvlOverride/lvl", "lvlText") if override_level => {
            overrides.set("numText", attr(e, "val"), None);
        }
        ("/numbering/num/lvlOverride/lvl/pPr", _) if override_level => overrides.paragraph(tag, e),
        _ => {}
    })?;
    overrides.apply(&mut layer.values);
    if !layer.values.contains_key("numFormat") {
        warn_once(warnings, "找不到段落对应的编号级别，未推测编号内容");
    }
    Ok(layer)
}
