use super::assembler::write_slotted_body_sections_to_writer;
use super::body_emitter::{
    emit_body_fragment_with_mode, EmissionLedger, EmissionMode, StyleRefContext,
};
use super::bookmarks::BookmarkInjectionMode;
use super::builtin_shell::build_root_rels;
use super::deliverable_props::build_deliverable_custom_props_xml;
use super::field_emitter::{apply_fixed_zone_fields, FieldOutputMode};
use super::numbering_xml::{
    build_footer_xml_with_opts, build_header_xml_with_text, merge_numbering_xml,
};
use super::ooxml_patch::{
    patch_settings_xml_with_policy, scan_shell_max_ids, OdIdAllocator, UpdateFieldsPolicy,
};
use super::sections::{SectionConfig, SectionHeaderFooterRefs};
use super::slot_plan::build_slot_assembly_plan;
use super::styles_patch::{append_styles_xml_entries, plan_native_toc_styles};
use super::template_bake::{
    prepare_native_styles, SharedStyleConflictStrategy, TemplateBakeRequest,
};
use crate::common::crypto::sha256_hex;
use crate::common::xml::escape_xml_attr;
use crate::models::{DocBlock, DocDocument, DotxRoleMap, FieldCacheHints, StyleProfile};
use crate::ooxml::spec::{
    A_NS, CT_CUSTOM_PROPS, CT_DOCUMENT, CT_FONT_TABLE, CT_FOOTER, CT_HEADER, CT_NUMBERING,
    CT_RELATIONSHIPS, CT_SETTINGS, CT_STYLES, CT_THEME, PIC_NS, PKG_CONTENT_TYPES_NS, PKG_RELS_NS,
    REL_CUSTOM_PROPS, REL_FONT_TABLE, REL_IMAGE, REL_NUMBERING, REL_OFFICE_DOCUMENT, REL_SETTINGS,
    REL_STYLES, REL_THEME, R_NS, WP_NS, W_NS,
};
use crate::ooxml::xml_writer::{finish_writer, new_writer};
use crate::template_pkg::{sanitize_dotx_bytes, SanitizedDotxShell, SanitizedRel};
use std::collections::{BTreeMap, HashMap};
use std::io::{Cursor, Write};
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, DateTime, ZipWriter};

fn build_rels_bytes(rels: &[SanitizedRel]) -> Vec<u8> {
    let mut out = String::new();
    out.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>");
    out.push_str(&format!("<Relationships xmlns=\"{PKG_RELS_NS}\">"));
    for rel in rels {
        let is_ext = rel.target.starts_with("http://") || rel.target.starts_with("https://");
        out.push_str(&format!(
            "<Relationship Id=\"{}\" Type=\"{}\" Target=\"{}\"{}/>",
            escape_xml_attr(&rel.id),
            escape_xml_attr(&rel.rel_type),
            escape_xml_attr(&rel.target),
            if is_ext {
                " TargetMode=\"External\""
            } else {
                ""
            }
        ));
    }
    out.push_str("</Relationships>");
    out.into_bytes()
}

fn ensure_shell_rel(
    rels: &mut Vec<SanitizedRel>,
    alloc: &mut OdIdAllocator,
    rel_type: &str,
    target: &str,
) {
    let suffix = rel_type.rsplit('/').next().unwrap_or(rel_type);
    if rels.iter().any(|r| {
        r.rel_type.rsplit('/').next().unwrap_or(&r.rel_type) == suffix && r.target == target
    }) {
        return;
    }
    rels.push(SanitizedRel {
        id: alloc.alloc_rid(),
        rel_type: rel_type.to_string(),
        target: target.to_string(),
    });
}

