//! Closed paragraph artwork model. Only the compiler creates a metafile,
//! from validated drawing commands with no source records attached.
use serde::{Deserialize, Serialize};

mod validation;
mod wire;
mod wmf;

#[cfg(test)]
mod tests;

pub(crate) use validation::validate_artwork_budget;

const MAX_BYTES: usize = 256 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ParagraphArtwork {
    Wrap {
        shapes: Vec<WrapShape>,
    },
    Inline {
        width_emu: u32,
        height_emu: u32,
        display: DrawingDisplay,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WrapShape {
    pub x_emu: i32,
    pub y_emu: i32,
    pub width_emu: u32,
    pub height_emu: u32,
    pub z_index: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DrawingDisplay {
    pub width: u16,
    pub height: u16,
    pub units_per_inch: u16,
    commands: Vec<DrawingCommand>,
}

type Rect = [i16; 4];
type Point = [i16; 2];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Face {
    Simsun,
    Times,
    System,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "op",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum DrawingCommand {
    Font {
        face: Face,
        height: i16,
        width: u16,
        weight: u16,
        charset: u8,
        out_precision: u8,
        clip_precision: u8,
        quality: u8,
        pitch: u8,
    },
    Pen {
        invisible: bool,
        width: u16,
        color: u32,
    },
    Brush {
        invisible: bool,
        color: u32,
    },
    Pattern {
        white_first: bool,
        rows: [u8; 8],
    },
    Select {
        slot: u8,
    },
    Delete {
        slot: u8,
    },
    // Empty structs retain deny_unknown_fields for zero-argument operations.
    Save {},
    Restore {},
    Clip {
        rect: Rect,
    },
    BackgroundMode {
        value: u16,
    },
    FillMode {
        value: u16,
    },
    StretchMode {
        value: u16,
    },
    BackgroundColor {
        color: u32,
    },
    TextColor {
        color: u32,
    },
    Polygon {
        points: Vec<Point>,
    },
    Polyline {
        points: Vec<Point>,
    },
    Polygons {
        paths: Vec<Vec<Point>>,
    },
    Rectangle {
        rect: Rect,
    },
    PatternFill {
        rect: Rect,
    },
    Label {
        x: i16,
        y: i16,
        rect: Rect,
        text: String,
        advances: Vec<u16>,
    },
}
