//! One passive inline VML picture. The caller checks the inherited namespace
//! bindings and resolves the returned relationship against the original and
//! reconstructed packages. This grammar never interprets general VML or CSS.
use quick_xml::{events::Event, Reader};

#[cfg(test)]
mod tests;

const INVALID: &str = "原生固定区只支持受检的内嵌 VML 图片";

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

/// Require every attribute exactly once. Only the named variable values
/// need further parsing. Attribute order has no semantics in XML.
fn element<const N: usize>(
    reader: &mut Reader<&[u8]>,
    name: &str,
    fixed: &[(&str, &str)],
    variable: [&str; N],
) -> Result<[String; N], String> {
    let container = matches!(name, "w:pict" | "v:shape");
    let tag = match reader.read_event().map_err(|_| INVALID)? {
        Event::Start(e) if container => e,
        Event::Empty(e) if !container => e,
        _ => return Err(INVALID.into()),
    };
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
    for name in ["v:shape", "w:pict"] {
        match reader.read_event().map_err(|_| INVALID)? {
            Event::End(e) if e.name().as_ref() == name.as_bytes() => {}
            _ => return Err(INVALID.into()),
        }
    }
    if !matches!(reader.read_event(), Ok(Event::Eof)) {
        return Err(INVALID.into());
    }
    Ok(rid)
}