fn build_native_content_types(
    exts: &BTreeMap<String, String>,
    overrides: &BTreeMap<String, String>,
) -> Vec<u8> {
    let mut out = String::new();
    out.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>");
    out.push_str(&format!("<Types xmlns=\"{PKG_CONTENT_TYPES_NS}\">"));
    out.push_str(&format!(
        "<Default Extension=\"rels\" ContentType=\"{CT_RELATIONSHIPS}\"/>"
    ));
    out.push_str("<Default Extension=\"xml\" ContentType=\"application/xml\"/>");
    for (ext, mime) in exts {
        out.push_str(&format!(
            "<Default Extension=\"{}\" ContentType=\"{}\"/>",
            escape_xml_attr(ext),
            escape_xml_attr(mime)
        ));
    }
    for (part, ct) in overrides {
        out.push_str(&format!(
            "<Override PartName=\"{}\" ContentType=\"{}\"/>",
            escape_xml_attr(part),
            escape_xml_attr(ct)
        ));
    }
    out.push_str("</Types>");
    out.into_bytes()
}

fn alloc_od_header_footer(
    style: &StyleProfile,
    cfg: &SectionConfig,
    alloc: &mut OdIdAllocator,
    doc_rels: &mut Vec<SanitizedRel>,
    entries: &mut BTreeMap<String, (Vec<u8>, CompressionMethod)>,
    overrides: &mut BTreeMap<String, String>,
) -> Result<SectionHeaderFooterRefs, String> {
    let hf = &style.header_footer;
    let different_first_page = cfg
        .different_first_page
        .unwrap_or_else(|| hf.different_first_page.unwrap_or(false));
    let different_odd_even = hf.different_odd_even.unwrap_or(false);

    let default_hdr_text = match cfg.header_text.as_deref() {
        Some(t) => Some(t),
        None if hf.show_header => Some(hf.header_text.as_str()),
        None => None,
    };
    let default_ftr_text = match cfg.footer_text.as_deref() {
        Some(t) => Some(t),
        None if hf.show_footer => Some(hf.footer_text.as_str()),
        None => None,
    };
    let show_page_num = match cfg
        .page_number_style
        .as_deref()
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("none") => false,
        Some("decimal") | Some("lowerroman") | Some("upperroman") | Some("lower_roman")
        | Some("upper_roman") => true,
        _ => hf.show_footer && hf.show_page_number,
    };

    let mut push_hf = |header, bytes| {
        super::slot_plan::alloc_hf_part(
            header,
            bytes,
            alloc,
            doc_rels,
            entries,
            overrides,
            CompressionMethod::Deflated,
        )
    };

    let default_hdr_rid = push_hf(true, build_header_xml_with_text(style, default_hdr_text)?);
    let default_ftr_rid = push_hf(
        false,
        build_footer_xml_with_opts(style, default_ftr_text, show_page_num, false)?,
    );

    let (first_hdr_rid, first_ftr_rid) = if different_first_page {
        (
            Some(push_hf(
                true,
                build_header_xml_with_text(style, hf.first_page_header_text.as_deref())?,
            )),
            Some(push_hf(
                false,
                build_footer_xml_with_opts(
                    style,
                    hf.first_page_footer_text.as_deref(),
                    false,
                    false,
                )?,
            )),
        )
    } else {
        (None, None)
    };

    let (even_hdr_rid, even_ftr_rid) = if different_odd_even {
        let even_text = hf
            .even_header_text
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or(default_hdr_text);
        (
            Some(push_hf(true, build_header_xml_with_text(style, even_text)?)),
            Some(push_hf(
                false,
                build_footer_xml_with_opts(style, default_ftr_text, show_page_num, true)?,
            )),
        )
    } else {
        (None, None)
    };

    Ok(SectionHeaderFooterRefs {
        default_hdr_rid,
        default_ftr_rid,
        first_hdr_rid,
        first_ftr_rid,
        even_hdr_rid,
        even_ftr_rid,
        different_first_page,
    })
}

fn build_native_root_rels(has_custom_props: bool) -> Result<Vec<u8>, String> {
    if !has_custom_props {
        return build_root_rels();
    }
    let rels = [
        SanitizedRel {
            id: "rId1".to_string(),
            rel_type: REL_OFFICE_DOCUMENT.to_string(),
            target: "word/document.xml".to_string(),
        },
        SanitizedRel {
            id: "rId2".to_string(),
            rel_type: REL_CUSTOM_PROPS.to_string(),
            target: "docProps/custom.xml".to_string(),
        },
    ];
    Ok(build_rels_bytes(&rels))
}

