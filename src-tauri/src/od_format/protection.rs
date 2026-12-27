//! Protection is loaded only from the checked archive. IPC callers supply
//! proposed content and revision pins, never a replacement writing policy.
use super::{od_xml_to_document, try_document_to_od_xml, OD_FORMAT};
use crate::common::crypto::sha256_hex;
use crate::models::{
    DocBlock, DocDocument, DotxTemplateEntry, OdManifest, OdPackagePayload, StyleProfile,
    WritingPolicy,
};
use crate::style_store::{compute_style_hash, validate_style_profile};
use crate::template_pkg::authoring::writing::{self, Bindings};
use std::collections::BTreeMap;
use std::path::Path;

pub(super) const FORMAT: &str = "onedoc-protected-document";
const FIXED: &str = "fixed-edges-v1";
const FIELDS: &str = "inline-fields-v1";
const REPEAT: &str = "repeat-rows-v1";
pub(super) const NATIVE_SLOT: &str = "native-slot-v1";

pub(super) fn requires_native_slot(manifest: &OdManifest) -> bool {
    matches!(manifest.required_capabilities.as_deref(), Some([cap]) if cap == NATIVE_SLOT)
}

pub(super) fn requires_row_hash(manifest: &OdManifest) -> bool {
    manifest
        .required_capabilities
        .iter()
        .flatten()
        .any(|cap| cap == REPEAT)
}

fn row_state(
    blocks: &[DocBlock],
) -> impl Iterator<Item = (&str, &[crate::models::RepeatInstance])> {
    blocks
        .iter()
        .filter(|b| !b.repeated().is_empty())
        .map(|b| (b.id(), b.repeated()))
}

// Detect damage to the mutable row lists independently of the immutable
// template envelope. This checksum provides no authentication.
fn row_hash(blocks: &[DocBlock]) -> Result<String, String> {
    let state: Vec<_> = row_state(blocks).collect();
    Ok(sha256_hex(
        &serde_json::to_vec(&state).map_err(|e| e.to_string())?,
    ))
}

pub(super) fn manifest_json(
    manifest: &OdManifest,
    blocks: &[DocBlock],
    native_slot_revision: Option<&str>,
) -> Result<String, String> {
    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Stored<'a> {
        #[serde(flatten)]
        manifest: &'a OdManifest,
        repeat_rows_hash: String,
    }
    if let Some(revision) = native_slot_revision {
        #[derive(serde::Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Pinned<'a> {
            #[serde(flatten)]
            manifest: &'a OdManifest,
            native_slot_revision: &'a str,
        }
        serde_json::to_string_pretty(&Pinned {
            manifest,
            native_slot_revision: revision,
        })
    } else if requires_row_hash(manifest) {
        serde_json::to_string_pretty(&Stored {
            manifest,
            repeat_rows_hash: row_hash(blocks)?,
        })
    } else {
        serde_json::to_string_pretty(manifest)
    }
    .map_err(|e| format!("序列化 manifest.json 失败: {e}"))
}
pub(super) const LOCKED: &str = "[OD_PROTECTED] 固定区域、样式或模板绑定已更改，操作已取消";

type Entries = BTreeMap<String, Vec<u8>>;
pub(crate) struct Checked {
    pub payload: OdPackagePayload,
    pub embedded: Option<Vec<u8>>,
    pub compiler_shell: Option<Vec<u8>>,
}

pub(super) fn capabilities(policy: &WritingPolicy) -> Vec<String> {
    let mut required = Vec::new();
    if !policy.prefix_ids.is_empty() || !policy.suffix_ids.is_empty() {
        required.push(FIXED.into());
    }
    if let Some(form) = &policy.form {
        required.push(FIELDS.into());
        if !form.repeat_rows.is_empty() {
            required.push(REPEAT.into());
        }
    }
    required
}

