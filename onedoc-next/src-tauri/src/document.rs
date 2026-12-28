use crate::template::Template;
use crate::validation::{check_id, check_image, check_name, check_text, CheckedImage, ImageMime};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

const MAX_CONTENT_BYTES: usize = 32 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, tag = "type", rename_all = "camelCase")]
pub enum DocBlock {
    Title {
        id: String,
        text: String,
    },
    Heading {
        id: String,
        level: u8,
        text: String,
    },
    Paragraph {
        id: String,
        text: String,
    },
    List {
        id: String,
        ordered: bool,
        items: Vec<String>,
    },
    Table {
        id: String,
        rows: Vec<Vec<String>>,
        caption: String,
    },
    Image {
        id: String,
        mime: ImageMime,
        data: String,
        caption: String,
    },
}

impl DocBlock {
    pub fn id(&self) -> &str {
        match self {
            Self::Title { id, .. }
            | Self::Heading { id, .. }
            | Self::Paragraph { id, .. }
            | Self::List { id, .. }
            | Self::Table { id, .. }
            | Self::Image { id, .. } => id,
        }
    }

    fn elements(&self) -> usize {
        match self {
            Self::Title { .. }
            | Self::Heading { .. }
            | Self::Paragraph { .. }
            | Self::Image { .. } => 1,
            Self::List { items, .. } => 1 + items.len(),
            Self::Table { rows, .. } => 1 + rows.iter().map(Vec::len).sum::<usize>(),
        }
    }

    fn check<'a>(
        &'a self,
        remaining: &mut usize,
        image: &mut impl FnMut(&'a str, CheckedImage),
    ) -> Result<(), String> {
        let mut charge = |text: &str| -> Result<(), String> {
            *remaining = remaining
                .checked_sub(text.len())
                .ok_or("正文与图片总量超过 32 MiB")?;
            check_text(text)
        };
        match self {
            Self::Title { text, .. } | Self::Paragraph { text, .. } => charge(text),
            Self::Heading { level, text, .. } => {
                if !(1..=3).contains(level) {
                    return Err("标题级别应为 1 至 3".into());
                }
                charge(text)
            }
            Self::List { items, .. } => {
                if !(1..=1000).contains(&items.len()) {
                    return Err("列表需要 1 至 1000 个项目".into());
                }
                items.iter().try_for_each(|item| charge(item))
            }
            Self::Table { rows, caption, .. } => {
                if !(2..=1000).contains(&rows.len())
                    || !(1..=63).contains(&rows[0].len())
                    || rows.iter().any(|row| row.len() != rows[0].len())
                {
                    return Err("表格须含表头和数据行，各行列数一致，最多 1000 行、63 列".into());
                }
                charge(caption)?;
                rows.iter().flatten().try_for_each(|cell| charge(cell))
            }
            Self::Image {
                mime,
                data,
                caption,
                ..
            } => {
                charge(caption)?;
                charge(data)?;
                image(self.id(), check_image(*mime, data)?);
                Ok(())
            }
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub enum DocumentFormat {
    #[serde(rename = "onedoc-next.document")]
    Native,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Document {
    pub format: DocumentFormat,
    pub version: u8,
    pub id: String,
    pub name: String,
    pub blocks: Vec<DocBlock>,
    pub template: Template,
}

impl Document {
    pub fn validate(&self) -> Result<(), String> {
        // Listing, opening and saving only need one decoded image at a time.
        self.check(|_, _| ())
    }

    pub fn validated_images(&self) -> Result<HashMap<&str, CheckedImage>, String> {
        let mut images = HashMap::new();
        self.check(|id, image| {
            images.insert(id, image);
        })?;
        Ok(images)
    }

    fn check<'a>(&'a self, mut image: impl FnMut(&'a str, CheckedImage)) -> Result<(), String> {
        if self.version != 1 {
            return Err(format!("不支持的文档版本 {}", self.version));
        }
        check_id(&self.id)?;
        check_name(&self.name)?;
        self.template.validate()?;
        if self.blocks.len() > 10_000 {
            return Err("正文块数超过 10000".into());
        }
        if self.blocks.iter().map(DocBlock::elements).sum::<usize>() > 100_000 {
            return Err("正文块、列表项与表格单元格总数超过 100000".into());
        }
        let mut ids = HashSet::new();
        let mut has_title = false;
        let mut budget = MAX_CONTENT_BYTES;
        for block in &self.blocks {
            check_id(block.id())?;
            if !ids.insert(block.id()) {
                return Err("正文块标识符重复".into());
            }
            if matches!(block, DocBlock::Title { .. }) && std::mem::replace(&mut has_title, true) {
                return Err("文档仅支持一个总标题".into());
            }
            block.check(&mut budget, &mut image)?;
        }
        Ok(())
    }
}
