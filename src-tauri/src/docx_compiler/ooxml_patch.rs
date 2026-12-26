use super::builtin_shell::build_settings_xml;
use super::sections::{SectionConfig, SectionGeometry, SectionHeaderFooterRefs};
use crate::common::xml::{attr_val, local_name_str};
use crate::models::PageSetup;
use crate::ooxml::spec::{mm_to_twips, pt_to_twips};
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::HashSet;

#[derive(Debug, Clone, Default)]
pub(crate) struct ShellIdScan {
    pub(crate) max_doc_pr_id: u64,
    pub(crate) max_cnv_pr_id: u64,
    pub(crate) max_bookmark_id: u64,
    pub(crate) max_sdt_id: u64,
    pub(crate) max_track_change_id: u64,
}

impl ShellIdScan {
    pub(crate) fn package_max_id(&self) -> u64 {
        self.max_doc_pr_id
            .max(self.max_cnv_pr_id)
            .max(self.max_bookmark_id)
            .max(self.max_sdt_id)
            .max(self.max_track_change_id)
    }

    pub(crate) fn safe_next_object_id(&self) -> usize {
        let all_max = self.package_max_id();
        // `wp:docPr/@id` is xsd:unsignedInt (`<= u32::MAX`); keep strictly above all IDs while staying u32-safe.
        let seeded = if all_max < (u32::MAX as u64).saturating_sub(10_000) {
            all_max.saturating_add(1)
        } else {
            self.max_doc_pr_id
                .max(self.max_cnv_pr_id)
                .max(self.max_bookmark_id)
                .max(self.max_track_change_id)
                .saturating_add(1)
        };
        usize::try_from(seeded).unwrap_or(usize::MAX)
    }

    pub(crate) fn safe_next_track_change_id(&self) -> u64 {
        let all_max = self.package_max_id();
        if all_max < (i32::MAX as u64).saturating_sub(10_000) {
            all_max.saturating_add(1)
        } else {
            self.max_doc_pr_id
                .max(self.max_cnv_pr_id)
                .max(self.max_bookmark_id)
                .max(self.max_track_change_id)
                .saturating_add(1)
        }
    }

    pub(crate) fn safe_next_bookmark_id(&self) -> u64 {
        let all_max = self.package_max_id();
        let seeded = if all_max < (i32::MAX as u64).saturating_sub(100_000) {
            all_max.saturating_add(1)
        } else {
            self.max_bookmark_id.saturating_add(1)
        };
        seeded.max(1)
    }
}

fn parse_nonneg_id(raw: &str) -> Option<u64> {
    let val = raw.trim().parse::<i64>().ok()?;
    if val >= 0 {
        Some(val as u64)
    } else {
        None
    }
}

pub(crate) fn scan_shell_max_ids(xml_blobs: &[&str]) -> ShellIdScan {
    let mut scan = ShellIdScan::default();
    for xml in xml_blobs {
        if xml.is_empty() {
            continue;
        }
        let mut reader = Reader::from_str(xml);
        let mut buf = Vec::new();
        let mut stack: Vec<String> = Vec::new();
        loop {
            match reader.read_event_into(&mut buf) {
                Ok(Event::Start(ref e)) => {
                    let local = local_name_str(e.name().as_ref());
                    record_id_event(&mut scan, e, &local, &stack);
                    stack.push(local);
                }
                Ok(Event::Empty(ref e)) => {
                    let local = local_name_str(e.name().as_ref());
                    record_id_event(&mut scan, e, &local, &stack);
                }
                Ok(Event::End(_)) => {
                    stack.pop();
                }
                Ok(Event::Eof) | Err(_) => break,
                _ => {}
            }
            buf.clear();
        }
    }
    scan
}