pub(super) fn is_protected(manifest: &OdManifest) -> Result<bool, String> {
    match manifest.format.as_str() {
        OD_FORMAT if manifest.schema_version >= 1 && manifest.required_capabilities.is_none() => {
            Ok(false)
        }
        FORMAT
            if manifest.schema_version == 1
                && (matches!(manifest.required_capabilities.as_deref(), Some([cap]) if cap == FIXED || cap == FIELDS || cap == NATIVE_SLOT)
                    || matches!(manifest.required_capabilities.as_deref(), Some([a,b]) if a == FIXED && b == FIELDS)
                    || matches!(manifest.required_capabilities.as_deref(), Some([a,b,c]) if a == FIXED && b == FIELDS && c == REPEAT)) =>
        {
            Ok(true)
        }
        _ => Err("无效的 .od 文件：manifest 格式、版本或所需能力不匹配".into()),
    }
}

fn edges<'a>(policy: &WritingPolicy, blocks: &'a [DocBlock]) -> (&'a [DocBlock], &'a [DocBlock]) {
    (
        &blocks[..policy.prefix_ids.len()],
        &blocks[blocks.len() - policy.suffix_ids.len()..],
    )
}

// Only called after the policy has verified every added row. Keep the
// original typed skeleton, footer, grid and all style assignments pinned.
fn fixed_content(blocks: &[DocBlock]) -> std::borrow::Cow<'_, [DocBlock]> {
    if blocks.iter().all(|b| b.repeated().is_empty()) {
        return std::borrow::Cow::Borrowed(blocks);
    }
    let mut content = blocks.to_vec();
    for block in &mut content {
        if let DocBlock::Table {
            grid: Some(grid), ..
        } = block
        {
            grid.repeat_rows.clear();
        }
    }
    std::borrow::Cow::Owned(content)
}

fn digest(policy: &WritingPolicy, blocks: &[DocBlock]) -> Result<String, String> {
    Ok(sha256_hex(
        &serde_json::to_vec(&(policy, fixed_content(blocks))).map_err(|e| e.to_string())?,
    ))
}

fn same_edges(policy: &WritingPolicy, before: &[DocBlock], after: &[DocBlock]) -> bool {
    let (left, right) = edges(policy, before);
    let (next_left, next_right) = edges(policy, after);
    if fixed_content(left) != fixed_content(next_left)
        || fixed_content(right) != fixed_content(next_right)
    {
        return false;
    }
    // Undo followed by append before the next save replaces a tail. Past
    // the longest unchanged prefix, every added ID must be fresh across
    // all tables, even if a retired ID would stay at the same index.
    let mut retired = std::collections::HashSet::new();
    let mut added = std::collections::HashSet::new();
    for (a, b) in left
        .iter()
        .chain(right)
        .zip(next_left.iter().chain(next_right))
    {
        let old = a.repeated();
        let new = b.repeated();
        let shared = old
            .iter()
            .zip(new)
            .take_while(|(x, y)| x.id == y.id)
            .count();
        retired.extend(old.iter().skip(shared).map(|r| &r.id));
        added.extend(new.iter().skip(shared).map(|r| &r.id));
    }
    retired.is_disjoint(&added)
}

fn bindings(
    policy: &WritingPolicy,
    doc: &DocDocument,
    entries: &Entries,
) -> Result<Bindings, String> {
    policy.validate_document(doc)?;
    let (prefix, suffix) = edges(policy, &doc.blocks);
    let mut asset_hashes = BTreeMap::new();
    for block in prefix.iter().chain(suffix) {
        if let DocBlock::Image { src, .. } = block {
            if !src.starts_with("assets/") {
                return Err("[OD_PROTECTED] 固定图片必须使用内嵌资源".into());
            }
            let data = entries.get(src).ok_or("[OD_PROTECTED] 缺少固定图片")?;
            let hash = sha256_hex(data);
            let (ext, _) = crate::common::image::sniff_image_format(data)
                .ok_or("[OD_PROTECTED] 固定图片格式无效")?;
            if src != &format!("assets/{}.{ext}", &hash[..16]) {
                return Err("[OD_PROTECTED] 固定图片资源与路径不符".into());
            }
            asset_hashes.insert(src.clone(), hash);
        }
    }
    Ok(Bindings {
        marker_hash: policy
            .form
            .as_ref()
            .map(|form| {
                let runs = form.checked_runs(&doc.blocks)?;
                let bytes = serde_json::to_vec(&runs).map_err(|e| e.to_string())?;
                Ok::<_, String>(sha256_hex(&bytes))
            })
            .transpose()?,
        prefix_hash: digest(policy, prefix)?,
        suffix_hash: digest(policy, suffix)?,
        asset_hashes,
    })
}

