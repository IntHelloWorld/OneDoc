use super::body_emitter::BodyFragment;
use super::numbering_xml::build_numbering_xml;
use super::sections::{prepare_section_headers_footers, SectionHeaderFooterRefs};
use super::style_builder::build_styles_xml;
use crate::models::StyleProfile;
use crate::ooxml::spec::{
    CT_DOCUMENT, CT_FOOTER, CT_HEADER, CT_NUMBERING, CT_RELATIONSHIPS, CT_SETTINGS, CT_STYLES,
    PKG_CONTENT_TYPES_NS, PKG_RELS_NS, REL_FOOTER, REL_HEADER, REL_IMAGE, REL_NUMBERING,
    REL_OFFICE_DOCUMENT, REL_SETTINGS, REL_STYLES, W_NS,
};
use crate::ooxml::xml_writer::{
    end_el, finish_writer, new_writer, start_el, write_empty, write_xml_decl,
};
use std::collections::{BTreeMap, HashMap};

/// Tracks OPC relationships, content-type overrides, deduplicated headers/footers, and extra entries.
pub(super) struct PackageManifest {
    rels: Vec<(String, String, String)>,
    part_overrides: Vec<(String, String)>,
    image_exts: BTreeMap<String, String>,
    pub(super) extra_entries: Vec<(String, Vec<u8>)>,
    header_cache: HashMap<Vec<u8>, String>,
    footer_cache: HashMap<Vec<u8>, String>,
    next_rid: usize,
    next_header_num: usize,
    next_footer_num: usize,
    next_image_num: usize,
}

impl PackageManifest {
    pub(super) fn new() -> Self {
        Self {
            rels: vec![
                (
                    "rId1".to_string(),
                    REL_STYLES.to_string(),
                    "styles.xml".to_string(),
                ),
                (
                    "rId2".to_string(),
                    REL_NUMBERING.to_string(),
                    "numbering.xml".to_string(),
                ),
            ],
            part_overrides: vec![
                ("/word/document.xml".to_string(), CT_DOCUMENT.to_string()),
                ("/word/styles.xml".to_string(), CT_STYLES.to_string()),
                ("/word/numbering.xml".to_string(), CT_NUMBERING.to_string()),
            ],
            image_exts: BTreeMap::new(),
            extra_entries: Vec::new(),
            header_cache: HashMap::new(),
            footer_cache: HashMap::new(),
            next_rid: 3,
            next_header_num: 1,
            next_footer_num: 1,
            next_image_num: 1,
        }
    }

    fn alloc_rid(&mut self) -> String {
        let rid = format!("rId{}", self.next_rid);
        self.next_rid += 1;
        rid
    }

    pub(super) fn add_header(&mut self, xml: Vec<u8>) -> String {
        if let Some(existing_rid) = self.header_cache.get(&xml) {
            return existing_rid.clone();
        }
        let num = self.next_header_num;
        self.next_header_num += 1;
        let filename = format!("header{}.xml", num);
        let part_name = format!("/word/{}", filename);
        let zip_path = format!("word/{}", filename);
        let rid = self.alloc_rid();
        self.rels
            .push((rid.clone(), REL_HEADER.to_string(), filename));
        self.part_overrides.push((part_name, CT_HEADER.to_string()));
        self.extra_entries.push((zip_path, xml.clone()));
        self.header_cache.insert(xml, rid.clone());
        rid
    }

    pub(super) fn add_footer(&mut self, xml: Vec<u8>) -> String {
        if let Some(existing_rid) = self.footer_cache.get(&xml) {
            return existing_rid.clone();
        }
        let num = self.next_footer_num;
        self.next_footer_num += 1;
        let filename = format!("footer{}.xml", num);
        let part_name = format!("/word/{}", filename);
        let zip_path = format!("word/{}", filename);
        let rid = self.alloc_rid();
        self.rels
            .push((rid.clone(), REL_FOOTER.to_string(), filename));
        self.part_overrides.push((part_name, CT_FOOTER.to_string()));
        self.extra_entries.push((zip_path, xml.clone()));
        self.footer_cache.insert(xml, rid.clone());
        rid
    }

    pub(super) fn add_image(&mut self, bytes: Vec<u8>, ext: &str, mime: &str) -> (String, String) {
        let num = self.next_image_num;
        self.next_image_num += 1;
        let filename = format!("image{}.{}", num, ext);
        let target = format!("media/{}", filename);
        let zip_path = format!("word/{}", target);
        let rid = self.alloc_rid();
        self.image_exts
            .entry(ext.to_string())
            .or_insert_with(|| mime.to_string());
        self.rels.push((rid.clone(), REL_IMAGE.to_string(), target));
        self.extra_entries.push((zip_path, bytes));
        (rid, filename)
    }