fn record_id_event(
    scan: &mut ShellIdScan,
    e: &quick_xml::events::BytesStart<'_>,
    local: &str,
    stack: &[String],
) {
    match local {
        "shape" | "shapetype" => {
            if let Some(name) = attr_val(e, "id") {
                let prefix = if local == "shape" {
                    "OneDocPicture"
                } else {
                    "OneDocPictureType"
                };
                if let Some(id) = name
                    .strip_prefix(prefix)
                    .and_then(|n| n.parse::<u32>().ok())
                {
                    scan.max_doc_pr_id = scan.max_doc_pr_id.max(u64::from(id));
                }
            }
        }
        "docPr" => {
            if let Some(id) = attr_val(e, "id").and_then(|s| parse_nonneg_id(&s)) {
                scan.max_doc_pr_id = scan.max_doc_pr_id.max(id);
            }
        }
        "cNvPr" => {
            if let Some(id) = attr_val(e, "id").and_then(|s| parse_nonneg_id(&s)) {
                scan.max_cnv_pr_id = scan.max_cnv_pr_id.max(id);
            }
        }
        "bookmarkStart" | "bookmarkEnd" => {
            if let Some(id) = attr_val(e, "w:id").and_then(|s| parse_nonneg_id(&s)) {
                scan.max_bookmark_id = scan.max_bookmark_id.max(id);
            }
        }
        "id" if stack.last().is_some_and(|p| p == "sdtPr") => {
            if let Some(id) = attr_val(e, "w:val").and_then(|s| parse_nonneg_id(&s)) {
                scan.max_sdt_id = scan.max_sdt_id.max(id);
            }
        }
        "ins" | "del" => {
            if let Some(id) = attr_val(e, "w:id").and_then(|s| parse_nonneg_id(&s)) {
                scan.max_track_change_id = scan.max_track_change_id.max(id);
            }
        }
        _ => {}
    }
}

pub(super) struct ContainerSplit {
    pub(super) open_tag: String,
    pub(super) children: Vec<(String, String)>,
    pub(super) close_tag: String,
}

pub(super) fn split_direct_children(container_xml: &str) -> Result<ContainerSplit, String> {
    let mut reader = Reader::from_str(container_xml);
    let mut buf = Vec::new();
    let mut depth = 0usize;
    let mut open_tag = String::new();
    let mut close_tag = String::new();
    let mut children = Vec::new();
    let mut cur_child_name = String::new();
    let mut cur_child_start = 0usize;
    let mut is_self_closing_root = false;
    let mut root_name = String::new();

    loop {
        let pos_before = reader.buffer_position() as usize;
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) => {
                let pos_after = reader.buffer_position() as usize;
                let local = local_name_str(e.name().as_ref());
                if depth == 0 {
                    root_name = String::from_utf8_lossy(e.name().as_ref()).to_string();
                    open_tag = container_xml[pos_before..pos_after].to_string();
                } else if depth == 1 {
                    cur_child_name = local;
                    cur_child_start = pos_before;
                }
                depth += 1;
            }
            Ok(Event::Empty(ref e)) => {
                let pos_after = reader.buffer_position() as usize;
                let local = local_name_str(e.name().as_ref());
                if depth == 0 {
                    is_self_closing_root = true;
                    let raw = &container_xml[pos_before..pos_after];
                    let trimmed = raw.trim_end();
                    let open = trimmed
                        .strip_suffix("/>")
                        .map(|s| format!("{s}>"))
                        .unwrap_or_else(|| raw.to_string());
                    root_name = String::from_utf8_lossy(e.name().as_ref()).to_string();
                    open_tag = open;
                    close_tag = format!("</{root_name}>");
                    break;
                } else if depth == 1 {
                    children.push((local, container_xml[pos_before..pos_after].to_string()));
                }
            }
            Ok(Event::End(_)) => {
                let pos_after = reader.buffer_position() as usize;
                if depth == 0 {
                    break;
                }
                depth -= 1;
                if depth == 1 {
                    children.push((
                        std::mem::take(&mut cur_child_name),
                        container_xml[cur_child_start..pos_after].to_string(),
                    ));
                } else if depth == 0 {
                    close_tag = container_xml[pos_before..pos_after].to_string();
                    break;
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(format!("XML 容器解析失败: {e}")),
            _ => {}
        }
        buf.clear();
    }

    if open_tag.is_empty() && !is_self_closing_root {
        return Err("无效的 XML 容器片段".to_string());
    }
    if close_tag.is_empty() {
        close_tag = format!("</{root_name}>");
    }
    Ok(ContainerSplit {
        open_tag,
        children,
        close_tag,
    })
}

