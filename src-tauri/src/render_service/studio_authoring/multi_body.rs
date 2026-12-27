//! Checked multi-body authoring and detached projection.
pub use super::ranges;
use crate::models::{DocBlock, DocDocument, DotxTemplateEntry};
use crate::template_pkg::{authoring::multi_body as package, compute_template_revision};
use crate::{od_format, style_store};
pub use package::{MasterBody, MasterOwner, OpenWriting, Projection};
use std::collections::BTreeMap;

#[cfg(test)]
mod tests;

pub struct CheckedMaster(package::OpenMaster);

pub struct WritingInstance {
    pub initial: Projection,
    pub snapshot: Vec<u8>,
    pub revision: String,
}

impl CheckedMaster {
    pub(super) fn into_package(self) -> package::OpenMaster {
        self.0
    }

    pub(crate) fn entry(&self) -> &DotxTemplateEntry {
        &self.0.entry
    }

    pub fn body(&self) -> &MasterBody {
        &self.0.body
    }

    /// Always start from the same immutable, reopened package. Author block
    /// IDs and field offsets never become writer permissions.
    pub fn initialize_writing(
        &self,
        title: &str,
        updated_at: &str,
    ) -> Result<WritingInstance, String> {
        let master = &self.0;
        let initial = package::project(
            &master.body,
            &master.entry.profile.id,
            title,
            updated_at,
            master.native(),
        )?;
        let layout = master.writing_layout()?;
        let snapshot = package::seal(&layout, &initial)?;
        let revision = compute_template_revision(&snapshot);
        let reopened = verify_writing(&snapshot, &revision, &initial.doc, &initial.assets)?;
        if reopened.policy() != &initial.policy || reopened.shell_bytes() != layout.as_ref() {
            return Err("[OD_PROTECTED] 写作快照与模板版式或权限不一致".into());
        }
        Ok(WritingInstance {
            initial,
            snapshot,
            revision,
        })
    }
}

/// The input is an independently validated direct-writing layout. Return
/// only prospective bytes which passed the same checks as a subsequent open.
pub fn build_master(shell_bytes: &[u8], body: &MasterBody) -> Result<Vec<u8>, String> {
    let bytes = package::encode_master(shell_bytes, body)?;
    let master = open_master(&bytes, &compute_template_revision(&bytes))?;
    if master.body() != body {
        return Err("母版内容不能无损保存".into());
    }
    Ok(bytes)
}

pub fn open_master(bytes: &[u8], revision: &str) -> Result<CheckedMaster, String> {
    check_master(package::open_master(bytes, revision)?)
}

pub(crate) fn check_master(master: package::OpenMaster) -> Result<CheckedMaster, String> {
    style_store::validate_style_profile(&master.entry.profile)?;
    for owner in &master.body.owners {
        for block in &owner.blocks {
            if let DocBlock::Image { src, .. } = block {
                crate::template_pkg::raster::validate(src)?;
            }
        }
        // Check private examples and proofs before the projection drops them.
        super::validate_projection(&owner.blocks)?;
    }
    let master = CheckedMaster(master);
    master.initialize_writing("", "")?;
    Ok(master)
}

/// A snapshot alone grants no access. Check the exact revision, layout,
/// canonical body and live asset set together before releasing the shell.
pub fn verify_writing(
    bytes: &[u8],
    revision: &str,
    doc: &DocDocument,
    assets: &BTreeMap<String, Vec<u8>>,
) -> Result<OpenWriting, String> {
    let snapshot = package::open_writing(bytes, revision)?;
    style_store::validate_style_profile(snapshot.profile())?;
    snapshot.verify(doc, assets)?;
    od_format::multi_body_to_xml(snapshot.policy(), doc)?;
    Ok(snapshot)
}
