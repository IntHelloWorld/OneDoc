//! Read a structural subset of MathType MTEF 5, never the display metafile.
//! The only data crossing this boundary is an expression accepted by the
//! existing inline grammar. Font names, preferences and OLE bytes stay local.
use crate::models::parse_inline_math;

pub(super) const MAX_STREAM: usize = 64 * 1024;
const MAX_LINEAR_BYTES: usize = 4096;
const MAX_RECORDS: usize = 2048;
const MAX_DEPTH: usize = 16;

const END: u8 = 0;
const LINE: u8 = 1;
const CHAR: u8 = 2;
const TMPL: u8 = 3;
const FONT_STYLE_DEF: u8 = 8;
const SIZE: u8 = 9;
const FONT_DEF: u8 = 17;
const EQN_PREFS: u8 = 18;
const ENCODING_DEF: u8 = 19;

const BAD_HEADER: &str = "无法识别旧版公式的文件头或长度";
const BAD_PREFS: &str = "旧版公式的字体或尺寸定义无效";
const BAD_STRUCTURE: &str = "旧版公式的记录结构不完整或有多余内容";
const UNSUPPORTED: &str = "旧版公式含不支持的结构或修饰";
type Parsed<T> = Result<T, &'static str>;

pub(super) fn decode(stream: &[u8]) -> Result<String, String> {
    if !(28..=MAX_STREAM).contains(&stream.len()) {
        return Err(BAD_HEADER.into());
    }
    let mut reader = Reader {
        rest: stream,
        records: 0,
        styles: 0,
    };
    reader.header()?;
    reader.definitions()?;
    reader.size()?;
    let expression = reader.line(0)?.ok_or(BAD_STRUCTURE)?;
    reader.end()?;
    if !reader.rest.is_empty() {
        return Err(BAD_STRUCTURE.into());
    }
    parse_inline_math(&expression)?;
    Ok(expression)
}

fn append(out: &mut String, parts: &[&str]) -> Parsed<()> {
    for &part in parts {
        if part.len() > MAX_LINEAR_BYTES - out.len() {
            return Err("旧版公式转换结果过长");
        }
        out.push_str(part);
    }
    Ok(())
}