pub(super) fn ct_sectpr_order(local: &str) -> usize {
    match local {
        "headerReference" => 1,
        "footerReference" => 2,
        "footnotePr" => 3,
        "endnotePr" => 4,
        "type" => 5,
        "pgSz" => 6,
        "pgMar" => 7,
        "paperSrc" => 8,
        "pgBorders" => 9,
        "lnNumType" => 10,
        "pgNumType" => 11,
        "cols" => 12,
        "formProt" => 13,
        "vAlign" => 14,
        "noEndnote" => 15,
        "titlePg" => 16,
        "textDirection" => 17,
        "bidi" => 18,
        "rtlGutter" => 19,
        "docGrid" => 20,
        "printerSettings" => 21,
        "sectPrChange" => 22,
        _ => 100,
    }
}

/// ECMA-376 Part 1 §17.15.1.78 `CT_Settings` element sequence order.
fn ct_settings_order(local: &str) -> usize {
    match local {
        "writeProtection" => 1,
        "view" => 2,
        "zoom" => 3,
        "removePersonalInformation" => 4,
        "removeDateAndTime" => 5,
        "doNotDisplayPageBoundaries" => 6,
        "displayBackgroundShape" => 7,
        "printPostScriptOverText" => 8,
        "printFractionalCharacterWidth" => 9,
        "printFormsData" => 10,
        "embedTrueTypeFonts" => 11,
        "embedSystemFonts" => 12,
        "saveSubsetFonts" => 13,
        "saveFormsData" => 14,
        "mirrorMargins" => 15,
        "alignBordersAndEdges" => 16,
        "bordersDoNotSurroundHeader" => 17,
        "bordersDoNotSurroundFooter" => 18,
        "gutterAtTop" => 19,
        "hideSpellingErrors" => 20,
        "hideGrammaticalErrors" => 21,
        "activeWritingStyle" => 22,
        "proofState" => 23,
        "formsDesign" => 24,
        "attachedTemplate" => 25,
        "linkStyles" => 26,
        "stylePaneFormatFilter" => 27,
        "stylePaneSortMethod" => 28,
        "documentType" => 29,
        "mailMerge" => 30,
        "revisionView" => 31,
        "trackRevisions" => 32,
        "doNotTrackMoves" => 33,
        "doNotTrackFormatting" => 34,
        "documentProtection" => 35,
        "autoFormatOverride" => 36,
        "styleLockTheme" => 37,
        "styleLockQFSet" => 38,
        "defaultTabStop" => 39,
        "autoHyphenation" => 40,
        "consecutiveHyphenLimit" => 41,
        "hyphenationZone" => 42,
        "doNotHyphenateCaps" => 43,
        "showEnvelope" => 44,
        "summaryLength" => 45,
        "clickAndTypeStyle" => 46,
        "defaultTableStyle" => 47,
        "evenAndOddHeaders" => 48,
        "bookFoldRevPrinting" => 49,
        "bookFoldPrinting" => 50,
        "bookFoldPrintingSheets" => 51,
        "drawingGridHorizontalSpacing" => 52,
        "drawingGridVerticalSpacing" => 53,
        "displayHorizontalDrawingGridEvery" => 54,
        "displayVerticalDrawingGridEvery" => 55,
        "doNotUseMarginsForDrawingGridOrigin" => 56,
        "drawingGridHorizontalOrigin" => 57,
        "drawingGridVerticalOrigin" => 58,
        "doNotShadeFormData" => 59,
        "punctuationKerning" => 60,
        "characterSpacingControl" => 61,
        "printTwoOnOne" => 62,
        "strictFirstAndLastChars" => 63,
        "noLineBreaksAfter" => 64,
        "noLineBreaksBefore" => 65,
        "savePreviewPicture" => 66,
        "doNotValidateAgainstSchema" => 67,
        "saveInvalidXml" => 68,
        "ignoreMixedContent" => 69,
        "alwaysShowPlaceholderText" => 70,
        "doNotDemarcateInvalidXml" => 71,
        "saveXmlDataOnly" => 72,
        "useXSLTWhenSaving" => 73,
        "saveThroughXslt" => 74,
        "showXMLTags" => 75,
        "alwaysMergeEmptyNamespace" => 76,
        "updateFields" => 77,
        "hdrShapeDefaults" => 78,
        "footnotePr" => 79,
        "endnotePr" => 80,
        "compat" => 81,
        "docVars" => 82,
        "rsids" => 83,
        "mathPr" => 84,
        "uiCompat97To2003" => 85,
        "attachedSchema" => 86,
        "themeFontLang" => 87,
        "clrSchemeMapping" => 88,
        "doNotIncludeSubdocsInStats" => 89,
        "doNotAutoCompressPictures" => 90,
        "forceUpgrade" => 91,
        "captions" => 92,
        "readModeInkLockDown" => 93,
        "smartTagType" => 94,
        "schemaLibrary" => 95,
        "shapeDefaults" => 96,
        "doNotEmbedSmartTags" => 97,
        "decimalSymbol" => 98,
        "listSeparator" => 99,
        _ => 1000,
    }
}

