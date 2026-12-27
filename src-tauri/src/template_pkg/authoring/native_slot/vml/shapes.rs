//! A pict contains one identified shape, optionally preceded by its own
//! preset definition. This grammar has no shape groups or arbitrary children.
use super::{
    attributes, element, end, geometry,
    presets::{definition, Preset},
    sequence, BytesStart, Event, Reader, INVALID,
};

pub(super) struct Shape {
    pub id: String,
    pub spid: String,
    pub anchor: Option<u32>,
    pub preset: Option<Preset>,
    pub defines: bool,
    pub image: Option<String>,
}

fn anchor(tag: &BytesStart<'_>) -> Result<Option<u32>, String> {
    if tag.attributes().next().is_none() {
        attributes(tag, "w:pict", &[], [])?;
        return Ok(None);
    }
    let [raw] = attributes(tag, "w:pict", &[], ["w14:anchorId"])?;
    if raw.len() != 8 || !raw.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(INVALID.into());
    }
    let id = u32::from_str_radix(&raw, 16).map_err(|_| INVALID)?;
    if id == 0 {
        return Err(INVALID.into());
    }
    Ok(Some(id))
}

fn named(id: &str) -> bool {
    id.len() <= 128
        && id.split_once(' ').is_some_and(|(word, n)| {
            !word.is_empty() && word.chars().all(char::is_alphabetic) && sequence(n, "", 1)
        })
}

fn present(tag: &BytesStart<'_>, name: &str) -> Result<bool, String> {
    Ok(tag.try_get_attribute(name).map_err(|_| INVALID)?.is_some())
}

fn fold(tag: &BytesStart<'_>) -> Result<[String; 3], String> {
    let fixed = [
        ("type", "#_x0000_t65"),
        ("o:allowincell", "f"),
        ("filled", "f"),
        ("stroked", "f"),
    ];
    if present(tag, "adj")? {
        let [id, spid, style, adj] =
            attributes(tag, "v:shape", &fixed, ["id", "o:spid", "style", "adj"])?;
        if geometry::decimal(&adj, 21600)? < 10800 {
            return Err(INVALID.into());
        }
        Ok([id, spid, style])
    } else {
        attributes(tag, "v:shape", &fixed, ["id", "o:spid", "style"])
    }
}

fn inline(tag: &BytesStart<'_>) -> Result<[String; 3], String> {
    let fixed = [("type", "#_x0000_t75")];
    if present(tag, "fillcolor")? {
        let [id, spid, style, color] = attributes(
            tag,
            "v:shape",
            &fixed,
            ["id", "o:spid", "style", "fillcolor"],
        )?;
        if !color
            .strip_prefix('#')
            .is_some_and(|rgb| rgb.len() == 6 && rgb.bytes().all(|b| b.is_ascii_hexdigit()))
        {
            return Err(INVALID.into());
        }
        Ok([id, spid, style])
    } else {
        attributes(tag, "v:shape", &fixed, ["id", "o:spid", "style"])
    }
}

fn crop(value: &str) -> Result<u32, String> {
    geometry::decimal(value.strip_suffix('f').ok_or(INVALID)?, 65535)
}

fn floating_image(reader: &mut Reader<&[u8]>) -> Result<String, String> {
    let [rid, title, top, bottom] = element(
        reader,
        "v:imagedata",
        &[("grayscale", "t"), ("bilevel", "t")],
        ["r:id", "o:title", "croptop", "cropbottom"],
    )?;
    if title.len() > 64
        || !title.chars().all(|c| c.is_alphanumeric() || c == '-')
        || crop(&top)? + crop(&bottom)? >= 65536
    {
        return Err(INVALID.into());
    }
    Ok(rid)
}

fn shape(
    reader: &mut Reader<&[u8]>,
    tag: &BytesStart<'_>,
    anchor: Option<u32>,
    declared: Option<Preset>,
) -> Result<Shape, String> {
    let target = tag
        .try_get_attribute("type")
        .map_err(|_| INVALID)?
        .ok_or(INVALID)?;
    let (preset, [id, spid, style], image) = match (target.value.as_ref(), anchor.is_some()) {
        (b"#_x0000_t65", true) => (Preset::FoldedCorner, fold(tag)?, None),
        (b"#_x0000_t75", true) => {
            let attrs = attributes(
                tag,
                "v:shape",
                &[
                    ("type", "#_x0000_t75"),
                    ("o:preferrelative", "f"),
                    ("filled", "t"),
                    ("fillcolor", "black"),
                ],
                ["id", "o:spid", "style"],
            )?;
            (Preset::Picture, attrs, Some(floating_image(reader)?))
        }
        (b"#_x0000_t75", false) => {
            let attrs = inline(tag)?;
            let [rid] = element(reader, "v:imagedata", &[("o:title", "")], ["r:id"])?;
            (Preset::Picture, attrs, Some(rid))
        }
        _ => return Err(INVALID.into()),
    };
    if image.as_deref().is_some_and(|r| !sequence(r, "rId", 1))
        || declared.is_some_and(|def| def != preset)
    {
        return Err(INVALID.into());
    }
    if anchor.is_some() {
        geometry::floating(&style)?;
        element(reader, "w10:wrap", &[("type", "topAndBottom")], [])?;
    } else {
        geometry::inline(&style)?;
    }
    end(reader, "v:shape")?;
    Ok(Shape {
        id,
        spid,
        anchor,
        preset: Some(preset),
        defines: declared.is_some(),
        image,
    })
}

pub(super) fn parse(xml: &str) -> Result<Shape, String> {
    let mut reader = Reader::from_str(xml);
    let Event::Start(root) = reader.read_event().map_err(|_| INVALID)? else {
        return Err(INVALID.into());
    };
    let anchor = anchor(&root)?;
    let mut next = reader.read_event().map_err(|_| INVALID)?;
    let mut declared = None;
    if let Event::Start(tag) = &next {
        if tag.name().as_ref() == b"v:shapetype" {
            declared = Some(definition(&mut reader, tag)?);
            next = reader.read_event().map_err(|_| INVALID)?;
        }
    }
    let item = match next {
        Event::Empty(tag) if anchor.is_some() && declared.is_none() => {
            let [id, spid, style, from, to] =
                attributes(&tag, "v:line", &[], ["id", "o:spid", "style", "from", "to"])?;
            geometry::line(&style, &from, &to)?;
            Shape {
                id,
                spid,
                anchor,
                preset: None,
                defines: false,
                image: None,
            }
        }
        Event::Start(tag) => shape(&mut reader, &tag, anchor, declared)?,
        _ => return Err(INVALID.into()),
    };
    end(&mut reader, "w:pict")?;
    let prefix = if item.anchor.is_some() {
        "_x0000_s"
    } else {
        "_x0000_i"
    };
    if !matches!(reader.read_event(), Ok(Event::Eof))
        || !named(&item.id)
        || !sequence(&item.spid, prefix, 1025)
    {
        return Err(INVALID.into());
    }
    Ok(item)
}
