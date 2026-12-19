//! Build a placeable WMF 3.0 file from the closed command vocabulary.
//! The two window records, headers, sizes, padding and EOF are always new.
use super::{
    validation::label_bytes, DrawingCommand as Command, DrawingDisplay, Face, Point, Rect,
    MAX_BYTES,
};

#[derive(Default)]
struct Writer {
    bytes: Vec<u8>,
    largest: u32,
}

impl DrawingDisplay {
    pub(crate) fn encode_wmf(&self) -> Result<Vec<u8>, String> {
        let analysis = self.validate()?;
        let mut w = Writer::default();
        // Placeable header. The XOR checksum covers its first ten words.
        let header = [
            0xcdd7,
            0x9ac6,
            0,
            0,
            0,
            self.width,
            self.height,
            self.units_per_inch,
            0,
            0,
        ];
        w.words(header);
        w.word(header.into_iter().fold(0, |sum, word| sum ^ word));
        // Standard WMF header. Total and maximum record sizes are in words.
        w.words([1, 9, 0x0300, 0, 0, analysis.slots, 0, 0, 0]);
        w.record(0x020b, |w| w.words([0, 0]));
        w.record(0x020c, |w| w.words([self.height, self.width]));
        for command in &self.commands {
            w.command(command)?;
        }
        w.record(0, |_| {});
        if w.bytes.len() > MAX_BYTES {
            return Err("绘图文件超过 256 KiB".into());
        }
        let words = (w.bytes.len() - 22) as u32 / 2;
        w.bytes[28..32].copy_from_slice(&words.to_le_bytes());
        w.bytes[34..38].copy_from_slice(&w.largest.to_le_bytes());
        Ok(w.bytes)
    }
}

impl Writer {
    fn word(&mut self, word: u16) {
        self.bytes.extend(word.to_le_bytes());
    }

    fn words<const N: usize>(&mut self, words: [u16; N]) {
        for word in words {
            self.word(word);
        }
    }

    fn dword(&mut self, value: u32) {
        self.bytes.extend(value.to_le_bytes());
    }

    fn rect(&mut self, [l, t, r, b]: Rect) {
        self.words([b, r, t, l].map(|v| v as u16));
    }

    fn points(&mut self, points: &[Point]) {
        for &[x, y] in points {
            self.words([x as u16, y as u16]);
        }
    }

    fn record(&mut self, function: u16, write_params: impl FnOnce(&mut Self)) {
        let start = self.bytes.len();
        self.dword(0);
        self.word(function);
        write_params(self);
        let size = (self.bytes.len() - start) as u32 / 2;
        self.bytes[start..start + 4].copy_from_slice(&size.to_le_bytes());
        self.largest = self.largest.max(size);
    }

    fn command(&mut self, cmd: &Command) -> Result<(), String> {
        match cmd {
            Command::Font {
                face,
                height,
                width,
                weight,
                charset,
                out_precision,
                clip_precision,
                quality,
                pitch,
            } => self.record(0x02fb, |w| {
                w.words([*height as u16, *width, 0, 0, *weight]);
                w.bytes.extend([
                    0,
                    0,
                    0,
                    *charset,
                    *out_precision,
                    *clip_precision,
                    *quality,
                    *pitch,
                ]);
                let name: &[u8] = match face {
                    Face::System => b"System",
                    Face::Times => b"Times New Roman",
                    Face::Simsun => b"\xcb\xce\xcc\xe5",
                };
                let mut face_bytes = [0; 32];
                face_bytes[..name.len()].copy_from_slice(name);
                w.bytes.extend(face_bytes);
            }),
            Command::Pen {
                invisible,
                width,
                color,
            } => self.record(0x02fa, |w| {
                w.words([if *invisible { 5 } else { 0 }, *width, 0]);
                w.dword(*color);
            }),
            Command::Brush { invisible, color } => self.record(0x02fc, |w| {
                w.word(u16::from(*invisible));
                w.dword(*color);
                w.word(0);
            }),
            Command::Pattern { white_first, rows } => self.record(0x0142, |w| {
                // BS_DIBPATTERN, DIB_RGB_COLORS and a 1-bit BITMAPINFOHEADER.
                w.words([5, 0]);
                w.dword(40);
                w.dword(8);
                w.dword(8);
                w.words([1, 1]);
                w.dword(0);
                w.dword(32);
                for _ in 0..4 {
                    w.dword(0);
                }
                let white = 0x00ff_ffff;
                w.dword(if *white_first { white } else { 0 });
                w.dword(if *white_first { 0 } else { white });
                for &row in rows {
                    w.dword(u32::from(row));
                }
            }),
            Command::Select { slot } => self.record(0x012d, |w| w.word(u16::from(*slot))),
            Command::Delete { slot } => self.record(0x01f0, |w| w.word(u16::from(*slot))),
            Command::Save {} => self.record(0x001e, |_| {}),
            Command::Restore {} => self.record(0x0127, |w| w.word(0xffff)),
            Command::Clip { rect } => self.record(0x0416, |w| w.rect(*rect)),
            Command::BackgroundMode { value } => self.record(0x0102, |w| w.words([*value, 0])),
            Command::FillMode { value } => self.record(0x0106, |w| w.words([*value, 0])),
            Command::StretchMode { value } => self.record(0x0107, |w| w.words([*value, 0])),
            Command::BackgroundColor { color } => self.record(0x0201, |w| w.dword(*color)),
            Command::TextColor { color } => self.record(0x0209, |w| w.dword(*color)),
            Command::Rectangle { rect } => self.record(0x041b, |w| w.rect(*rect)),
            Command::PatternFill { rect: [l, t, r, b] } => self.record(0x061d, |w| {
                w.dword(0x00f0_0021); // PATCOPY
                w.words([b - t, r - l, *t, *l].map(|v| v as u16));
            }),
            Command::Polygon { points } | Command::Polyline { points } => {
                let tag = if matches!(cmd, Command::Polygon { .. }) {
                    0x0324
                } else {
                    0x0325
                };
                self.record(tag, |w| {
                    w.word(points.len() as u16);
                    w.points(points);
                });
            }
            Command::Polygons { paths } => self.record(0x0538, |w| {
                w.word(paths.len() as u16);
                for path in paths {
                    w.word(path.len() as u16);
                }
                for path in paths {
                    w.points(path);
                }
            }),
            Command::Label {
                x,
                y,
                rect,
                text,
                advances,
            } => {
                let encoded = label_bytes(text)?;
                self.record(0x0a32, |w| {
                    // ETO_CLIPPED uses LTRB order and one DX word per byte.
                    w.words([*y as u16, *x as u16, encoded.len() as u16, 4]);
                    w.words(rect.map(|v| v as u16));
                    w.bytes.extend_from_slice(&encoded);
                    if encoded.len() & 1 != 0 {
                        w.bytes.push(0);
                    }
                    for (ch, &dx) in text.chars().zip(advances) {
                        w.word(dx);
                        if ch != ' ' {
                            w.word(0);
                        }
                    }
                });
            }
        }
        Ok(())
    }
}
