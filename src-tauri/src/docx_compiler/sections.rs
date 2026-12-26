use super::builtin_shell::PackageManifest;
use super::numbering_xml::{build_footer_xml_with_opts, build_header_xml_with_text};
use crate::models::{DocBlock, StyleProfile};
use crate::ooxml::spec::{mm_to_twips, pt_to_twips};
use crate::ooxml::xml_writer::{end_el, start_el, write_empty};
use quick_xml::Writer;
use std::io::Cursor;
#[derive(Clone, Default)]
pub(super) struct SectionConfig {
    pub(super) break_type: Option<String>,
    pub(super) orientation: Option<String>,
    pub(super) page_number_style: Option<String>,
    pub(super) page_number_start: Option<u32>,
    pub(super) different_first_page: Option<bool>,
    pub(super) header_text: Option<String>,
    pub(super) footer_text: Option<String>,
}

pub(super) struct SectionPlan<'a> {
    pub(super) cfg: SectionConfig,
    pub(super) blocks: Vec<&'a DocBlock>,
}

/// Fill inherited geometry only on a disposable writing projection.
/// Neither an owner boundary nor a continued section restarts page numbers.
pub(super) fn resolve_writing_sections(
    blocks: &mut [DocBlock],
    style: &StyleProfile,
) -> Result<(), String> {
    let mut last_orientation = None;
    let mut last_format = None;
    let mut last_first_page = None;
    let hf = &style.header_footer;
    let mut last_footer = if hf.show_footer {
        hf.footer_text.clone()
    } else {
        String::new()
    };
    let mut leading = true;
    let mut configured = false;
    for block in blocks {
        let DocBlock::SectionBreak {
            break_type,
            orientation,
            page_number_style,
            page_number_start,
            different_first_page,
            footer_text,
            ..
        } = block
        else {
            leading = false;
            continue;
        };
        if leading && configured {
            return Err("多正文文档包含冲突的起始分节设置".into());
        }
        configured = true;
        if *page_number_start == Some(0) {
            return Err("多正文分节起始页码必须为正数".into());
        }
        if !matches!(
            break_type.as_deref(),
            None | Some("nextPage" | "continuous" | "evenPage" | "oddPage")
        ) || !matches!(
            orientation.as_deref(),
            None | Some("portrait" | "landscape")
        ) || !matches!(
            page_number_style.as_deref(),
            None | Some("decimal" | "lowerRoman" | "upperRoman" | "none")
        ) {
            return Err("多正文文档包含不支持的分节设置".into());
        }
        if orientation.is_none() {
            orientation.clone_from(&last_orientation);
        }
        if page_number_style.is_none() {
            page_number_style.clone_from(&last_format);
        }
        if different_first_page.is_none() {
            *different_first_page = last_first_page;
        }
        // A visibility transition replaces only the default footer. Carry
        // its text across that transition even without another text edit.
        if let Some(text) = footer_text {
            last_footer.clone_from(text);
        } else if page_number_style.as_deref().is_some_and(|style| {
            let was_visible = last_format
                .as_deref()
                .map_or(hf.show_footer && hf.show_page_number, |prior| {
                    prior != "none"
                });
            (style != "none") != was_visible
        }) {
            *footer_text = Some(last_footer.clone());
        }
        last_orientation.clone_from(orientation);
        last_format.clone_from(page_number_style);
        last_first_page = *different_first_page;
    }
    Ok(())
}

