use super::super::payload_limits::{validate_custom_xml_extension_size, validate_template_payload};
use super::super::{ONEDOC_META_VERSION, ONEDOC_TEMPLATE_NS};
use super::{derive_custom_xml_item_id, normalize_custom_xml_item_id, CUSTOM_XML_DS_NS};
use crate::common::xml::{escape_xml_attr, escape_xml_text};
use crate::models::DotxMetadata;

fn push_role_tag(out: &mut String, role: &str, sid: Option<&str>) {
    if let Some(val) = sid.filter(|s| !s.is_empty()) {
        out.push_str(&format!(
            "<role name=\"{}\" styleId=\"{}\"/>",
            escape_xml_attr(role),
            escape_xml_attr(val)
        ));
    }
}

pub struct BuiltCustomXmlParts {
    pub item_xml: Vec<u8>,
    pub item_props_xml: Vec<u8>,
    pub item_rels_xml: Vec<u8>,
}

/// Builds `customXml/item1.xml`, `customXml/itemProps1.xml`, and `customXml/_rels/item1.xml.rels`,
/// inheriting `meta.custom_xml_item_id` or `inherited_item_id` on refresh, or deterministically
/// deriving `{GUID}` from `sha256_hex("onedoc:customxml:v2:" + template_id)` on creation.
pub fn build_custom_xml_parts_with_inherited_id(
    meta: &DotxMetadata,
    inherited_item_id: Option<&str>,
) -> Result<BuiltCustomXmlParts, String> {
    if meta.meta_version == 0 || meta.meta_version > ONEDOC_META_VERSION {
        return Err(format!(
            "不支持的模板元数据版本 metaVersion={}",
            meta.meta_version
        ));
    }
    validate_template_payload(meta.skeleton.as_ref(), meta.snippets.as_deref())?;
    super::super::payload_limits::validate_template_headings(
        &meta.profile,
        meta.skeleton.as_ref(),
        meta.snippets.as_deref(),
    )?;
    let profile_json = serde_json::to_string(&meta.profile)
        .map_err(|e| format!("序列化模板 Profile 元数据失败: {e}"))?;
    let mut item_xml = String::new();
    item_xml.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>");
    item_xml.push_str(&format!(
        "<onedocTemplate xmlns=\"{ONEDOC_TEMPLATE_NS}\" metaVersion=\"{}\" sourceKind=\"{}\">",
        meta.meta_version,
        escape_xml_attr(&meta.source_kind)
    ));
    item_xml.push_str(&format!(
        "<templateId>{}</templateId>",
        escape_xml_text(&meta.template_id)
    ));
    item_xml.push_str(&format!(
        "<shellHash>{}</shellHash>",
        escape_xml_text(&meta.shell_hash)
    ));
    item_xml.push_str("<fonts>");
    for font in &meta.fonts {
        item_xml.push_str(&format!("<font name=\"{}\"/>", escape_xml_attr(font)));
    }
    item_xml.push_str("</fonts>");
    item_xml.push_str("<roleMap>");
    let rm = &meta.role_map;
    push_role_tag(&mut item_xml, "title", rm.title.as_deref());
    push_role_tag(&mut item_xml, "subtitle", rm.subtitle.as_deref());
    push_role_tag(&mut item_xml, "h1", rm.h1.as_deref());
    push_role_tag(&mut item_xml, "h2", rm.h2.as_deref());
    push_role_tag(&mut item_xml, "h3", rm.h3.as_deref());
    push_role_tag(&mut item_xml, "h4", rm.h4.as_deref());
    push_role_tag(&mut item_xml, "body", rm.body.as_deref());
    push_role_tag(&mut item_xml, "quote", rm.quote.as_deref());
    push_role_tag(&mut item_xml, "caption", rm.caption.as_deref());
    push_role_tag(&mut item_xml, "table", rm.table.as_deref());
    push_role_tag(&mut item_xml, "tableHeader", rm.table_header.as_deref());
    push_role_tag(&mut item_xml, "tableBody", rm.table_body.as_deref());
    push_role_tag(&mut item_xml, "headerFooter", rm.header_footer.as_deref());
    item_xml.push_str("</roleMap>");
    if let Some(ref aliases) = rm.role_aliases {
        let aliases_json =
            serde_json::to_string(aliases).map_err(|e| format!("序列化角色别名元数据失败: {e}"))?;
        item_xml.push_str(&format!(
            "<roleAliasesJson>{}</roleAliasesJson>",
            escape_xml_text(&aliases_json)
        ));
    }
    if let Some(ref owners) = rm.primary_content_owners {
        let owners_json =
            serde_json::to_string(owners).map_err(|e| format!("序列化内容归属元数据失败: {e}"))?;
        item_xml.push_str(&format!(
            "<primaryContentOwnersJson>{}</primaryContentOwnersJson>",
            escape_xml_text(&owners_json)
        ));
    }
    item_xml.push_str(&format!(
        "<profileJson>{}</profileJson>",
        escape_xml_text(&profile_json)
    ));
    if let Some(ref dn) = meta.double_numbering {
        let dn_json =
            serde_json::to_string(dn).map_err(|e| format!("序列化编号检测元数据失败: {e}"))?;
        item_xml.push_str(&format!(
            "<doubleNumberingJson>{}</doubleNumberingJson>",
            escape_xml_text(&dn_json)
        ));
    }
    if let Some(ref sm) = meta.slot_meta {
        super::super::native_toc::validate(sm)?;
        let sm_json =
            serde_json::to_string(sm).map_err(|e| format!("序列化插槽元数据失败: {e}"))?;
        item_xml.push_str(&format!(
            "<slotMetaJson>{}</slotMetaJson>",
            escape_xml_text(&sm_json)
        ));
    }
    if let Some(ref fields) = meta.fields {
        let fields_json =
            serde_json::to_string(fields).map_err(|e| format!("序列化字段定义失败: {e}"))?;
        item_xml.push_str(&format!(
            "<fieldsJson>{}</fieldsJson>",
            escape_xml_text(&fields_json)
        ));
    }
    if let Some(ref diags) = meta.diagnostics {
        let diags_json =
            serde_json::to_string(diags).map_err(|e| format!("序列化诊断清单失败: {e}"))?;
        item_xml.push_str(&format!(
            "<diagnosticsJson>{}</diagnosticsJson>",
            escape_xml_text(&diags_json)
        ));
    }
    if let Some(ref skeleton) = meta.skeleton {
        let skeleton_json =
            serde_json::to_string(skeleton).map_err(|e| format!("序列化模板初始内容失败: {e}"))?;
        item_xml.push_str(&format!(
            "<skeletonJson>{}</skeletonJson>",
            escape_xml_text(&skeleton_json)
        ));
    }
    if let Some(ref snippets) = meta.snippets {
        let snippets_json =
            serde_json::to_string(snippets).map_err(|e| format!("序列化模板常用内容失败: {e}"))?;
        item_xml.push_str(&format!(
            "<snippetsJson>{}</snippetsJson>",
            escape_xml_text(&snippets_json)
        ));
    }

    let explicit_item_id = meta
        .custom_xml_item_id
        .as_deref()
        .or(inherited_item_id)
        .and_then(normalize_custom_xml_item_id);
    if let Some(ref eid) = explicit_item_id {
        item_xml.push_str(&format!(
            "<customXmlItemId>{}</customXmlItemId>",
            escape_xml_text(eid)
        ));
    }
    item_xml.push_str("</onedocTemplate>");
    let item_xml_bytes = item_xml.into_bytes();
    validate_custom_xml_extension_size(&item_xml_bytes)?;

    let guid = explicit_item_id.unwrap_or_else(|| derive_custom_xml_item_id(&meta.template_id));
    let props_xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"no\"?>\
         <ds:datastoreItem ds:itemID=\"{}\" xmlns:ds=\"{CUSTOM_XML_DS_NS}\">\
         <ds:schemaRefs><ds:schemaRef ds:uri=\"{ONEDOC_TEMPLATE_NS}\"/></ds:schemaRefs>\
         </ds:datastoreItem>",
        escape_xml_attr(&guid)
    );
    let item_rels_xml = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\
        <Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\
        <Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXmlProps\" Target=\"itemProps1.xml\"/>\
        </Relationships>"
        .to_string();

    Ok(BuiltCustomXmlParts {
        item_xml: item_xml_bytes,
        item_props_xml: props_xml.into_bytes(),
        item_rels_xml: item_rels_xml.into_bytes(),
    })
}

pub fn build_custom_xml_parts(meta: &DotxMetadata) -> Result<BuiltCustomXmlParts, String> {
    build_custom_xml_parts_with_inherited_id(meta, None)
}