// The canonical ODXML writer omits block IDs. Only a checked disk read
// reattaches exact fixed IDs by ordinal and field hosts by occurrence ID.
fn restore(policy: &WritingPolicy, doc: &mut DocDocument) -> Result<(), String> {
    let start = policy.prefix_ids.len();
    let end = doc.blocks.len().saturating_sub(policy.suffix_ids.len());
    if start >= end {
        return Err(LOCKED.into());
    }
    for (block, id) in doc.blocks[..start].iter_mut().zip(&policy.prefix_ids) {
        block.id_mut().clone_from(id);
    }
    for (block, id) in doc.blocks[end..].iter_mut().zip(&policy.suffix_ids) {
        block.id_mut().clone_from(id);
    }
    if let Some(form) = &policy.form {
        form.restore_hosts(&mut doc.blocks, start..end)?;
    }
    policy.validate_document(doc)
}

fn same_style(a: &StyleProfile, b: &StyleProfile) -> Result<bool, String> {
    let value = |p: &StyleProfile| serde_json::to_value(p).map_err(|e| e.to_string());
    Ok(value(a)? == value(b)?)
}

fn matches_style(entry: &DotxTemplateEntry, style: &StyleProfile) -> Result<(), String> {
    let mut expected = entry.profile.clone();
    expected.schema_version = Some(expected.schema_version.unwrap_or(1).max(1));
    if entry.id != style.id || !same_style(&expected, style)? {
        return Err(LOCKED.into());
    }
    validate_style_profile(style)
}

// These fixed edges live entirely inside the verified v2 snapshot. A
// legacy body tag or a direct style-only snapshot has no such commitment.
pub(super) fn native_slot(entry: &DotxTemplateEntry) -> bool {
    entry.source_kind == crate::template_pkg::authoring::WRITING
        && entry
            .slot_meta
            .as_ref()
            .is_some_and(|slot| slot.kind == crate::models::TemplateSlotKind::BodyTag)
}

fn check_slot_body(doc: &DocDocument) -> Result<(), String> {
    if doc.blocks.is_empty()
        || doc.fields.as_ref().is_some_and(|f| !f.is_empty())
        || doc
            .blocks
            .iter()
            .any(|b| matches!(b, DocBlock::SectionBreak { .. }) || b.has_field_refs())
    {
        return Err("[OD_PROTECTED] 原稿划区文档需要保留正文，不能新增分节或填写项".into());
    }
    Ok(())
}