pub(super) fn split_into_sections(blocks: &[DocBlock]) -> Vec<SectionPlan<'_>> {
    let mut sections = vec![SectionPlan {
        cfg: SectionConfig::default(),
        blocks: Vec::new(),
    }];

    for block in blocks {
        if let DocBlock::SectionBreak {
            break_type,
            orientation,
            page_number_style,
            page_number_start,
            different_first_page,
            header_text,
            footer_text,
            ..
        } = block
        {
            let cfg = SectionConfig {
                break_type: break_type.clone(),
                orientation: orientation.clone(),
                page_number_style: page_number_style.clone(),
                page_number_start: *page_number_start,
                different_first_page: *different_first_page,
                header_text: header_text.clone(),
                footer_text: footer_text.clone(),
            };
            if sections.len() == 1 && sections[0].blocks.is_empty() {
                sections[0].cfg = cfg;
                sections[0].cfg.break_type = None;
            } else {
                sections.push(SectionPlan {
                    cfg,
                    blocks: Vec::new(),
                });
            }
        } else if let Some(last) = sections.last_mut() {
            last.blocks.push(block);
        }
    }

    sections
}

pub(super) struct SectionGeometry {
    pub(super) pg_w_mm: f64,
    pub(super) pg_h_mm: f64,
    pub(super) margin_top_mm: f64,
    pub(super) margin_bottom_mm: f64,
    pub(super) margin_left_mm: f64,
    pub(super) margin_right_mm: f64,
    pub(super) header_distance_mm: Option<f64>,
    pub(super) footer_distance_mm: Option<f64>,
    pub(super) gutter_mm: Option<f64>,
    pub(super) doc_grid_type: Option<String>,
    pub(super) doc_grid_line_pitch_pt: Option<f64>,
    pub(super) doc_grid_char_space_pt: Option<f64>,
    pub(super) is_landscape: bool,
    pub(super) content_twips: i64,
    pub(super) content_w_mm: f64,
    pub(super) content_h_mm: f64,
}

pub(super) fn compute_section_geometry(
    style: &StyleProfile,
    orientation: Option<&str>,
) -> SectionGeometry {
    let base_w = style.page.width_mm;
    let base_h = style.page.height_mm;
    let (pg_w_mm, pg_h_mm, is_landscape) =
        match orientation.map(|s| s.to_ascii_lowercase()).as_deref() {
            Some("landscape") => (base_w.max(base_h), base_w.min(base_h), true),
            Some("portrait") => (base_w.min(base_h), base_w.max(base_h), false),
            _ => (base_w, base_h, base_w > base_h),
        };
    let gutter_mm = style.page.gutter_mm.unwrap_or(0.0).max(0.0);
    let content_twips = (mm_to_twips(pg_w_mm)
        - mm_to_twips(style.page.margin_left_mm)
        - mm_to_twips(style.page.margin_right_mm)
        - mm_to_twips(gutter_mm))
    .max(2000);
    let content_w_mm =
        (pg_w_mm - style.page.margin_left_mm - style.page.margin_right_mm - gutter_mm).max(20.0);
    let content_h_mm = (pg_h_mm - style.page.margin_top_mm - style.page.margin_bottom_mm).max(20.0);
    SectionGeometry {
        pg_w_mm,
        pg_h_mm,
        margin_top_mm: style.page.margin_top_mm,
        margin_bottom_mm: style.page.margin_bottom_mm,
        margin_left_mm: style.page.margin_left_mm,
        margin_right_mm: style.page.margin_right_mm,
        header_distance_mm: style.page.header_distance_mm,
        footer_distance_mm: style.page.footer_distance_mm,
        gutter_mm: style.page.gutter_mm,
        doc_grid_type: style.page.doc_grid_type.clone(),
        doc_grid_line_pitch_pt: style.page.doc_grid_line_pitch_pt,
        doc_grid_char_space_pt: style.page.doc_grid_char_space_pt,
        is_landscape,
        content_twips,
        content_w_mm,
        content_h_mm,
    }
}

pub(super) struct SectionHeaderFooterRefs {
    pub(super) default_hdr_rid: String,
    pub(super) default_ftr_rid: String,
    pub(super) first_hdr_rid: Option<String>,
    pub(super) first_ftr_rid: Option<String>,
    pub(super) even_hdr_rid: Option<String>,
    pub(super) even_ftr_rid: Option<String>,
    pub(super) different_first_page: bool,
}

