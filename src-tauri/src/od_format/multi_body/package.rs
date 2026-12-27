//! Checked multi-body packages. Desktop writers retain the native instance
//! and project its contents without releasing the embedded snapshot.
use super::publication::{Binding, Target};
use super::{multi_body_from_xml, multi_body_to_xml, publication};
use crate::common::crypto::sha256_hex;
use crate::models::{DocDocument, MultiBodyOwner, MultiBodyPolicy, MultiBodyScope, StyleProfile};
use crate::models::{OdManifest, OdPackagePayload};
use crate::od_format::{assets, revision};
use crate::style_store::{compute_style_hash, validate_style_profile};
use crate::template_pkg::authoring::multi_body::{self as template, OpenWriting, Projection};
use crate::template_pkg::compute_template_revision;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::fs::File;
use std::io::{Cursor, Read, Seek, Write};
use std::path::Path;
use uuid::Uuid;
use zip::{write::SimpleFileOptions, CompressionMethod, DateTime, ZipArchive, ZipWriter};

const FORMAT: &str = "onedoc-multibody-document";
const INVALID: &str = "[OD_PROTECTED] 多正文文档、版式或写作快照与清单不符";
type Assets = BTreeMap<String, Vec<u8>>;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Manifest {
    format: String,
    schema_version: u32,
    required_capabilities: Vec<String>,
    doc_id: String,
    title: String,
    template_id: String,
    template_name: String,
    template_hash: String,
    updated_at: String,
    writing_revision: String,
    document_hash: String,
    asset_hashes: BTreeMap<String, String>,
}

pub struct CheckedDocument {
    binding: Option<Binding>,
    doc: DocDocument,
    assets: Assets,
    writing: OpenWriting,
    snapshot: Vec<u8>,
    writing_revision: String,
    disk_revision: String,
}

fn json(data: &impl Serialize) -> Result<Vec<u8>, String> {
    let mut bytes = serde_json::to_vec_pretty(data).map_err(|e| e.to_string())?;
    bytes.push(b'\n');
    Ok(bytes)
}

fn archive(entries: Assets) -> Result<Vec<u8>, String> {
    let entries = entries
        .into_iter()
        .map(|(path, data)| (path, (data, CompressionMethod::Stored)))
        .collect();
    assets::validate_zip_entries_for_write(&entries)?;
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let time = DateTime::from_date_and_time(2026, 1, 1, 0, 0, 0).expect("valid fixed ZIP time");
    for (name, (bytes, method)) in entries {
        let options = SimpleFileOptions::default()
            .last_modified_time(time)
            .compression_method(method);
        writer
            .start_file(name, options)
            .map_err(|e| e.to_string())?;
        writer.write_all(&bytes).map_err(|e| e.to_string())?;
    }
    Ok(writer.finish().map_err(|e| e.to_string())?.into_inner())
}

// Exactly one spelling for each member. Compute all digests from checked
// contents rather than taking a manifest, style or file inventory from IPC.
fn encode(
    doc: &DocDocument,
    assets: &Assets,
    snapshot: &[u8],
    writing: &OpenWriting,
) -> Result<Vec<u8>, String> {
    let profile = writing.profile();
    validate_style_profile(profile)?;
    writing.verify(doc, assets)?;
    if doc.updated_at.trim().is_empty() {
        return Err(INVALID.into());
    }
    let xml = multi_body_to_xml(writing.policy(), doc)?.into_bytes();
    let manifest = Manifest {
        format: FORMAT.into(),
        schema_version: writing.document_version(),
        required_capabilities: writing.capabilities(),
        doc_id: doc.id.clone(),
        title: doc.title.clone(),
        template_id: profile.id.clone(),
        template_name: profile.name.clone(),
        template_hash: compute_style_hash(profile),
        updated_at: doc.updated_at.clone(),
        writing_revision: compute_template_revision(snapshot),
        document_hash: sha256_hex(&xml),
        asset_hashes: assets
            .iter()
            .map(|(name, data)| (name.clone(), sha256_hex(data)))
            .collect(),
    };
    let mut entries = assets.clone();
    entries.insert("manifest.json".into(), json(&manifest)?);
    entries.insert("style.json".into(), json(profile)?);
    entries.insert("overrides.json".into(), b"{}\n".to_vec());
    entries.insert("doc.xml".into(), xml);
    entries.insert("template.dotx".into(), snapshot.to_vec());
    archive(entries)
}

