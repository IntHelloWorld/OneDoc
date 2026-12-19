use super::{DrawingCommand as Command, DrawingDisplay, ParagraphArtwork, Point, Rect, MAX_BYTES};
use encoding_rs::GBK;
use std::borrow::Cow;

const MAX_EMU: u32 = 20_116_800;
const MAX_AREA: u64 = 64 * 1024 * 1024;

fn extent(width: u32, height: u32) -> Result<(), String> {
    if !(1..=MAX_EMU).contains(&width) || !(1..=MAX_EMU).contains(&height) {
        return Err("段落绘图尺寸超出范围".into());
    }
    Ok(())
}

pub(crate) fn validate_artwork_budget<'a>(
    art: impl Iterator<Item = &'a ParagraphArtwork>,
) -> Result<(), String> {
    let (mut wraps, mut inline, mut area, mut work) = (0, 0, 0, 0);
    for item in art {
        match item {
            ParagraphArtwork::Wrap { shapes } => {
                if !(1..=2).contains(&shapes.len()) {
                    return Err("每段需指定一个或两个绕排框".into());
                }
                wraps += shapes.len();
                for shape in shapes {
                    extent(shape.width_emu, shape.height_emu)?;
                    if shape.x_emu.unsigned_abs() > MAX_EMU
                        || shape.y_emu.unsigned_abs() > MAX_EMU
                        || shape.z_index > i32::MAX as u32
                    {
                        return Err("段落绕排框位置或层次超出范围".into());
                    }
                }
            }
            ParagraphArtwork::Inline {
                width_emu,
                height_emu,
                display,
            } => {
                extent(*width_emu, *height_emu)?;
                inline += 1;
                area += u64::from(display.width) * u64::from(display.height);
                work += display.validate()?.work;
            }
        }
        if wraps > 128 || inline > 8 || area > MAX_AREA || work > 2 * MAX_AREA {
            return Err("文档绘图数量、画布面积或累计绘制面积超出限制".into());
        }
        if serde_json::to_vec(item).map_err(|e| e.to_string())?.len() > MAX_BYTES {
            return Err("段落绘图数据超过 256 KiB".into());
        }
    }
    Ok(())
}

#[derive(Clone, Copy)]
enum Object {
    Pen { width: u16 },
    Brush { pattern: bool },
    Font { charset: u8 },
}

#[derive(Default, Clone, Copy)]
struct Selection {
    pen: Option<u8>,
    brush: Option<u8>,
    font: Option<u8>,
}

impl Selection {
    fn contains(&self, slot: u8) -> bool {
        [self.pen, self.brush, self.font].contains(&Some(slot))
    }
}

#[derive(Default)]
struct Handles {
    slots: [Option<Object>; 32],
    peak: u16,
    selected: Selection,
    saved: Vec<Selection>,
}

impl Handles {
    fn create(&mut self, obj: Object) -> Result<(), String> {
        let index = self
            .slots
            .iter()
            .position(Option::is_none)
            .ok_or("绘图对象槽位不足")?;
        self.slots[index] = Some(obj);
        self.peak = self.peak.max(index as u16 + 1);
        Ok(())
    }

    fn object(&self, slot: u8) -> Result<Object, String> {
        self.slots
            .get(usize::from(slot))
            .copied()
            .flatten()
            .ok_or_else(|| "绘图对象槽位无效".into())
    }

    fn select(&mut self, slot: u8) -> Result<(), String> {
        match self.object(slot)? {
            Object::Pen { .. } => self.selected.pen = Some(slot),
            Object::Brush { .. } => self.selected.brush = Some(slot),
            Object::Font { .. } => self.selected.font = Some(slot),
        }
        Ok(())
    }

    fn delete(&mut self, slot: u8) -> Result<(), String> {
        self.object(slot)?;
        if self.selected.contains(slot) || self.saved.iter().any(|s| s.contains(slot)) {
            return Err("不能删除当前或已保存的绘图对象".into());
        }
        self.slots[usize::from(slot)] = None;
        Ok(())
    }

    fn stroke_margin(&self) -> Result<u64, String> {
        let Some(slot) = self.selected.pen else {
            return Ok(2); // Stock pen width 1.
        };
        let Object::Pen { width } = self.object(slot)? else {
            return Err("绘图画笔无效".into());
        };
        Ok(2 * u64::from(width.max(1)))
    }
}

