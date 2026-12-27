//! Strict v4 ordinary and v5 native multi-body packages. The v2 layout is an intermediate
//! allowlist only. A writing package has no author graph or ordinary children.
use super::{
    build_doc_props_custom_xml, compute_template_revision, escape_xml_text, pack_media, read_parts,
    recover_shell, serialize_dotx_zip_entries, unpack_media, validate_blocks,
    validate_custom_xml_extension_size, validate_managed_odtpl_bytes, xml, xml_part, Parts, CUSTOM,
    ITEM, MAX_DOTX_ARCHIVE_BYTES, ONEDOC_META_VERSION, ONEDOC_TEMPLATE_NS, PROPS,
};
use super::{regions::Regions, SanitizedDotxShell, TemplateSlotKind};
use crate::models::{
    DocBlock, DocDocument, DotxMetadata, DotxTemplateEntry, MultiBodyPolicy, StudioFieldForm,
    StyleProfile,
};
use crate::template_pkg::{write_sanitized_dotx_bytes, TEMPLATE_CAS_CONFLICT_MSG};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

pub(crate) mod library;
mod projection;
pub use projection::Projection;
use projection::{bindings, Bindings};
pub(crate) use projection::{blank, embed, project};

pub(crate) const MASTER: &str = "multibody_master";
pub(crate) const WRITING: &str = "multibody_writing";
const TYPED: u32 = 4;
const NATIVE: u32 = 5;
const INVALID: &str = "[OD_PROTECTED] 多正文模板用途、版本或内容无效";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MasterOwner {
    pub id: String,
    pub lineage_key: String,
    pub fixed: bool,
    pub blocks: Vec<DocBlock>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MasterBody {
    pub owners: Vec<MasterOwner>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub form: Option<StudioFieldForm>,
    pub example_ids: Vec<String>,
}

fn opaque(id: &str, prefix: &str) -> bool {
    id.strip_prefix(prefix).is_some_and(|s| {
        s.len() == 32
            && s.bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    })
}

impl MasterBody {
    fn blocks_mut(&mut self) -> impl Iterator<Item = &mut DocBlock> {
        self.owners.iter_mut().flat_map(|owner| &mut owner.blocks)
    }

    // A draft may start with a single writable owner or return to one after
    // release. That state cannot be published under the multi-body format.
    pub(crate) fn validate_draft(&self) -> Result<(), String> {
        let mut ids = HashSet::new();
        let mut previous = None;
        let examples: HashSet<_> = self.example_ids.iter().map(String::as_str).collect();
        let mut found = 0;
        let mut blocks = Vec::new();
        for (i, owner) in self.owners.iter().enumerate() {
            if !opaque(&owner.id, "r_")
                || !opaque(&owner.lineage_key, "l_")
                || !ids.insert(&owner.id)
                || !ids.insert(&owner.lineage_key)
                || previous == Some(owner.fixed)
            {
                return Err(format!("{INVALID} owners[{i}] 区域标识或顺序无效"));
            }
            previous = Some(owner.fixed);
            let mut content = false;
            for block in &owner.blocks {
                let example = examples.contains(block.id());
                if example {
                    found += 1;
                    if matches!(block, DocBlock::SectionBreak { .. }) {
                        return Err(format!("{INVALID} 分节符不能随示例删除"));
                    }
                }
                if block.id().chars().any(char::is_control) {
                    return Err(format!("{INVALID} 正文块标识无效"));
                }
                content |= (!owner.fixed || !example)
                    && !matches!(
                        block,
                        DocBlock::SectionBreak { .. } | DocBlock::PageBreak { .. }
                    );
                blocks.push(block.clone());
            }
            if !content {
                return Err(format!("{INVALID} owners[{i}] 区域缺少有效内容"));
            }
        }
        validate_blocks(&blocks)?;
        if !self.owners.iter().any(|o| !o.fixed)
            || examples.len() != self.example_ids.len()
            || found != examples.len()
        {
            return Err(format!("{INVALID} 缺少正文或示例引用不完整"));
        }
        if let Some(form) = &self.form {
            form.validate(&blocks, &[])?;
            if form
                .occurrences
                .iter()
                .any(|o| examples.contains(o.block_id.as_str()))
            {
                return Err(format!("{INVALID} 不能随示例移除填写位置"));
            }
        }
        Ok(())
    }

    pub(crate) fn validate(&self) -> Result<(), String> {
        self.validate_draft()?;
        if self.owners.iter().filter(|o| !o.fixed).count() < 2 {
            return Err(format!("{INVALID} 至少需要两个独立正文区"));
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Master {
    metadata: DotxMetadata,
    required_capabilities: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    native_regions_digest: Option<String>,
    body: MasterBody,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Snapshot {
    metadata: DotxMetadata,
    layout_revision: String,
    required_capabilities: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    native_regions_digest: Option<String>,
    policy: MultiBodyPolicy,
    bindings: Bindings,
}

fn capabilities(fields: bool, native: bool) -> Vec<String> {
    let mut required = vec!["multi-body-v1".into()];
    if native {
        required.push("native-regions-v1".into());
    }
    if fields {
        required.push("inline-fields-v1".into());
    }
    required
}

#[derive(Clone, Copy)]
enum Purpose {
    Authoring,
    Writing,
}

impl Purpose {
    fn kind(self) -> &'static str {
        match self {
            Self::Authoring => MASTER,
            Self::Writing => WRITING,
        }
    }

    fn envelope(self, version: u32) -> (String, String) {
        let (purpose, tag) = match self {
            Self::Authoring => ("authoring", "masterJson"),
            Self::Writing => ("writing", "writingJson"),
        };
        (
            format!(
                r#"<?xml version="1.0" encoding="UTF-8"?><onedocTemplate xmlns="urn:onedoc:template:v{version}" metaVersion="{version}" purpose="{purpose}"><{tag}>"#
            ),
            format!("</{tag}></onedocTemplate>"),
        )
    }

    fn read<T: DeserializeOwned>(self, bytes: &[u8], revision: &str) -> Result<(Parts, T), String> {
        if bytes.len() as u64 > MAX_DOTX_ARCHIVE_BYTES
            || compute_template_revision(bytes) != revision
        {
            return Err(TEMPLATE_CAS_CONFLICT_MSG.into());
        }
        let parts = read_parts(bytes)?;
        let item = xml(&parts, ITEM)?;
        validate_custom_xml_extension_size(item.as_bytes())?;
        let raw = [TYPED, NATIVE]
            .into_iter()
            .find_map(|version| {
                let (start, end) = self.envelope(version);
                item.strip_prefix(&start).and_then(|s| s.strip_suffix(&end))
            })
            .ok_or(INVALID)?;
        let text = quick_xml::escape::unescape(raw).map_err(|_| INVALID)?;
        let parsed = serde_json::from_str(&text).map_err(|_| INVALID)?;
        Ok((parts, parsed))
    }

    fn write(
        self,
        mut parts: Parts,
        metadata: &DotxMetadata,
        data: &impl Serialize,
    ) -> Result<Vec<u8>, String> {
        let version = metadata.meta_version;
        let props = xml(&parts, PROPS)?.replace(
            ONEDOC_TEMPLATE_NS,
            &format!("urn:onedoc:template:v{version}"),
        );
        xml_part(&mut parts, PROPS, props.into_bytes());
        xml_part(
            &mut parts,
            CUSTOM,
            build_doc_props_custom_xml(&[], &metadata.template_id, &metadata.shell_hash, version)?,
        );
        let (start, end) = self.envelope(version);
        let json = serde_json::to_string(data).map_err(|_| INVALID)?;
        let item = format!("{start}{}{end}", escape_xml_text(&json)).into_bytes();
        validate_custom_xml_extension_size(&item)?;
        xml_part(&mut parts, ITEM, item);
        serialize_dotx_zip_entries(&parts, true)
    }

    // Discard every extra part before constructing the temporary style shell.
    // The caller must then reconstruct and compare the entire archive.
    fn recover(self, parts: &Parts, meta: &DotxMetadata) -> Result<Vec<u8>, String> {
        let kind = meta.slot_meta.as_ref().map(|s| &s.kind);
        if !matches!(
            (meta.meta_version, kind),
            (TYPED, Some(TemplateSlotKind::StyleOnly)) | (NATIVE, Some(TemplateSlotKind::BodyTag))
        ) || meta.source_kind != self.kind()
        {
            return Err(INVALID.into());
        }
        let mut layout = meta.clone();
        layout.meta_version = ONEDOC_META_VERSION;
        layout.source_kind = super::WRITING.into();
        let shell = recover_shell(parts, &layout)?;
        write_sanitized_dotx_bytes(&shell, &layout)
    }

    fn layout(
        self,
        bytes: &[u8],
    ) -> Result<(Parts, DotxMetadata, Option<SanitizedDotxShell>), String> {
        let (shell, entry) = validate_managed_odtpl_bytes(bytes)?;
        let mut meta = shell.existing_meta.clone().ok_or(INVALID)?;
        if entry.source_kind != super::WRITING
            || entry.shell_refreshed == Some(true)
            || meta.custom_xml_item_id.is_some()
        {
            return Err(INVALID.into());
        }
        let slot = meta.slot_meta.as_ref().ok_or(INVALID)?;
        let native = match slot.kind {
            TemplateSlotKind::StyleOnly
                if slot.source_selection.is_none()
                    && slot.native_toc.is_none()
                    && slot.prefix_flow.is_none()
                    && slot.suffix_flow.is_none()
                    && !slot.has_prefix
                    && !slot.has_suffix
                    && slot.slot_section_index == 0 =>
            {
                false
            }
            // The v2 reader has already checked every native child,
            // section and relationship, including the physical slot.
            TemplateSlotKind::BodyTag
                if slot.has_suffix
                    && slot.source_selection.is_none()
                    && slot.native_toc.is_none() =>
            {
                true
            }
            _ => return Err(INVALID.into()),
        };
        super::strip_author_reports(&mut meta)?;
        // Never carry a private input ZIP or a caller-selected compression method.
        let mut canonical = shell;
        canonical.existing_item_id = None;
        let parts = super::assemble_dotx_zip_entries(&canonical, &meta)?;
        meta.meta_version = if native { NATIVE } else { TYPED };
        meta.source_kind = self.kind().into();
        Ok((parts, meta, native.then_some(canonical)))
    }
}

pub(crate) struct OpenMaster {
    pub body: MasterBody,
    pub shell_bytes: Vec<u8>,
    pub entry: DotxTemplateEntry,
    // Keep both authoring files pinned through a guarded creation or upgrade.
    _library: Option<[std::fs::File; 2]>,
}

impl OpenMaster {
    pub(crate) fn native(&self) -> bool {
        self.entry
            .slot_meta
            .as_ref()
            .is_some_and(|s| s.kind == TemplateSlotKind::BodyTag)
    }

    /// Only a native form has proof text in the Word carrier itself.
    /// Derive a separate allowlisted layout before sealing the fresh instance.
    pub(crate) fn writing_layout(&self) -> Result<std::borrow::Cow<'_, [u8]>, String> {
        if self.body.form.is_none() || !self.native() {
            return Ok(std::borrow::Cow::Borrowed(&self.shell_bytes));
        }
        let (mut shell, _) = validate_managed_odtpl_bytes(&self.shell_bytes)?;
        Regions::clear_proofs(&mut shell, &self.body)?;
        shell.existing_item_id = None;
        let mut meta = shell.existing_meta.clone().ok_or(INVALID)?;
        meta.shell_hash = crate::template_pkg::compute_shell_hash(&shell);
        Ok(std::borrow::Cow::Owned(write_sanitized_dotx_bytes(
            &shell, &meta,
        )?))
    }
}

pub(super) fn has_master_header(item: &[u8]) -> bool {
    [TYPED, NATIVE]
        .into_iter()
        .any(|version| item.starts_with(Purpose::Authoring.envelope(version).0.as_bytes()))
}

pub(crate) fn encode_master(shell: &[u8], body: &MasterBody) -> Result<Vec<u8>, String> {
    body.validate()?;
    let (mut parts, metadata, native) = Purpose::Authoring.layout(shell)?;
    let regions = native
        .as_ref()
        .map(|s| Regions::master(s, body))
        .transpose()?;
    for owner in &body.owners {
        metadata.profile.validate_layout_references(&owner.blocks)?;
    }
    let mut master = Master {
        metadata,
        required_capabilities: capabilities(body.form.is_some(), regions.is_some()),
        native_regions_digest: regions.map(|r| r.digest().into()),
        body: body.clone(),
    };
    pack_media(&mut parts, master.body.blocks_mut())?;
    Purpose::Authoring.write(parts, &master.metadata, &master)
}

pub(crate) fn open_master(bytes: &[u8], revision: &str) -> Result<OpenMaster, String> {
    let (parts, mut master): (_, Master) = Purpose::Authoring.read(bytes, revision)?;
    let shell_bytes = Purpose::Authoring.recover(&parts, &master.metadata)?;
    unpack_media(&parts, master.body.blocks_mut(), MAX_DOTX_ARCHIVE_BYTES)?;
    if encode_master(&shell_bytes, &master.body)? != bytes {
        return Err(format!("{INVALID} 母版内容不一致"));
    }
    let mut entry = crate::template_pkg::read_dotx_entry_from_bytes(&shell_bytes)?;
    entry.template_revision = Some(revision.into());
    entry.source_kind = MASTER.into();
    entry.example_count =
        (!master.body.example_ids.is_empty()).then_some(master.body.example_ids.len());
    Ok(OpenMaster {
        body: master.body,
        shell_bytes,
        entry,
        _library: None,
    })
}

pub(crate) fn seal(shell: &[u8], initial: &Projection) -> Result<Vec<u8>, String> {
    encode_snapshot(
        shell,
        initial,
        bindings(&initial.policy, &initial.doc, &initial.assets)?,
    )
}

fn encode_snapshot(
    shell: &[u8],
    initial: &Projection,
    bindings: Bindings,
) -> Result<Vec<u8>, String> {
    let (parts, metadata, native) = Purpose::Writing.layout(shell)?;
    let regions = native
        .as_ref()
        .map(|s| Regions::writing(s, &initial.policy))
        .transpose()?;
    if let Some(r) = &regions {
        r.verify(initial.doc.blocks.iter())?;
    }
    let snapshot = Snapshot {
        metadata,
        layout_revision: compute_template_revision(shell),
        required_capabilities: capabilities(initial.policy.form.is_some(), regions.is_some()),
        native_regions_digest: regions.map(|r| r.digest().into()),
        policy: initial.policy.clone(),
        bindings,
    };
    Purpose::Writing.write(parts, &snapshot.metadata, &snapshot)
}

pub struct OpenWriting {
    regions: Option<Regions>,
    policy: MultiBodyPolicy,
    profile: StyleProfile,
    shell_bytes: Vec<u8>,
    bindings: Bindings,
}

impl OpenWriting {
    pub(crate) fn regions(&self) -> Option<&Regions> {
        self.regions.as_ref()
    }

    pub(crate) fn capabilities(&self) -> Vec<String> {
        capabilities(self.policy.form.is_some(), self.regions.is_some())
    }

    pub(crate) fn document_version(&self) -> u32 {
        if self.regions.is_some() {
            2
        } else {
            1
        }
    }

    pub(crate) fn seal_copy(
        &self,
        shell: &[u8],
        copy: &Projection,
        hosts: &std::collections::HashMap<String, String>,
    ) -> Result<Vec<u8>, String> {
        encode_snapshot(shell, copy, self.bindings.fork(copy, hosts)?)
    }

    pub(crate) fn binds_anchor(&self, id: &str) -> bool {
        self.bindings.anchor_hashes.contains_key(id)
    }

    pub fn policy(&self) -> &MultiBodyPolicy {
        &self.policy
    }

    pub fn profile(&self) -> &StyleProfile {
        &self.profile
    }

    pub fn shell_bytes(&self) -> &[u8] {
        &self.shell_bytes
    }

    pub(crate) fn verify(
        &self,
        doc: &DocDocument,
        assets: &BTreeMap<String, Vec<u8>>,
    ) -> Result<(), String> {
        if doc.style_profile_id != self.profile.id {
            return Err(INVALID.into());
        }
        self.profile.validate_layout_references(&doc.blocks)?;
        self.bindings.verify(&self.policy, doc, assets)?;
        if let Some(regions) = &self.regions {
            regions.verify(doc.blocks.iter())?;
        }
        for bytes in assets.values() {
            crate::template_pkg::raster::validate_bytes(bytes)?;
        }
        Ok(())
    }
}

pub(crate) fn open_writing(bytes: &[u8], revision: &str) -> Result<OpenWriting, String> {
    let (parts, snapshot): (_, Snapshot) = Purpose::Writing.read(bytes, revision)?;
    let shell_bytes = Purpose::Writing.recover(&parts, &snapshot.metadata)?;
    let (parts, metadata, native) = Purpose::Writing.layout(&shell_bytes)?;
    let regions = native
        .as_ref()
        .map(|s| Regions::writing(s, &snapshot.policy))
        .transpose()?;
    snapshot.bindings.validate()?;
    let snapshot = Snapshot {
        required_capabilities: capabilities(snapshot.policy.form.is_some(), regions.is_some()),
        native_regions_digest: regions.as_ref().map(|r| r.digest().into()),
        layout_revision: compute_template_revision(&shell_bytes),
        metadata,
        ..snapshot
    };
    if Purpose::Writing.write(parts, &snapshot.metadata, &snapshot)? != bytes {
        return Err(format!("{INVALID} 写作快照不一致"));
    }
    Ok(OpenWriting {
        regions,
        policy: snapshot.policy,
        bindings: snapshot.bindings,
        profile: snapshot.metadata.profile,
        shell_bytes,
    })
}
