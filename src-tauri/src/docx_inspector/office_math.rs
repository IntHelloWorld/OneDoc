//! Read one inline Office Math subtree. Only structured text leaves the reader.
use crate::models::TextRun;
use crate::ooxml::spec::W_NS;
use quick_xml::events::{BytesStart, Event};
use quick_xml::name::{Namespace, ResolveResult};
use quick_xml::NsReader;

const MATH_NS: &[u8] = b"http://schemas.openxmlformats.org/officeDocument/2006/math";
const STRICT_MATH_NS: &[u8] = b"http://purl.oclc.org/ooxml/officeDocument/math";
const STRICT_WORD_NS: &[u8] = b"http://purl.oclc.org/ooxml/wordprocessingml/main";
const MAX_XML_BYTES: u64 = 256 * 1024;
const MAX_ELEMENTS: usize = 8192;
const MAX_XML_DEPTH: usize = 64;
const MAX_SOURCE_BYTES: usize = 4096;

// An explicitly tagged inline rich-text control separates adjacent equations.
// Track only the exact Word paths; ordinary controls remain unsupported.
#[derive(Default)]
pub(super) struct Boundary {
    wrapper: bool,
    properties: bool,
    tagged: bool,
    content: bool,
}

impl Boundary {
    pub(super) fn observe(
        &mut self,
        reader: &NsReader<&[u8]>,
        e: &BytesStart<'_>,
        depth: usize,
    ) -> Result<(), String> {
        let word = matches!(reader.resolve_element(e.name()).0,
            ResolveResult::Bound(Namespace(uri)) if uri==W_NS.as_bytes() || uri==STRICT_WORD_NS);
        let local = e.local_name();
        match depth {
            3 => {
                *self = Self {
                    wrapper: word && local.as_ref() == b"sdt",
                    ..Self::default()
                }
            }
            4 if self.wrapper => {
                self.properties = word && local.as_ref() == b"sdtPr";
                self.content = word && local.as_ref() == b"sdtContent" && self.tagged;
            }
            5 if self.properties && word && local.as_ref() == b"tag" => {
                for a in e.attributes() {
                    let a = a.map_err(|e| e.to_string())?;
                    let (ns, key) = reader.resolve_attribute(a.key);
                    if matches!(ns,ResolveResult::Bound(Namespace(uri)) if uri==W_NS.as_bytes() || uri==STRICT_WORD_NS)
                        && key.as_ref() == b"val"
                    {
                        self.tagged = a.unescape_value().map_err(|e| e.to_string())?
                            == crate::ooxml::spec::INLINE_MATH_TAG;
                    }
                }
            }
            _ => {}
        }
        Ok(())
    }

    pub(super) fn accepts(&self, depth: usize) -> bool {
        depth == 3 || (depth == 5 && self.content)
    }
}

pub(super) fn is_math(reader: &NsReader<&[u8]>, e: &BytesStart<'_>, local: &str) -> bool {
    matches!(local, "oMath" | "oMathPara")
        && matches!(
            reader.resolve_element(e.name()).0,
            ResolveResult::Bound(Namespace(MATH_NS | STRICT_MATH_NS))
        )
}