fn decode(mut entries: Assets, disk_revision: String) -> Result<CheckedDocument, String> {
    let manifest: Manifest =
        serde_json::from_slice(&entries.remove("manifest.json").ok_or(INVALID)?)
            .map_err(|_| INVALID)?;
    let snapshot = entries.remove("template.dotx").ok_or(INVALID)?;
    let writing = template::open_writing(&snapshot, &manifest.writing_revision)?;
    let profile = writing.profile();
    if manifest.format != FORMAT
        || manifest.schema_version != writing.document_version()
        || manifest.required_capabilities != writing.capabilities()
        || manifest.template_id != profile.id
        || manifest.template_name != profile.name
        || manifest.template_hash != compute_style_hash(profile)
        || entries.remove("style.json").ok_or(INVALID)? != json(profile)?
        || entries.remove("overrides.json").ok_or(INVALID)? != b"{}\n"
    {
        return Err(INVALID.into());
    }
    let raw = entries.remove("doc.xml").ok_or(INVALID)?;
    if sha256_hex(&raw) != manifest.document_hash
        || entries.len() != manifest.asset_hashes.len()
        || entries.iter().any(|(key, bytes)| {
            !key.starts_with("assets/")
                || manifest.asset_hashes.get(key) != Some(&sha256_hex(bytes))
        })
    {
        return Err(INVALID.into());
    }
    let base = DocDocument {
        id: manifest.doc_id,
        title: manifest.title,
        updated_at: manifest.updated_at,
        style_profile_id: manifest.template_id,
        fields: None,
        blocks: Vec::new(),
    };
    let doc = multi_body_from_xml(
        writing.policy(),
        &base,
        std::str::from_utf8(&raw).map_err(|_| INVALID)?,
    )?;
    // Comparing the whole revision also rejects ambiguous physical archives
    // (hidden duplicate ZIP entries, alternate names and appended payloads).
    let canonical = encode(&doc, &entries, &snapshot, &writing)?;
    if revision::fingerprint(&mut Cursor::new(&canonical))? != disk_revision {
        return Err(INVALID.into());
    }
    Ok(CheckedDocument {
        binding: None,
        doc,
        assets: entries,
        writing,
        snapshot,
        writing_revision: manifest.writing_revision,
        disk_revision,
    })
}

fn read(input: &mut (impl Read + Seek)) -> Result<CheckedDocument, String> {
    let disk_revision = revision::fingerprint(input)?;
    let mut zip = ZipArchive::new(input).map_err(|e| e.to_string())?;
    decode(assets::read_all(&mut zip)?, disk_revision)
}

pub fn open_multi_body(path: &Path) -> Result<CheckedDocument, String> {
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    let binding = Binding::capture(path, &file)?;
    let mut checked = read(&mut file)?;
    checked.binding = Some(binding);
    Ok(checked)
}

pub(crate) enum EditorDocument {
    Ordinary(Box<OdPackagePayload>),
    Multiple(Box<CheckedDocument>),
}

/// Select the reader on the same handle and with the same guarded entries.
/// A malformed multi-body archive cannot fall through to ordinary repair.
pub(crate) fn read_for_editor(path: &Path) -> Result<EditorDocument, String> {
    #[derive(Deserialize)]
    struct Header {
        format: String,
    }
    let mut file = File::open(path).map_err(|e| format!("无法打开 .od 文件: {e}"))?;
    let revision = revision::fingerprint(&mut file)?;
    let mut zip = ZipArchive::new(&mut file).map_err(|e| format!("无效的 .od 压缩包: {e}"))?;
    let entries = assets::read_all(&mut zip)?;
    let manifest = entries
        .get("manifest.json")
        .ok_or("无效的 .od 文件：缺少 manifest.json")?;
    let header: Header =
        serde_json::from_slice(manifest).map_err(|e| format!("解析 manifest.json 失败: {e}"))?;
    if header.format == FORMAT {
        let mut checked = decode(entries, revision)?;
        checked.binding = Some(Binding::capture(path, &file)?);
        Ok(EditorDocument::Multiple(Box::new(checked)))
    } else {
        let ordinary = crate::od_format::container::decode(entries, path, revision)?;
        Ok(EditorDocument::Ordinary(Box::new(ordinary.payload)))
    }
}

