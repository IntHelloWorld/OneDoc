//! Fixed native runs can retain a single legacy inline picture or a bounded
//! inventory of passive Word shapes. The caller checks inherited namespaces
//! and resolves image relationships against the source and saved packages.
use quick_xml::{
    events::{BytesStart, Event},
    Reader,
};
use std::collections::HashSet;

mod geometry;
mod presets;
mod shapes;
#[cfg(test)]
mod tests;

const INVALID: &str = "原生固定区的 VML 形状、类型或图片引用不能安全保留";
const MAX_SHAPES: usize = 64;
const MAX_XML: usize = 4096;

#[derive(Default)]
pub(super) struct Inventory {
    legacy: Option<String>,
    shapes: Vec<shapes::Shape>,
}

impl Inventory {
    pub(super) fn accept(&mut self, xml: &str) -> Result<(), String> {
        if self.legacy.is_some()
            || self.shapes.len() >= MAX_SHAPES
            || xml.len() > MAX_XML
            || !xml.starts_with("<w:pict")
            || xml.contains('&')
        {
            return Err(INVALID.into());
        }
        // Only the existing, self-contained inline grammar allows o:ole="f".
        // Its implicit picture type must never bind to an explicit definition.
        if xml.contains(" o:ole=") {
            if !self.shapes.is_empty() {
                return Err(INVALID.into());
            }
            self.legacy = Some(picture(xml)?);
        } else {
            self.shapes.push(shapes::parse(xml)?);
        }
        Ok(())
    }

    /// Across both fixed edges, bind only to a unique preceding preset.
    /// Each checked image has a single owner, in document order.
    pub(super) fn finish(self) -> Result<Vec<String>, String> {
        let mut ids = HashSet::new();
        let mut spids = HashSet::new();
        let mut anchors = HashSet::new();
        let mut defined = HashSet::new();
        let mut images: Vec<_> = self.legacy.into_iter().collect();
        for shape in self.shapes {
            if !ids.insert(shape.id.to_lowercase())
                || !spids.insert(shape.spid)
                || shape.anchor.is_some_and(|id| !anchors.insert(id))
            {
                return Err(INVALID.into());
            }
            if let Some(kind) = shape.preset {
                if shape.defines != defined.insert(kind) {
                    return Err(INVALID.into());
                }
            }
            if let Some(id) = shape.image {
                if images.contains(&id) {
                    return Err(INVALID.into());
                }
                images.push(id);
            }
        }
        Ok(images)
    }
}

fn sequence(value: &str, prefix: &str, first: u32) -> bool {
    value.strip_prefix(prefix).is_some_and(|digits| {
        !digits.starts_with('0')
            && digits.bytes().all(|b| b.is_ascii_digit())
            && digits.parse::<u32>().is_ok_and(|n| n >= first)
    })
}

fn points(value: &str) -> bool {
    let Some((units, fraction)) = value.split_once('.') else {
        return false;
    };
    if units.is_empty()
        || units.len() > 4
        || (units.starts_with('0') && units.len() != 1)
        || !units.bytes().all(|b| b.is_ascii_digit())
        || fraction.len() != 2
        || !fraction.bytes().all(|b| b.is_ascii_digit())
    {
        return false;
    }
    // Hundredths of a point, bounded by the same 22 inches as picture layout.
    format!("{units}{fraction}")
        .parse::<u32>()
        .is_ok_and(|n| (1..=158_400).contains(&n))
}

fn inline_style(value: &str) -> bool {
    value
        .strip_prefix("height:")
        .and_then(|v| v.strip_suffix("pt;rotation:0f;"))
        .and_then(|v| v.split_once("pt;width:"))
        .is_some_and(|(height, width)| points(height) && points(width))
}

fn element<const N: usize>(
    reader: &mut Reader<&[u8]>,
    name: &str,
    fixed: &[(&str, &str)],
    variable: [&str; N],
) -> Result<[String; N], String> {
    let container = matches!(name, "w:pict" | "v:shape" | "v:formulas" | "v:handles");
    let tag = match reader.read_event().map_err(|_| INVALID)? {
        Event::Start(e) if container => e,
        Event::Empty(e) if !container => e,
        _ => return Err(INVALID.into()),
    };
    attributes(&tag, name, fixed, variable)
}