pub(super) fn upsert_child_slot(
    children: &mut Vec<(String, String)>,
    local: &str,
    new_xml: Option<String>,
) {
    children.retain(|(name, _)| name != local);
    if let Some(xml) = new_xml {
        children.push((local.to_string(), xml));
    }
}

pub(super) fn float_diff(a: f64, b: f64) -> bool {
    (a - b).abs() > 1e-3
}

pub(super) fn page_setup_differs(snap: &PageSetup, geom: &SectionGeometry) -> bool {
    size_differs(snap, geom) || margins_differ(snap, geom) || grid_differs(snap, geom)
}

fn size_differs(snap: &PageSetup, geom: &SectionGeometry) -> bool {
    float_diff(snap.width_mm, geom.pg_w_mm) || float_diff(snap.height_mm, geom.pg_h_mm)
}

fn margins_differ(snap: &PageSetup, geom: &SectionGeometry) -> bool {
    float_diff(snap.margin_top_mm, geom.margin_top_mm)
        || float_diff(snap.margin_bottom_mm, geom.margin_bottom_mm)
        || float_diff(snap.margin_left_mm, geom.margin_left_mm)
        || float_diff(snap.margin_right_mm, geom.margin_right_mm)
        || snap.header_distance_mm != geom.header_distance_mm
        || snap.footer_distance_mm != geom.footer_distance_mm
        || snap.gutter_mm != geom.gutter_mm
}

fn grid_differs(snap: &PageSetup, geom: &SectionGeometry) -> bool {
    snap.doc_grid_type != geom.doc_grid_type
        || snap.doc_grid_line_pitch_pt != geom.doc_grid_line_pitch_pt
        || snap.doc_grid_char_space_pt != geom.doc_grid_char_space_pt
}

