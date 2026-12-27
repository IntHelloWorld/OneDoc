//! Resolve the style references in retained material, including the actual
//! inherited chain. The generated document must not pick a replacement
//! for a missing, ambiguous or differently typed style.
use super::{SanitizedDotxShell, W_NS};
use quick_xml::events::{BytesStart, Event};
use quick_xml::name::{Namespace, ResolveResult};
use quick_xml::{NsReader, Reader};
use std::collections::{HashMap, HashSet};

const BAD: &str = "固定区或页眉页脚引用的样式缺失、冲突或存在循环继承";

fn attr(e: &BytesStart<'_>, key: &[u8]) -> Result<String, String> {
    let value = e
        .try_get_attribute(key)
        .map_err(|_| BAD)?
        .ok_or(BAD)?
        .unescape_value()
        .map_err(|_| BAD)?;
    if value.trim().is_empty() {
        return Err(BAD.into());
    }
    Ok(value.into_owned())
}

#[derive(Default)]
struct Style {
    kind: String,
    parent: Option<String>,
    linked: Option<String>,
    next: Option<String>,
    numbered: bool,
    default: bool,
}

fn index(xml: &str) -> Result<HashMap<String, Style>, String> {
    let mut reader = NsReader::from_str(xml);
    reader.config_mut().expand_empty_elements = true;
    let mut styles = HashMap::new();
    let mut current: Option<(String, Style)> = None;
    let mut depth = 0usize;
    loop {
        match reader.read_event().map_err(|_| BAD)? {
            Event::Start(e) => {
                let q = e.name();
                let (ns, name) = reader.resolve_element(q);
                let word = ns == ResolveResult::Bound(Namespace(W_NS.as_bytes()));
                if (depth == 1 && name.as_ref() == b"style")
                    || (depth == 2
                        && current.is_some()
                        && matches!(name.as_ref(), b"basedOn" | b"link" | b"next"))
                {
                    if !word
                        || !q.as_ref().starts_with(b"w:")
                        || e.attributes().any(|a| {
                            !a.is_ok_and(|a| {
                                a.key.as_ref() != b"xmlns:w"
                                    && (!matches!(
                                        a.key.local_name().as_ref(),
                                        b"default" | b"styleId" | b"type" | b"val"
                                    ) || a.key.as_ref().starts_with(b"w:"))
                            })
                        })
                    {
                        return Err(BAD.into());
                    }
                    if depth == 1 {
                        current = Some((
                            attr(&e, b"w:styleId")?,
                            Style {
                                kind: attr(&e, b"w:type")?,
                                default: match e
                                    .try_get_attribute("w:default")
                                    .map_err(|_| BAD)?
                                    .as_ref()
                                    .map(|a| a.value.as_ref())
                                {
                                    Some(b"1" | b"true" | b"on") => true,
                                    None | Some(b"0" | b"false" | b"off") => false,
                                    _ => return Err(BAD.into()),
                                },
                                ..Style::default()
                            },
                        ));
                    } else if let Some((_, style)) = &mut current {
                        let reference = match name.as_ref() {
                            b"link" => &mut style.linked,
                            b"next" => &mut style.next,
                            _ => &mut style.parent,
                        };
                        if reference.replace(attr(&e, b"w:val")?).is_some() {
                            return Err(BAD.into());
                        }
                    }
                }
                // A compiler-generated list can accidentally satisfy a missing
                // source numId. Exclude indirect numbering on the retained chain.
                if name.as_ref() == b"numPr" {
                    // Document defaults may reach every fixed paragraph,
                    // including ones with no explicit style or parent.
                    let (_, style) = current.as_mut().ok_or(BAD)?;
                    style.numbered = true;
                }
                depth += 1;
            }
            Event::End(_) => {
                depth = depth.checked_sub(1).ok_or(BAD)?;
                if depth == 1 {
                    if let Some((id, style)) = current.take() {
                        if styles.insert(id, style).is_some() {
                            return Err(BAD.into());
                        }
                    }
                }
            }
            Event::Eof if depth == 0 => return Ok(styles),
            Event::Eof => return Err(BAD.into()),
            _ => {}
        }
    }
}