fn end(reader: &mut Reader<&[u8]>, name: &str) -> Result<(), String> {
    match reader.read_event().map_err(|_| INVALID)? {
        Event::End(e) if e.name().as_ref() == name.as_bytes() => Ok(()),
        _ => Err(INVALID.into()),
    }
}

/// Require every attribute exactly once. Only the named variable values
/// need further parsing. Attribute order has no semantics in XML.
fn attributes<const N: usize>(
    tag: &BytesStart<'_>,
    name: &str,
    fixed: &[(&str, &str)],
    variable: [&str; N],
) -> Result<[String; N], String> {
    if tag.name().as_ref() != name.as_bytes() {
        return Err(INVALID.into());
    }
    // The XML reader also tokenizes adjacent attributes with no separator.
    // Require the producer's explicit spaces and quoted values in the source.
    let mut raw = std::str::from_utf8(&tag[name.len()..]).map_err(|_| INVALID)?;
    let mut values = std::array::from_fn(|_| String::new());
    let mut count = 0;
    // Keep quick-xml's duplicate checks on, including for variable attributes.
    for attr in tag.attributes() {
        let attr = attr.map_err(|_| INVALID)?;
        let key = std::str::from_utf8(attr.key.as_ref()).map_err(|_| INVALID)?;
        let value = std::str::from_utf8(&attr.value).map_err(|_| INVALID)?;
        raw = raw
            .strip_prefix(&format!(" {key}=\"{value}\""))
            .ok_or(INVALID)?;
        if let Some(index) = variable.iter().position(|candidate| *candidate == key) {
            values[index] = value.to_owned();
        } else if !fixed.contains(&(key, value)) {
            return Err(INVALID.into());
        }
        count += 1;
    }
    if count != fixed.len() + N || !raw.is_empty() {
        return Err(INVALID.into());
    }
    Ok(values)
}

pub(super) fn picture(xml: &str) -> Result<String, String> {
    if xml.len() > 1024 || xml.contains('&') || !xml.starts_with("<w:pict>") {
        return Err(INVALID.into());
    }
    let mut reader = Reader::from_str(xml);
    element(&mut reader, "w:pict", &[], [])?;
    let [id, spid, style] = element(
        &mut reader,
        "v:shape",
        &[
            ("type", "#_x0000_t75"),
            ("o:ole", "f"),
            ("fillcolor", "#FFFFFF"),
            ("filled", "f"),
            ("o:preferrelative", "t"),
            ("stroked", "f"),
            ("coordorigin", "0,0"),
            ("coordsize", "21600,21600"),
        ],
        ["id", "o:spid", "style"],
    )?;
    if !(sequence(&id, "Picture ", 1) || sequence(&id, "图片 ", 1))
        || !sequence(&spid, "_x0000_s", 1025)
        || !inline_style(&style)
    {
        return Err(INVALID.into());
    }
    element(
        &mut reader,
        "v:fill",
        &[("on", "f"), ("color2", "#FFFFFF"), ("focus", "0%")],
        [],
    )?;
    let [rid] = element(
        &mut reader,
        "v:imagedata",
        &[
            ("gain", "65536f"),
            ("blacklevel", "0f"),
            ("gamma", "0"),
            ("o:title", ""),
        ],
        ["r:id"],
    )?;
    if !sequence(&rid, "rId", 1) {
        return Err(INVALID.into());
    }
    element(
        &mut reader,
        "o:lock",
        &[
            ("v:ext", "edit"),
            ("position", "f"),
            ("selection", "f"),
            ("grouping", "f"),
            ("rotation", "f"),
            ("cropping", "f"),
            ("text", "f"),
            ("aspectratio", "t"),
        ],
        [],
    )?;
    element(&mut reader, "w10:wrap", &[("type", "none")], [])?;
    element(&mut reader, "w10:anchorlock", &[], [])?;
    end(&mut reader, "v:shape")?;
    end(&mut reader, "w:pict")?;
    if !matches!(reader.read_event(), Ok(Event::Eof)) {
        return Err(INVALID.into());
    }
    Ok(rid)
}