pub(super) fn check_read(
    payload: &mut OdPackagePayload,
    entries: &Entries,
    expected: Option<&Bindings>,
) -> Result<(), String> {
    let entry = payload.native_template.as_ref().ok_or(LOCKED)?;
    let doc = &mut payload.document;
    let style = &payload.template_snapshot;
    matches_style(entry, style)?;
    if payload.error.is_some()
        || !payload.warnings.is_empty()
        || !payload.doc_overrides.is_empty()
        || payload.manifest.template_id != entry.id
        || payload.manifest.template_name != style.name
        || payload.manifest.template_hash != compute_style_hash(style)
        || try_document_to_od_xml(&doc.blocks, doc.fields.as_ref())? != payload.doc_xml
    {
        return Err(LOCKED.into());
    }
    if native_slot(entry) {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Stamp {
            native_slot_revision: String,
        }
        let stamp: Stamp = serde_json::from_slice(entries.get("manifest.json").ok_or(LOCKED)?)
            .map_err(|_| LOCKED)?;
        if entry.template_revision.as_ref() != Some(&stamp.native_slot_revision) {
            return Err(LOCKED.into());
        }
        return check_slot_body(doc);
    }
    let policy = entry.writing_policy.as_ref().ok_or(LOCKED)?;
    let expected = expected.ok_or(LOCKED)?;
    if payload.manifest.required_capabilities.as_ref() != Some(&capabilities(policy)) {
        return Err(LOCKED.into());
    }
    restore(policy, doc)?;
    if requires_row_hash(&payload.manifest) {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Stamp {
            repeat_rows_hash: String,
        }
        let stamp: Stamp = serde_json::from_slice(entries.get("manifest.json").ok_or(LOCKED)?)
            .map_err(|_| LOCKED)?;
        if stamp.repeat_rows_hash != row_hash(&doc.blocks)? {
            return Err(LOCKED.into());
        }
    }
    if &bindings(policy, doc, entries)? != expected {
        return Err(LOCKED.into());
    }
    Ok(())
}

pub(super) fn seal(
    shell: &[u8],
    policy: &WritingPolicy,
    doc: &DocDocument,
    entries: &Entries,
) -> Result<Vec<u8>, String> {
    policy.validate_document(doc)?;
    // Compare against exactly what the next reader sees. A lossy projection
    // of a fixed object is an error, even on initial creation.
    let xml = try_document_to_od_xml(&doc.blocks, doc.fields.as_ref())?;
    let mut parsed = doc.clone();
    parsed.blocks = od_xml_to_document(&xml)?.blocks;
    restore(policy, &mut parsed)?;
    let authoritative = bindings(policy, &parsed, entries)?;
    if authoritative != bindings(policy, doc, entries)? {
        return Err(LOCKED.into());
    }
    writing::seal(shell, policy, &authoritative)
}

impl Checked {
    /// Both typed v3 ownership and a native v2 slot require an unchanged
    /// embedded snapshot, even when the caller requests a template reset.
    pub(crate) fn protected(&self) -> bool {
        self.payload.manifest.format == FORMAT
    }

    pub(crate) fn permits_repeat_rows(&self) -> bool {
        requires_row_hash(&self.payload.manifest)
    }

    pub(crate) fn validate_recovery(
        &self,
        doc_id: &str,
        revision: Option<&str>,
        xml: &str,
    ) -> Result<(), String> {
        super::legacy_guard::check_legacy_xml(xml, self.permits_repeat_rows())?;
        if (self.protected() || revision.is_some())
            && (self.payload.document.id != doc_id
                || Some(self.payload.disk_revision.as_str()) != revision)
        {
            return Err("[OD_REVISION_CONFLICT] 恢复草稿与磁盘版本不一致".into());
        }
        if !self.protected() {
            return Ok(());
        }
        let parsed = od_xml_to_document(xml)?;
        if !parsed.warnings.is_empty()
            || !row_state(&parsed.blocks).eq(row_state(&self.payload.document.blocks))
        {
            return Err(LOCKED.into());
        }
        let mut doc = self.payload.document.clone();
        doc.blocks = parsed.blocks;
        doc.fields = Some(parsed.fields);
        self.validate_edit(&doc, &self.payload.template_snapshot)
    }

    pub(crate) fn validate_pins(
        &self,
        style_id: &str,
        id: Option<&str>,
        hash: Option<&str>,
        revision: Option<&str>,
        heading: Option<&str>,
    ) -> Result<(), String> {
        let entry = self.payload.native_template.as_ref().ok_or(LOCKED)?;
        if entry.id != style_id
            || id != Some(style_id)
            || hash != Some(&entry.shell_hash)
            || revision.is_none()
            || revision != entry.template_revision.as_deref()
            || heading.is_some_and(|mode| {
                !native_slot(entry)
                    || !matches!(mode, "native" | "suppress")
                    || entry
                        .double_numbering
                        .as_ref()
                        .is_none_or(|n| n.recommended_choice != mode)
            })
        {
            return Err(LOCKED.into());
        }
        Ok(())
    }