fn ensure_media_ext_mime(exts: &mut BTreeMap<String, String>, path: &str) {
    let Some(ext) = path.rsplit('.').next() else {
        return;
    };
    let lower = ext.to_ascii_lowercase();
    let mime = match lower.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        _ => None,
    };
    if let Some(m) = mime {
        exts.entry(lower).or_insert_with(|| m.to_string());
    }
}

/// Options controlling `NativeShell` `.docx` deliverable compilation.
#[derive(Debug, Clone)]
pub struct NativeShellCompileOptions<'a> {
    pub heading_numbering_override: Option<&'a str>,
    pub field_values: Option<&'a BTreeMap<String, String>>,
    pub field_output_mode: FieldOutputMode,
    pub compression: CompressionMethod,
    pub bookmark_mode: BookmarkInjectionMode,
    pub field_cache_hints: Option<&'a FieldCacheHints>,
}

impl Default for NativeShellCompileOptions<'_> {
    fn default() -> Self {
        Self {
            heading_numbering_override: None,
            field_values: None,
            field_output_mode: FieldOutputMode::NativeDocProperty,
            compression: CompressionMethod::Deflated,
            bookmark_mode: BookmarkInjectionMode::Disabled,
            field_cache_hints: None,
        }
    }
}

/// Compiles `doc` into a `.docx` ZIP with explicit options and returns its `EmissionLedger`.
pub(crate) fn compile_docx_with_native_shell_and_ledger_with_options(
    doc: &DocDocument,
    effective_style: &StyleProfile,
    dotx_bytes: &[u8],
    base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
    options: &NativeShellCompileOptions<'_>,
) -> Result<(Vec<u8>, EmissionLedger), String> {
    let shell = sanitize_dotx_bytes(dotx_bytes)?;
    super::compile_docx_with_sanitized_shell_and_ledger_with_options(
        doc,
        effective_style,
        &shell,
        base_dir,
        extra_assets,
        options,
        None,
    )
}

/// Compiles `doc` into a `.docx` ZIP directly from an already-sanitized shell (supports up to 32 MiB source intake).
pub fn compile_docx_with_sanitized_shell_and_options(
    doc: &DocDocument,
    effective_style: &StyleProfile,
    shell: &SanitizedDotxShell,
    base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
    options: &NativeShellCompileOptions<'_>,
) -> Result<Vec<u8>, String> {
    let (bytes, _) = super::compile_docx_with_sanitized_shell_and_ledger_with_options(
        doc,
        effective_style,
        shell,
        base_dir,
        extra_assets,
        options,
        None,
    )?;
    Ok(bytes)
}

