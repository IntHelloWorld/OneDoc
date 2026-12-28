use crate::document::DocBlock;
use crate::template::{Numbering, Outline};

pub(super) fn chinese(number: usize) -> String {
    const DIGITS: [char; 10] = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
    let mut result = String::new();
    let mut gap = false;
    // At most 10,000 blocks can be numbered in a validated document.
    for (unit, suffix) in [
        (10_000, "万"),
        (1_000, "千"),
        (100, "百"),
        (10, "十"),
        (1, ""),
    ] {
        let digit = number / unit % 10;
        if digit == 0 {
            gap = !result.is_empty();
            continue;
        }
        if gap {
            result.push('零');
        }
        if !(unit == 10 && digit == 1 && result.is_empty()) {
            result.push(DIGITS[digit]);
        }
        result.push_str(suffix);
        gap = false;
    }
    result
}

#[derive(Default)]
struct Sequence {
    headings: [usize; 3],
    figures: usize,
    tables: usize,
}

impl Sequence {
    fn heading(&mut self, level: u8, outline: Outline) -> String {
        let index = usize::from(level) - 1;
        for parent in &mut self.headings[..index] {
            *parent = (*parent).max(1);
        }
        self.headings[index] += 1;
        self.headings[index + 1..].fill(0);
        let n = self.headings[index];
        match outline {
            Outline::None => String::new(),
            Outline::Decimal => self.headings[..=index]
                .iter()
                .map(usize::to_string)
                .collect::<Vec<_>>()
                .join("."),
            Outline::Chinese => match level {
                1 => format!("{}、", chinese(n)),
                2 => format!("（{}）", chinese(n)),
                3 => format!("{n}."),
                _ => unreachable!("validated heading level"),
            },
        }
    }

    fn advance(&mut self, block: &DocBlock, rules: &Numbering) -> String {
        match block {
            DocBlock::Heading { level, .. } => self.heading(*level, rules.headings),
            DocBlock::Image { .. } => {
                self.figures += 1;
                if rules.figures {
                    format!("图 {}", self.figures)
                } else {
                    String::new()
                }
            }
            DocBlock::Table { .. } => {
                self.tables += 1;
                if rules.tables {
                    format!("表 {}", self.tables)
                } else {
                    String::new()
                }
            }
            DocBlock::Title { .. } | DocBlock::Paragraph { .. } | DocBlock::List { .. } => {
                String::new()
            }
        }
    }
}

// Keep each computed label associated with its original block position, even
// when only part of the document is later selected for delivery.
pub(super) fn labels(blocks: &[DocBlock], rules: &Numbering) -> Vec<String> {
    let mut sequence = Sequence::default();
    blocks
        .iter()
        .map(|block| sequence.advance(block, rules))
        .collect()
}
