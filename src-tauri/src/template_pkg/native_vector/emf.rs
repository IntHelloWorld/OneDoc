//! Closed subset of MS-EMF. Every variable-size record must account for all bytes.
//! No arbitrary comments, escape records, text, OpenGL, paths or dynamic objects.
use super::{wmf, MAX_COORD, MAX_RECORDS, MAX_SIDE, MAX_VERTICES, MAX_WORK};

const MALFORMED: &str = "EMF 记录结构或尺寸无效";

// Called only after checking the entire fixed part of a record.
fn word(data: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes(data[offset..offset + 4].try_into().unwrap())
}

fn positive(value: u32) -> bool {
    (1..=MAX_SIDE).contains(&value)
}

fn rect(data: &[u8], offset: usize, max: i32) -> bool {
    let [x, y, right, bottom] = [0, 4, 8, 12].map(|i| word(data, offset + i) as i32);
    x >= -max && y >= -max && right <= max && bottom <= max && right > x && bottom > y
}

pub(super) fn dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 88 || !rect(bytes, 8, MAX_COORD as i32) {
        return None;
    }
    let extent = |offset| (word(bytes, offset + 8) as i32 - word(bytes, offset) as i32 + 1) as u32;
    Some((extent(8), extent(12)))
}

fn header(bytes: &[u8]) -> Result<usize, String> {
    let Some((width, height)) = dimensions(bytes) else {
        return Err(MALFORMED.into());
    };
    let len = word(bytes, 4) as usize;
    if !positive(width)
        || !positive(height)
        || word(bytes, 0) != 1
        || !matches!(len, 88 | 100 | 108)
        || len > bytes.len()
        || !rect(bytes, 24, 200_000)
        || word(bytes, 40) != 0x464d_4520
        || word(bytes, 44) != 0x0001_0000
        || word(bytes, 48) as usize != bytes.len()
        || !(3..=MAX_RECORDS).contains(&(word(bytes, 52) as usize))
        || word(bytes, 56) != 1 // Reserved handle zero only.
        || bytes[60..72] != [0; 12] // No descriptions or palette.
        || !(72..88).step_by(4).all(|i| (1..=32768).contains(&word(bytes, i)))
        || (len >= 100 && bytes[88..100] != [0; 12])
        || (len == 108 && ![100, 104].iter().all(|i| (1..=32_768_000).contains(&word(bytes, *i))))
    {
        return Err("不支持或无效的 EMF 文件头".into());
    }
    Ok(len)
}

// MS-EMF 2.3.1.7. Only packed, uncompressed, bottom-up 24-bit RGB, SRCCOPY.
fn stretch_dib(record: &[u8]) -> Result<&[u8], String> {
    if record.len() < 120 || !rect(record, 8, MAX_COORD as i32) {
        return Err(MALFORMED.into());
    }
    let (width, height) = (word(record, 40), word(record, 44));
    if !positive(width) || !positive(height) {
        return Err(MALFORMED.into());
    }
    let stride = (3 * width).next_multiple_of(4);
    let size = stride * height;
    if record.len() != 120 + size as usize
        || record[32..40] != [0; 8]
        || word(record, 48) != 80
        || word(record, 52) != 40
        || word(record, 56) != 120
        || word(record, 60) != size
        || word(record, 64) != 0
        || word(record, 68) != 0x00cc_0020
        || word(record, 80) != 40
        || word(record, 84) != width
        || word(record, 88) != height
        || word(record, 92) != 0x0018_0001
        || word(record, 96) != 0
        || ![0, size].contains(&word(record, 100))
        || word(record, 104) > 1_000_000
        || word(record, 108) > 1_000_000
        || record[112..120] != [0; 8]
        || record[120..]
            .chunks_exact(stride as usize)
            .any(|row| row[(3 * width) as usize..].iter().any(|&v| v != 0))
    {
        return Err("不支持或无效的 EMF 位图".into());
    }
    Ok(&record[80..])
}

// MS-EMF 2.3.3.4.4. Check the optional conversion copy, never write the comment.
fn fallback<'a>(bytes: &[u8], record: &'a [u8]) -> Result<&'a [u8], String> {
    if record.len() < 36
        || word(record, 8) as usize != record.len() - 12
        || word(record, 12) != 0x4349_4447
        || word(record, 16) != 0x8000_0001
        || word(record, 20) != 0x0300
        || word(record, 28) != 0
        || word(record, 32) as usize != record.len() - 36
        || bytes
            .chunks_exact(4)
            .fold(0u32, |sum, n| sum.wrapping_add(word(n, 0)))
            != 0
    {
        return Err("不支持或无效的 EMF 注释".into());
    }
    Ok(&record[36..])
}

#[derive(Default)]
struct Drawing {
    window: Option<[u32; 2]>,
    viewport: Option<[u32; 2]>,
    anisotropic: bool,
    pen: Option<[i32; 2]>,
    work: u64,
    vertices: usize,
    count: usize,
}

impl Drawing {
    fn vertices(&mut self, count: usize) -> Result<(), String> {
        self.vertices += count;
        if self.vertices > MAX_VERTICES {
            return Err("EMF 顶点数超过限制".into());
        }
        Ok(())
    }

