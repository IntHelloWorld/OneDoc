//! A policy declares owners. Only the checked document supplies writable membership.
//! The owner embedded in a block ID is evidence of placement, never permission.
use super::{
    studio_form, validate_paragraph_artwork, writing_policy::valid_id, DocBlock, DocDocument,
    ParagraphArtwork, PictureLayout, TextRun, WritingFieldForm,
};
use serde::de::{value::MapAccessDeserializer, MapAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::collections::{HashMap, HashSet};

mod attributes;
use attributes::check_block;

#[cfg(test)]
mod tests;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(remote = "Self", rename_all = "camelCase", deny_unknown_fields)]
pub struct MultiBodyPolicy {
    pub version: u32,
    pub doc_id: String,
    pub owners: Vec<MultiBodyOwner>,
    pub editable_field_keys: Vec<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "super::writing_fields::read_named_form"
    )]
    pub form: Option<WritingFieldForm>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    remote = "Self",
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum MultiBodyOwner {
    Writable {
        id: String,
        lineage_key: String,
    },
    Fixed {
        id: String,
        lineage_key: String,
        block_ids: Vec<String>,
    },
}

// Serde also accepts positional arrays for structs and internally tagged
// variants. Require named properties before interpreting either shape.
macro_rules! object_wire {
    ($record:ident) => {
        impl Serialize for $record {
            fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                Self::serialize(self, serializer)
            }
        }
        impl<'de> Deserialize<'de> for $record {
            fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
                struct Object;
                impl<'de> Visitor<'de> for Object {
                    type Value = $record;
                    fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                        f.write_str(concat!("an object for ", stringify!($record)))
                    }
                    fn visit_map<M: MapAccess<'de>>(self, map: M) -> Result<Self::Value, M::Error> {
                        $record::deserialize(MapAccessDeserializer::new(map))
                    }
                }
                d.deserialize_map(Object)
            }
        }
    };
}

object_wire!(MultiBodyPolicy);
object_wire!(MultiBodyOwner);

impl MultiBodyOwner {
    pub fn id(&self) -> &str {
        match self {
            Self::Writable { id, .. } | Self::Fixed { id, .. } => id,
        }
    }
}

/// Native replay derives these permissions from the operations it executed.
/// This is deliberately not a wire type. Issuance and retired IDs belong to the session.
#[derive(Default, Debug)]
pub struct MultiBodyScope {
    pub owner_ids: Vec<String>,
    pub fresh_ids: Vec<String>,
    pub field_keys: Vec<String>,
    pub allow_title: bool,
}

struct Checked<'d> {
    groups: Vec<&'d [DocBlock]>,
    markers: Vec<&'d TextRun>,
}

impl MultiBodyPolicy {
    pub(crate) fn validate_intent_block(block: &DocBlock) -> Result<(), String> {
        check_block(block).map_err(|e| format!("[OD_PROTECTED] {e}"))
    }

    pub(crate) fn block_owner_id(&self, block_id: &str) -> Result<String, String> {
        let Some((owner, nonce)) = block_id.strip_prefix("b_").and_then(|s| s.split_once('_'))
        else {
            return Err("[OD_PROTECTED] 正文块缺少区域标识".into());
        };
        if !studio_form::valid_id(owner, "") || !studio_form::valid_id(nonce, "") {
            return Err("[OD_PROTECTED] 正文块的区域或实例标识无效".into());
        }
        Ok(format!("r_{owner}"))
    }

    fn validate_owners(&self) -> Result<(), String> {
        let mut ids = HashSet::new();
        let mut lineage_keys = HashSet::new();
        let mut previous = None;
        let mut writable = 0;
        for (i, owner) in self.owners.iter().enumerate() {
            let (fixed, lineage) = match owner {
                MultiBodyOwner::Writable { lineage_key, .. } => {
                    writable += 1;
                    (false, lineage_key)
                }
                MultiBodyOwner::Fixed { lineage_key, .. } => (true, lineage_key),
            };
            if !studio_form::valid_id(owner.id(), "r_")
                || !ids.insert(owner.id())
                || !studio_form::valid_id(lineage, "l_")
                || !lineage_keys.insert(lineage)
                || previous == Some(fixed)
            {
                return Err(format!(
                    "[OD_PROTECTED] owners[{i}] 区域标识、来源或交替顺序无效"
                ));
            }
            previous = Some(fixed);
        }
        if writable < 2 {
            return Err("[OD_PROTECTED] owners 至少需要两个由固定内容隔开的正文区".into());
        }
        Ok(())
    }