pub(super) fn compile_with_toc_policy(
    doc: &DocDocument,
    effective_style: &StyleProfile,
    shell: &SanitizedDotxShell,
    base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
    options: &NativeShellCompileOptions<'_>,
    toc: super::NativeTocPolicy,
) -> Result<(Vec<u8>, EmissionLedger), String> {
    let compression = options.compression;
    let mut transformed =
        apply_fixed_zone_fields(shell, options.field_values, options.field_output_mode)?;

    let meta_opt = shell.existing_meta.as_ref();
    let snapshot = meta_opt.map(|m| &m.profile).unwrap_or(effective_style);
    // Resolve section inheritance on the disposable output only.
    let direct = !toc.multi_body()
        && meta_opt.is_some_and(|m| m.source_kind == crate::template_pkg::authoring::WRITING);
    let direct_sections = direct
        && doc
            .blocks
            .iter()
            .any(|b| matches!(b, DocBlock::SectionBreak { .. }));
    let mut printable;
    let doc = if direct_sections {
        printable = doc.clone();
        super::sections::resolve_writing_sections(&mut printable.blocks, effective_style)?;
        &printable
    } else {
        doc
    };
    let role_map: DotxRoleMap = meta_opt.map(|m| m.role_map.clone()).unwrap_or_default();
    let report = meta_opt.and_then(|m| m.double_numbering.as_ref());
    let has_native_dn = report.is_some_and(|d| d.has_native_heading_numbering);

    let heading_numbering_mode = options
        .heading_numbering_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            report
                .map(|d| d.recommended_choice.as_str())
                .filter(|s| *s == "native" || *s == "suppress")
        })
        .unwrap_or(if has_native_dn { "native" } else { "none" })
        .to_string();
    let suppress_heading_roles = has_native_dn && heading_numbering_mode == "suppress";

    // A saved shell can have conflicting role overrides without a Studio save.
    // Resolve them for this output alone, leaving the library and its map intact.
    let request = TemplateBakeRequest {
        base_profile: snapshot,
        effective_profile: effective_style,
        role_map: &role_map,
        conflict_strategy: SharedStyleConflictStrategy::SplitDerived,
    };
    let (mut working_styles, role_map, _) =
        prepare_native_styles(shell, &request, suppress_heading_roles)?;

    let mut xml_blobs: Vec<&str> = vec![
        &transformed.prefix_xml,
        &transformed.suffix_xml,
        &shell.slot_sect_pr_xml,
        &shell.sect_pr_xml,
    ];
    xml_blobs.extend(transformed.headers.values().map(String::as_str));
    xml_blobs.extend(transformed.footers.values().map(String::as_str));
    let id_scan = scan_shell_max_ids(&xml_blobs);

    let ordered_list_count = doc
        .blocks
        .iter()
        .filter(|b| matches!(b, DocBlock::List { ordered: true, .. }))
        .count();
    let merged_num = merge_numbering_xml(
        shell.numbering_xml.as_deref(),
        &effective_style.typography.body,
        ordered_list_count,
    )?;

    let (has_toc, layout) = super::linked_toc::active_layout(shell, doc, &toc)?;
    let toc_plan = plan_native_toc_styles(
        &working_styles,
        role_map.body.as_deref(),
        &effective_style.typography.body,
        has_toc,
    )?;
    // Resolve inherited stops after adding any missing levels derived from the body style.
    if !toc_plan.missing_styles_xml.is_empty() {
        working_styles = append_styles_xml_entries(&working_styles, &toc_plan.missing_styles_xml)?;
    }
    let mut ctx = StyleRefContext {
        direct,
        native_slot: super::slot_plan::native_slot_meta(shell).is_some(),
        linked_toc: None,
        role_map,
        native_heading_styles: super::body_emitter::native_heading_styles(
            &heading_numbering_mode,
            report,
            &request,
        ),
        suppress_heading_roles,
        base_doc_pr_id: id_scan.safe_next_object_id(),
        list_bullet_num_id: merged_num.bullet_num_id,
        list_ordered_start_num_id: merged_num.ordered_start_num_id,
        toc_style_ids: toc_plan.style_ids,
    };
    let labels = toc.check_native_labels(doc, &ctx, &working_styles, shell)?;
    let linked_toc = if let Some(layout) = layout {
        let toc = super::linked_toc::LinkedToc::build(
            layout,
            doc,
            effective_style,
            &working_styles,
            &toc_plan.generated_ids,
            &transformed,
            &xml_blobs,
            &ctx,
            shell.numbering_xml.as_deref(),
        )?;
        toc.fill_prefix(&mut transformed.prefix_xml, options.field_cache_hints, &ctx)?;
        Some(std::sync::Arc::new(toc))
    } else {
        None
    };
    ctx.linked_toc = linked_toc.clone();

    let (mut body, mut ledger) = emit_body_fragment_with_mode(
        &super::multi_body::carriers(&toc, doc),
        effective_style,
        base_dir,
        extra_assets,
        &EmissionMode::StyleRef(Box::new(ctx)),
        options.field_cache_hints,
    )?;
    super::multi_body::interleave(&toc, shell, &mut transformed, doc, &mut body, &mut ledger)?;
    let mut entries: BTreeMap<String, (Vec<u8>, CompressionMethod)> = BTreeMap::new();
    let mut overrides: BTreeMap<String, String> = BTreeMap::new();
    let mut exts = shell.media_exts.clone();
    let mut doc_rels = shell.doc_rels.clone();
    doc_rels.retain(|r| !r.rel_type.to_ascii_lowercase().ends_with("/customxml"));

    let mut existing_paths: Vec<String> = Vec::new();
    existing_paths.extend(transformed.headers.keys().cloned());
    existing_paths.extend(transformed.footers.keys().cloned());
    existing_paths.extend(shell.media.keys().cloned());
    existing_paths.extend(shell.theme_entries.keys().cloned());
    existing_paths.extend(shell.part_rels.keys().cloned());
    let mut alloc = OdIdAllocator::from_existing(&doc_rels, &existing_paths);

    // Core document type declaration (strictly CT_DOCUMENT on export, never CT_TEMPLATE)
    overrides.insert("/word/document.xml".to_string(), CT_DOCUMENT.to_string());

    entries.insert(
        "word/styles.xml".to_string(),
        (working_styles.into_bytes(), compression),
    );
    overrides.insert("/word/styles.xml".to_string(), CT_STYLES.to_string());
    ensure_shell_rel(&mut doc_rels, &mut alloc, REL_STYLES, "styles.xml");

    // Numbering XML
    entries.insert(
        "word/numbering.xml".to_string(),
        (merged_num.xml, compression),
    );
    overrides.insert("/word/numbering.xml".to_string(), CT_NUMBERING.to_string());
    ensure_shell_rel(&mut doc_rels, &mut alloc, REL_NUMBERING, "numbering.xml");

    // Settings XML (no attachedTemplate, patched for TOC / odd-even; strips updateFields when converged)
    let need_even_odd = effective_style
        .header_footer
        .different_odd_even
        .unwrap_or(false);
    let need_even_odd_active = need_even_odd
        || shell
            .settings_xml
            .as_deref()
            .is_some_and(|s| s.contains("evenAndOddHeaders"));
    let converged = options.field_cache_hints.is_some_and(|h| h.converged);
    let settings_policy = if !has_toc || matches!(toc, super::NativeTocPolicy::ReadOnly(..)) {
        UpdateFieldsPolicy::Preserve
    } else if converged || toc.multi_body() {
        UpdateFieldsPolicy::Strip
    } else {
        UpdateFieldsPolicy::Enable
    };
    let settings_bytes = patch_settings_xml_with_policy(
        shell.settings_xml.as_deref(),
        settings_policy,
        need_even_odd,
    )?;
    entries.insert(
        "word/settings.xml".to_string(),
        (settings_bytes, compression),
    );
    overrides.insert("/word/settings.xml".to_string(), CT_SETTINGS.to_string());
    ensure_shell_rel(&mut doc_rels, &mut alloc, REL_SETTINGS, "settings.xml");

    // Preserve shell fontTable, theme, headers, footers, part rels, and media
    if let Some(ref ft) = shell.font_table_xml {
        entries.insert(
            "word/fontTable.xml".to_string(),
            (ft.as_bytes().to_vec(), compression),
        );
        overrides.insert("/word/fontTable.xml".to_string(), CT_FONT_TABLE.to_string());
        ensure_shell_rel(&mut doc_rels, &mut alloc, REL_FONT_TABLE, "fontTable.xml");
    }
    for (path, bytes) in &shell.theme_entries {
        entries.insert(path.clone(), (bytes.clone(), compression));
        overrides.insert(format!("/{path}"), CT_THEME.to_string());
        if let Some(target) = path.strip_prefix("word/") {
            ensure_shell_rel(&mut doc_rels, &mut alloc, REL_THEME, target);
        }
    }
    for (path, xml) in &transformed.headers {
        entries.insert(path.clone(), (xml.as_bytes().to_vec(), compression));
        overrides.insert(format!("/{path}"), CT_HEADER.to_string());
    }
    for (path, xml) in &transformed.footers {
        entries.insert(path.clone(), (xml.as_bytes().to_vec(), compression));
        overrides.insert(format!("/{path}"), CT_FOOTER.to_string());
    }
    for (path, rels) in &shell.part_rels {
        entries.insert(path.clone(), (build_rels_bytes(rels), compression));
    }
    for (path, bytes) in &shell.media {
        ensure_media_ext_mime(&mut exts, path);
        entries.insert(path.clone(), (bytes.clone(), CompressionMethod::Stored));
    }

    // Bind body images using collision-safe rIdOd{n} + media/od_{idx}_{hash8}.{ext}
    let mut image_bindings = Vec::with_capacity(body.images.len());
    for (idx, img) in body.images.iter().enumerate() {
        let hash8 = &sha256_hex(&img.bytes)[..8];
        let mut filename = format!("od_{idx}_{hash8}.{}", img.ext);
        while entries.contains_key(&format!("word/media/{filename}")) {
            filename = format!("od_{idx}_{hash8}_{}.{}", alloc.alloc_rid(), img.ext);
        }
        let rid = alloc.alloc_rid();
        let target = format!("media/{filename}");
        doc_rels.push(SanitizedRel {
            id: rid.clone(),
            rel_type: REL_IMAGE.to_string(),
            target,
        });
        exts.entry(img.ext.to_string())
            .or_insert_with(|| img.mime.to_string());
        entries.insert(
            format!("word/media/{filename}"),
            (img.bytes.clone(), CompressionMethod::Stored),
        );
        image_bindings.push((rid, filename));
    }

    let plan = build_slot_assembly_plan(
        shell,
        toc.multi_body()
            || (direct_sections && effective_style.header_footer == snapshot.header_footer),
        &transformed.prefix_xml,
        &transformed.suffix_xml,
        &body.sections,
        snapshot,
        effective_style,
        need_even_odd_active,
        compression,
        &mut alloc,
        &mut doc_rels,
        &mut entries,
        &mut overrides,
        &mut ledger,
        |_s_idx, cfg, alloc_ref, rels_ref, entries_ref, overrides_ref| {
            alloc_od_header_footer(
                effective_style,
                cfg,
                alloc_ref,
                rels_ref,
                entries_ref,
                overrides_ref,
            )
        },
    )?;

    let mut doc_attrs = shell.doc_root_attrs.clone();
    for (k, v) in [
        ("xmlns:w", W_NS),
        ("xmlns:r", R_NS),
        ("xmlns:wp", WP_NS),
        ("xmlns:a", A_NS),
        ("xmlns:pic", PIC_NS),
    ] {
        if !doc_attrs.iter().any(|(ek, _)| ek == k) {
            doc_attrs.push((k.to_string(), v.to_string()));
        }
    }
    let doc_attr_refs: Vec<(&str, &str)> = doc_attrs
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();
    let body_attr_refs: Vec<(&str, &str)> = shell
        .body_attrs
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();

    let mut w = new_writer();
    write_slotted_body_sections_to_writer(
        &mut w,
        &doc_attr_refs,
        shell.background,
        &body_attr_refs,
        &plan.prefix_elements,
        &body.sections,
        &image_bindings,
        &plan.section_sect_prs,
        plan.emit_body_closing_sect_break,
        &plan.suffix_elements,
        &plan.trailing_sect_pr,
    )?;
    let doc_xml = super::linked_toc::finish_native_bookmarks(
        finish_writer(w)?,
        &ledger,
        &plan,
        linked_toc.as_deref(),
        options.bookmark_mode,
        id_scan.safe_next_bookmark_id(),
        image_bindings.len() as u64,
        toc.probe(),
    )?;
    if let Some(labels) = labels {
        labels.verify(&doc_xml, &ledger)?;
    }
    entries.insert("word/document.xml".to_string(), (doc_xml, compression));

    let custom_props_opt = build_deliverable_custom_props_xml(
        &shell.doc_props_custom,
        &transformed.deliverable_custom_props,
    )?;
    let has_custom_props = if let Some(custom_bytes) = custom_props_opt {
        entries.insert(
            "docProps/custom.xml".to_string(),
            (custom_bytes, compression),
        );
        overrides.insert(
            "/docProps/custom.xml".to_string(),
            CT_CUSTOM_PROPS.to_string(),
        );
        true
    } else {
        false
    };

    entries.insert(
        "word/_rels/document.xml.rels".to_string(),
        (build_rels_bytes(&doc_rels), compression),
    );
    entries.insert(
        "_rels/.rels".to_string(),
        (build_native_root_rels(has_custom_props)?, compression),
    );
    entries.insert(
        "[Content_Types].xml".to_string(),
        (build_native_content_types(&exts, &overrides), compression),
    );

    let fixed_time =
        DateTime::from_date_and_time(2026, 1, 1, 0, 0, 0).unwrap_or_else(|_| DateTime::default());
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, (bytes, method)) in entries {
        let opts = SimpleFileOptions::default()
            .compression_method(method)
            .last_modified_time(fixed_time);
        zip.start_file(name, opts).map_err(|e| e.to_string())?;
        zip.write_all(&bytes).map_err(|e| e.to_string())?;
    }
    let cursor = zip.finish().map_err(|e| e.to_string())?;
    Ok((cursor.into_inner(), ledger))
}

