use super::redline_part_rels::{
    build_redline_root_rels, copy_part_rels_and_media, is_custom_xml_rel, parse_rels,
    part_and_rels_match, serialize_rels, PartRelsCopyCtx, RelsEntry,
};
use crate::common::xml::{attr_val, local_name_bytes};
use crate::common::zip_guard::SafeZipEntry;
use crate::ooxml::spec::{
    CT_CUSTOM_PROPS, CT_SETTINGS, PKG_CONTENT_TYPES_NS, REL_NUMBERING, REL_SETTINGS, REL_STYLES,
    W_NS,
};
use crate::ooxml::xml_writer::{
    end_el, finish_writer, new_writer, start_el, write_empty, write_xml_decl,
};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

struct ContentTypes {
    defaults: Vec<(String, String)>,
    overrides: Vec<(String, String)>,
}

pub(super) struct RedlinePackageUnion {
    pub(super) prop_rid_map: HashMap<String, String>,
    base_entries: Vec<SafeZipEntry>,
    updated_parts: HashMap<String, Vec<u8>>,
    added_parts: Vec<(String, Vec<u8>)>,
    removed_base_parts: HashSet<String>,
    merged_rels_xml: Vec<u8>,
    merged_ct_xml: Vec<u8>,
}

fn write_added_and_document(
    zip_out: &mut ZipWriter<Cursor<Vec<u8>>>,
    added_parts: &[(String, Vec<u8>)],
    body_out: &[u8],
    opts: SimpleFileOptions,
) -> Result<(), String> {
    for (added_name, added_bytes) in added_parts {
        zip_out
            .start_file(added_name, opts)
            .map_err(|e| e.to_string())?;
        zip_out.write_all(added_bytes).map_err(|e| e.to_string())?;
    }
    zip_out
        .start_file("word/document.xml", opts)
        .map_err(|e| e.to_string())?;
    zip_out.write_all(body_out).map_err(|e| e.to_string())
}

impl RedlinePackageUnion {
    /// Writes all merged ZIP entries (`base ∪ proposed`) with `body_out` as `word/document.xml`.
    pub(super) fn write_zip(self, body_out: &[u8]) -> Result<Vec<u8>, String> {
        let out_buf = Cursor::new(Vec::new());
        let mut zip_out = ZipWriter::new(out_buf);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

        let mut wrote_doc_xml = false;
        for entry in self.base_entries {
            if entry.name.to_ascii_lowercase().starts_with("customxml/")
                || self.removed_base_parts.contains(&entry.name)
            {
                continue;
            }
            if entry.is_dir {
                zip_out
                    .add_directory(&entry.name, opts)
                    .map_err(|e| e.to_string())?;
                continue;
            }
            if entry.name == "word/document.xml" {
                write_added_and_document(&mut zip_out, &self.added_parts, body_out, opts)?;
                wrote_doc_xml = true;
                continue;
            }
            zip_out
                .start_file(&entry.name, opts)
                .map_err(|e| e.to_string())?;
            if entry.name == "[Content_Types].xml" {
                zip_out
                    .write_all(&self.merged_ct_xml)
                    .map_err(|e| e.to_string())?;
            } else if entry.name == "word/_rels/document.xml.rels" {
                zip_out
                    .write_all(&self.merged_rels_xml)
                    .map_err(|e| e.to_string())?;
            } else if let Some(updated) = self.updated_parts.get(&entry.name) {
                zip_out.write_all(updated).map_err(|e| e.to_string())?;
            } else {
                zip_out.write_all(&entry.bytes).map_err(|e| e.to_string())?;
            }
        }

        if !wrote_doc_xml {
            write_added_and_document(&mut zip_out, &self.added_parts, body_out, opts)?;
        }

        Ok(zip_out.finish().map_err(|e| e.to_string())?.into_inner())
    }
}