    pub(crate) fn groups<'d>(&self, blocks: &'d [DocBlock]) -> Result<Vec<&'d [DocBlock]>, String> {
        self.validate_owners()?;
        let mut seen = HashSet::new();
        let mut groups = Vec::with_capacity(self.owners.len());
        let mut start = 0;
        let mut previous = String::new();
        for (i, block) in blocks.iter().enumerate() {
            let owner = self
                .block_owner_id(block.id())
                .map_err(|e| format!("blocks[{i}] {e}"))?;
            if !seen.insert(block.id()) {
                return Err(format!("[OD_PROTECTED] blocks[{i}] 正文块标识重复"));
            }
            if previous != owner {
                if i > 0 {
                    groups.push(&blocks[start..i]);
                }
                if self.owners.get(groups.len()).map(MultiBodyOwner::id) != Some(owner.as_str()) {
                    return Err(format!(
                        "[OD_PROTECTED] blocks[{i}] 所属区域缺失或顺序已变更"
                    ));
                }
                previous = owner;
                start = i;
            }
            check_block(block).map_err(|e| format!("[OD_PROTECTED] blocks[{i}] {e}"))?;
        }
        if !blocks.is_empty() {
            groups.push(&blocks[start..]);
        }
        if groups.len() != self.owners.len() {
            return Err(format!(
                "[OD_PROTECTED] owners[{}] 缺少正文块",
                groups.len()
            ));
        }
        for (i, (owner, group)) in self.owners.iter().zip(&groups).enumerate() {
            if group.iter().all(|b| {
                matches!(
                    b,
                    DocBlock::SectionBreak { .. } | DocBlock::PageBreak { .. }
                )
            }) {
                return Err(format!(
                    "[OD_PROTECTED] owners[{i}] 区域不能只包含分页符或分节符"
                ));
            }
            if let MultiBodyOwner::Fixed { block_ids, .. } = owner {
                if !group.iter().map(DocBlock::id).eq(block_ids) {
                    return Err(format!(
                        "[OD_PROTECTED] owners[{i}].blockIds 固定内容的标识或顺序已变更"
                    ));
                }
            }
        }
        validate_paragraph_artwork(blocks)
            .map_err(|e| format!("[OD_PROTECTED] blocks.artwork {e}"))?;
        Ok(groups)
    }

    fn checked<'d>(&self, doc: &'d DocDocument) -> Result<Checked<'d>, String> {
        if self.version != 2
            || !valid_id(&doc.id)
            || self.doc_id != doc.id
            || !valid_id(&doc.style_profile_id)
        {
            return Err("[OD_PROTECTED] 保护规则版本、文档或模板标识无效".into());
        }
        let groups = self.groups(&doc.blocks)?;
        let keys: HashSet<_> = self
            .editable_field_keys
            .iter()
            .map(String::as_str)
            .collect();
        if keys.len() != self.editable_field_keys.len()
            || keys.len() != self.form.as_ref().map_or(0, |f| f.keys().count())
        {
            return Err("[OD_PROTECTED] editableFieldKeys 必须与填写项定义一一对应".into());
        }
        if let Some(values) = &doc.fields {
            if values.is_empty()
                || values
                    .iter()
                    .any(|(k, v)| !keys.contains(k.as_str()) || !studio_form::valid_value(v))
            {
                return Err("[OD_PROTECTED] fields 填写值无效，空的字段表应省略".into());
            }
        }
        let markers = if let Some(form) = &self.form {
            form.validate(&keys)?;
            form.check_rows(&doc.blocks, 0..doc.blocks.len())?;
            // Paragraph-spanning grid hosts require a v3 fixed edge.
            form.checked_runs_with_body(&doc.blocks, 0..doc.blocks.len())?
        } else {
            if let Some(i) = doc.blocks.iter().position(DocBlock::has_field_refs) {
                return Err(format!("[OD_PROTECTED] blocks[{i}] 填写项缺少定义"));
            }
            vec![]
        };
        Ok(Checked { groups, markers })
    }

    pub fn validate_document(&self, doc: &DocDocument) -> Result<(), String> {
        self.checked(doc).map(|_| ())
    }

    /// Check the entire replayed result without mutating either side. A scoped edit
    /// still needs the native operation and before-image checks before publication.
    pub fn validate_change(
        &self,
        base: &DocDocument,
        next: &DocDocument,
        scope: &MultiBodyScope,
    ) -> Result<(), String> {
        self.compare_frames(base, next, scope, false)
    }

    /// Only for a checked history transition after verifying the frozen
    /// writing bindings. Undo may retire a complete drawing introduced by
    /// the writer. Surviving objects, sections and all template anchors stay bound.
    pub(crate) fn compare_frames(
        &self,
        base: &DocDocument,
        next: &DocDocument,
        scope: &MultiBodyScope,
        history: bool,
    ) -> Result<(), String> {
        let before = self.checked(base)?;
        let after = self.checked(next)?;
        if base.style_profile_id != next.style_profile_id
            || base.updated_at != next.updated_at
            || (!scope.allow_title && base.title != next.title)
        {
            return Err("[OD_PROTECTED] 文档的模板、时间或标题变更未经授权".into());
        }
        if before.markers != after.markers {
            return Err("[OD_PROTECTED] form.occurrences 填写项格式已变更".into());
        }
        let fields = distinct(&scope.field_keys, "fieldKeys")?;
        if scope
            .field_keys
            .iter()
            .any(|k| !self.editable_field_keys.contains(k))
        {
            return Err("[OD_PROTECTED] fieldKeys 包含未声明的填写项".into());
        }
        for key in &self.editable_field_keys {
            if !fields.contains(key.as_str())
                && base.fields.as_ref().and_then(|f| f.get(key))
                    != next.fields.as_ref().and_then(|f| f.get(key))
            {
                return Err(format!("[OD_PROTECTED] fields.{key} 填写值变更未经授权"));
            }
        }
        let mut owners = distinct(&scope.owner_ids, "ownerIds")?;
        let mut fresh = distinct(&scope.fresh_ids, "freshIds")?;
        for (i, owner) in self.owners.iter().enumerate() {
            let (old, new) = (before.groups[i], after.groups[i]);
            if owners.remove(owner.id()) {
                if matches!(owner, MultiBodyOwner::Fixed { .. }) {
                    return Err(format!("[OD_PROTECTED] owners[{i}] 固定区域不可写"));
                }
                check_edit(old, new, &mut fresh, history)
                    .map_err(|e| format!("[OD_PROTECTED] owners[{i}] {e}"))?;
            } else if old != new {
                return Err(format!(
                    "[OD_PROTECTED] owners[{i}] 未经授权的内容、顺序或格式变更"
                ));
            }
        }
        if !owners.is_empty() || !fresh.is_empty() {
            return Err("[OD_PROTECTED] ownerIds 或 freshIds 包含未知区域或未使用的新标识".into());
        }
        Ok(())
    }
}

