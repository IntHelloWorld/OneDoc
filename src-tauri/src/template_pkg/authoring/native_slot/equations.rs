//! A retained equation can stack two literal limits. Validate the complete
//! instruction across runs before hiding the field tokens from the ordinary
//! markup and bookmark readers. The original bytes always go to Word.
use quick_xml::{events::Event, Reader};
use std::borrow::Cow;

const BAD: &str = "固定区只支持同段内由纯文字组成且无缓存的上下标叠排公式";

fn limit(s: &str, prefix: &str) -> bool {
    let Some((offset, value)) = s
        .trim()
        .strip_prefix(prefix)
        .and_then(|tail| tail.trim().split_once('('))
    else {
        return false;
    };
    let offset = offset.trim();
    !offset.is_empty()
        && offset.len() <= 2
        && offset.bytes().all(|c| c.is_ascii_digit())
        && value.strip_suffix(')').is_some_and(|v| {
            !v.trim().is_empty()
                && v.len() <= 48
                && v.chars()
                    .all(|c| c.is_ascii_alphanumeric() || " -−+＋－∞".contains(c))
        })
}

fn equation(code: &str) -> bool {
    let code = code.trim();
    let Some(code) = code
        .strip_prefix("eq ")
        .or_else(|| code.strip_prefix("EQ "))
    else {
        return false;
    };
    code.trim()
        .strip_prefix("\\o(")
        .and_then(|s| s.strip_suffix(')'))
        .and_then(|s| s.split_once(','))
        .is_some_and(|(up, down)| limit(up, "\\s\\up ") && limit(down, "\\s\\do "))
}

// The projection preserves every run and its formatting for the separate
// closed grammar. A field may contain only run properties and instructions.
pub(super) fn project(xml: &str) -> Result<Cow<'_, str>, String> {
    if !xml.contains("fldChar") && !xml.contains("instrText") {
        return Ok(Cow::Borrowed(xml));
    }
    let mut reader = Reader::from_str(xml);
    let mut out = String::with_capacity(xml.len());
    let mut start = 0;
    let mut run = false;
    let mut properties = false;
    let mut code: Option<String> = None;
    loop {
        let pos = reader.buffer_position() as usize;
        match reader.read_event().map_err(|_| BAD)? {
            Event::Start(tag) if tag.name().as_ref() == b"w:instrText" => {
                let text = code.as_mut().filter(|_| run && !properties).ok_or(BAD)?;
                let mut attrs = tag.attributes();
                if let Some(a) = attrs.next() {
                    let a = a.map_err(|_| BAD)?;
                    if a.key.as_ref() != b"xml:space"
                        || a.value.as_ref() != b"preserve"
                        || attrs.next().is_some()
                    {
                        return Err(BAD.into());
                    }
                }
                let Event::Text(t) = reader.read_event().map_err(|_| BAD)? else {
                    return Err(BAD.into());
                };
                if text.len() + t.len() > 256 || t.contains(&b'&') {
                    return Err(BAD.into());
                }
                let chunk = std::str::from_utf8(&t).map_err(|_| BAD)?;
                if chunk
                    .chars()
                    .any(|c| c.is_whitespace() && !matches!(c, ' ' | '\t' | '\n' | '\r'))
                {
                    return Err(BAD.into());
                }
                text.push_str(chunk);
                if !matches!(reader.read_event().map_err(|_| BAD)?, Event::End(e) if e.name()==tag.name())
                {
                    return Err(BAD.into());
                }
            }
            Event::Empty(tag) if tag.name().as_ref() == b"w:fldChar" => {
                if !run || properties {
                    return Err(BAD.into());
                }
                let mut attrs = tag.attributes();
                let a = attrs.next().ok_or(BAD)?.map_err(|_| BAD)?;
                if a.key.as_ref() != b"w:fldCharType" || attrs.next().is_some() {
                    return Err(BAD.into());
                }
                match a.value.as_ref() {
                    b"begin" if code.is_none() => code = Some(String::new()),
                    b"end" if code.take().is_some_and(|s| equation(&s)) => {}
                    _ => return Err(BAD.into()),
                }
            }
            Event::Start(t) => {
                match t.name().as_ref() {
                    b"w:r" if !run => run = true,
                    b"w:rPr" if !properties => properties = true,
                    _ if code.is_some() && !properties => return Err(BAD.into()),
                    _ => {}
                }
                continue;
            }
            Event::End(t) => {
                match t.name().as_ref() {
                    b"w:r" => run = false,
                    b"w:rPr" => properties = false,
                    _ if code.is_some() && !properties => return Err(BAD.into()),
                    _ => {}
                }
                continue;
            }
            Event::Empty(_) if code.is_some() && !properties => return Err(BAD.into()),
            Event::Eof if code.is_none() => {
                out.push_str(&xml[start..]);
                return Ok(Cow::Owned(out));
            }
            Event::Eof => return Err(BAD.into()),
            _ => continue,
        }
        out.push_str(&xml[start..pos]);
        out.push_str("<w:t/>");
        start = reader.buffer_position() as usize;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stacked_limits_are_local_and_literal_across_formatting_runs() {
        let source = concat!(
            r#"<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>"#,
            r#"<w:r><w:instrText xml:space="preserve"> EQ \o(\s\up  12(</w:instrText></w:r>"#,
            r#"<w:r><w:rPr><w:b/></w:rPr><w:instrText>+n),\s\do 4(－∞))</w:instrText></w:r>"#,
            r#"<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>"#
        );
        let plain = project(source).unwrap();
        assert!(!plain.contains("instrText"));
        assert!(plain.contains("<w:b/>"));
        for (needle, invalid) in [
            (" EQ ", " INCLUDETEXT "),
            (" EQ ", "\u{c}EQ "),
            (" EQ ", "\u{a0}EQ "),
            ("+n", "x),REF(foo"),
            ("+n", "http://x"),
            ("+n", "&#35;"),
            ("begin", "separate"),
            ("end\"", "begin\""),
            ("<w:b/>", "<w:fldChar w:fldCharType=\"begin\"/>"),
            ("<w:rPr>", "</w:r></w:p><w:p><w:r><w:rPr>"),
            ("<w:rPr>", "<w:t>insert</w:t><w:rPr>"),
            ("<w:rPr>", "<w:bookmarkEnd w:id=\"2\"/><w:rPr>"),
        ] {
            assert!(
                project(&source.replace(needle, invalid)).is_err(),
                "{invalid}"
            );
        }
    }
}