fn color(value: u32) -> Result<(), String> {
    if value > 0x00ff_ffff && value != 0x0200_0000 {
        return Err("绘图颜色无效".into());
    }
    Ok(())
}

/// CP936 bytes must belong to the common GB2312 Han rows or be ASCII spaces.
/// Reject all substitutions, including alternate encodings of the same glyph.
pub(super) fn label_bytes(text: &str) -> Result<Cow<'_, [u8]>, String> {
    if text.is_empty() || text.chars().take(129).count() > 128 {
        return Err("绘图文字长度无效".into());
    }
    let (bytes, _, errors) = GBK.encode(text);
    if errors
        || bytes.len() > 128
        || GBK
            .decode_without_bom_handling_and_without_replacement(&bytes)
            .as_deref()
            != Some(text)
    {
        return Err("绘图文字编码无效".into());
    }
    let mut rest = bytes.as_ref();
    while !rest.is_empty() {
        rest = match rest {
            [b' ', tail @ ..] => tail,
            [lead @ 0xb0..=0xf7, trail @ 0xa1..=0xfe, tail @ ..]
                if *lead != 0xd7 || *trail < 0xfa =>
            {
                tail
            }
            _ => return Err("绘图文字仅支持常用汉字和空格".into()),
        };
    }
    Ok(bytes)
}

fn scaled(length: u64, units: u16) -> u64 {
    (length * 96).div_ceil(u64::from(units))
}

#[derive(Default)]
pub(super) struct Analysis {
    pub(super) slots: u16,
    work: u64,
    draws: usize,
    labels: usize,
    points: usize,
}

impl Analysis {
    fn draw(&mut self, [l, t, r, b]: Rect, margin: u64, units: u16) -> Result<(), String> {
        let axis = |size: i16| {
            let size = size as u64 + margin;
            size.max(1).max(scaled(size, units))
        };
        self.work += axis(r - l) * axis(b - t);
        self.draws += 1;
        if self.draws > 256 || self.work > MAX_AREA {
            return Err("绘图次数或累计绘制面积超出限制".into());
        }
        Ok(())
    }

    fn path<'a>(
        &mut self,
        display: &DrawingDisplay,
        paths: impl Iterator<Item = &'a [Point]>,
        min: usize,
        margin: u64,
    ) -> Result<(), String> {
        let mut bounds = [i16::MAX, i16::MAX, i16::MIN, i16::MIN];
        for path in paths {
            if path.len() < min || path.len() > 4096 - self.points {
                return Err("绘图路径顶点数量无效".into());
            }
            self.points += path.len();
            for &[x, y] in path {
                display.point(x, y, 16)?;
                bounds[0] = bounds[0].min(x);
                bounds[1] = bounds[1].min(y);
                bounds[2] = bounds[2].max(x);
                bounds[3] = bounds[3].max(y);
            }
        }
        self.draw(bounds, margin, display.units_per_inch)
    }
}

impl DrawingDisplay {
    fn point(&self, x: i16, y: i16, extra: i16) -> Result<(), String> {
        if !(-extra..=self.width as i16 + extra).contains(&x)
            || !(-extra..=self.height as i16 + extra).contains(&y)
        {
            return Err("绘图坐标超出画布范围".into());
        }
        Ok(())
    }

    fn rect(&self, [l, t, r, b]: Rect, extra: i16) -> Result<(), String> {
        if l >= r || t >= b {
            return Err("绘图矩形为空或方向错误".into());
        }
        self.point(l, t, extra)?;
        self.point(r, b, extra)
    }

