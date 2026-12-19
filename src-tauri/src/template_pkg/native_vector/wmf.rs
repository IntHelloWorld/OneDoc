//! Inert MS-WMF v3 drawing records in retained Word stories only.
//! All lengths in META_HEADER and following records count 16-bit words.

use super::{MAX_BYTES, MAX_COORD, MAX_RECORDS, MAX_SIDE, MAX_VERTICES, MAX_WORK};

const MAX_OBJECTS: usize = 128;

type Check<T> = Result<T, &'static str>;
type Point = (i32, i32);

fn words(bytes: &[u8]) -> Vec<u16> {
    bytes
        .chunks_exact(2)
        .map(|b| u16::from_le_bytes([b[0], b[1]]))
        .collect()
}

fn dword(lo: u16, hi: u16) -> usize {
    usize::from(lo) | (usize::from(hi) << 16)
}

fn header(data: &[u16], length: usize) -> Check<(usize, usize)> {
    let [1 | 2, 9, 0x0300, lo, hi, objects, max_lo, max_hi, 0, ..] = *data else {
        return Err("不支持的 WMF 文件头或版本");
    };
    let largest = dword(max_lo, max_hi);
    if dword(lo, hi) != length
        || usize::from(objects) > MAX_OBJECTS
        || !(3..=length).contains(&largest)
    {
        return Err("WMF 声明的长度、对象数或最大记录无效");
    }
    Ok((usize::from(objects), largest))
}

fn point(x: u16, y: u16) -> Point {
    (i32::from(x as i16), i32::from(y as i16))
}

#[derive(Clone, Copy)]
struct Canvas {
    min: Point,
    max: Point,
    pixels: (u32, u32),
}

impl Canvas {
    fn new(min: Point, max: Point, inch: u16) -> Check<Self> {
        if inch == 0
            || [min.0, min.1, max.0, max.1]
                .iter()
                .any(|v| v.unsigned_abs() > MAX_COORD)
        {
            return Err("WMF 画布坐标或分辨率越界");
        }
        let side = |extent: i32| {
            if !(1..=MAX_SIDE as i32).contains(&extent) {
                return Err("WMF 画布范围无效");
            }
            let pixels = (extent as u32 * 96).div_ceil(u32::from(inch));
            if pixels > MAX_SIDE {
                return Err("WMF 画布像素尺寸超限");
            }
            Ok(pixels)
        };
        Ok(Self {
            min,
            max,
            pixels: (side(max.0 - min.0)?, side(max.1 - min.1)?),
        })
    }

    fn contains(&self, (x, y): Point) -> bool {
        (self.min.0..=self.max.0).contains(&x) && (self.min.1..=self.max.1).contains(&y)
    }
}

fn placeable(data: &mut &[u16]) -> Check<Option<Canvas>> {
    if !data.starts_with(&[0xcdd7, 0x9ac6]) {
        return Ok(None);
    }
    let [_, _, 0, left, top, right, bottom, inch, 0, 0, checksum, ..] = **data else {
        return Err("WMF 可定位文件头无效");
    };
    if data[..10].iter().fold(0, |sum, w| sum ^ w) != checksum {
        return Err("WMF 可定位文件头校验和错误");
    }
    *data = &data[11..];
    Canvas::new(point(left, top), point(right, bottom), inch).map(Some)
}