    pub(super) fn add_settings(&mut self, xml: Vec<u8>) {
        let rid = self.alloc_rid();
        self.rels
            .push((rid, REL_SETTINGS.to_string(), "settings.xml".to_string()));
        self.part_overrides
            .push(("/word/settings.xml".to_string(), CT_SETTINGS.to_string()));
        self.extra_entries
            .push(("word/settings.xml".to_string(), xml));
    }
}

/// Built-in template shell synthesized from `StyleProfile` and `BodyFragment` section/list needs.
pub(super) struct ShellPackage {
    pub(super) manifest: PackageManifest,
    pub(super) styles_xml: Vec<u8>,
    pub(super) numbering_xml: Vec<u8>,
    pub(super) section_hf_refs: Vec<SectionHeaderFooterRefs>,
}

/// Synthesizes the built-in OOXML shell (`styles.xml`, `numbering.xml`, headers/footers, settings, manifest).
pub(super) fn build_builtin_shell(
    style: &StyleProfile,
    body: &BodyFragment,
) -> Result<ShellPackage, String> {
    let mut manifest = PackageManifest::new();

    // Prepare section header/footer parts upfront so Section 0 gets header1.xml (rId3) and footer1.xml (rId4)
    let mut section_hf_refs = Vec::with_capacity(body.sections.len());
    for (s_idx, sec) in body.sections.iter().enumerate() {
        section_hf_refs.push(prepare_section_headers_footers(
            style,
            &mut manifest,
            &sec.cfg,
            s_idx,
        )?);
    }

    let has_even_odd = style.header_footer.different_odd_even.unwrap_or(false);
    if body.has_toc || has_even_odd {
        manifest.add_settings(build_settings_xml(body.has_toc, has_even_odd)?);
    }

    let styles_xml = build_styles_xml(style)?;
    let numbering_xml = build_numbering_xml(&style.typography.body, body.ordered_list_count)?;

    Ok(ShellPackage {
        manifest,
        styles_xml,
        numbering_xml,
        section_hf_refs,
    })
}

pub(super) fn build_content_types(manifest: &PackageManifest) -> Result<Vec<u8>, String> {
    let mut w = new_writer();
    write_xml_decl(&mut w)?;
    start_el(&mut w, "Types", &[("xmlns", PKG_CONTENT_TYPES_NS)])?;
    write_empty(
        &mut w,
        "Default",
        &[("Extension", "rels"), ("ContentType", CT_RELATIONSHIPS)],
    )?;
    write_empty(
        &mut w,
        "Default",
        &[("Extension", "xml"), ("ContentType", "application/xml")],
    )?;
    for (ext, mime) in &manifest.image_exts {
        write_empty(
            &mut w,
            "Default",
            &[("Extension", ext.as_str()), ("ContentType", mime.as_str())],
        )?;
    }
    for (part_name, content_type) in &manifest.part_overrides {
        write_empty(
            &mut w,
            "Override",
            &[
                ("PartName", part_name.as_str()),
                ("ContentType", content_type.as_str()),
            ],
        )?;
    }
    end_el(&mut w, "Types")?;
    finish_writer(w)
}

pub(super) fn build_root_rels() -> Result<Vec<u8>, String> {
    let mut w = new_writer();
    write_xml_decl(&mut w)?;
    start_el(&mut w, "Relationships", &[("xmlns", PKG_RELS_NS)])?;
    write_empty(
        &mut w,
        "Relationship",
        &[
            ("Id", "rId1"),
            ("Type", REL_OFFICE_DOCUMENT),
            ("Target", "word/document.xml"),
        ],
    )?;
    end_el(&mut w, "Relationships")?;
    finish_writer(w)
}

pub(super) fn build_document_rels(manifest: &PackageManifest) -> Result<Vec<u8>, String> {
    let mut w = new_writer();
    write_xml_decl(&mut w)?;
    start_el(&mut w, "Relationships", &[("xmlns", PKG_RELS_NS)])?;
    for (id, rel_type, target) in &manifest.rels {
        write_empty(
            &mut w,
            "Relationship",
            &[
                ("Id", id.as_str()),
                ("Type", rel_type.as_str()),
                ("Target", target.as_str()),
            ],
        )?;
    }
    end_el(&mut w, "Relationships")?;
    finish_writer(w)
}

pub(super) fn build_settings_xml(
    update_fields: bool,
    even_and_odd_headers: bool,
) -> Result<Vec<u8>, String> {
    let mut w = new_writer();
    write_xml_decl(&mut w)?;
    start_el(&mut w, "w:settings", &[("xmlns:w", W_NS)])?;
    if even_and_odd_headers {
        write_empty(&mut w, "w:evenAndOddHeaders", &[])?;
    }
    if update_fields {
        write_empty(&mut w, "w:updateFields", &[("w:val", "true")])?;
    }
    end_el(&mut w, "w:settings")?;
    finish_writer(w)
}
