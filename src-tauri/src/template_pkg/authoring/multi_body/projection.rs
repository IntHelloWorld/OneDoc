//! A writing instance owns only live children. Keep the original ID index
//! local to the substitution pass so no master references escape with it.
use super::{MasterBody, MasterOwner};
use crate::common::crypto::sha256_hex;
use crate::common::image::{decode_data_uri_image, sniff_image_format};
use crate::common::zip_guard::{
    MAX_ENTRY_UNCOMPRESSED_BYTES, MAX_TOTAL_UNCOMPRESSED_BYTES, MAX_ZIP_ENTRIES,
};
use crate::models::{DocBlock, DocDocument, MultiBodyOwner, MultiBodyPolicy, WritingFieldForm};
use serde::{Deserialize, Serialize};
use std::collections::{btree_map::Entry, BTreeMap, HashSet};
use uuid::Uuid;

#[cfg(test)]
mod tests;

type Assets = BTreeMap<String, Vec<u8>>;

#[derive(Debug)]
pub struct Projection {
    pub doc: DocDocument,
    pub policy: MultiBodyPolicy,
    pub assets: Assets,
}

fn asset_path(hash: &str, ext: &str) -> String {
    format!("assets/{}.{ext}", &hash[..16])
}

pub(crate) fn embed(src: &mut String, assets: &mut Assets) -> Result<(), String> {
    if !src.starts_with("data:image/") {
        return Err("多正文模板图片必须内嵌".into());
    }
    let (data, ext, mime) = decode_data_uri_image(src)?;
    if sniff_image_format(&data) != Some((ext, mime))
        || !src.starts_with(&format!("data:{mime};base64,"))
    {
        return Err("多正文模板图片类型与内容不符".into());
    }
    *src = asset_path(&sha256_hex(&data), ext);
    match assets.entry(src.clone()) {
        Entry::Occupied(existing) => {
            if existing.get() != &data {
                return Err("多正文图片资源名称冲突".into());
            }
        }
        Entry::Vacant(slot) => {
            slot.insert(data);
        }
    }
    Ok(())
}

fn material(block: &DocBlock) -> bool {
    !matches!(
        block,
        DocBlock::PageBreak { .. } | DocBlock::SectionBreak { .. }
    )
}

// Keep the paragraph style at the original insertion site, without copying
// the example's runs, artwork, or ID. Other examples use the body role.
pub(crate) fn blank(id: String, source: &DocBlock) -> DocBlock {
    let (layout_ref, indent, align) = if let DocBlock::Paragraph {
        layout_ref,
        indent,
        align,
        ..
    } = source
    {
        (layout_ref.clone(), *indent, align.clone())
    } else {
        (None, None, None)
    };
    DocBlock::Paragraph {
        id,
        runs: Vec::new(),
        layout_ref,
        indent,
        align,
        artwork: None,
    }
}

struct Builder<'a> {
    examples: HashSet<&'a str>,
    issued: HashSet<String>,
    old_ids: Vec<String>,
    blocks: Vec<DocBlock>,
    assets: Assets,
}

impl<'a> Builder<'a> {
    fn new(body: &'a MasterBody) -> Self {
        let mut issued = HashSet::new();
        for owner in &body.owners {
            issued.insert(owner.id.clone());
            issued.extend(owner.blocks.iter().map(|b| b.id().to_owned()));
        }
        if let Some(form) = &body.form {
            issued.extend(form.occurrences.iter().map(|o| o.occurrence_id.clone()));
        }
        Self {
            examples: body.example_ids.iter().map(String::as_str).collect(),
            issued,
            old_ids: Vec::new(),
            blocks: Vec::new(),
            assets: Assets::new(),
        }
    }

    fn fresh(&mut self, prefix: &str) -> Result<String, String> {
        let id = format!("{prefix}{}", Uuid::new_v4().simple());
        if !self.issued.insert(id.clone()) {
            return Err("多正文写作实例标识冲突".into());
        }
        Ok(id)
    }