// Only a single initial anisotropic window is supported. A placeable header
// already supplies bounds, so a second conflicting extent is ambiguous.
fn window(data: &mut &[u16], placement: Option<Canvas>) -> Check<(Canvas, usize)> {
    let mapped = data.starts_with(&[4, 0, 0x0103, 8]);
    if mapped {
        *data = &data[4..];
    }
    let origin = if let [5, 0, 0x020b, y, x, ..] = **data {
        *data = &data[5..];
        Some(point(x, y))
    } else {
        None
    };
    if let [5, 0, 0x020c, height, width, ..] = **data {
        *data = &data[5..];
        let count = usize::from(mapped) + usize::from(origin.is_some()) + 1;
        let min = origin.unwrap_or((0, 0));
        let max = (min.0 + i32::from(width), min.1 + i32::from(height));
        let canvas = Canvas::new(min, max, 96)?;
        if let Some(p) = placement {
            if p.min != min || p.max != max {
                return Err("WMF 窗口与可定位文件头不符");
            }
            return Ok((p, count));
        }
        return Ok((canvas, count));
    }
    if mapped || origin.is_some() {
        return Err("WMF 窗口缺少尺寸");
    }
    Ok((placement.ok_or("WMF 缺少有效画布")?, 0))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Object {
    Pen,
    Brush,
}

struct Drawing {
    canvas: Canvas,
    object_limit: usize,
    objects: Vec<Option<Object>>,
    pen: Option<usize>,
    brush: Option<usize>,
    current: Option<Point>,
    vertices: usize,
    area: u64,
}

impl Drawing {
    fn create(&mut self, kind: Object) -> Check<()> {
        // MS-WMF 3.1.4.1 assigns the lowest free object table slot.
        if let Some(slot) = self.objects.iter_mut().find(|entry| entry.is_none()) {
            *slot = Some(kind);
        } else if self.objects.len() < self.object_limit {
            self.objects.push(Some(kind));
        } else {
            return Err("WMF 对象表已满");
        }
        Ok(())
    }

    fn draw(&mut self, points: impl Iterator<Item = Point>) -> Check<()> {
        let (mut left, mut top) = self.canvas.max;
        let (mut right, mut bottom) = self.canvas.min;
        for (x, y) in points {
            self.vertices += 1;
            if self.vertices > MAX_VERTICES || !self.canvas.contains((x, y)) {
                return Err("WMF 顶点数量或坐标超限");
            }
            left = left.min(x);
            right = right.max(x);
            top = top.min(y);
            bottom = bottom.max(y);
        }
        let side = |length: i32, logical: i32, pixels: u32| {
            let length = length.max(1) as u64;
            length.max((length * u64::from(pixels)).div_ceil(logical as u64))
        };
        let (min, max) = (self.canvas.min, self.canvas.max);
        self.area += side(right - left, max.0 - min.0, self.canvas.pixels.0)
            * side(bottom - top, max.1 - min.1, self.canvas.pixels.1);
        if self.area > MAX_WORK {
            return Err("WMF 累计绘制面积超限");
        }
        Ok(())
    }

    fn record(&mut self, function: u16, args: &[u16]) -> Check<()> {
        match (function, args) {
            // Solid pens and brushes only. COLORREF's high byte is reserved.
            (0x02fa, [0, 0 | 1, 0, _, 0..=255]) => self.create(Object::Pen)?,
            (0x02fc, [0, _, 0..=255, 0]) => self.create(Object::Brush)?,
            (0x012d | 0x01f0, &[index]) => {
                let i = usize::from(index);
                let kind = self
                    .objects
                    .get(i)
                    .copied()
                    .flatten()
                    .ok_or("WMF 引用了无效对象")?;
                let selected = match kind {
                    Object::Pen => &mut self.pen,
                    Object::Brush => &mut self.brush,
                };
                if function == 0x012d {
                    *selected = Some(i);
                } else if *selected == Some(i) {
                    return Err("WMF 删除了已选中的对象");
                } else {
                    self.objects[i] = None;
                }
            }
            (0x0214, &[y, x]) if self.canvas.contains(point(x, y)) => {
                self.current = Some(point(x, y))
            }
            (0x0213, &[y, x]) => {
                let from = self.current.ok_or("WMF 直线缺少起点")?;
                let to = point(x, y);
                self.draw([from, to].into_iter())?;
                self.current = Some(to);
            }
            (0x0418 | 0x041b, &[bottom, right, top, left]) => {
                let min = point(left, top);
                let max = point(right, bottom);
                if min.0 >= max.0 || min.1 >= max.1 {
                    return Err("WMF 图形尺寸无效");
                }
                self.draw([min, max].into_iter())?;
            }
            (0x0324 | 0x0325, [count, coords @ ..]) => {
                let minimum = if function == 0x0324 { 3 } else { 2 };
                if *count < minimum || usize::from(*count) * 2 != coords.len() {
                    return Err("WMF 多边形或折线顶点数量无效");
                }
                self.draw(coords.chunks_exact(2).map(|p| point(p[0], p[1])))?;
            }
            (0x0626, _) => return Err("不允许 WMF 转义或私有注释记录"),
            _ => return Err("WMF 含不支持的绘图记录或参数"),
        }
        Ok(())
    }
}

fn inspect(bytes: &[u8]) -> Check<(u32, u32)> {
    if bytes.len() > MAX_BYTES || !bytes.len().is_multiple_of(2) {
        return Err("WMF 长度无效或超过限制");
    }
    let storage = words(bytes);
    let mut data = storage.as_slice();
    let placement = placeable(&mut data)?;
    let (objects, largest) = header(data, data.len())?;
    data = &data[9..];
    let (canvas, setup_records) = window(&mut data, placement)?;
    let mut drawing = Drawing {
        canvas,
        object_limit: objects,
        objects: Vec::with_capacity(objects),
        pen: None,
        brush: None,
        current: None,
        vertices: 0,
        area: 0,
    };
    let mut peak = if setup_records == 0 { 0 } else { 5 };
    for _ in setup_records..MAX_RECORDS {
        let [lo, hi, function, ..] = *data else {
            return Err("WMF 记录截断或缺少结束记录");
        };
        let size = dword(lo, hi);
        if !(3..=data.len()).contains(&size) || size > largest {
            return Err("WMF 记录长度越界");
        }
        peak = peak.max(size);
        if function == 0 {
            if size != 3
                || data.len() != 3
                || peak != largest
                || drawing.vertices == 0
                || drawing.objects.len() != objects
            {
                return Err("WMF 结束记录、绘制内容或最大记录不符");
            }
            return Ok(canvas.pixels);
        }
        drawing.record(function, &data[3..size])?;
        data = &data[size..];
    }
    Err("WMF 记录数量超限")
}

pub(super) fn validate(bytes: &[u8]) -> Result<(), String> {
    inspect(bytes).map(|_| ()).map_err(str::to_owned)
}

pub(super) fn dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    inspect(bytes).ok()
}