/// Preserves original shell `<w:sectPr>` verbatim unless page setup, `SectionConfig`, or
/// header/footer overrides require updating specific child tags in ECMA-376 `CT_SectPr` order.
pub(super) fn patch_sect_pr_xml(
    sect_xml: &str,
    snapshot_page: Option<&PageSetup>,
    geom: &SectionGeometry,
    hf_override: Option<&SectionHeaderFooterRefs>,
    force_title_pg: Option<bool>,
    force_page_cfg: Option<&SectionConfig>,
) -> Result<String, String> {
    let page_changed = snapshot_page
        .map(|s| page_setup_differs(s, geom))
        .unwrap_or(false);
    let has_cfg_num = force_page_cfg
        .map(|c| c.page_number_style.is_some() || c.page_number_start.is_some())
        .unwrap_or(false);
    let has_break = force_page_cfg
        .and_then(|c| c.break_type.as_deref())
        .is_some();

    if !page_changed
        && hf_override.is_none()
        && force_title_pg.is_none()
        && !has_cfg_num
        && !has_break
    {
        return Ok(sect_xml.to_string());
    }

    let mut split = split_direct_children(sect_xml)?;
    if let Some(hf) = hf_override {
        split
            .children
            .retain(|(n, _)| n != "headerReference" && n != "footerReference");
        split.children.push((
            "headerReference".to_string(),
            format!(
                "<w:headerReference w:type=\"default\" r:id=\"{}\"/>",
                hf.default_hdr_rid
            ),
        ));
        if let Some(ref rid) = hf.first_hdr_rid {
            split.children.push((
                "headerReference".to_string(),
                format!("<w:headerReference w:type=\"first\" r:id=\"{rid}\"/>"),
            ));
        }
        if let Some(ref rid) = hf.even_hdr_rid {
            split.children.push((
                "headerReference".to_string(),
                format!("<w:headerReference w:type=\"even\" r:id=\"{rid}\"/>"),
            ));
        }
        split.children.push((
            "footerReference".to_string(),
            format!(
                "<w:footerReference w:type=\"default\" r:id=\"{}\"/>",
                hf.default_ftr_rid
            ),
        ));
        if let Some(ref rid) = hf.first_ftr_rid {
            split.children.push((
                "footerReference".to_string(),
                format!("<w:footerReference w:type=\"first\" r:id=\"{rid}\"/>"),
            ));
        }
        if let Some(ref rid) = hf.even_ftr_rid {
            split.children.push((
                "footerReference".to_string(),
                format!("<w:footerReference w:type=\"even\" r:id=\"{rid}\"/>"),
            ));
        }
    }

    if let Some(cfg) = force_page_cfg {
        if let Some(ref bt) = cfg.break_type {
            let mapped = match bt.to_ascii_lowercase().as_str() {
                "continuous" => "continuous",
                "evenpage" | "even_page" => "evenPage",
                "oddpage" | "odd_page" => "oddPage",
                _ => "nextPage",
            };
            upsert_child_slot(
                &mut split.children,
                "type",
                Some(format!("<w:type w:val=\"{mapped}\"/>")),
            );
        }
        if cfg.page_number_style.is_some() || cfg.page_number_start.is_some() {
            let existing_pg = split
                .children
                .iter()
                .find(|(n, _)| n == "pgNumType")
                .map(|(_, xml)| xml.as_str());
            let mut existing_fmt = None;
            let mut existing_start = None;
            if let Some(pg_xml) = existing_pg {
                let mut rdr = Reader::from_str(pg_xml);
                let mut b = Vec::new();
                while let Ok(ev) = rdr.read_event_into(&mut b) {
                    match ev {
                        Event::Start(ref e) | Event::Empty(ref e) => {
                            existing_fmt = attr_val(e, "w:fmt");
                            existing_start = attr_val(e, "w:start");
                            break;
                        }
                        Event::Eof => break,
                        _ => {}
                    }
                    b.clear();
                }
            }
            let fmt = cfg
                .page_number_style
                .as_deref()
                .and_then(|s| match s.to_ascii_lowercase().as_str() {
                    "decimal" => Some("decimal".to_string()),
                    "lowerroman" | "lower_roman" => Some("lowerRoman".to_string()),
                    "upperroman" | "upper_roman" => Some("upperRoman".to_string()),
                    _ => None,
                })
                .or(existing_fmt);
            let start_val = cfg
                .page_number_start
                .map(|s| s.to_string())
                .or(existing_start);
            let mut attrs = Vec::new();
            if let Some(f) = fmt {
                attrs.push(format!("w:fmt=\"{f}\""));
            }
            if let Some(st) = start_val {
                attrs.push(format!("w:start=\"{st}\""));
            }
            if !attrs.is_empty() {
                upsert_child_slot(
                    &mut split.children,
                    "pgNumType",
                    Some(format!("<w:pgNumType {}/>", attrs.join(" "))),
                );
            }
        }
    }

    if snapshot_page.is_some_and(|s| size_differs(s, geom)) {
        let pg_w = mm_to_twips(geom.pg_w_mm);
        let pg_h = mm_to_twips(geom.pg_h_mm);
        let pg_sz = if geom.is_landscape {
            format!("<w:pgSz w:w=\"{pg_w}\" w:h=\"{pg_h}\" w:orient=\"landscape\"/>")
        } else {
            format!("<w:pgSz w:w=\"{pg_w}\" w:h=\"{pg_h}\"/>")
        };
        upsert_child_slot(&mut split.children, "pgSz", Some(pg_sz));
    }
    if snapshot_page.is_some_and(|s| margins_differ(s, geom)) {
        let m_top = mm_to_twips(geom.margin_top_mm);
        let m_bottom = mm_to_twips(geom.margin_bottom_mm);
        let m_left = mm_to_twips(geom.margin_left_mm);
        let m_right = mm_to_twips(geom.margin_right_mm);
        let m_header = geom.header_distance_mm.map(mm_to_twips).unwrap_or(851);
        let m_footer = geom.footer_distance_mm.map(mm_to_twips).unwrap_or(992);
        let m_gutter = geom.gutter_mm.map(mm_to_twips).unwrap_or(0);
        upsert_child_slot(
            &mut split.children,
            "pgMar",
            Some(format!(
                "<w:pgMar w:top=\"{m_top}\" w:right=\"{m_right}\" w:bottom=\"{m_bottom}\" w:left=\"{m_left}\" w:header=\"{m_header}\" w:footer=\"{m_footer}\" w:gutter=\"{m_gutter}\"/>"
            )),
        );
    }
    if snapshot_page.is_some_and(|s| grid_differs(s, geom)) {
        let mut grid_attrs = Vec::new();
        if let Some(gt) = geom.doc_grid_type.as_deref() {
            let mapped = match gt {
                "none" => "default",
                "lines" => "lines",
                "linesAndChars" => "linesAndChars",
                other => other,
            };
            grid_attrs.push(format!("w:type=\"{mapped}\""));
        }
        let line_pitch = geom.doc_grid_line_pitch_pt.map(pt_to_twips).unwrap_or(312);
        grid_attrs.push(format!("w:linePitch=\"{line_pitch}\""));
        if let Some(cs) = geom.doc_grid_char_space_pt {
            grid_attrs.push(format!("w:charSpace=\"{}\"", (cs * 4096.0).round() as i64));
        }
        upsert_child_slot(
            &mut split.children,
            "docGrid",
            Some(format!("<w:docGrid {}/>", grid_attrs.join(" "))),
        );
    }

    if let Some(tp) = force_title_pg {
        upsert_child_slot(
            &mut split.children,
            "titlePg",
            if tp {
                Some("<w:titlePg/>".to_string())
            } else {
                None
            },
        );
    }

    split
        .children
        .sort_by_key(|(name, _)| ct_sectpr_order(name));
    let body: String = split.children.into_iter().map(|(_, s)| s).collect();
    Ok(format!("{}{body}{}", split.open_tag, split.close_tag))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum UpdateFieldsPolicy {
    Preserve,
    Enable,
    Strip,
}

pub(super) fn patch_settings_xml_with_policy(
    existing_xml: Option<&str>,
    policy: UpdateFieldsPolicy,
    need_even_odd: bool,
) -> Result<Vec<u8>, String> {
    let Some(raw) = existing_xml.map(str::trim).filter(|s| !s.is_empty()) else {
        return build_settings_xml(policy == UpdateFieldsPolicy::Enable, need_even_odd);
    };
    let has_upd = raw.contains("<w:updateFields") || raw.contains(":updateFields");
    let has_eo = raw.contains("<w:evenAndOddHeaders");
    let needs_upd_change = match policy {
        UpdateFieldsPolicy::Preserve => false,
        UpdateFieldsPolicy::Enable => !has_upd,
        UpdateFieldsPolicy::Strip => has_upd,
    };
    if !needs_upd_change && (!need_even_odd || has_eo) {
        return Ok(raw.as_bytes().to_vec());
    }

    let mut split = split_direct_children(raw)?;
    if need_even_odd && !has_eo {
        split.children.push((
            "evenAndOddHeaders".to_string(),
            "<w:evenAndOddHeaders/>".to_string(),
        ));
    }
    match policy {
        UpdateFieldsPolicy::Preserve => {}
        UpdateFieldsPolicy::Enable if !has_upd => {
            split.children.push((
                "updateFields".to_string(),
                "<w:updateFields w:val=\"true\"/>".to_string(),
            ));
        }
        UpdateFieldsPolicy::Enable => {}
        UpdateFieldsPolicy::Strip => {
            split.children.retain(|(name, _)| name != "updateFields");
        }
    }
    split
        .children
        .sort_by_key(|(name, _)| ct_settings_order(name));

    let body: String = split.children.into_iter().map(|(_, s)| s).collect();
    Ok(format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>{}{body}{}",
        split.open_tag, split.close_tag
    )
    .into_bytes())
}