// The caller has already consumed the opening tag. Even for an unsupported
// subtree, drain through its matching end so math runs cannot turn into w:r.
pub(super) fn read_equation(
    reader: &mut NsReader<&[u8]>,
    start: u64,
    eligible: bool,
) -> Result<Option<TextRun>, String> {
    let mut stack = vec![Node::new("oMath".into())];
    let mut accepted = eligible;
    let mut depth = 1usize;
    let mut elements = 1;
    loop {
        let event = reader
            .read_event()
            .map_err(|e| format!("公式 XML 无效: {e}"))?;
        if reader.buffer_position() - start > MAX_XML_BYTES {
            accepted = false;
        }
        match event {
            Event::Start(ref e) | Event::Empty(ref e) => {
                let open = matches!(event, Event::Start(_));
                elements += 1;
                if depth >= MAX_XML_DEPTH || elements > MAX_ELEMENTS {
                    accepted = false;
                }
                depth += usize::from(open);
                if accepted {
                    let Some(n) = Node::from_xml(reader, e)? else {
                        accepted = false;
                        continue;
                    };
                    if open {
                        stack.push(n);
                    } else {
                        stack.last_mut().unwrap().children.push(n);
                    }
                }
            }
            Event::End(_) => {
                depth -= 1;
                if depth == 0 {
                    break;
                }
                if accepted {
                    let child = stack.pop().unwrap();
                    stack.last_mut().unwrap().children.push(child);
                }
            }
            Event::Text(t) if accepted => {
                let text = t.unescape().map_err(|e| format!("公式文字无效: {e}"))?;
                let n = stack.last_mut().unwrap();
                if n.name == "t" && n.text.len() + text.len() <= MAX_SOURCE_BYTES {
                    n.text.push_str(&text);
                } else if !text.trim().is_empty() || n.name == "t" {
                    accepted = false;
                }
            }
            Event::Eof => return Err("公式 XML 未闭合".into()),
            Event::Comment(_) => {}
            _ => accepted = false,
        }
    }
    if !accepted {
        return Ok(None);
    }
    let root = stack.pop().unwrap();
    Ok(root.sequence().and_then(|s| TextRun::equation(s).ok()))
}

struct Node {
    name: String,
    value: Option<String>,
    text: String,
    children: Vec<Node>,
}

impl Node {
    fn new(name: String) -> Self {
        Self {
            name,
            value: None,
            text: String::new(),
            children: Vec::new(),
        }
    }

    fn from_xml(reader: &NsReader<&[u8]>, e: &BytesStart<'_>) -> Result<Option<Self>, String> {
        let raw = e.local_name();
        let local = std::str::from_utf8(raw.as_ref()).map_err(|_| "无效的公式元素名称")?;
        let mut n = match reader.resolve_element(e.name()).0 {
            ResolveResult::Bound(Namespace(MATH_NS | STRICT_MATH_NS)) => Self::new(local.into()),
            ResolveResult::Bound(Namespace(ns))
                if ns == W_NS.as_bytes() || ns == STRICT_WORD_NS =>
            {
                Self::new(format!("w:{local}"))
            }
            _ => return Ok(None),
        };
        if matches!(local, "degHide" | "type") {
            for attr in e.attributes() {
                let attr = attr.map_err(|e| format!("无效的公式属性: {e}"))?;
                if attr.key.as_ref().starts_with(b"xmlns:") || attr.key.as_ref() == b"xmlns" {
                    continue;
                }
                let (ns, name) = reader.resolve_attribute(attr.key);
                if !matches!(
                    ns,
                    ResolveResult::Bound(Namespace(MATH_NS | STRICT_MATH_NS))
                ) || name.as_ref() != b"val"
                    || n.value.is_some()
                {
                    return Ok(None);
                }
                n.value = Some(
                    attr.unescape_value()
                        .map_err(|e| format!("无效的公式属性值: {e}"))?
                        .into_owned(),
                );
            }
        }
        Ok(Some(n))
    }

    fn sequence(&self) -> Option<String> {
        let mut out = String::new();
        for child in &self.children {
            let part = match child.name.as_str() {
                "r" => child.run()?,
                "f" => child.fraction()?,
                "rad" => child.radical()?,
                "sSub" | "sSup" | "sSubSup" => child.script()?,
                _ => return None,
            };
            out.push_str(&part);
            if out.len() > MAX_SOURCE_BYTES {
                return None;
            }
        }
        Some(out)
    }

    fn run(&self) -> Option<String> {
        let mut out = String::new();
        for n in &self.children {
            match n.name.as_str() {
                "t" if n.children.is_empty() => {
                    for c in n.text.chars() {
                        if matches!(c, '\\' | '^' | '_' | '{' | '}') {
                            out.push('\\');
                        }
                        out.push(c);
                    }
                }
                "w:rPr" if n.word_properties() => {}
                "rPr"
                    if n.children.iter().all(|p| {
                        p.children.is_empty()
                            && matches!(p.name.as_str(), "sty" | "nor" | "lit" | "scr")
                    }) => {}
                _ => return None,
            }
        }
        Some(out)
    }