    pub(super) fn validate(&self) -> Result<Analysis, String> {
        let units = self.units_per_inch;
        // Two window records and EOF also count against the record budget.
        if !(72..=2540).contains(&units)
            || self.commands.len() > 1024 - 3
            || [self.width, self.height]
                .into_iter()
                .any(|side| !(1..=8192).contains(&side) || scaled(u64::from(side), units) > 8192)
        {
            return Err("绘图画布、分辨率或指令数量无效".into());
        }
        let mut handles = Handles::default();
        let mut meter = Analysis::default();
        for cmd in &self.commands {
            match cmd {
                Command::Font {
                    height,
                    width,
                    weight,
                    charset,
                    out_precision,
                    clip_precision,
                    quality,
                    pitch,
                    ..
                } => {
                    if !(1..=512).contains(&height.unsigned_abs())
                        || *width > 512
                        || !matches!(weight, 400 | 700)
                        || !matches!(charset, 0 | 134)
                        || !matches!(out_precision, 1 | 4)
                        || !matches!(clip_precision, 0 | 2 | 64)
                        || !matches!(quality, 0 | 2)
                        || !matches!(pitch, 2 | 18 | 34)
                    {
                        return Err("绘图字体参数无效".into());
                    }
                    handles.create(Object::Font { charset: *charset })?;
                }
                Command::Pen {
                    width,
                    color: value,
                    ..
                } => {
                    color(*value)?;
                    if *width > 256 {
                        return Err("绘图画笔宽度无效".into());
                    }
                    handles.create(Object::Pen { width: *width })?;
                }
                Command::Brush { color: value, .. } => {
                    color(*value)?;
                    handles.create(Object::Brush { pattern: false })?;
                }
                Command::Pattern { .. } => handles.create(Object::Brush { pattern: true })?,
                Command::Select { slot } => handles.select(*slot)?,
                Command::Delete { slot } => handles.delete(*slot)?,
                Command::Save {} => {
                    if handles.saved.len() >= 8 {
                        return Err("绘图状态嵌套超过 8 层".into());
                    }
                    handles.saved.push(handles.selected);
                }
                Command::Restore {} => {
                    handles.selected = handles.saved.pop().ok_or("绘图状态恢复不匹配")?
                }
                Command::Clip { rect } => self.rect(*rect, 0)?,
                Command::BackgroundMode { value } | Command::FillMode { value } => {
                    if !matches!(value, 1 | 2) {
                        return Err("绘图背景或填充模式无效".into());
                    }
                }
                Command::StretchMode { value } => {
                    if !matches!(value, 1 | 4) {
                        return Err("绘图拉伸模式无效".into());
                    }
                }
                Command::BackgroundColor { color: value } | Command::TextColor { color: value } => {
                    color(*value)?
                }
                Command::Polygon { points } | Command::Polyline { points } => {
                    let min = if matches!(cmd, Command::Polygon { .. }) {
                        3
                    } else {
                        2
                    };
                    meter.path(
                        self,
                        std::iter::once(points.as_slice()),
                        min,
                        handles.stroke_margin()?,
                    )?;
                }
                Command::Polygons { paths } => {
                    if !(1..=16).contains(&paths.len()) {
                        return Err("绘图多边形路径数量无效".into());
                    }
                    meter.path(
                        self,
                        paths.iter().map(Vec::as_slice),
                        3,
                        handles.stroke_margin()?,
                    )?;
                }
                Command::Rectangle { rect } => {
                    self.rect(*rect, 16)?;
                    meter.draw(*rect, handles.stroke_margin()?, units)?;
                }
                Command::PatternFill { rect } => {
                    self.rect(*rect, 16)?;
                    let slot = handles.selected.brush.ok_or("绘图缺少图案画刷")?;
                    if !matches!(handles.object(slot)?, Object::Brush { pattern: true }) {
                        return Err("绘图需选中图案画刷".into());
                    }
                    meter.draw(*rect, 0, units)?;
                }
                Command::Label {
                    x,
                    y,
                    rect,
                    text,
                    advances,
                } => {
                    self.point(*x, *y, 0)?;
                    self.rect(*rect, 0)?;
                    meter.labels += 1;
                    let slot = handles.selected.font.ok_or("绘图缺少字体")?;
                    let Object::Font { charset } = handles.object(slot)? else {
                        return Err("绘图字体无效".into());
                    };
                    label_bytes(text)?;
                    if meter.labels > 64
                        || (charset != 134 && text.chars().any(|c| c != ' '))
                        || advances.len() != text.chars().count()
                        || advances.iter().any(|n| !(1..=1024).contains(n))
                        || advances.iter().copied().map(u32::from).sum::<u32>() > 8192
                    {
                        return Err("绘图文字数量、字符集或间距无效".into());
                    }
                    meter.draw(*rect, 0, units)?;
                }
            }
        }
        if !handles.saved.is_empty() || meter.draws == 0 {
            return Err("绘图状态未恢复或缺少绘制操作".into());
        }
        meter.slots = handles.peak;
        Ok(meter)
    }
}