#[cfg_attr(not(test), allow(dead_code))]
pub(super) fn patch_settings_xml(
    existing_xml: Option<&str>,
    need_update_fields: bool,
    need_even_odd: bool,
) -> Result<Vec<u8>, String> {
    let policy = if need_update_fields {
        UpdateFieldsPolicy::Enable
    } else {
        UpdateFieldsPolicy::Preserve
    };
    patch_settings_xml_with_policy(existing_xml, policy, need_even_odd)
}

pub(super) fn set_settings_even_odd_headers(
    existing_xml: Option<&str>,
    need_even_odd: bool,
) -> Result<String, String> {
    let Some(raw) = existing_xml.map(str::trim).filter(|s| !s.is_empty()) else {
        let bytes = build_settings_xml(false, need_even_odd)?;
        return String::from_utf8(bytes).map_err(|e| e.to_string());
    };
    let has_eo = raw.contains("<w:evenAndOddHeaders");
    if need_even_odd && has_eo && raw.contains("<w:evenAndOddHeaders/>") {
        return Ok(raw.to_string());
    }
    if !need_even_odd && !has_eo {
        return Ok(raw.to_string());
    }
    let mut split = split_direct_children(raw)?;
    upsert_child_slot(
        &mut split.children,
        "evenAndOddHeaders",
        if need_even_odd {
            Some("<w:evenAndOddHeaders/>".to_string())
        } else {
            None
        },
    );
    split
        .children
        .sort_by_key(|(name, _)| ct_settings_order(name));
    let body: String = split.children.into_iter().map(|(_, s)| s).collect();
    Ok(format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>{}{body}{}",
        split.open_tag, split.close_tag
    ))
}

