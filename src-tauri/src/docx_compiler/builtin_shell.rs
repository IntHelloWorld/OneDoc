use super::body_emitter::BodyFragment;
use super::numbering_xml::build_numbering_xml;
use super::sections::{
    compute_section_geometry, prepare_section_headers_footers, write_sect_pr, SectionConfig,
    SectionHeaderFooterRefs,
};
use super::style_builder::build_styles_xml;
use crate::common::text::contains_cjk;
use crate::models::{FieldCacheHints, StyleProfile};
use crate::ooxml::color::clean_hex;
use crate::ooxml::spec::{
    A_NS, CT_DOCUMENT, CT_FONT_TABLE, CT_FOOTER, CT_HEADER, CT_NUMBERING, CT_RELATIONSHIPS,
    CT_SETTINGS, CT_STYLES, CT_THEME, PKG_CONTENT_TYPES_NS, PKG_RELS_NS, REL_FONT_TABLE,
    REL_FOOTER, REL_HEADER, REL_IMAGE, REL_NUMBERING, REL_OFFICE_DOCUMENT, REL_SETTINGS,
    REL_STYLES, REL_THEME, W_NS,
};
use crate::ooxml::xml_writer::{
    end_el, finish_writer, new_writer, start_el, write_empty, write_xml_decl,
};
use crate::template_pkg::{build_builtin_dotx_from_parts, BuiltinShellSeed};
use std::collections::{BTreeMap, BTreeSet, HashMap};

/// Tracks OPC relationships, content-type overrides, deduplicated headers/footers, and extra entries.
pub(super) struct PackageManifest {
    pub(super) rels: Vec<(String, String, String)>,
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

    pub(super) fn add_theme(&mut self, xml: Vec<u8>) {
        let rid = self.alloc_rid();
        self.rels
            .push((rid, REL_THEME.to_string(), "theme/theme1.xml".to_string()));
        self.part_overrides
            .push(("/word/theme/theme1.xml".to_string(), CT_THEME.to_string()));
        self.extra_entries
            .push(("word/theme/theme1.xml".to_string(), xml));
    }