    fn owner(&mut self, owner: &MasterOwner, native: bool) -> Result<MultiBodyOwner, String> {
        let id = self.fresh("r_")?;
        let lineage_key = owner.lineage_key.clone();
        let prefix = format!("b_{}_", &id[2..]);
        let start = self.blocks.len();
        let mut needs_start = !owner
            .blocks
            .iter()
            .any(|b| material(b) && !self.examples.contains(b.id()));
        if needs_start && owner.fixed {
            return Err("固定区域缺少有效内容".into());
        }
        for source in &owner.blocks {
            if self.examples.contains(source.id()) {
                if needs_start && material(source) {
                    let fresh = self.fresh(&prefix)?;
                    // No field can refer to this newly created paragraph.
                    self.old_ids.push(fresh.clone());
                    // In a native region the first example can be a picture.
                    // Prefer a real paragraph in that same empty region.
                    let style = if native {
                        owner
                            .blocks
                            .iter()
                            .find(|block| matches!(block, DocBlock::Paragraph { .. }))
                            .unwrap_or(source)
                    } else {
                        source
                    };
                    self.blocks.push(blank(fresh, style));
                    needs_start = false;
                }
                continue;
            }
            let mut block = source.clone();
            *block.id_mut() = self.fresh(&prefix)?;
            // Direct master editing represents a blank line as one plain,
            // empty run. Its canonical ODXML paragraph has no runs. Preserve
            // all paragraph properties and never strip a styled run.
            if let DocBlock::Paragraph { runs, .. } = &mut block {
                if matches!(runs.as_slice(), [r] if r == &crate::models::TextRun::plain("")) {
                    runs.clear();
                }
            }
            if let DocBlock::Image { src, .. } = &mut block {
                embed(src, &mut self.assets)?;
            }
            self.old_ids.push(source.id().into());
            self.blocks.push(block);
        }
        Ok(if owner.fixed {
            MultiBodyOwner::Fixed {
                id,
                lineage_key,
                block_ids: self.blocks[start..].iter().map(|b| b.id().into()).collect(),
            }
        } else {
            MultiBodyOwner::Writable { id, lineage_key }
        })
    }
}

// A carrier at the start of a document configures the first section.
// Removing all children before one can therefore erase a section, even
// though the break itself survives and the owner still contains other text.
fn occupied_sections<'a>(blocks: impl Iterator<Item = &'a DocBlock>) -> Vec<bool> {
    let mut occupied = vec![false];
    for block in blocks {
        if matches!(block, DocBlock::SectionBreak { .. }) {
            occupied.push(false);
        } else {
            *occupied.last_mut().expect("a first section always exists") = true;
        }
    }
    occupied
}