/// Only the discarded EMF compatibility comment may contain a bitmap WMF.
/// Require one unscaled, full-canvas SRCCOPY and the *same* validated DIB as
/// the EMF drawing. No alternate picture, trailing data or private records.
pub(super) fn validate_fallback(bytes: &[u8], dib: &[u8]) -> Result<(), String> {
    // 18-byte header, 28 bytes of mapping, 28-byte STRETCHDIB prefix, 6-byte EOF.
    const OVERHEAD: usize = 80;
    if !(OVERHEAD + 40..=MAX_BYTES).contains(&bytes.len())
        || !bytes.len().is_multiple_of(2)
        || !bytes.ends_with(&[3, 0, 0, 0, 0, 0])
        || &bytes[74..bytes.len() - 6] != dib
    {
        return Err("EMF 的 WMF 备用图长度、末尾或位图数据不符".into());
    }
    let prefix = words(&bytes[..74]);
    let (objects, largest) = header(&prefix, bytes.len() / 2)?;
    let [4, 0, 0x0103, 8, 5, 0, 0x020b, 0, 0, 5, 0, 0x020c, height, width, lo, hi, 0x0f43, 0x0020, 0x00cc, 0, src_h, src_w, 0, 0, dst_h, dst_w, 0, 0] =
        prefix[9..]
    else {
        return Err("EMF 的 WMF 备用图含非标准绘制记录".into());
    };
    if objects != 0
        || largest != 14 + dib.len() / 2
        || dword(lo, hi) != largest
        || (src_h, src_w) != (height, width)
        || (dst_h, dst_w) != (height, width)
    {
        return Err("EMF 的 WMF 备用图记录或复制范围不符".into());
    }
    Canvas::new((0, 0), (i32::from(width), i32::from(height)), 96)?;
    let info = words(&dib[..40]);
    let [40, 0, w, 0, h, 0, 1, 24, 0, 0, size_lo, size_hi, _, _, _, _, 0, 0, 0, 0] = info[..]
    else {
        return Err("WMF 备用图必须为未压缩的 24 位 RGB 位图".into());
    };
    let stride = (usize::from(width) * 3).next_multiple_of(4);
    let size = stride * usize::from(height);
    let declared = dword(size_lo, size_hi);
    if (w, h) != (width, height) || dib.len() != 40 + size || (declared != 0 && declared != size) {
        return Err("WMF 备用图的位图尺寸不符".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const WINDOW: &[u16] = &[4, 0, 0x0103, 8, 5, 0, 0x020b, 0, 0, 5, 0, 0x020c, 96, 192];
    const LINE: &[u16] = &[5, 0, 0x0214, 0, 0, 5, 0, 0x0213, 96, 192];
    const PEN: &[u16] = &[8, 0, 0x02fa, 0, 1, 0, 0x0055, 0x33];
    const EOF: &[u16] = &[3, 0, 0];

    fn encode(words: &[u16]) -> Vec<u8> {
        words.iter().flat_map(|w| w.to_le_bytes()).collect()
    }

    fn file(objects: u16, largest: u16, records: &[&[u16]]) -> Vec<u8> {
        let mut all = vec![1, 9, 0x0300, 0, 0, objects, largest, 0, 0];
        for record in records {
            all.extend_from_slice(record);
        }
        all[3] = u16::try_from(all.len()).unwrap();
        encode(&all)
    }

    fn placed(body: &[u8], inch: u16) -> Vec<u8> {
        let mut fields = vec![0xcdd7, 0x9ac6, 0, 0, 0, 192, 96, inch, 0, 0];
        fields.push(fields.iter().fold(0, |s, v| s ^ v));
        let mut bytes = encode(&fields);
        bytes.extend_from_slice(body);
        bytes
    }

    #[test]
    fn validates_both_wrappers_and_placeable_checksum() {
        let standard = file(0, 5, &[WINDOW, LINE, EOF]);
        validate(&standard).unwrap();
        assert_eq!(dimensions(&standard), Some((192, 96)));
        let bare = file(0, 5, &[LINE, EOF]);
        assert!(validate(&bare).is_err());
        let mut image = placed(&bare, 192);
        assert_eq!(dimensions(&image), Some((96, 48)));
        image[20] ^= 1;
        assert!(validate(&image).is_err());
        for inch in [0, 1] {
            assert!(validate(&placed(&bare, inch)).is_err());
        }
        let conflict = file(0, 5, &[&[5, 0, 0x020c, 120, 200], LINE, EOF]);
        assert!(validate(&placed(&conflict, 96)).is_err());
    }

    #[test]
    fn rejects_truncation_forged_sizes_and_nonterminal_eof() {
        let standard = file(0, 5, &[WINDOW, LINE, EOF]);
        for n in 0..standard.len() {
            assert!(validate(&standard[..n]).is_err());
        }
        for (index, value) in [
            (0, 3),
            (1, 8),
            (2, 0),
            (3, 4),
            (4, 1),
            (5, 129),
            (6, 4),
            (6, 6),
            (7, 1),
            (8, 1),
            (23, 0),
            (24, 0xffff),
        ] {
            let mut changed = words(&standard);
            changed[index] = value;
            assert!(validate(&encode(&changed)).is_err());
        }
        for invalid in [
            file(0, 5, &[WINDOW, LINE]),
            file(0, 5, &[WINDOW, EOF]),
            file(0, 5, &[WINDOW, LINE, EOF, EOF]),
            file(0, 5, &[WINDOW, LINE, &[4, 0, 0, 0]]),
            vec![0; MAX_BYTES + 2],
        ] {
            assert!(validate(&invalid).is_err());
        }
    }

    #[test]
    fn only_live_handles_can_be_selected_or_released() {
        let brush = &[7, 0, 0x02fc, 0, 0x1111, 0x22, 0];
        let choose = &[4, 0, 0x012d, 0];
        let delete = &[4, 0, 0x01f0, 0];
        let rect = &[7, 0, 0x041b, 60, 75, 1, 1];
        validate(&file(
            2,
            8,
            &[
                WINDOW,
                PEN,
                choose,
                PEN,
                &[4, 0, 0x012d, 1],
                delete,
                brush,
                choose,
                rect,
                EOF,
            ],
        ))
        .unwrap();
        for invalid in [
            file(0, 8, &[WINDOW, PEN, LINE, EOF]),
            file(1, 8, &[WINDOW, PEN, choose, delete, LINE, EOF]),
            file(1, 8, &[WINDOW, PEN, delete, choose, LINE, EOF]),
            file(1, 8, &[WINDOW, PEN, delete, delete, LINE, EOF]),
            file(1, 8, &[WINDOW, PEN, &[4, 0, 0x012d, 0x8000], LINE, EOF]),
        ] {
            assert!(validate(&invalid).is_err());
        }
    }

    #[test]
    fn rejects_escapes_private_data_invalid_geometry_and_excess_work() {
        let polygon = &[10, 0, 0x0324, 3, 0, 0, 10, 2, 1, 4];
        validate(&file(0, 10, &[WINDOW, polygon, EOF])).unwrap();
        for function in [0x0626, 0x0026, 0x0f43, 0x0521, 0x02fb, 0xffff] {
            assert!(validate(&file(
                0,
                6,
                &[WINDOW, LINE, &[6, 0, function, 15, 2, 0], EOF]
            ))
            .is_err());
        }
        let huge = &[5, 0, 0x020c, 8192, 8192];
        let fill = &[7, 0, 0x0418, 8192, 8192, 0, 0];
        let mut path = vec![4 + 2 * 8193, 0, 0x0325, 8193];
        path.resize(4 + 2 * 8193, 0);
        for invalid in [
            file(0, 5, &[WINDOW, &LINE[5..], EOF]),
            file(0, 5, &[WINDOW, LINE, &[5, 0, 0x0213, 97, 0], EOF]),
            file(0, 8, &[WINDOW, LINE, &[8, 0, 0x0324, 3, 0, 0, 1, 2], EOF]),
            file(0, 5, &[WINDOW, &LINE.repeat(MAX_RECORDS / 2), EOF]),
            file(0, 7, &[huge, fill, fill, EOF]),
            file(0, path[0], &[WINDOW, &path, &path, EOF]),
        ] {
            assert!(validate(&invalid).is_err());
        }
    }

    #[test]
    fn nested_bitmap_must_be_a_single_exact_copy_of_the_emf_dib() {
        let dib = [
            40, 0, 1, 0, 1, 0, 1, 24, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x8844, 0x22,
        ];
        let mut mapping = WINDOW.to_vec();
        mapping[12..].fill(1);
        let stretch = &[36, 0, 0x0f43, 0x20, 0xcc, 0, 1, 1, 0, 0, 1, 1, 0, 0];
        let image = file(0, 36, &[&mapping, stretch, &dib, EOF]);
        let expected = encode(&dib);
        validate_fallback(&image, &expected).unwrap();
        assert!(validate(&image).is_err());
        for n in 0..image.len() {
            assert!(validate_fallback(&image[..n], &expected).is_err());
        }
        for index in [6, 12, 46, 50, 52, 58, 66, 114, 122] {
            let mut changed = image.clone();
            changed[index] ^= 1;
            assert!(validate_fallback(&changed, &expected).is_err());
        }
        for index in [74, 78, 88, 90, 94] {
            let mut changed = image.clone();
            changed[index] ^= 1;
            assert!(validate_fallback(&changed, &changed[74..118]).is_err());
        }
    }
}