    pub(crate) fn validate_edit(
        &self,
        doc: &DocDocument,
        style: &StyleProfile,
    ) -> Result<(), String> {
        let original = &self.payload;
        let entry = original.native_template.as_ref().ok_or(LOCKED)?;
        if doc.style_profile_id != entry.id || !same_style(style, &original.template_snapshot)? {
            return Err(LOCKED.into());
        }
        if native_slot(entry) {
            if doc.id != original.document.id {
                return Err(LOCKED.into());
            }
            return check_slot_body(doc);
        }
        let policy = entry.writing_policy.as_ref().ok_or(LOCKED)?;
        policy.validate_document(doc)?;
        if !same_edges(policy, &original.document.blocks, &doc.blocks) {
            return Err(LOCKED.into());
        }
        if let Some(form) = &policy.form {
            if form.checked_runs(&doc.blocks)? != form.checked_runs(&original.document.blocks)? {
                return Err(LOCKED.into());
            }
        }
        Ok(())
    }
}

/// Resolve protection before legacy ID and hash fallbacks, including explicit
/// template removal. Both revisions of a tracked export must be admissible.
/// Only after that check expand each temporary copy using its own values.
#[allow(clippy::too_many_arguments)]
pub(crate) fn resolve_native_shell_for_export(
    templates_dir: Option<&Path>,
    docs: &mut [&mut DocDocument],
    style: &StyleProfile,
    id: Option<&str>,
    hash: Option<&str>,
    revision: Option<&str>,
    heading: Option<&str>,
    od_path: Option<&Path>,
) -> Result<Option<Vec<u8>>, String> {
    for doc in docs.iter() {
        super::legacy_guard::reject_multi_body_ids(&doc.blocks)?;
    }
    let embedded = if let Some(path) = od_path.filter(|p| p.is_file()) {
        let checked = super::container::read_checked(path)?;
        if checked.protected() {
            checked.validate_pins(&style.id, id, hash, revision, heading)?;
            if docs.is_empty() {
                return Err(LOCKED.into());
            }
            for doc in docs.iter() {
                checked.validate_edit(doc, style)?;
            }
            if requires_native_slot(&checked.payload.manifest) {
                return checked.embedded.map(Some).ok_or_else(|| LOCKED.into());
            }
            if let Some(form) = checked
                .payload
                .native_template
                .as_ref()
                .and_then(|t| t.writing_policy.as_ref())
                .and_then(|p| p.form.as_ref())
            {
                if let [base, proposed] = docs {
                    form.check_tracked(base, proposed)?;
                }
                for doc in docs.iter_mut() {
                    form.project(doc)?;
                }
            }
            return Ok(checked.compiler_shell);
        }
        checked.embedded
    } else {
        None
    };
    if docs
        .iter()
        .any(|d| d.blocks.iter().any(DocBlock::has_field_refs))
    {
        return Err(LOCKED.into());
    }
    crate::template_pkg::resolve_native_shell_bytes_by_revision(
        templates_dir,
        &style.id,
        id,
        hash,
        revision,
        || Ok(embedded),
    )
}

pub(crate) fn with_recovery_guard<T>(
    path: &Path,
    doc_id: &str,
    revision: Option<&str>,
    xml: &str,
    publish: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let _guard = super::revision::WRITE_LOCK
        .lock()
        .map_err(|_| "文档写入锁不可用")?;
    let checked = super::container::read_checked(path)?;
    checked.validate_recovery(doc_id, revision, xml)?;
    let mut file = std::fs::File::open(path).map_err(|e| format!("核对恢复草稿失败: {e}"))?;
    if super::revision::fingerprint(&mut file)? != checked.payload.disk_revision {
        return Err("[OD_REVISION_CONFLICT] 恢复草稿与磁盘版本不一致".into());
    }
    publish()
}