/// Compiles `doc` into a `.docx` ZIP by referencing and minimally patching the `.dotx` native shell.
#[allow(clippy::too_many_arguments)]
pub(crate) fn compile_docx_with_native_shell_and_ledger(
    doc: &DocDocument,
    effective_style: &StyleProfile,
    dotx_bytes: &[u8],
    heading_numbering_override: Option<&str>,
    base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
    compression: CompressionMethod,
) -> Result<(Vec<u8>, EmissionLedger), String> {
    let doc_fields = doc.fields.as_ref().filter(|m| !m.is_empty());
    let options = NativeShellCompileOptions {
        heading_numbering_override,
        field_values: doc_fields,
        field_output_mode: FieldOutputMode::NativeDocProperty,
        compression,
        bookmark_mode: BookmarkInjectionMode::Disabled,
        field_cache_hints: None,
    };
    compile_docx_with_native_shell_and_ledger_with_options(
        doc,
        effective_style,
        dotx_bytes,
        base_dir,
        extra_assets,
        &options,
    )
}

pub fn compile_docx_with_native_shell_and_options(
    doc: &DocDocument,
    effective_style: &StyleProfile,
    dotx_bytes: &[u8],
    base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
    options: &NativeShellCompileOptions<'_>,
) -> Result<Vec<u8>, String> {
    let (bytes, _) = compile_docx_with_native_shell_and_ledger_with_options(
        doc,
        effective_style,
        dotx_bytes,
        base_dir,
        extra_assets,
        options,
    )?;
    Ok(bytes)
}