/// Ensures non-colliding `rIdOd{n}`, `odHeader{n}.xml`, and `odFooter{n}.xml`.
pub(super) struct OdIdAllocator {
    used_rids: HashSet<String>,
    used_parts: HashSet<String>,
    next_rid: usize,
    next_hdr: usize,
    next_ftr: usize,
}

impl OdIdAllocator {
    pub(super) fn from_existing(
        rels: &[crate::template_pkg::SanitizedRel],
        existing_paths: &[String],
    ) -> Self {
        let used_rids = rels.iter().map(|r| r.id.clone()).collect();
        let used_parts = existing_paths.iter().cloned().collect();
        Self {
            used_rids,
            used_parts,
            next_rid: 1,
            next_hdr: 1,
            next_ftr: 1,
        }
    }

    pub(super) fn alloc_rid(&mut self) -> String {
        loop {
            let cand = format!("rIdOd{}", self.next_rid);
            self.next_rid += 1;
            if self.used_rids.insert(cand.clone()) {
                return cand;
            }
        }
    }

    pub(super) fn alloc_header_filename(&mut self) -> String {
        loop {
            let filename = format!("odHeader{}.xml", self.next_hdr);
            self.next_hdr += 1;
            let zip_path = format!("word/{filename}");
            if self.used_parts.insert(zip_path) {
                return filename;
            }
        }
    }

    pub(super) fn alloc_footer_filename(&mut self) -> String {
        loop {
            let filename = format!("odFooter{}.xml", self.next_ftr);
            self.next_ftr += 1;
            let zip_path = format!("word/{filename}");
            if self.used_parts.insert(zip_path) {
                return filename;
            }
        }
    }
}