fn fork(
    doc: &DocDocument,
    writing: &OpenWriting,
    assets: &Assets,
    shell: &[u8],
) -> Result<(Projection, Vec<u8>), String> {
    let policy = writing.policy();
    let mut doc = doc.clone();
    let mut next = policy.clone();
    doc.id = format!("doc-{}", Uuid::new_v4().simple());
    next.doc_id = doc.id.clone();
    let mut owners = HashMap::new();
    for owner in &mut next.owners {
        let id = match owner {
            MultiBodyOwner::Writable { id, .. } | MultiBodyOwner::Fixed { id, .. } => id,
        };
        let nonce = Uuid::new_v4().simple().to_string();
        owners.insert(std::mem::replace(id, format!("r_{nonce}")), nonce);
    }
    let mut hosts = HashMap::new();
    for block in &mut doc.blocks {
        let owner = policy.block_owner_id(block.id())?;
        let nonce = owners.get(&owner).ok_or(INVALID)?;
        let new_id = format!("b_{nonce}_{}", Uuid::new_v4().simple());
        hosts.insert(std::mem::replace(block.id_mut(), new_id.clone()), new_id);
    }
    for owner in &mut next.owners {
        if let MultiBodyOwner::Fixed { block_ids, .. } = owner {
            for id in block_ids {
                *id = hosts.get(id).ok_or(INVALID)?.clone();
            }
        }
    }
    if let Some(form) = &mut next.form {
        form.rebind_copy(&mut doc.blocks, &hosts)?;
    }
    next.validate_document(&doc)?;
    let copy = Projection {
        doc,
        policy: next,
        assets: assets.clone(),
    };
    let bytes = writing.seal_copy(shell, &copy, &hosts)?;
    Ok((copy, bytes))
}

// A single guarded publication path covers saving, forking and creation
// from an independently checked and pinned master.
fn persist(
    target: Target<'_>,
    source: Option<(&Binding, &str)>,
    doc: &DocDocument,
    assets: &Assets,
    snapshot: &[u8],
    writing: &OpenWriting,
) -> Result<CheckedDocument, String> {
    let bytes = encode(doc, assets, snapshot, writing)?;
    let mut checked = read(&mut Cursor::new(&bytes))?;
    if checked.doc.blocks != doc.blocks
        || checked.doc.fields != doc.fields
        || checked.policy() != writing.policy()
        || checked.snapshot() != snapshot
        || checked.assets() != assets
        || checked.doc.id != doc.id
        || checked.doc.title != doc.title
        || checked.doc.updated_at != doc.updated_at
        || checked.doc.style_profile_id != doc.style_profile_id
    {
        return Err(INVALID.into());
    }
    checked.binding = Some(publication::publish(target, &bytes, source)?);
    Ok(checked)
}

impl CheckedDocument {
    /// The session holds a clean editor and the library pin. Check the
    /// original under the disk lock on review and apply.
    pub(crate) fn upgrade_copy(
        &self,
        initial: &Projection,
        snapshot: &[u8],
        revision: &str,
        target: Option<&Path>,
    ) -> Result<(), String> {
        self.with_current(|_| {
            let next = template::open_writing(snapshot, revision)?;
            if self.writing.regions().is_some() || next.regions().is_some() {
                return Err(
                    "[OD_PROTECTED] 原生多写作区尚不支持升级模板，请从新模板另建文档".into(),
                );
            }
            if next.policy() != &initial.policy {
                return Err(INVALID.into());
            }
            next.verify(&initial.doc, &initial.assets)?;
            crate::template_pkg::attach_align::align_writing(
                &self.writing,
                self.doc(),
                self.assets(),
                &next,
                &initial.doc,
            )?;
            if let Some(path) = target {
                let (copy, bytes) =
                    fork(self.doc(), &self.writing, self.assets(), next.shell_bytes())?;
                let writing = template::open_writing(&bytes, &compute_template_revision(&bytes))?;
                let binding = self.binding.as_ref().ok_or(INVALID)?;
                persist(
                    Target::Create(path),
                    Some((binding, self.disk_revision())),
                    &copy.doc,
                    &copy.assets,
                    &bytes,
                    &writing,
                )?;
            }
            Ok(())
        })
    }

    pub fn doc(&self) -> &DocDocument {
        &self.doc
    }
    pub fn policy(&self) -> &MultiBodyPolicy {
        self.writing.policy()
    }
    pub fn profile(&self) -> &StyleProfile {
        self.writing.profile()
    }
    pub fn assets(&self) -> &Assets {
        &self.assets
    }
    pub fn snapshot(&self) -> &[u8] {
        &self.snapshot
    }
    pub fn writing_revision(&self) -> &str {
        &self.writing_revision
    }
    pub fn disk_revision(&self) -> &str {
        &self.disk_revision
    }

    pub(crate) fn with_current<T>(
        &self,
        action: impl FnOnce(String) -> Result<T, String>,
    ) -> Result<T, String> {
        let _guard = revision::WRITE_LOCK.lock().map_err(|_| INVALID)?;
        let binding = self.binding.as_ref().ok_or(INVALID)?;
        let _source = binding.pinned(&self.disk_revision, true)?;
        action(binding.identity()?)
    }

    pub(crate) fn verify_editor(&self, doc: &DocDocument, assets: &Assets) -> Result<(), String> {
        self.writing.verify(doc, assets)?;
        multi_body_to_xml(self.policy(), doc)?;
        Ok(())
    }