pub(crate) fn project(
    body: &MasterBody,
    profile_id: &str,
    title: &str,
    updated_at: &str,
    native: bool,
) -> Result<Projection, String> {
    body.validate()?;
    let mut builder = Builder::new(body);
    let owners = body
        .owners
        .iter()
        .map(|o| builder.owner(o, native))
        .collect::<Result<_, _>>()?;
    if occupied_sections(body.owners.iter().flat_map(|o| &o.blocks))
        != occupied_sections(builder.blocks.iter())
    {
        return Err("移除示例会改变分节位置，请保留该节的正文内容".into());
    }
    let mut source_form = body.form.clone();
    if let Some(form) = &mut source_form {
        for item in &mut form.occurrences {
            item.occurrence_id = builder.fresh("o_")?;
        }
    }
    let mut doc = DocDocument {
        id: builder.fresh("doc-")?,
        title: title.into(),
        style_profile_id: profile_id.into(),
        updated_at: updated_at.into(),
        fields: None,
        blocks: builder.blocks,
    };
    // This pass resolves surviving original IDs to the newly allocated hosts
    // and replaces each proof at its validated UTF-16 range or table origin.
    let form = source_form
        .map(|f| WritingFieldForm::initialize(f, &builder.old_ids, &mut doc))
        .transpose()?;
    let policy = MultiBodyPolicy {
        version: 2,
        doc_id: doc.id.clone(),
        owners,
        editable_field_keys: form
            .iter()
            .flat_map(|f| f.keys())
            .map(str::to_owned)
            .collect(),
        form,
    };
    policy.validate_document(&doc)?;
    Ok(Projection {
        doc,
        policy,
        assets: builder.assets,
    })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Bindings {
    pub digest: String,
    pub asset_hashes: BTreeMap<String, String>,
    pub anchor_hashes: BTreeMap<String, String>,
}

const INVALID: &str = "[OD_PROTECTED] 多正文固定内容、锚点或资源绑定已变更";

fn digest<T: Serialize>(value: &T) -> Result<String, String> {
    Ok(sha256_hex(
        &serde_json::to_vec(value).map_err(|e| e.to_string())?,
    ))
}

fn lower_hex(value: &str, len: usize) -> bool {
    value.len() == len
        && value
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}

impl Bindings {
    /// A fork renames required hosts. Anchors inserted by the writer must
    /// stay editable and never become new master requirements.
    pub(super) fn fork(
        &self,
        copy: &Projection,
        hosts: &std::collections::HashMap<String, String>,
    ) -> Result<Self, String> {
        let mut required = BTreeMap::new();
        for (id, hash) in &self.anchor_hashes {
            required.insert(hosts.get(id).ok_or(INVALID)?.clone(), hash.clone());
        }
        let rebound = collect(&copy.policy, &copy.doc, &copy.assets, Some(&required))?;
        if rebound.anchor_hashes != required || rebound.asset_hashes != self.asset_hashes {
            return Err(INVALID.into());
        }
        Ok(rebound)
    }

    pub(crate) fn validate(&self) -> Result<(), String> {
        if !lower_hex(&self.digest, 64)
            || self.asset_hashes.iter().any(|(path, hash)| {
                let Some((name, ext)) = path.split_once('.') else {
                    return true;
                };
                !lower_hex(hash, 64)
                    || name != format!("assets/{}", &hash[..16])
                    || !matches!(ext, "png" | "jpg" | "bmp" | "gif" | "webp")
            })
            || self.anchor_hashes.iter().any(|(id, hash)| {
                let Some((owner, nonce)) = id.strip_prefix("b_").and_then(|s| s.split_once('_'))
                else {
                    return true;
                };
                !lower_hex(owner, 32) || !lower_hex(nonce, 32) || !lower_hex(hash, 64)
            })
        {
            return Err(INVALID.into());
        }
        Ok(())
    }

    pub(crate) fn verify(
        &self,
        policy: &MultiBodyPolicy,
        doc: &DocDocument,
        assets: &Assets,
    ) -> Result<(), String> {
        self.validate()?;
        let checked = collect(policy, doc, assets, Some(&self.anchor_hashes))?;
        if self != &checked {
            return Err(INVALID.into());
        }
        Ok(())
    }
}

pub(crate) fn bindings(
    policy: &MultiBodyPolicy,
    doc: &DocDocument,
    assets: &Assets,
) -> Result<Bindings, String> {
    collect(policy, doc, assets, None)
}

fn check_assets(assets: &Assets) -> Result<BTreeMap<&str, String>, String> {
    let mut size = 0u64;
    let mut hashes = BTreeMap::new();
    if assets.len() > MAX_ZIP_ENTRIES {
        return Err(INVALID.into());
    }
    for (path, data) in assets {
        size = size.saturating_add(data.len() as u64);
        if data.len() as u64 > MAX_ENTRY_UNCOMPRESSED_BYTES || size > MAX_TOTAL_UNCOMPRESSED_BYTES {
            return Err(INVALID.into());
        }
        let (ext, _) = sniff_image_format(data).ok_or(INVALID)?;
        let hash = sha256_hex(data);
        if path != &asset_path(&hash, ext) {
            return Err(INVALID.into());
        }
        hashes.insert(path.as_str(), hash);
    }
    Ok(hashes)
}

// Reordering in a writable span is legal. Bind original anchors by ID and
// section, independent of their current index. An anchor inserted later is
// subject to edit replay, not part of the original template requirements.
fn collect(
    policy: &MultiBodyPolicy,
    doc: &DocDocument,
    assets: &Assets,
    required_anchors: Option<&BTreeMap<String, String>>,
) -> Result<Bindings, String> {
    policy.validate_document(doc)?;
    let hashes = check_assets(assets)?;
    let mut live = HashSet::new();
    let mut asset_hashes = BTreeMap::new();
    let mut anchor_hashes = BTreeMap::new();
    let mut immutable = Vec::new();
    let mut marker_sections = Vec::new();
    let mut section = 0usize;
    let fixed_ids: HashSet<&str> = policy
        .owners
        .iter()
        .filter_map(|o| match o {
            MultiBodyOwner::Fixed { block_ids, .. } => Some(block_ids),
            MultiBodyOwner::Writable { .. } => None,
        })
        .flatten()
        .map(String::as_str)
        .collect();
    for block in &doc.blocks {
        let fixed = fixed_ids.contains(block.id());
        let bind_anchor = !fixed && required_anchors.is_none_or(|a| a.contains_key(block.id()));
        if let DocBlock::Image { src, layout, .. } = block {
            let hash = hashes.get(src.as_str()).ok_or(INVALID)?;
            live.insert(src.as_str());
            if fixed {
                asset_hashes.insert(src.clone(), hash.clone());
            } else if let Some(anchor) = layout
                .as_deref()
                .filter(|l| bind_anchor && l.anchor.is_some())
            {
                anchor_hashes.insert(block.id().into(), digest(&(section, src, hash, anchor))?);
            }
        }
        if let DocBlock::Paragraph {
            artwork: Some(art), ..
        } = block
        {
            if bind_anchor {
                anchor_hashes.insert(block.id().into(), digest(&(section, art))?);
            }
        }
        if block.has_field_refs() {
            marker_sections.push((block.id(), section));
        }
        let carrier = matches!(block, DocBlock::SectionBreak { .. });
        if fixed || carrier {
            immutable.push(block);
        }
        section += usize::from(carrier);
    }
    if live.len() != assets.len() {
        return Err(INVALID.into());
    }
    let markers = policy
        .form
        .as_ref()
        .map(|f| f.checked_runs(&doc.blocks))
        .transpose()?;
    let digest = digest(&(
        policy,
        &doc.style_profile_id,
        occupied_sections(doc.blocks.iter()),
        immutable,
        marker_sections,
        markers,
        &asset_hashes,
        &anchor_hashes,
    ))?;
    Ok(Bindings {
        digest,
        asset_hashes,
        anchor_hashes,
    })
}