    pub(super) fn add_font_table(&mut self, xml: Vec<u8>) {
        let rid = self.alloc_rid();
        self.rels
            .push((rid, REL_FONT_TABLE.to_string(), "fontTable.xml".to_string()));
        self.part_overrides
            .push(("/word/fontTable.xml".to_string(), CT_FONT_TABLE.to_string()));
        self.extra_entries
            .push(("word/fontTable.xml".to_string(), xml));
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
    field_cache_hints: Option<&FieldCacheHints>,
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
    let converged = field_cache_hints.is_some_and(|h| h.converged);
    let need_update_fields = body.has_toc && !converged;
    manifest.add_settings(build_settings_xml(need_update_fields, has_even_odd)?);
    manifest.add_theme(build_theme_xml(style)?);
    manifest.add_font_table(build_font_table_xml(style)?);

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
    start_el(&mut w, "w:compat", &[])?;
    write_empty(
        &mut w,
        "w:compatSetting",
        &[
            ("w:name", "compatibilityMode"),
            (
                "w:uri",
                "http://schemas.microsoft.com/office/word/2013/wordml",
            ),
            ("w:val", "15"),
        ],
    )?;
    end_el(&mut w, "w:compat")?;
    end_el(&mut w, "w:settings")?;
    finish_writer(w)
}

fn write_theme_color_slot(
    w: &mut quick_xml::Writer<std::io::Cursor<Vec<u8>>>,
    slot: &str,
    hex: &str,
) -> Result<(), String> {
    start_el(w, slot, &[])?;
    write_empty(w, "a:srgbClr", &[("val", hex)])?;
    end_el(w, slot)
}

pub(super) fn build_theme_xml(style: &StyleProfile) -> Result<Vec<u8>, String> {
    let c = &style.colors;
    let color_slots = [
        ("a:dk1", "000000".to_string()),
        ("a:lt1", "FFFFFF".to_string()),
        ("a:dk2", clean_hex(&c.text, "1E293B")),
        ("a:lt2", clean_hex(&c.callout_bg, "F8FAFC")),
        ("a:accent1", clean_hex(&c.primary, "1D4ED8")),
        ("a:accent2", clean_hex(&c.accent, "2563EB")),
        ("a:accent3", clean_hex(&c.muted, "64748B")),
        ("a:accent4", clean_hex(&c.border, "CBD5E1")),
        ("a:accent5", clean_hex(&c.table_header_bg, "1E3A8A")),
        ("a:accent6", clean_hex(&c.table_zebra_bg, "F8FAFC")),
        ("a:hlink", "0563C1".to_string()),
        ("a:folHlink", "954F72".to_string()),
    ];

    let mut w = new_writer();
    write_xml_decl(&mut w)?;
    start_el(
        &mut w,
        "a:theme",
        &[("xmlns:a", A_NS), ("name", "OneDoc Theme")],
    )?;
    start_el(&mut w, "a:themeElements", &[])?;

    start_el(&mut w, "a:clrScheme", &[("name", "OneDoc")])?;
    for (slot, hex) in &color_slots {
        write_theme_color_slot(&mut w, slot, hex)?;
    }
    end_el(&mut w, "a:clrScheme")?;

    start_el(&mut w, "a:fontScheme", &[("name", "OneDoc")])?;
    for (tag, spec) in [
        ("a:majorFont", &style.typography.h1),
        ("a:minorFont", &style.typography.body),
    ] {
        start_el(&mut w, tag, &[])?;
        write_empty(&mut w, "a:latin", &[("typeface", &spec.font_en)])?;
        write_empty(&mut w, "a:ea", &[("typeface", "")])?;
        write_empty(&mut w, "a:cs", &[("typeface", "")])?;
        write_empty(
            &mut w,
            "a:font",
            &[("script", "Hans"), ("typeface", &spec.font_zh)],
        )?;
        end_el(&mut w, tag)?;
    }
    end_el(&mut w, "a:fontScheme")?;

    start_el(&mut w, "a:fmtScheme", &[("name", "OneDoc")])?;
    start_el(&mut w, "a:fillStyleLst", &[])?;
    for _ in 0..3 {
        start_el(&mut w, "a:solidFill", &[])?;
        write_empty(&mut w, "a:schemeClr", &[("val", "phClr")])?;
        end_el(&mut w, "a:solidFill")?;
    }
    end_el(&mut w, "a:fillStyleLst")?;
    start_el(&mut w, "a:lnStyleLst", &[])?;
    for width in ["6350", "12700", "19050"] {
        start_el(
            &mut w,
            "a:ln",
            &[
                ("w", width),
                ("cap", "flat"),
                ("cmpd", "sng"),
                ("algn", "ctr"),
            ],
        )?;
        start_el(&mut w, "a:solidFill", &[])?;
        write_empty(&mut w, "a:schemeClr", &[("val", "phClr")])?;
        end_el(&mut w, "a:solidFill")?;
        end_el(&mut w, "a:ln")?;
    }
    end_el(&mut w, "a:lnStyleLst")?;
    start_el(&mut w, "a:effectStyleLst", &[])?;
    for _ in 0..3 {
        start_el(&mut w, "a:effectStyle", &[])?;
        write_empty(&mut w, "a:effectLst", &[])?;
        end_el(&mut w, "a:effectStyle")?;
    }
    end_el(&mut w, "a:effectStyleLst")?;
    start_el(&mut w, "a:bgFillStyleLst", &[])?;
    for _ in 0..3 {
        start_el(&mut w, "a:solidFill", &[])?;
        write_empty(&mut w, "a:schemeClr", &[("val", "phClr")])?;
        end_el(&mut w, "a:solidFill")?;
    }
    end_el(&mut w, "a:bgFillStyleLst")?;
    end_el(&mut w, "a:fmtScheme")?;

    end_el(&mut w, "a:themeElements")?;
    end_el(&mut w, "a:theme")?;
    finish_writer(w)
}

pub(super) fn collect_profile_fonts(style: &StyleProfile) -> BTreeSet<String> {
    let mut fonts = BTreeSet::new();
    let t = &style.typography;
    for spec in [
        &t.title,
        &t.subtitle,
        &t.h1,
        &t.h2,
        &t.h3,
        &t.h4,
        &t.body,
        &t.quote,
        &t.caption,
        &t.table_header,
        &t.table_cell,
    ] {
        for raw in [&spec.font_zh, &spec.font_en] {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                fonts.insert(trimmed.to_string());
            }
        }
    }
    for mark in style
        .paragraph_layouts()
        .iter()
        .filter_map(|l| l.mark.as_ref())
    {
        fonts.extend(
            [&mark.ascii, &mark.h_ansi, &mark.east_asia]
                .into_iter()
                .flatten()
                .cloned(),
        );
    }
    if let Some(ref pn_font) = style.header_footer.page_number_font {
        let trimmed = pn_font.trim();
        if !trimmed.is_empty() {
            fonts.insert(trimmed.to_string());
        }
    }
    fonts.insert("Consolas".to_string());
    fonts
}