struct Reader<'a> {
    rest: &'a [u8],
    records: usize,
    styles: usize,
}

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Parsed<&'a [u8]> {
        let (head, tail) = self.rest.split_at_checked(n).ok_or(BAD_STRUCTURE)?;
        self.rest = tail;
        Ok(head)
    }

    fn byte(&mut self) -> Parsed<u8> {
        Ok(self.take(1)?[0])
    }

    fn word(&mut self) -> Parsed<u16> {
        let b = self.take(2)?;
        Ok(u16::from_le_bytes([b[0], b[1]]))
    }

    fn dword(&mut self) -> Parsed<u32> {
        let b = self.take(4)?;
        Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }

    fn index(&mut self) -> Parsed<usize> {
        match self.byte()? {
            255 => {
                let index = self.word()?;
                if index < 255 {
                    return Err(BAD_PREFS);
                }
                Ok(usize::from(index))
            }
            n => Ok(usize::from(n)),
        }
    }

    fn name(&mut self, limit: usize) -> Parsed<&'a [u8]> {
        let n = self
            .rest
            .iter()
            .take(limit + 1)
            .position(|&b| b == 0)
            .ok_or(BAD_PREFS)?;
        let value = &self.take(n + 1)?[..n];
        if value.is_empty() || value.iter().any(u8::is_ascii_control) {
            return Err(BAD_PREFS);
        }
        Ok(value)
    }

    fn record(&mut self) -> Parsed<u8> {
        self.records += 1;
        if self.records > MAX_RECORDS {
            return Err("旧版公式含过多记录");
        }
        self.byte()
    }

    fn end(&mut self) -> Parsed<()> {
        if self.record()? != END {
            return Err(BAD_STRUCTURE);
        }
        Ok(())
    }

    fn header(&mut self) -> Parsed<()> {
        // EQNOLEFILEHDR uses a dynamically registered clipboard format.
        // Its four unused DWORDs need not be zero and carry no equation data.
        if self.word()? != 28 || self.dword()? != 0x0002_0000 || self.word()? < 0xc000 {
            return Err(BAD_HEADER);
        }
        let length = self.dword()? as usize;
        self.take(16)?;
        if self.rest.len() != length || self.take(3)? != [5, 1, 0] {
            return Err(BAD_HEADER);
        }
        let product = self.byte()?;
        self.byte()?; // product subversion
        let key = self.name(16)?.strip_prefix(b"DSMT").ok_or(BAD_HEADER)?;
        if product < 4 || key.is_empty() || !key.iter().all(u8::is_ascii_digit) || self.byte()? > 1
        {
            return Err(BAD_HEADER);
        }
        Ok(())
    }

    fn definitions(&mut self) -> Parsed<()> {
        let mut encodings = 4; // MTCode, Unknown, Symbol and MTExtra are predefined.
        let mut fonts = 0;
        while matches!(
            self.rest.first().copied(),
            Some(FONT_STYLE_DEF | FONT_DEF | EQN_PREFS | ENCODING_DEF)
        ) {
            match self.record()? {
                ENCODING_DEF => {
                    self.name(255)?;
                    encodings += 1;
                }
                FONT_DEF => {
                    if !(1..=encodings).contains(&self.index()?) {
                        return Err(BAD_PREFS);
                    }
                    self.name(255)?;
                    fonts += 1;
                }
                FONT_STYLE_DEF => {
                    self.font_style(fonts, false)?;
                    self.styles += 1;
                }
                EQN_PREFS => {
                    if self.byte()? != 0 {
                        return Err(BAD_PREFS);
                    }
                    self.dimensions()?;
                    self.dimensions()?;
                    for _ in 0..self.byte()? {
                        self.font_style(fonts, true)?;
                    }
                    break;
                }
                _ => return Err(BAD_PREFS),
            }
        }
        Ok(())
    }

    fn font_style(&mut self, fonts: usize, allow_unused: bool) -> Parsed<()> {
        let index = self.index()?;
        if index == 0 && allow_unused {
            return Ok(());
        }
        if index == 0 || index > fonts || self.byte()? > 3 {
            return Err(BAD_PREFS);
        }
        Ok(())
    }

    // Dimensions are counted, packed high nibble first, and terminated
    // individually by F. Only the end of an array has zero padding.
    fn dimensions(&mut self) -> Parsed<()> {
        let mut low = None;
        let count = self.byte()?;
        let mut nibble = || -> Parsed<u8> {
            if let Some(n) = low.take() {
                return Ok(n);
            }
            let b = self.byte()?;
            low = Some(b & 15);
            Ok(b >> 4)
        };
        for _ in 0..count {
            if nibble()? > 4 {
                return Err(BAD_PREFS);
            }
            let mut decimal = false;
            let mut digit = false;
            let mut chars = 0;
            loop {
                match nibble()? {
                    0..=9 => digit = true,
                    10 if !decimal => decimal = true,
                    11 if chars == 0 => {}
                    15 if digit => break,
                    _ => return Err(BAD_PREFS),
                }
                chars += 1;
                if chars > 32 {
                    return Err(BAD_PREFS);
                }
            }
        }
        if low.is_some_and(|pad| pad != 0) {
            return Err(BAD_PREFS);
        }
        Ok(())
    }

    fn size(&mut self) -> Parsed<()> {
        match self.record()? {
            10..=14 => {}
            SIZE => match self.byte()? {
                0..=7 => {
                    self.byte()?;
                }
                100 if self.byte()? <= 7 => {
                    self.word()?;
                }
                101 if self.word()? > 0 => {}
                _ => return Err(BAD_PREFS),
            },
            _ => return Err(BAD_STRUCTURE),
        }
        Ok(())
    }

    fn line(&mut self, depth: usize) -> Parsed<Option<String>> {
        if depth > MAX_DEPTH {
            return Err("旧版公式嵌套过深");
        }
        if depth != 0 && matches!(self.rest.first(), Some(9..=14)) {
            self.size()?;
        }
        if self.record()? != LINE {
            return Err(BAD_STRUCTURE);
        }
        match self.byte()? {
            1 => return Ok(None), // Null slot, with no END of its own.
            0 => {}
            _ => return Err(UNSUPPORTED),
        }
        let mut result = String::new();
        loop {
            if matches!(self.rest.first(), Some(9..=14)) {
                self.size()?;
                if !matches!(self.rest.first().copied(), Some(CHAR | TMPL)) {
                    return Err(BAD_STRUCTURE);
                }
            }
            match self.record()? {
                END if !result.is_empty() => return Ok(Some(result)),
                CHAR => self.character(&mut result)?,
                TMPL => self.template(depth, &mut result)?,
                _ => return Err(UNSUPPORTED),
            }
        }
    }

    fn character(&mut self, out: &mut String) -> Parsed<()> {
        let flags = self.byte()?;
        if !matches!(flags, 0 | 0x04 | 0x10) {
            return Err(UNSUPPORTED);
        }
        // Signed typeface code biased by 128. Negative values refer to a
        // previously declared style. No extended or marker faces are inferred.
        match self.byte()? {
            129..=140 => {}
            n @ 0..=127 if usize::from(128 - n) <= self.styles => {}
            _ => return Err(UNSUPPORTED),
        }
        let code = self.word()?;
        if flags == 0x04 {
            self.byte()?;
        } else if flags == 0x10 {
            self.word()?;
        }
        // MTCode is authoritative. Font-specific positions and private-use
        // glyphs cannot safely be interpreted as Unicode math.
        let c = char::from_u32(u32::from(code)).ok_or(UNSUPPORTED)?;
        match c {
            '\\' | '{' | '}' | '^' | '_' => append(out, &["\\"])?,
            ' '..='~'
            | '°'
            | '±'
            | '·'
            | '×'
            | '÷'
            | 'Α'..='Ω'
            | 'α'..='ω'
            | '\u{2032}'..='\u{2034}'
            | '\u{2100}'..='\u{214f}'
            | '\u{2190}'..='\u{22ff}' => {}
            _ => return Err(UNSUPPORTED),
        }
        let mut encoded = [0; 4];
        append(out, &[c.encode_utf8(&mut encoded)])
    }

    fn template(&mut self, depth: usize, out: &mut String) -> Parsed<()> {
        if self.byte()? != 0 {
            return Err(UNSUPPORTED);
        }
        let selector = self.byte()?;
        let variation = self.byte()?;
        if !matches!((selector, variation), (10 | 11, 0 | 1) | (27..=29, 0)) || self.byte()? != 0 {
            return Err(UNSUPPORTED);
        }
        let first = self.line(depth + 1)?;
        let second = self.line(depth + 1)?;
        self.end()?;
        match (selector, variation, first, second) {
            (10, 0, Some(body), None) => append(out, &["\\sqrt{", &body, "}"])?,
            (10, 1, Some(body), Some(n)) => append(out, &["\\root{", &n, "}{", &body, "}"])?,
            (11, _, Some(top), Some(bottom)) => {
                append(out, &["\\frac{", &top, "}{", &bottom, "}"])?
            }
            (27..=29, 0, sub, sup) if !out.is_empty() && !out.ends_with(' ') => {
                if sub.is_some() != (selector != 28) || sup.is_some() != (selector != 27) {
                    return Err(BAD_STRUCTURE);
                }
                if let Some(index) = sub {
                    append(out, &["_{", &index, "}"])?;
                }
                if let Some(index) = sup {
                    append(out, &["^{", &index, "}"])?;
                }
            }
            _ => return Err(UNSUPPORTED),
        }
        Ok(())
    }
}

#[cfg(test)]
#[path = "mtef_tests.rs"]
mod tests;
