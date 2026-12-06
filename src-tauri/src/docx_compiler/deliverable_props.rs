use crate::common::xml::{escape_xml_attr, escape_xml_text};
use crate::template_pkg::xml_meta::{read_doc_props_custom, DocPropsCustomState};
use std::collections::{BTreeMap, HashSet};

const CUSTOM_PROPS_NS: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/custom-properties";
const VT_NS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes";
const ONEDOC_FMTID: &str = "{D5CDD505-2E9C-101B-9397-08002B2CF9AE}";

pub(super) fn is_onedoc_internal_prop(name: &str) -> bool {
    let t = name.trim();
    matches!(
        t,
        "onedocTemplateId" | "onedocShellHash" | "shellHash" | "onedocMetaVersion"
    ) || t.starts_with("onedocMeta")
        || t.starts_with("onedocTemplate")
}

/// Dedicated deliverable `docProps/custom.xml` writer.
/// Merges customer deliverable custom properties onto non-OneDoc foreign properties,
/// actively strips all OneDoc internal identity keys (`onedocTemplateId`, `onedocShellHash`,
/// `shellHash`, `onedocMetaVersion`, `onedocMeta*`), and returns `None` when empty.
pub(super) fn build_deliverable_custom_props_xml(
    existing: &DocPropsCustomState,
    deliverable_props: &BTreeMap<String, String>,
) -> Result<Option<Vec<u8>>, String> {
    let mut kept_foreign = Vec::new();
    let mut used_pids: HashSet<i64> = HashSet::new();
    let mut max_pid = 1i64;

    for prop in &existing.foreign_props {
        if is_onedoc_internal_prop(&prop.name) {
            continue;
        }
        if prop.pid >= 2 && used_pids.insert(prop.pid) {
            max_pid = max_pid.max(prop.pid);
            kept_foreign.push((
                prop.fmtid.clone(),
                Some(prop.pid),
                prop.name.clone(),
                prop.inner_xml.clone(),
            ));
        } else {
            kept_foreign.push((
                prop.fmtid.clone(),
                None,
                prop.name.clone(),
                prop.inner_xml.clone(),
            ));
        }
    }

    let mut alloc_pid = || -> i64 {
        loop {
            max_pid += 1;
            if max_pid >= 2 && used_pids.insert(max_pid) {
                return max_pid;
            }
        }
    };

    let mut emitted_keys: HashSet<String> = HashSet::new();
    let mut prop_tags: Vec<String> = Vec::new();
    for (fmtid, pid_opt, name, inner_xml) in kept_foreign {
        let pid = pid_opt.unwrap_or_else(&mut alloc_pid);
        let final_inner = if let Some(override_val) = deliverable_props.get(&name) {
            emitted_keys.insert(name.clone());
            format!("<vt:lpwstr>{}</vt:lpwstr>", escape_xml_text(override_val))
        } else {
            inner_xml
        };
        prop_tags.push(format!(
            "<property fmtid=\"{}\" pid=\"{pid}\" name=\"{}\">{}</property>",
            escape_xml_attr(&fmtid),
            escape_xml_attr(&name),
            final_inner
        ));
    }
    for (key, val) in deliverable_props {
        if is_onedoc_internal_prop(key) || emitted_keys.contains(key) {
            continue;
        }
        let pid = alloc_pid();
        prop_tags.push(format!(
            "<property fmtid=\"{ONEDOC_FMTID}\" pid=\"{pid}\" name=\"{}\"><vt:lpwstr>{}</vt:lpwstr></property>",
            escape_xml_attr(key),
            escape_xml_text(val)
        ));
    }
    if prop_tags.is_empty() {
        return Ok(None);
    }

    let mut xml = String::new();
    xml.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>");
    xml.push_str(&format!(
        "<Properties xmlns=\"{CUSTOM_PROPS_NS}\" xmlns:vt=\"{VT_NS}\">"
    ));
    for tag in prop_tags {
        xml.push_str(&tag);
    }
    xml.push_str("</Properties>");
    Ok(Some(xml.into_bytes()))
}

pub(crate) fn sanitize_deliverable_custom_props_bytes(
    raw_bytes: &[u8],
) -> Result<Option<Vec<u8>>, String> {
    let xml = std::str::from_utf8(raw_bytes)
        .map_err(|_| "docProps/custom.xml 不是合法 UTF-8".to_string())?;
    let state = read_doc_props_custom(xml);
    build_deliverable_custom_props_xml(&state, &BTreeMap::new())
}