    fn map(&self, x: i32, y: i32) -> Result<[i32; 2], String> {
        let (window, viewport) = match (self.anisotropic, self.window, self.viewport) {
            (false, None, None) => ([1; 2], [1; 2]),
            (true, Some(w), Some(v)) => (w, v),
            _ => return Err("EMF 缺少窗口或视口尺寸".into()),
        };
        let mut point = [x, y];
        for i in 0..2 {
            if point[i].unsigned_abs() > MAX_COORD {
                return Err(MALFORMED.into());
            }
            point[i] = point[i] * viewport[i] as i32 / window[i] as i32;
            if point[i].unsigned_abs() > MAX_COORD {
                return Err(MALFORMED.into());
            }
        }
        Ok(point)
    }

    fn point(&self, record: &[u8], offset: usize) -> Result<[i32; 2], String> {
        self.map(word(record, offset) as i32, word(record, offset + 4) as i32)
    }

    fn charge(&mut self, a: [i32; 2], b: [i32; 2], line: bool) -> Result<(), String> {
        let dx = u64::from(a[0].abs_diff(b[0])) + 1;
        let dy = u64::from(a[1].abs_diff(b[1])) + 1;
        self.work += if line { dx + dy } else { dx * dy };
        if self.work > MAX_WORK {
            return Err("EMF 绘图工作量超过限制".into());
        }
        self.count += 1;
        Ok(())
    }

    fn polyline(&mut self, record: &[u8]) -> Result<(), String> {
        let count = word(record, 24) as usize;
        if !(2..=4096).contains(&count)
            || record.len() != 28 + count * 8
            || !rect(record, 8, MAX_COORD as i32)
        {
            return Err(MALFORMED.into());
        }
        self.vertices(count)?;
        let mut prev = self.point(record, 28)?;
        for i in 1..count {
            let point = self.point(record, 28 + i * 8)?;
            self.charge(prev, point, true)?;
            prev = point;
        }
        Ok(())
    }
}

pub(super) fn sanitize(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let header_len = header(bytes)?;
    let mut rest = &bytes[header_len..];
    let mut drawing = Drawing::default();
    let mut nested = None;
    let mut single_dib = None;
    let count = word(bytes, 52);
    for index in 1..count {
        if rest.len() < 8 {
            return Err(MALFORMED.into());
        }
        let kind = word(rest, 0);
        let len = word(rest, 4) as usize;
        if len < 8
            || !len.is_multiple_of(4)
            || len > rest.len()
            || (kind == 14) != (index == count - 1)
        {
            return Err(MALFORMED.into());
        }
        let (record, next) = rest.split_at(len);
        rest = next;
        let prelude = drawing.count == 0 && drawing.pen.is_none();
        match kind {
            70 if index == 1 => nested = Some(fallback(bytes, record)?),
            17 if prelude && len == 12 && word(record, 8) == 8 => drawing.anisotropic = true,
            9 | 11 if prelude && len == 16 && drawing.anisotropic => {
                let extent = [word(record, 8), word(record, 12)];
                if !extent.into_iter().all(positive) {
                    return Err(MALFORMED.into());
                }
                if kind == 9 {
                    drawing.window = Some(extent);
                } else {
                    drawing.viewport = Some(extent);
                }
            }
            10 | 12 if prelude && len == 16 && record[8..] == [0; 8] => {}
            27 if len == 16 => {
                drawing.vertices(1)?;
                drawing.pen = Some(drawing.point(record, 8)?);
            }
            54 if len == 16 => {
                drawing.vertices(1)?;
                let next = drawing.point(record, 8)?;
                drawing.charge(drawing.pen.ok_or(MALFORMED)?, next, true)?;
                drawing.pen = Some(next);
            }
            4 if len >= 28 => drawing.polyline(record)?,
            42 | 43 if len == 24 && rect(record, 8, MAX_COORD as i32) => {
                drawing.vertices(2)?;
                drawing.charge(drawing.point(record, 8)?, drawing.point(record, 16)?, false)?;
            }
            81 => {
                let dib = stretch_dib(record)?;
                let [x, y, w, h] = [24, 28, 72, 76].map(|i| word(record, i));
                if !positive(w) || !positive(h) || x > MAX_COORD || y > MAX_COORD {
                    return Err(MALFORMED.into());
                }
                drawing.charge(
                    drawing.map(x as i32, y as i32)?,
                    drawing.map((x + w) as i32, (y + h) as i32)?,
                    false,
                )?;
                if x == 0 && y == 0 && record[72..80] == record[40..48] {
                    single_dib = Some(dib);
                }
            }
            // Only stock brushes/pens, the default palette, and reset-to-null clipping.
            37 if len == 12 && (0x8000_0000..=0x8000_0008).contains(&word(record, 8)) => {}
            48 if len == 12 && word(record, 8) == 0x8000_000f => {}
            75 if len == 16 && word(record, 8) == 0 && word(record, 12) == 5 => {}
            14 if len == 20
                && word(record, 8) == 0
                && matches!(word(record, 12), 0 | 16)
                && word(record, 16) == 20 => {}
            _ => return Err(format!("不支持或无效的 EMF 记录 ({kind})")),
        }
    }
    if !rest.is_empty() || drawing.count == 0 {
        return Err(MALFORMED.into());
    }
    let Some(wmf) = nested else {
        return Ok(bytes.to_vec());
    };
    if drawing.count != 1 {
        return Err("EMF 兼容副本对应多个绘图".into());
    }
    wmf::validate_fallback(wmf, single_dib.ok_or(MALFORMED)?)?;
    let mut clean = bytes[..header_len].to_vec();
    clean.extend_from_slice(&bytes[header_len + 36 + wmf.len()..]);
    let size = clean.len() as u32;
    clean[48..52].copy_from_slice(&size.to_le_bytes());
    clean[52..56].copy_from_slice(&(count - 1).to_le_bytes());
    Ok(clean)
}