pub(super) fn prepare_section_headers_footers(
    style: &StyleProfile,
    manifest: &mut PackageManifest,
    cfg: &SectionConfig,
    section_idx: usize,
) -> Result<SectionHeaderFooterRefs, String> {
    let hf = &style.header_footer;
    let different_first_page = if section_idx == 0 {
        cfg.different_first_page
            .unwrap_or_else(|| hf.different_first_page.unwrap_or(false))
    } else {
        cfg.different_first_page.unwrap_or(false)
    };
    let different_odd_even = hf.different_odd_even.unwrap_or(false);

    let default_hdr_text: Option<&str> = match cfg.header_text.as_deref() {
        Some(t) => Some(t),
        None if hf.show_header => Some(hf.header_text.as_str()),
        None => None,
    };
    let default_ftr_text: Option<&str> = match cfg.footer_text.as_deref() {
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

    let default_hdr_rid = manifest.add_header(build_header_xml_with_text(style, default_hdr_text)?);
    let default_ftr_rid = manifest.add_footer(build_footer_xml_with_opts(
        style,
        default_ftr_text,
        show_page_num,
        false,
    )?);

    let (first_hdr_rid, first_ftr_rid) = if different_first_page {
        let f_hdr = manifest.add_header(build_header_xml_with_text(
            style,
            hf.first_page_header_text.as_deref(),
        )?);
        let f_ftr = manifest.add_footer(build_footer_xml_with_opts(
            style,
            hf.first_page_footer_text.as_deref(),
            false,
            false,
        )?);
        (Some(f_hdr), Some(f_ftr))
    } else {
        (None, None)
    };

    let (even_hdr_rid, even_ftr_rid) = if different_odd_even {
        let even_text = hf
            .even_header_text
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or(default_hdr_text);
        let e_hdr = manifest.add_header(build_header_xml_with_text(style, even_text)?);
        let e_ftr = manifest.add_footer(build_footer_xml_with_opts(
            style,
            default_ftr_text,
            show_page_num,
            true,
        )?);
        (Some(e_hdr), Some(e_ftr))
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

fn map_break_type(bt: Option<&str>) -> &'static str {
    match bt.map(|s| s.to_ascii_lowercase()).as_deref() {
        Some("continuous") => "continuous",
        Some("evenpage") | Some("even_page") => "evenPage",
        Some("oddpage") | Some("odd_page") => "oddPage",
        _ => "nextPage",
    }
}

pub(super) fn map_page_num_fmt(style: Option<&str>) -> Option<&'static str> {
    match style.map(|s| s.to_ascii_lowercase()).as_deref() {
        Some("decimal") => Some("decimal"),
        Some("lowerroman") | Some("lower_roman") => Some("lowerRoman"),
        Some("upperroman") | Some("upper_roman") => Some("upperRoman"),
        _ => None,
    }
}

pub(super) fn write_sect_pr(
    w: &mut Writer<Cursor<Vec<u8>>>,
    cfg: &SectionConfig,
    geom: &SectionGeometry,
    hf_refs: &SectionHeaderFooterRefs,
    is_first_section: bool,
) -> Result<(), String> {
    start_el(w, "w:sectPr", &[])?;

    // 1. headerReference
    write_empty(
        w,
        "w:headerReference",
        &[("w:type", "default"), ("r:id", &hf_refs.default_hdr_rid)],
    )?;
    if let Some(ref rid) = hf_refs.first_hdr_rid {
        write_empty(
            w,
            "w:headerReference",
            &[("w:type", "first"), ("r:id", rid)],
        )?;
    }
    if let Some(ref rid) = hf_refs.even_hdr_rid {
        write_empty(w, "w:headerReference", &[("w:type", "even"), ("r:id", rid)])?;
    }

    // 2. footerReference
    write_empty(
        w,
        "w:footerReference",
        &[("w:type", "default"), ("r:id", &hf_refs.default_ftr_rid)],
    )?;
    if let Some(ref rid) = hf_refs.first_ftr_rid {
        write_empty(
            w,
            "w:footerReference",
            &[("w:type", "first"), ("r:id", rid)],
        )?;
    }
    if let Some(ref rid) = hf_refs.even_ftr_rid {
        write_empty(w, "w:footerReference", &[("w:type", "even"), ("r:id", rid)])?;
    }

    // 3. type (for sections after the first, or if explicitly set)
    if !is_first_section {
        let bt = map_break_type(cfg.break_type.as_deref());
        write_empty(w, "w:type", &[("w:val", bt)])?;
    }

    // 4. pgSz
    let pg_w = mm_to_twips(geom.pg_w_mm).to_string();
    let pg_h = mm_to_twips(geom.pg_h_mm).to_string();
    if geom.is_landscape {
        write_empty(
            w,
            "w:pgSz",
            &[("w:w", &pg_w), ("w:h", &pg_h), ("w:orient", "landscape")],
        )?;
    } else {
        write_empty(w, "w:pgSz", &[("w:w", &pg_w), ("w:h", &pg_h)])?;
    }

    // 5. pgMar
    let m_top = mm_to_twips(geom.margin_top_mm).to_string();
    let m_bottom = mm_to_twips(geom.margin_bottom_mm).to_string();
    let m_left = mm_to_twips(geom.margin_left_mm).to_string();
    let m_right = mm_to_twips(geom.margin_right_mm).to_string();
    let m_header = geom
        .header_distance_mm
        .map(mm_to_twips)
        .unwrap_or(851)
        .to_string();
    let m_footer = geom
        .footer_distance_mm
        .map(mm_to_twips)
        .unwrap_or(992)
        .to_string();
    let m_gutter = geom.gutter_mm.map(mm_to_twips).unwrap_or(0).to_string();
    write_empty(
        w,
        "w:pgMar",
        &[
            ("w:top", &m_top),
            ("w:right", &m_right),
            ("w:bottom", &m_bottom),
            ("w:left", &m_left),
            ("w:header", &m_header),
            ("w:footer", &m_footer),
            ("w:gutter", &m_gutter),
        ],
    )?;

    // 6. pgNumType
    let fmt = map_page_num_fmt(cfg.page_number_style.as_deref());
    let start_str = cfg.page_number_start.map(|s| s.to_string());
    if fmt.is_some() || start_str.is_some() {
        let mut attrs: Vec<(&str, &str)> = Vec::new();
        if let Some(f) = fmt {
            attrs.push(("w:fmt", f));
        }
        if let Some(ref st) = start_str {
            attrs.push(("w:start", st.as_str()));
        }
        write_empty(w, "w:pgNumType", &attrs)?;
    }

    // 7. titlePg
    if hf_refs.different_first_page {
        write_empty(w, "w:titlePg", &[])?;
    }

    // 8. docGrid (strict CT_SectPr terminal element)
    let mapped_grid_type = geom.doc_grid_type.as_deref().map(|t| match t {
        "none" => "default",
        "lines" => "lines",
        "linesAndChars" => "linesAndChars",
        other => other,
    });
    let line_pitch_str = geom
        .doc_grid_line_pitch_pt
        .map(pt_to_twips)
        .unwrap_or(312)
        .to_string();
    // ECMA-376 §17.6.5: charSpace is measured in 4096ths of a point
    let char_space_str = geom
        .doc_grid_char_space_pt
        .map(|pt| ((pt * 4096.0).round() as i64).to_string());
    let mut grid_attrs: Vec<(&str, &str)> = Vec::new();
    if let Some(gt) = mapped_grid_type {
        grid_attrs.push(("w:type", gt));
    }
    grid_attrs.push(("w:linePitch", &line_pitch_str));
    if let Some(ref cs) = char_space_str {
        grid_attrs.push(("w:charSpace", cs.as_str()));
    }
    write_empty(w, "w:docGrid", &grid_attrs)?;

    end_el(w, "w:sectPr")
}