fn resolve<'a>(xml: &str, parts: impl IntoIterator<Item = &'a str>) -> Result<(), String> {
    let mut refs = HashSet::new();
    let mut defaults = HashSet::new();
    for part in parts {
        let mut reader = Reader::from_str(part);
        reader.config_mut().expand_empty_elements = true;
        let mut owners = Vec::new();
        loop {
            match reader.read_event().map_err(|_| BAD)? {
                Event::Start(e) => {
                    let kind = match e.name().as_ref() {
                        b"w:p" => {
                            owners.push(("paragraph", false));
                            continue;
                        }
                        b"w:r" => {
                            owners.push(("character", false));
                            continue;
                        }
                        b"w:tbl" => {
                            owners.push(("table", false));
                            continue;
                        }
                        b"w:pStyle" => "paragraph",
                        b"w:rStyle" => "character",
                        b"w:tblStyle" => "table",
                        _ => continue,
                    };
                    refs.insert((kind, attr(&e, b"w:val")?));
                    if let Some((owner, explicit)) = owners.last_mut() {
                        if *owner == kind {
                            *explicit = true;
                        }
                    }
                }
                Event::End(e) if matches!(e.name().as_ref(), b"w:p" | b"w:r" | b"w:tbl") => {
                    let (kind, explicit) = owners.pop().ok_or(BAD)?;
                    if !explicit {
                        defaults.insert(kind);
                    }
                }
                Event::Eof if owners.is_empty() => break,
                Event::Eof => return Err(BAD.into()),
                _ => (),
            }
        }
    }
    let styles = index(xml)?;
    for kind in defaults {
        let mut matches = styles.iter().filter(|(_, s)| s.default && s.kind == kind);
        if let Some((id, _)) = matches.next() {
            if matches.next().is_some() {
                return Err(BAD.into());
            }
            refs.insert((kind, id.clone()));
        }
    }
    let mut checked = HashSet::new();
    // Linked paragraph and character styles may point back at one another.
    // Only the inheritance walk is required to be acyclic.
    let mut pending: Vec<_> = refs.iter().map(|(kind, id)| (*kind, id.as_str())).collect();
    while let Some((kind, id)) = pending.pop() {
        let mut seen = HashSet::new();
        let mut next = Some(id);
        while let Some(key) = next {
            if checked.contains(&(kind, key)) {
                break;
            }
            if !seen.insert(key) {
                return Err(BAD.into());
            }
            let style = styles.get(key).filter(|s| s.kind == kind).ok_or(BAD)?;
            if style.numbered {
                return Err("固定区引用的样式包含未验证的列表编号".into());
            }
            if let Some(target) = &style.linked {
                let other = match kind {
                    "paragraph" => "character",
                    "character" => "paragraph",
                    _ => return Err(BAD.into()),
                };
                pending.push((other, target));
            }
            if let Some(target) = &style.next {
                if kind != "paragraph" {
                    return Err(BAD.into());
                }
                pending.push(("paragraph", target));
            }
            next = style.parent.as_deref();
        }
        checked.extend(seen.into_iter().map(|key| (kind, key)));
    }
    Ok(())
}

pub(super) fn validate(shell: &SanitizedDotxShell) -> Result<(), String> {
    resolve(
        shell.styles_xml.as_deref().unwrap_or_default(),
        [&shell.prefix_xml, &shell.suffix_xml]
            .into_iter()
            .chain(shell.headers.values())
            .chain(shell.footers.values())
            .map(String::as_str),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_fixed_table_cannot_inherit_unverified_numbering_by_default() {
        let xml = format!(
            r#"<w:styles xmlns:w="{W_NS}"><w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:style><w:style w:type="table" w:styleId="Plain"/></w:styles>"#
        );
        assert!(resolve(&xml, ["<w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>"]).is_err());
        resolve(
            &xml,
            [r#"<w:tbl><w:tblPr><w:tblStyle w:val="Plain"/></w:tblPr></w:tbl>"#],
        )
        .unwrap();
        resolve(&xml, ["<w:p/>"]).unwrap();
        let inherited = xml.replace("</w:styles>", r#"<w:docDefaults><w:pPrDefault><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:pPrDefault></w:docDefaults></w:styles>"#);
        assert!(resolve(&inherited, ["<w:p/>"]).is_err());
        let alternate = xml.replace("w:default", &format!(r#"xmlns:x="{W_NS}" x:default"#));
        assert!(resolve(&alternate, ["<w:tbl/>"]).is_err());
    }

    #[test]
    fn inherited_story_styles_require_unique_compatible_owners() {
        let story = r#"<w:pPr><w:pStyle w:val="Footer"/></w:pPr>"#;
        let check = |body: &str| {
            resolve(
                &format!(r#"<w:styles xmlns:w="{W_NS}">{body}</w:styles>"#),
                [story],
            )
        };
        let base = r#"<w:style w:type="paragraph" w:styleId="Base"/>"#;
        let footer =
            r#"<w:style w:type="paragraph" w:styleId="Footer"><w:basedOn w:val="Base"/></w:style>"#;
        check(&format!("{base}{footer}")).unwrap();
        let pair = r#"<w:style w:type="paragraph" w:styleId="Footer"><w:next w:val="Footer"/><w:link w:val="Char"/></w:style><w:style w:type="character" w:styleId="Char"><w:link w:val="Footer"/></w:style>"#;
        check(pair).unwrap();
        for bad in [
            pair.replace("character", "paragraph"),
            pair.replace("w:val=\"Char\"", "w:val=\"Missing\""),
            pair.replace("w:next w:val=\"Footer\"", "w:next w:val=\"Char\""),
            format!(
                "{}{footer}",
                base.replace(
                    "/>",
                    r#"><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:style>"#
                )
            ),
            base.to_string(),
            footer.to_string(),
            format!("{base}{base}{footer}"),
            format!("{}{footer}", base.replace("paragraph", "character")),
            format!(
                "{base}{}",
                footer.replace("w:val=\"Base\"", "w:val=\"Footer\"")
            ),
            format!(
                "{base}{}",
                footer.replace("<w:basedOn", "<w:basedOn xmlns:w=\"urn:other\"")
            ),
        ] {
            assert!(check(&bad).is_err(), "{bad}");
        }
    }
}