    pub(crate) fn editor_payload(
        &self,
        path: &str,
        doc: &DocDocument,
        assets: &Assets,
    ) -> Result<OdPackagePayload, String> {
        self.writing.verify(doc, assets)?;
        let mut entry =
            crate::template_pkg::read_dotx_entry_from_bytes(self.writing.shell_bytes())?;
        entry.template_revision = Some(self.writing_revision.clone());
        entry.source_kind = template::WRITING.into();
        let profile = self.profile();
        Ok(OdPackagePayload {
            path: path.into(),
            disk_revision: self.disk_revision.clone(),
            manifest: OdManifest {
                format: FORMAT.into(),
                schema_version: self.writing.document_version(),
                required_capabilities: Some(self.writing.capabilities()),
                doc_id: doc.id.clone(),
                title: doc.title.clone(),
                template_id: profile.id.clone(),
                template_name: profile.name.clone(),
                template_hash: compute_style_hash(profile),
                updated_at: doc.updated_at.clone(),
            },
            document: doc.clone(),
            doc_xml: multi_body_to_xml(self.policy(), doc)?,
            template_snapshot: profile.clone(),
            doc_overrides: BTreeMap::new(),
            assets: assets
                .iter()
                .map(|(name, bytes)| {
                    (
                        name.clone(),
                        crate::common::image::asset_bytes_to_data_uri(name, bytes),
                    )
                })
                .collect(),
            native_template: Some(entry),
            warnings: vec![],
            error: None,
        })
    }

    pub fn plain_lines(&self) -> Result<Vec<String>, String> {
        let mut doc = self.doc.clone();
        if let Some(form) = &self.policy().form {
            form.project(&mut doc)?;
        }
        Ok(crate::od_format::container::plain_lines(doc.blocks))
    }

    /// Scope comes from native operation replay. No external policy, style,
    /// snapshot or manifest can replace the checked baseline.
    pub fn save(
        &self,
        source: &Path,
        target: &Path,
        doc: &DocDocument,
        assets: &Assets,
        scope: &MultiBodyScope,
    ) -> Result<Self, String> {
        self.policy().validate_change(self.doc(), doc, scope)?;
        self.save_editor(source, target, doc, assets, scope)
    }

    pub(crate) fn check_frame(
        &self,
        doc: &DocDocument,
        assets: &Assets,
        scope: &MultiBodyScope,
    ) -> Result<(), String> {
        self.verify_editor(doc, assets)?;
        self.policy().compare_frames(self.doc(), doc, scope, true)
    }

    pub(crate) fn save_editor(
        &self,
        source: &Path,
        target: &Path,
        doc: &DocDocument,
        assets: &Assets,
        scope: &MultiBodyScope,
    ) -> Result<Self, String> {
        let _guard = revision::WRITE_LOCK.lock().map_err(|_| INVALID)?;
        let original = open_multi_body(source)?;
        if original.binding != self.binding
            || original.disk_revision != self.disk_revision
            || original.writing_revision != self.writing_revision
            || original.doc.id != self.doc.id
        {
            return Err("[OD_REVISION_CONFLICT] 文档已经更改，请重新打开".into());
        }
        original.check_frame(doc, assets, scope)?;
        let mut saved = doc.clone();
        if saved.blocks != self.doc.blocks
            || saved.fields != self.doc.fields
            || saved.title != self.doc.title
            || assets != self.assets()
        {
            saved.updated_at = crate::common::crypto::current_iso_utc();
        }
        let doc = &saved;
        let pin = Some((
            self.binding.as_ref().ok_or(INVALID)?,
            self.disk_revision.as_str(),
        ));
        if source.as_os_str() == target.as_os_str() {
            persist(
                Target::ReplaceSource,
                pin,
                doc,
                assets,
                self.snapshot(),
                &self.writing,
            )
        } else {
            let (copy, bytes) = fork(doc, &self.writing, assets, self.writing.shell_bytes())?;
            let snapshot = template::open_writing(&bytes, &compute_template_revision(&bytes))?;
            persist(
                Target::Create(target),
                pin,
                &copy.doc,
                &copy.assets,
                &bytes,
                &snapshot,
            )
        }
    }
}

pub(crate) fn seed(
    target: &Path,
    initial: &Projection,
    bytes: &[u8],
    pin: &str,
) -> Result<CheckedDocument, String> {
    let _guard = revision::WRITE_LOCK.lock().map_err(|_| INVALID)?;
    let writing = template::open_writing(bytes, pin)?;
    if writing.policy() != &initial.policy {
        return Err(INVALID.into());
    }
    persist(
        Target::Create(target),
        None,
        &initial.doc,
        &initial.assets,
        bytes,
        &writing,
    )
}