    fn word_properties(&self) -> bool {
        self.name == "w:rPr"
            && self.children.iter().all(|p| {
                p.children.is_empty()
                    && matches!(
                        p.name.as_str(),
                        "w:rFonts"
                            | "w:sz"
                            | "w:szCs"
                            | "w:b"
                            | "w:i"
                            | "w:bCs"
                            | "w:iCs"
                            | "w:lang"
                            | "w:color"
                            | "w:u"
                            | "w:rStyle"
                            | "w:spacing"
                            | "w:position"
                            | "w:vertAlign"
                            | "w:rtl"
                            | "w:cs"
                            | "w:noProof"
                            | "w:kern"
                            | "w:highlight"
                    )
            })
    }

    fn slots(&self, props: &str) -> Option<(&[Self], Option<bool>)> {
        let mut hidden_degree = None;
        let mut slots = self.children.as_slice();
        if let Some((first, tail)) = slots.split_first() {
            if first.name == props {
                for prop in &first.children {
                    match prop.name.as_str() {
                        "ctrlPr" if prop.children.iter().all(Self::word_properties) => {}
                        "type"
                            if props == "fPr"
                                && prop.children.is_empty()
                                && prop.value.as_deref() == Some("bar") => {}
                        "degHide"
                            if props == "radPr"
                                && prop.children.is_empty()
                                && hidden_degree.is_none() =>
                        {
                            hidden_degree = Some(match prop.value.as_deref() {
                                None | Some("1" | "true" | "on") => true,
                                Some("0" | "false" | "off") => false,
                                _ => return None,
                            });
                        }
                        _ => return None,
                    }
                }
                slots = tail;
            }
        }
        Some((slots, hidden_degree))
    }

    fn fraction(&self) -> Option<String> {
        let ([num, den], _) = self.slots("fPr")? else {
            return None;
        };
        if num.name != "num" || den.name != "den" {
            return None;
        }
        Some(format!(
            "\\frac{{{}}}{{{}}}",
            num.sequence()?,
            den.sequence()?
        ))
    }

    fn radical(&self) -> Option<String> {
        let (slots, hidden) = self.slots("radPr")?;
        let (degree, body) = match slots {
            [deg, body] if deg.name == "deg" => (deg.sequence()?, body),
            [body] => (String::new(), body),
            _ => return None,
        };
        if body.name != "e" || hidden.is_some_and(|v| v != degree.is_empty()) {
            return None;
        }
        let body = body.sequence()?;
        if degree.is_empty() {
            Some(format!("\\sqrt{{{body}}}"))
        } else {
            Some(format!("\\root{{{degree}}}{{{body}}}"))
        }
    }

    fn script(&self) -> Option<String> {
        let (props, required) = match self.name.as_str() {
            "sSub" => ("sSubPr", &["sub"][..]),
            "sSup" => ("sSupPr", &["sup"][..]),
            "sSubSup" => ("sSubSupPr", &["sub", "sup"][..]),
            _ => return None,
        };
        let (slots, _) = self.slots(props)?;
        let (base, indices) = slots.split_first()?;
        if base.name != "e" || indices.len() != required.len() {
            return None;
        }
        let mut out = base.sequence()?;
        // A compound base needs a group. A single radical or fraction is
        // already an atom and should not consume an extra nesting level.
        let single_structure =
            matches!(base.children.as_slice(), [n] if matches!(n.name.as_str(), "f" | "rad"));
        let single_escape = out.starts_with('\\') && out.chars().count() == 2;
        if out.chars().count() != 1 && !single_structure && !single_escape {
            out = format!("{{{out}}}");
        }
        for (slot, name) in indices.iter().zip(required) {
            if slot.name != *name {
                return None;
            }
            out.push(if *name == "sub" { '_' } else { '^' });
            out.push('{');
            out.push_str(&slot.sequence()?);
            out.push('}');
        }
        Some(out)
    }
}
