use super::{DocBlock, DocDocument, WritingFieldForm};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WritingPolicy {
    pub version: u32,
    pub doc_id: String,
    pub prefix_ids: Vec<String>,
    pub suffix_ids: Vec<String>,
    pub editable_field_keys: Vec<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "super::run_typography::present"
    )]
    pub form: Option<WritingFieldForm>,
}

impl DocBlock {
    pub(crate) fn id(&self) -> &str {
        match self {
            DocBlock::Title { id, .. }
            | DocBlock::Subtitle { id, .. }
            | DocBlock::Heading { id, .. }
            | DocBlock::Paragraph { id, .. }
            | DocBlock::List { id, .. }
            | DocBlock::Quote { id, .. }
            | DocBlock::CodeBlock { id, .. }
            | DocBlock::Table { id, .. }
            | DocBlock::Divider { id, .. }
            | DocBlock::PageBreak { id, .. }
            | DocBlock::Image { id, .. }
            | DocBlock::Toc { id, .. }
            | DocBlock::SectionBreak { id, .. } => id,
        }
    }

    pub(crate) fn id_mut(&mut self) -> &mut String {
        match self {
            DocBlock::Title { id, .. }
            | DocBlock::Subtitle { id, .. }
            | DocBlock::Heading { id, .. }
            | DocBlock::Paragraph { id, .. }
            | DocBlock::List { id, .. }
            | DocBlock::Quote { id, .. }
            | DocBlock::CodeBlock { id, .. }
            | DocBlock::Table { id, .. }
            | DocBlock::Divider { id, .. }
            | DocBlock::PageBreak { id, .. }
            | DocBlock::Image { id, .. }
            | DocBlock::Toc { id, .. }
            | DocBlock::SectionBreak { id, .. } => id,
        }
    }
}

pub(super) fn valid_id(id: &str) -> bool {
    !id.is_empty() && id == id.trim() && id == id.trim_matches('\u{feff}') && id.len() <= 128
}

fn valid_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 64
        && !matches!(
            key,
            "body" | "title" | "__proto__" | "prototype" | "constructor"
        )
        && key
            .bytes()
            .enumerate()
            .all(|(i, c)| c.is_ascii_alphabetic() || c == b'_' || (i > 0 && c.is_ascii_digit()))
}

impl WritingPolicy {
    pub(crate) fn validate(&self) -> Result<(), String> {
        let mut ids = HashSet::new();
        let mut keys = HashSet::new();
        if self.version != 1
            || !valid_id(&self.doc_id)
            || (self.prefix_ids.is_empty() && self.suffix_ids.is_empty() && self.form.is_none())
            || self
                .prefix_ids
                .iter()
                .chain(&self.suffix_ids)
                .any(|id| !valid_id(id) || !ids.insert(id))
            || self
                .editable_field_keys
                .iter()
                .any(|key| !valid_key(key) || !keys.insert(key.as_str()))
        {
            return Err("[OD_PROTECTED] 文档保护规则无效".into());
        }
        if let Some(form) = &self.form {
            form.validate(&keys)?;
        }
        Ok(())
    }

    pub(crate) fn validate_blocks(&self, blocks: &[DocBlock]) -> Result<(), String> {
        self.validate()?;
        let mut ids = HashSet::new();
        let start = self.prefix_ids.len();
        let end = blocks.len().saturating_sub(self.suffix_ids.len());
        if start >= end
            || blocks
                .iter()
                .any(|b| !valid_id(b.id()) || !ids.insert(b.id()))
            || !blocks[..start]
                .iter()
                .map(DocBlock::id)
                .eq(&self.prefix_ids)
            || !blocks[end..].iter().map(DocBlock::id).eq(&self.suffix_ids)
            || blocks[start..end]
                .iter()
                .any(|b| matches!(b, DocBlock::SectionBreak { .. }))
        {
            return Err("[OD_PROTECTED] 必须保留固定区域的位置、标识和一个可编辑正文区".into());
        }
        if let Some(form) = &self.form {
            form.checked_runs_with_body(blocks, start..end)?;
            form.check_rows(blocks, start..end)?;
        } else if blocks.iter().any(DocBlock::has_field_refs) {
            return Err("[OD_PROTECTED] 文档缺少填写项定义".into());
        }
        Ok(())
    }

    pub(crate) fn validate_document(&self, doc: &DocDocument) -> Result<(), String> {
        self.validate_blocks(&doc.blocks)?;
        if self.doc_id != doc.id
            || doc.fields.iter().flatten().any(|(key, value)| {
                !self.editable_field_keys.contains(key)
                    || (self.form.is_some()
                        && !value.is_empty()
                        && !super::studio_form::valid_value(value))
                    || value.encode_utf16().count() > 4096
                    || value
                        .chars()
                        .any(|c| matches!(c, '\0'..='\u{1f}' | '\u{7f}' | '\u{fffe}' | '\u{ffff}'))
            })
        {
            return Err("[OD_PROTECTED] 文档标识或填写项不符合固定区域的规则".into());
        }
        Ok(())
    }
}
