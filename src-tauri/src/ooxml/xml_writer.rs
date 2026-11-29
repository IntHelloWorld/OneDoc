use quick_xml::events::{BytesDecl, BytesEnd, BytesStart, BytesText, Event};
use quick_xml::Writer;
use std::io::Cursor;

pub fn new_writer() -> Writer<Cursor<Vec<u8>>> {
    Writer::new(Cursor::new(Vec::new()))
}

pub fn finish_writer(writer: Writer<Cursor<Vec<u8>>>) -> Result<Vec<u8>, String> {
    Ok(writer.into_inner().into_inner())
}

pub fn write_xml_decl(w: &mut Writer<Cursor<Vec<u8>>>) -> Result<(), String> {
    w.write_event(Event::Decl(BytesDecl::new(
        "1.0",
        Some("UTF-8"),
        Some("yes"),
    )))
    .map_err(|e| e.to_string())
}

pub fn write_empty(
    w: &mut Writer<Cursor<Vec<u8>>>,
    tag: &str,
    attrs: &[(&str, &str)],
) -> Result<(), String> {
    let mut el = BytesStart::new(tag);
    for (k, v) in attrs {
        el.push_attribute((*k, *v));
    }
    w.write_event(Event::Empty(el)).map_err(|e| e.to_string())
}

pub fn write_text_el(
    w: &mut Writer<Cursor<Vec<u8>>>,
    tag: &str,
    attrs: &[(&str, &str)],
    text: &str,
) -> Result<(), String> {
    let mut el = BytesStart::new(tag);
    for (k, v) in attrs {
        el.push_attribute((*k, *v));
    }
    w.write_event(Event::Start(el)).map_err(|e| e.to_string())?;
    w.write_event(Event::Text(BytesText::new(text)))
        .map_err(|e| e.to_string())?;
    w.write_event(Event::End(BytesEnd::new(tag)))
        .map_err(|e| e.to_string())
}

pub fn start_el(
    w: &mut Writer<Cursor<Vec<u8>>>,
    tag: &str,
    attrs: &[(&str, &str)],
) -> Result<(), String> {
    let mut el = BytesStart::new(tag);
    for (k, v) in attrs {
        el.push_attribute((*k, *v));
    }
    w.write_event(Event::Start(el)).map_err(|e| e.to_string())
}

pub fn end_el(w: &mut Writer<Cursor<Vec<u8>>>, tag: &str) -> Result<(), String> {
    w.write_event(Event::End(BytesEnd::new(tag)))
        .map_err(|e| e.to_string())
}
