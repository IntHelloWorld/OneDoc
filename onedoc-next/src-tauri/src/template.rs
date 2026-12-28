use crate::validation::{check_id, check_name};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub enum TemplateFormat {
    #[serde(rename = "onedoc-next.template")]
    Native,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Preset {
    Report,
    Brief,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Alignment {
    Left,
    Center,
    Right,
    Justify,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Font {
    pub cjk: String,
    pub latin: String,
    pub size_pt: f64,
    pub bold: bool,
    pub align: Alignment,
}

impl Font {
    fn validate(&self) -> Result<(), String> {
        check_name(&self.cjk)?;
        check_name(&self.latin)?;
        if !(5.0..=72.0).contains(&self.size_pt) || (self.size_pt * 2.0).fract() != 0.0 {
            return Err("字号须介于 5 与 72 磅之间，步长为半磅".into());
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Heading {
    pub font: Font,
    pub indent_pt: u16,
    pub before_pt: u16,
    pub after_pt: u16,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Body {
    pub font: Font,
    pub first_line_chars: f64,
    pub line_spacing: f64,
    pub before_pt: u16,
    pub after_pt: u16,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Border {
    Grid,
    Horizontal,
    None,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Table {
    pub header: Font,
    pub cell: Font,
    pub border: Border,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Groups {
    pub title: Font,
    pub heading1: Heading,
    pub heading2: Heading,
    pub heading3: Heading,
    pub body: Body,
    pub table: Table,
    pub figure_caption: Font,
    pub table_caption: Font,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ReviewState {
    Pending,
    Confirmed,
    Unused,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Review {
    pub title: ReviewState,
    pub heading1: ReviewState,
    pub heading2: ReviewState,
    pub heading3: ReviewState,
    pub body: ReviewState,
    pub table: ReviewState,
    pub figure_caption: ReviewState,
    pub table_caption: ReviewState,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Outline {
    None,
    Decimal,
    Chinese,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Numbering {
    pub headings: Outline,
    pub figures: bool,
    pub tables: bool,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Paper {
    A4,
    Letter,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Page {
    pub paper: Paper,
    pub top_mm: u16,
    pub right_mm: u16,
    pub bottom_mm: u16,
    pub left_mm: u16,
}

impl Page {
    fn validate(&self) -> Result<(), String> {
        let (width, height) = match self.paper {
            Paper::A4 => (210, 297),
            Paper::Letter => (215, 279),
        };
        if [self.top_mm, self.right_mm, self.bottom_mm, self.left_mm]
            .iter()
            .any(|v| *v > 100)
            || self.left_mm + self.right_mm > width - 50
            || self.top_mm + self.bottom_mm > height - 50
        {
            return Err("页边距应在 0 至 100 毫米内，并至少留出 50 毫米的正文区域".into());
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Template {
    pub format: TemplateFormat,
    pub version: u8,
    pub id: String,
    pub name: String,
    pub base: Preset,
    pub groups: Groups,
    pub review: Review,
    pub numbering: Numbering,
    pub page: Page,
}

impl Template {
    pub fn validate(&self) -> Result<(), String> {
        if self.version != 1 {
            return Err(format!("不支持的样式模板版本 {}", self.version));
        }
        check_id(&self.id)?;
        check_name(&self.name)?;
        self.page.validate()?;

        let g = &self.groups;
        for heading in [&g.heading1, &g.heading2, &g.heading3] {
            heading.font.validate()?;
            if heading.indent_pt > 72 || heading.before_pt > 144 || heading.after_pt > 144 {
                return Err("标题缩进或段间距超出范围".into());
            }
        }
        for font in [
            &g.title,
            &g.body.font,
            &g.table.header,
            &g.table.cell,
            &g.figure_caption,
            &g.table_caption,
        ] {
            font.validate()?;
        }
        if !(0.0..=8.0).contains(&g.body.first_line_chars)
            || !(1.0..=3.0).contains(&g.body.line_spacing)
            || g.body.before_pt > 144
            || g.body.after_pt > 144
        {
            return Err("正文缩进、行距或段间距超出范围".into());
        }
        Ok(())
    }
}