pub(super) fn build_font_table_xml(style: &StyleProfile) -> Result<Vec<u8>, String> {
    let fonts = collect_profile_fonts(style);
    let mut w = new_writer();
    write_xml_decl(&mut w)?;
    start_el(&mut w, "w:fonts", &[("xmlns:w", W_NS)])?;
    for name in &fonts {
        let is_cjk = contains_cjk(name);
        let (charset, family, pitch) = if is_cjk {
            ("86", "auto", "default")
        } else if name.eq_ignore_ascii_case("Consolas") {
            ("00", "modern", "fixed")
        } else if name.eq_ignore_ascii_case("Times New Roman")
            || name.eq_ignore_ascii_case("Georgia")
        {
            ("00", "roman", "variable")
        } else {
            ("00", "swiss", "variable")
        };
        start_el(&mut w, "w:font", &[("w:name", name.as_str())])?;
        write_empty(&mut w, "w:charset", &[("w:val", charset)])?;
        write_empty(&mut w, "w:family", &[("w:val", family)])?;
        write_empty(&mut w, "w:pitch", &[("w:val", pitch)])?;
        end_el(&mut w, "w:font")?;
    }
    end_el(&mut w, "w:fonts")?;
    finish_writer(w)
}

/// Builds raw OOXML parts (`BuiltinShellSeed`) for a `StyleProfile` so `template_pkg`
/// can wrap it into a sanitized `.odtpl` / `.dotx` template archive.
pub fn build_builtin_shell_seed(profile: &StyleProfile) -> Result<BuiltinShellSeed, String> {
    let mut manifest = PackageManifest::new();
    let cfg = SectionConfig::default();
    let hf_refs = prepare_section_headers_footers(profile, &mut manifest, &cfg, 0)?;

    let mut headers = BTreeMap::new();
    let mut footers = BTreeMap::new();
    for (zip_path, bytes) in manifest.extra_entries.drain(..) {
        if zip_path.starts_with("word/header") {
            headers.insert(zip_path, bytes);
        } else if zip_path.starts_with("word/footer") {
            footers.insert(zip_path, bytes);
        }
    }

    let doc_rels: Vec<(String, String, String)> = manifest
        .rels
        .iter()
        .filter(|(_, rel_type, _)| {
            !rel_type.ends_with("/settings")
                && !rel_type.ends_with("/theme")
                && !rel_type.ends_with("/fontTable")
        })
        .cloned()
        .collect();

    let geom = compute_section_geometry(profile, None);
    let mut sect_writer = new_writer();
    write_sect_pr(&mut sect_writer, &cfg, &geom, &hf_refs, true)?;
    let sect_pr_xml = String::from_utf8(finish_writer(sect_writer)?).map_err(|e| e.to_string())?;

    let has_even_odd = profile.header_footer.different_odd_even.unwrap_or(false);
    let styles_xml = build_styles_xml(profile)?;
    let numbering_xml = build_numbering_xml(&profile.typography.body, 1)?;
    let settings_xml = build_settings_xml(false, has_even_odd)?;
    let theme_xml = build_theme_xml(profile)?;
    let font_table_xml = build_font_table_xml(profile)?;
    let fonts: Vec<String> = collect_profile_fonts(profile).into_iter().collect();

    Ok(BuiltinShellSeed {
        profile: profile.clone(),
        styles_xml,
        numbering_xml,
        settings_xml,
        theme_xml,
        font_table_xml,
        headers,
        footers,
        doc_rels,
        sect_pr_xml,
        fonts,
    })
}

/// Compiles an internal `StyleProfile` (e.g., a built-in preset) into `.odtpl` / `.dotx` archive bytes.
pub fn compile_builtin_dotx_bytes(
    profile: &StyleProfile,
    source_kind: &str,
) -> Result<Vec<u8>, String> {
    let seed = build_builtin_shell_seed(profile)?;
    build_builtin_dotx_from_parts(seed, source_kind, None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::style_store::presets::{preset_gov_gbt9704, preset_modern_report};
    use crate::template_pkg::validate_managed_odtpl_bytes;

    #[test]
    fn test_builtin_shell_seed_synthesizes_valid_odtpl_bytes() {
        for profile in [preset_gov_gbt9704(), preset_modern_report()] {
            let expected_id = profile.id.clone();
            let seed = build_builtin_shell_seed(&profile).expect("build_builtin_shell_seed failed");
            let odtpl_bytes =
                build_builtin_dotx_from_parts(seed, "builtin_preset", None).expect("build .odtpl");

            let (shell, entry) = validate_managed_odtpl_bytes(&odtpl_bytes)
                .expect("synthesized built-in .odtpl must pass strict validation");
            assert_eq!(entry.id, expected_id);
            assert_eq!(entry.source_kind, "builtin_preset");
            assert_eq!(entry.shell_refreshed, None);
            assert!(shell.existing_meta.is_some());
            assert!(shell.styles_xml.is_some());
        }
    }
}