fn parse_content_types(xml: &str) -> Result<ContentTypes, String> {
    let mut reader = Reader::from_str(xml);
    let mut defaults = Vec::new();
    let mut overrides = Vec::new();
    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                let qn = e.name();
                let local = local_name_bytes(qn.as_ref());
                if local == b"Default" {
                    if let (Some(ext), Some(ct)) =
                        (attr_val(e, "Extension"), attr_val(e, "ContentType"))
                    {
                        defaults.push((ext, ct));
                    }
                } else if local == b"Override" {
                    if let (Some(pn), Some(ct)) =
                        (attr_val(e, "PartName"), attr_val(e, "ContentType"))
                    {
                        overrides.push((pn, ct));
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("解析 [Content_Types].xml 失败: {e}")),
            _ => {}
        }
    }
    Ok(ContentTypes {
        defaults,
        overrides,
    })
}

fn serialize_content_types(ct: &ContentTypes) -> Result<Vec<u8>, String> {
    let mut w = new_writer();
    write_xml_decl(&mut w)?;
    start_el(&mut w, "Types", &[("xmlns", PKG_CONTENT_TYPES_NS)])?;
    for (ext, ctype) in &ct.defaults {
        write_empty(
            &mut w,
            "Default",
            &[("Extension", ext.as_str()), ("ContentType", ctype.as_str())],
        )?;
    }
    for (part_name, ctype) in &ct.overrides {
        write_empty(
            &mut w,
            "Override",
            &[
                ("PartName", part_name.as_str()),
                ("ContentType", ctype.as_str()),
            ],
        )?;
    }
    end_el(&mut w, "Types")?;
    finish_writer(w)
}

