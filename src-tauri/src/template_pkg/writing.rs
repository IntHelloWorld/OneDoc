//! Closed v3 writing snapshot. The compiler receives only the reconstructed,
//! independently validated v2 shell. It never consumes the policy envelope.
use super::*;
use crate::models::{DocDocument, WritingFieldForm, WritingPolicy};

pub(crate) const KIND: &str = "protected_writing";
const HEADER: &str = r#"<?xml version="1.0" encoding="UTF-8"?><onedocTemplate xmlns="urn:onedoc:template:v3" metaVersion="3" purpose="writing"><writingJson>"#;
const FOOTER: &str = "</writingJson></onedocTemplate>";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Protection {
    pub prefix_ids: Vec<String>,
    pub suffix_ids: Vec<String>,
    pub editable_field_keys: Vec<String>,
}

impl Protection {
    fn policy_for(&self, doc_id: &str) -> WritingPolicy {
        WritingPolicy {
            version: 1,
            doc_id: doc_id.into(),
            prefix_ids: self.prefix_ids.clone(),
            suffix_ids: self.suffix_ids.clone(),
            editable_field_keys: self.editable_field_keys.clone(),
            form: None,
        }
    }

    pub(crate) fn validate(&self, blocks: &[DocBlock]) -> Result<(), String> {
        self.policy_for("master").validate_blocks(blocks)
    }

    // An instance has new identities, assigned in the same order as the
    // validated master. Never search for boundaries by text or style.
    pub(crate) fn bind(
        self,
        doc: &DocDocument,
        form: Option<WritingFieldForm>,
    ) -> Result<WritingPolicy, String> {
        let mut policy = self.policy_for(&doc.id);
        if let Some(form) = form {
            policy
                .editable_field_keys
                .extend(form.keys().map(str::to_string));
            policy.form = Some(form);
        }
        if policy.prefix_ids.len() + policy.suffix_ids.len() >= doc.blocks.len() {
            return Err("[OD_PROTECTED] 缺少可编辑正文".into());
        }
        let end = doc.blocks.len() - policy.suffix_ids.len();
        for (id, block) in policy
            .prefix_ids
            .iter_mut()
            .zip(&doc.blocks)
            .chain(policy.suffix_ids.iter_mut().zip(&doc.blocks[end..]))
        {
            *id = block.id().into();
        }
        policy.validate_document(doc)?;
        Ok(policy)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Bindings {
    pub prefix_hash: String,
    pub suffix_hash: String,
    pub asset_hashes: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub marker_hash: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Snapshot {
    metadata: DotxMetadata,
    policy: WritingPolicy,
    bindings: Bindings,
}

pub(crate) struct OpenWriting {
    pub entry: DotxTemplateEntry,
    pub bindings: Bindings,
    pub shell_bytes: Vec<u8>,
}

fn wrap(v2: &[u8], policy: &WritingPolicy, bindings: &Bindings) -> Result<Parts, String> {
    policy.validate()?;
    let (shell, entry) = validate_managed_odtpl_bytes(v2)?;
    if entry.source_kind != WRITING
        || entry.shell_refreshed == Some(true)
        || shell.slot_meta.kind != TemplateSlotKind::StyleOnly
    {
        return Err("[OD_PROTECTED] 需要有效的直接写作版式".into());
    }
    let mut metadata = shell.existing_meta.ok_or("缺少写作元数据")?;
    metadata.meta_version = 3;
    metadata.source_kind = KIND.into();
    let mut parts = read_parts(v2)?;
    let props = xml(&parts, PROPS)?.replace(ONEDOC_TEMPLATE_NS, NS);
    xml_part(&mut parts, PROPS, props.into_bytes());
    xml_part(
        &mut parts,
        CUSTOM,
        build_doc_props_custom_xml(&[], &metadata.template_id, &metadata.shell_hash, 3)?,
    );
    let snapshot = Snapshot {
        metadata,
        policy: policy.clone(),
        bindings: bindings.clone(),
    };
    let text = serde_json::to_string(&snapshot).map_err(|e| e.to_string())?;
    let item = format!("{HEADER}{}{FOOTER}", escape_xml_text(&text)).into_bytes();
    validate_custom_xml_extension_size(&item)?;
    xml_part(&mut parts, ITEM, item);
    Ok(parts)
}

pub(crate) fn seal(
    v2: &[u8],
    policy: &WritingPolicy,
    bindings: &Bindings,
) -> Result<Vec<u8>, String> {
    serialize_dotx_zip_entries(&wrap(v2, policy, bindings)?, true)
}

pub(crate) fn open(bytes: &[u8]) -> Result<OpenWriting, String> {
    let parts = read_parts(bytes)?;
    let item = xml(&parts, ITEM)?;
    validate_custom_xml_extension_size(item.as_bytes())?;
    let raw = item
        .strip_prefix(HEADER)
        .and_then(|s| s.strip_suffix(FOOTER))
        .ok_or("[OD_PROTECTED] 需要 v3 写作用途的快照")?;
    let text = quick_xml::escape::unescape(raw).map_err(|e| e.to_string())?;
    let Snapshot {
        mut metadata,
        policy,
        bindings,
    } = serde_json::from_str(&text).map_err(|e| format!("[OD_PROTECTED] 写作快照无效：{e}"))?;
    if metadata.meta_version != 3 || metadata.source_kind != KIND {
        return Err("[OD_PROTECTED] 写作快照版本或用途错误".into());
    }
    metadata.meta_version = ONEDOC_META_VERSION;
    metadata.source_kind = WRITING.into();
    let legacy = build_custom_xml_parts(&metadata)?;
    let mut v2 = parts.clone();
    xml_part(&mut v2, ITEM, legacy.item_xml);
    xml_part(&mut v2, PROPS, legacy.item_props_xml);
    xml_part(
        &mut v2,
        CUSTOM,
        build_doc_props_custom_xml(
            &[],
            &metadata.template_id,
            &metadata.shell_hash,
            ONEDOC_META_VERSION,
        )?,
    );
    let shell_bytes = serialize_dotx_zip_entries(&v2, true)?;
    verify_parts(&parts, &wrap(&shell_bytes, &policy, &bindings)?)?;
    let mut entry = super::super::read_dotx_entry_from_bytes(&shell_bytes)?;
    entry.source_kind = KIND.into();
    entry.template_revision = Some(compute_template_revision(bytes));
    entry.writing_policy = Some(policy);
    Ok(OpenWriting {
        entry,
        bindings,
        shell_bytes,
    })
}