fn distinct<'a>(ids: &'a [String], label: &str) -> Result<HashSet<&'a str>, String> {
    let result: HashSet<_> = ids.iter().map(String::as_str).collect();
    if result.len() != ids.len() {
        return Err(format!("[OD_PROTECTED] {label} 标识重复"));
    }
    Ok(result)
}

#[derive(PartialEq)]
enum Anchor<'a> {
    Artwork(&'a ParagraphArtwork),
    Image(&'a str, &'a PictureLayout),
}

fn anchor(block: &DocBlock) -> Option<Anchor<'_>> {
    match block {
        DocBlock::Paragraph { artwork, .. } => artwork.as_deref().map(Anchor::Artwork),
        DocBlock::Image { src, layout, .. } => layout
            .as_deref()
            .filter(|l| l.anchor.is_some())
            .map(|l| Anchor::Image(src, l)),
        DocBlock::Title { .. }
        | DocBlock::Subtitle { .. }
        | DocBlock::Heading { .. }
        | DocBlock::List { .. }
        | DocBlock::Quote { .. }
        | DocBlock::CodeBlock { .. }
        | DocBlock::Table { .. }
        | DocBlock::Divider { .. }
        | DocBlock::PageBreak { .. }
        | DocBlock::Toc { .. }
        | DocBlock::SectionBreak { .. } => None,
    }
}

fn is_section(block: &DocBlock) -> bool {
    matches!(block, DocBlock::SectionBreak { .. })
}

// Section ordinals constrain surviving IDs only. Edits on either side may
// shift the physical position of an intact carrier.
fn check_edit(
    before: &[DocBlock],
    after: &[DocBlock],
    fresh: &mut HashSet<&str>,
    history: bool,
) -> Result<(), String> {
    let mut remaining = HashMap::new();
    let mut section = 0;
    for block in before {
        remaining.insert(block.id(), (section, block));
        section += usize::from(is_section(block));
    }
    section = 0;
    for (i, block) in after.iter().enumerate() {
        if let Some((old_section, old)) = remaining.remove(block.id()) {
            if section != old_section || ((is_section(old) || is_section(block)) && block != old) {
                return Err(format!("blocks[{i}] 不能改动或跨越分节符"));
            }
            if anchor(old) != anchor(block) {
                return Err(format!("blocks[{i}] 绘图或图片与锚点不一致"));
            }
        } else if is_section(block) || !fresh.remove(block.id()) {
            return Err(format!("blocks[{i}] 不允许新增分节符或使用未经分配的标识"));
        }
        section += usize::from(is_section(block));
    }
    if remaining
        .values()
        .any(|(_, block)| is_section(block) || (!history && anchor(block).is_some()))
    {
        return Err("不能移除分节符或锚定对象".into());
    }
    Ok(())
}