fn parse_settings_flags(bytes: &[u8]) -> (bool, bool) {
    let Ok(xml) = std::str::from_utf8(bytes) else {
        return (false, false);
    };
    let mut reader = Reader::from_str(xml);
    let mut even_odd = false;
    let mut update_fields = false;
    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                let qn = e.name();
                match local_name_bytes(qn.as_ref()) {
                    b"evenAndOddHeaders" => even_odd = true,
                    b"updateFields" => {
                        let val = attr_val(e, "w:val");
                        if val.as_deref() != Some("false") && val.as_deref() != Some("0") {
                            update_fields = true;
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    (even_odd, update_fields)
}

fn merge_settings_xml(base_bytes: &[u8], prop_bytes: &[u8]) -> Result<Vec<u8>, String> {
    if base_bytes == prop_bytes {
        return Ok(base_bytes.to_vec());
    }
    let (b_even, b_upd) = parse_settings_flags(base_bytes);
    let (p_even, p_upd) = parse_settings_flags(prop_bytes);
    let mut w = new_writer();
    write_xml_decl(&mut w)?;
    start_el(&mut w, "w:settings", &[("xmlns:w", W_NS)])?;
    if b_even || p_even {
        write_empty(&mut w, "w:evenAndOddHeaders", &[])?;
    }
    if b_upd || p_upd {
        write_empty(&mut w, "w:updateFields", &[("w:val", "true")])?;
    }
    end_el(&mut w, "w:settings")?;
    finish_writer(w)
}

fn parse_rid_num(rid: &str) -> Option<u64> {
    rid.strip_prefix("rId")?.parse::<u64>().ok()
}

fn alloc_rid(used_rids: &mut HashSet<String>, next_rid_num: &mut u64, preferred: &str) -> String {
    if !used_rids.contains(preferred) {
        used_rids.insert(preferred.to_string());
        return preferred.to_string();
    }
    loop {
        let candidate = format!("rId{}", *next_rid_num);
        *next_rid_num += 1;
        if !used_rids.contains(&candidate) {
            used_rids.insert(candidate.clone());
            return candidate;
        }
    }
}

pub(super) fn allocate_unique_zip_target(
    rel_target: &str,
    existing_paths: &HashSet<String>,
) -> String {
    let normalized = rel_target.trim_start_matches('/');
    let initial_zip = format!("word/{normalized}");
    if !existing_paths.contains(&initial_zip) {
        return normalized.to_string();
    }

    let (dir, filename) = match normalized.rfind('/') {
        Some(pos) => (&normalized[..=pos], &normalized[pos + 1..]),
        None => ("", normalized),
    };
    let (stem, ext) = match filename.rfind('.') {
        Some(pos) => (&filename[..pos], &filename[pos..]),
        None => (filename, ""),
    };
    let alpha_stem = stem.trim_end_matches(|c: char| c.is_ascii_digit());
    let base_prefix = if alpha_stem.is_empty() {
        stem
    } else {
        alpha_stem
    };

    let mut idx = 1usize;
    loop {
        let candidate_rel = if alpha_stem.len() < stem.len() {
            format!("{dir}{base_prefix}{idx}{ext}")
        } else {
            format!("{dir}{stem}_{idx}{ext}")
        };
        if !existing_paths.contains(&format!("word/{candidate_rel}")) {
            return candidate_rel;
        }
        idx += 1;
    }
}

fn read_entry_str<'a>(
    entries: &'a [SafeZipEntry],
    name: &str,
    label: &str,
) -> Result<&'a str, String> {
    let bytes = entries
        .iter()
        .find(|e| !e.is_dir && e.name == name)
        .map(|e| e.bytes.as_slice())
        .ok_or_else(|| format!("{label} 缺少 {name}"))?;
    std::str::from_utf8(bytes).map_err(|e| format!("读取 {label} {name} 失败: {e}"))
}

/// Unions `base` and `proposed` non-`document.xml` OPC parts and builds a collision-safe `rId` map.
pub(super) fn prepare_redline_package_union(
    base_entries: Vec<SafeZipEntry>,
    prop_entries: &[SafeZipEntry],
    sanitized_custom: Option<Vec<u8>>,
) -> Result<RedlinePackageUnion, String> {
    let base_rels = parse_rels(
        read_entry_str(&base_entries, "word/_rels/document.xml.rels", "基准 .docx")?,
        "word/_rels/document.xml.rels",
    )?;
    let prop_rels = parse_rels(
        read_entry_str(prop_entries, "word/_rels/document.xml.rels", "修订版 .docx")?,
        "word/_rels/document.xml.rels",
    )?;
    let base_ct = parse_content_types(read_entry_str(
        &base_entries,
        "[Content_Types].xml",
        "基准 .docx",
    )?)?;
    let prop_ct = parse_content_types(read_entry_str(
        prop_entries,
        "[Content_Types].xml",
        "修订版 .docx",
    )?)?;

    let mut base_bytes_by_name: HashMap<String, Vec<u8>> = HashMap::new();
    let mut existing_zip_paths: HashSet<String> = HashSet::new();
    for e in &base_entries {
        if !e.is_dir {
            existing_zip_paths.insert(e.name.clone());
            base_bytes_by_name.insert(e.name.clone(), e.bytes.clone());
        }
    }
    let prop_bytes_by_name: HashMap<&str, &[u8]> = prop_entries
        .iter()
        .filter(|e| !e.is_dir)
        .map(|e| (e.name.as_str(), e.bytes.as_slice()))
        .collect();

    let mut merged_ct = base_ct;
    merged_ct.overrides.retain(|(pn, _)| {
        let lower = pn.to_ascii_lowercase();
        !lower.starts_with("/customxml/") && lower != "/docprops/custom.xml"
    });
    let mut seen_exts: HashSet<String> = merged_ct
        .defaults
        .iter()
        .map(|(ext, _)| ext.clone())
        .collect();
    for (ext, ctype) in &prop_ct.defaults {
        if seen_exts.insert(ext.clone()) {
            merged_ct.defaults.push((ext.clone(), ctype.clone()));
        }
    }
    let mut seen_overrides: HashSet<String> = merged_ct
        .overrides
        .iter()
        .map(|(pn, _)| pn.clone())
        .collect();
    let prop_override_map: HashMap<String, String> = prop_ct.overrides.into_iter().collect();

    let mut merged_rels: Vec<RelsEntry> = base_rels
        .into_iter()
        .filter(|r| !is_custom_xml_rel(&r.rel_type, &r.target))
        .collect();
    let mut used_rids: HashSet<String> = merged_rels.iter().map(|r| r.id.clone()).collect();
    let mut next_rid_num = merged_rels
        .iter()
        .filter_map(|r| parse_rid_num(&r.id))
        .max()
        .unwrap_or(0)
        + 1;

    let mut updated_parts: HashMap<String, Vec<u8>> = HashMap::new();
    let mut added_parts: Vec<(String, Vec<u8>)> = Vec::new();
    let mut prop_rid_map: HashMap<String, String> = HashMap::new();
    let mut visited_part_sources: HashSet<String> = HashSet::new();

    for p_rel in prop_rels {
        if is_custom_xml_rel(&p_rel.rel_type, &p_rel.target) {
            continue;
        }
        if p_rel.target_mode.as_deref() == Some("External") {
            if let Some(existing) = merged_rels.iter().find(|r| {
                r.rel_type == p_rel.rel_type
                    && r.target == p_rel.target
                    && r.target_mode == p_rel.target_mode
            }) {
                prop_rid_map.insert(p_rel.id, existing.id.clone());
            } else {
                let new_rid = alloc_rid(&mut used_rids, &mut next_rid_num, &p_rel.id);
                prop_rid_map.insert(p_rel.id, new_rid.clone());
                merged_rels.push(RelsEntry {
                    id: new_rid,
                    rel_type: p_rel.rel_type,
                    target: p_rel.target,
                    target_mode: p_rel.target_mode,
                });
            }
            continue;
        }

        let p_norm_target = p_rel.target.trim_start_matches('/');
        let p_zip_path = format!("word/{p_norm_target}");
        let Some(&p_bytes) = prop_bytes_by_name.get(p_zip_path.as_str()) else {
            continue;
        };

        if p_rel.rel_type == REL_STYLES {
            if let Some(b_rel) = merged_rels.iter().find(|r| r.rel_type == REL_STYLES) {
                prop_rid_map.insert(p_rel.id, b_rel.id.clone());
                continue;
            }
        }

        if p_rel.rel_type == REL_NUMBERING {
            if let Some(b_rel) = merged_rels.iter().find(|r| r.rel_type == REL_NUMBERING) {
                let b_zip_path = format!("word/{}", b_rel.target.trim_start_matches('/'));
                if let Some(b_bytes) = base_bytes_by_name.get(&b_zip_path) {
                    if p_bytes.len() > b_bytes.len() {
                        updated_parts.insert(b_zip_path.clone(), p_bytes.to_vec());
                        base_bytes_by_name.insert(b_zip_path, p_bytes.to_vec());
                    }
                }
                prop_rid_map.insert(p_rel.id, b_rel.id.clone());
                continue;
            }
        }

        if p_rel.rel_type == REL_SETTINGS {
            if let Some(b_rel) = merged_rels.iter().find(|r| r.rel_type == REL_SETTINGS) {
                let b_zip_path = format!("word/{}", b_rel.target.trim_start_matches('/'));
                if let Some(b_bytes) = base_bytes_by_name.get(&b_zip_path) {
                    let merged_settings = merge_settings_xml(b_bytes, p_bytes)?;
                    updated_parts.insert(b_zip_path.clone(), merged_settings.clone());
                    base_bytes_by_name.insert(b_zip_path, merged_settings);
                }
                prop_rid_map.insert(p_rel.id, b_rel.id.clone());
                continue;
            }
        }

        // Reuse existing identical part (including its part rels and referenced media) when matching.
        if let Some(existing) = merged_rels.iter().find(|r| {
            let b_zip_path = format!("word/{}", r.target.trim_start_matches('/'));
            r.rel_type == p_rel.rel_type
                && part_and_rels_match(
                    &b_zip_path,
                    &p_zip_path,
                    p_bytes,
                    &base_bytes_by_name,
                    &prop_bytes_by_name,
                )
        }) {
            prop_rid_map.insert(p_rel.id, existing.id.clone());
            continue;
        }

        let new_target = allocate_unique_zip_target(p_norm_target, &existing_zip_paths);
        let new_zip_path = format!("word/{new_target}");
        let new_rid = alloc_rid(&mut used_rids, &mut next_rid_num, &p_rel.id);

        existing_zip_paths.insert(new_zip_path.clone());
        base_bytes_by_name.insert(new_zip_path.clone(), p_bytes.to_vec());
        added_parts.push((new_zip_path.clone(), p_bytes.to_vec()));
        merged_rels.push(RelsEntry {
            id: new_rid.clone(),
            rel_type: p_rel.rel_type.clone(),
            target: new_target.clone(),
            target_mode: None,
        });

        let old_part_name = format!("/word/{p_norm_target}");
        let new_part_name = format!("/word/{new_target}");
        if let Some(ctype) = prop_override_map
            .get(&old_part_name)
            .cloned()
            .or_else(|| (p_rel.rel_type == REL_SETTINGS).then(|| CT_SETTINGS.to_string()))
        {
            if seen_overrides.insert(new_part_name.clone()) {
                merged_ct.overrides.push((new_part_name, ctype));
            }
        }

        copy_part_rels_and_media(
            &p_zip_path,
            &new_zip_path,
            &mut PartRelsCopyCtx {
                existing_zip_paths: &mut existing_zip_paths,
                base_bytes_by_name: &mut base_bytes_by_name,
                prop_bytes_by_name: &prop_bytes_by_name,
                prop_override_map: &prop_override_map,
                seen_overrides: &mut seen_overrides,
                merged_ct_overrides: &mut merged_ct.overrides,
                added_parts: &mut added_parts,
                visited_sources: &mut visited_part_sources,
            },
        )?;

        prop_rid_map.insert(p_rel.id, new_rid);
    }

    let has_custom_props = sanitized_custom.is_some();
    let mut removed_base_parts: HashSet<String> = HashSet::new();
    if let Some(custom_bytes) = sanitized_custom {
        if base_bytes_by_name.contains_key("docProps/custom.xml") {
            updated_parts.insert("docProps/custom.xml".to_string(), custom_bytes);
        } else {
            existing_zip_paths.insert("docProps/custom.xml".to_string());
            added_parts.push(("docProps/custom.xml".to_string(), custom_bytes));
        }
        if seen_overrides.insert("/docProps/custom.xml".to_string()) {
            merged_ct.overrides.push((
                "/docProps/custom.xml".to_string(),
                CT_CUSTOM_PROPS.to_string(),
            ));
        }
    } else if base_bytes_by_name.contains_key("docProps/custom.xml") {
        removed_base_parts.insert("docProps/custom.xml".to_string());
    }

    let base_root_rels = base_bytes_by_name.get("_rels/.rels").map(|v| v.as_slice());
    let root_rels_bytes = build_redline_root_rels(base_root_rels, has_custom_props)?;
    if base_bytes_by_name.contains_key("_rels/.rels") {
        updated_parts.insert("_rels/.rels".to_string(), root_rels_bytes);
    } else {
        added_parts.push(("_rels/.rels".to_string(), root_rels_bytes));
    }

    let merged_rels_xml = serialize_rels(&merged_rels)?;
    let merged_ct_xml = serialize_content_types(&merged_ct)?;

    Ok(RedlinePackageUnion {
        prop_rid_map,
        base_entries,
        updated_parts,
        added_parts,
        removed_base_parts,
        merged_rels_xml,
        merged_ct_xml,
    })
}