#[allow(dead_code)]
pub fn compile_docx_bytes_with_native_shell(
    doc: &DocDocument,
    effective_style: &StyleProfile,
    dotx_bytes: &[u8],
    heading_numbering_override: Option<&str>,
    base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
) -> Result<Vec<u8>, String> {
    let (bytes, _) = compile_docx_with_native_shell_and_ledger(
        doc,
        effective_style,
        dotx_bytes,
        heading_numbering_override,
        base_dir,
        extra_assets,
        CompressionMethod::Deflated,
    )?;
    Ok(bytes)
}

pub fn compile_docx_to_file_with_native_shell_and_options(
    doc: &DocDocument,
    effective_style: &StyleProfile,
    output_path: &str,
    dotx_bytes: &[u8],
    base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
    options: &NativeShellCompileOptions<'_>,
) -> Result<String, String> {
    let bytes = compile_docx_with_native_shell_and_options(
        doc,
        effective_style,
        dotx_bytes,
        base_dir,
        extra_assets,
        options,
    )?;
    super::write_docx_bytes_to_file(output_path, &bytes)
}

#[allow(dead_code)]
pub fn compile_docx_to_file_with_native_shell(
    doc: &DocDocument,
    effective_style: &StyleProfile,
    output_path: &str,
    dotx_bytes: &[u8],
    heading_numbering_override: Option<&str>,
    base_dir: Option<&Path>,
    extra_assets: Option<&HashMap<String, Vec<u8>>>,
) -> Result<String, String> {
    let bytes = compile_docx_bytes_with_native_shell(
        doc,
        effective_style,
        dotx_bytes,
        heading_numbering_override,
        base_dir,
        extra_assets,
    )?;
    super::write_docx_bytes_to_file(output_path, &bytes)
}
