use super::package::{assemble_dotx_zip_entries, serialize_dotx_zip_entries};
use super::sanitizer::SanitizedDotxShell;
use super::shell_hash::compute_shell_hash;
use super::{MAX_DOTX_ARCHIVE_BYTES, MAX_DOTX_ENTRIES, ONEDOC_META_VERSION};
use crate::models::{
    ColorPalette, DotxMetadata, DotxRoleMap, HeaderFooterConfig, HeadingNumbering,
    OdtplNetBudgetReport, PageSetup, StyleProfile, TableStyleSpec, TemplateSkeleton, TextStyleSpec,
    TypographySet,
};

fn placeholder_text_spec() -> TextStyleSpec {
    TextStyleSpec {
        font_zh: "宋体".to_string(),
        font_en: "Times New Roman".to_string(),
        size_pt: 12.0,
        bold: false,
        italic: false,
        color: "#000000".to_string(),
        align: "left".to_string(),
        line_spacing_rule: "multiple".to_string(),
        line_spacing_value: 1.5,
        space_before_pt: 0.0,
        space_after_pt: 0.0,
        first_line_indent_chars: 0.0,
        keep_with_next: None,
        border_bottom: None,
        background_color: None,
    }
}

fn placeholder_style_profile() -> StyleProfile {
    let spec = placeholder_text_spec();
    StyleProfile {
        heading_layouts: None,
        table_layouts: None,
        paragraph_layouts: None,
        picture_placement: None,
        id: "net-budget-estimate".to_string(),
        name: "Budget Estimate".to_string(),
        description: String::new(),
        category: "custom".to_string(),
        schema_version: Some(1),
        page: PageSetup {
            size: "A4".to_string(),
            width_mm: 210.0,
            height_mm: 297.0,
            margin_top_mm: 25.4,
            margin_bottom_mm: 25.4,
            margin_left_mm: 25.4,
            margin_right_mm: 25.4,
            doc_grid_type: None,
            doc_grid_line_pitch_pt: None,
            doc_grid_char_space_pt: None,
            header_distance_mm: None,
            footer_distance_mm: None,
            gutter_mm: None,
        },
        header_footer: HeaderFooterConfig {
            show_header: false,
            header_text: String::new(),
            header_border_bottom: false,
            show_footer: false,
            footer_text: String::new(),
            show_page_number: false,
            page_number_format: "plain".to_string(),
            page_number_align: "center".to_string(),
            different_first_page: None,
            different_odd_even: None,
            even_header_text: None,
            first_page_header_text: None,
            first_page_footer_text: None,
            even_footer_align: None,
            even_page_number_align: None,
            page_number_size_pt: None,
            page_number_font: None,
        },
        colors: ColorPalette {
            primary: "#1E293B".to_string(),
            accent: "#2563EB".to_string(),
            text: "#1E293B".to_string(),
            muted: "#64748B".to_string(),
            border: "#CBD5E1".to_string(),
            table_header_bg: "#1E3A8A".to_string(),
            table_zebra_bg: "#F8FAFC".to_string(),
            callout_bg: "#EFF6FF".to_string(),
        },
        typography: TypographySet {
            title: spec.clone(),
            subtitle: spec.clone(),
            h1: spec.clone(),
            h2: spec.clone(),
            h3: spec.clone(),
            h4: spec.clone(),
            body: spec.clone(),
            quote: spec.clone(),
            caption: spec.clone(),
            table_header: spec.clone(),
            table_cell: spec,
        },
        numbering: HeadingNumbering {
            enabled: false,
            h1_pattern: "{n1}. ".to_string(),
            h2_pattern: "{n1}.{n2} ".to_string(),
            h3_pattern: "{n1}.{n2}.{n3} ".to_string(),
            h4_pattern: "{n1}.{n2}.{n3}.{n4} ".to_string(),
            scheme_id: None,
            suffix: None,
            unnumbered_titles: None,
            export_mode: None,
        },
        table: TableStyleSpec {
            style: "grid".to_string(),
            border_color: "#CBD5E1".to_string(),
            header_bg: "#1E3A8A".to_string(),
            header_text_color: "#FFFFFF".to_string(),
            zebra_bg: "#F8FAFC".to_string(),
            repeat_header: true,
            cell_padding_pt: 4.0,
        },
    }
}

fn round_ratio_percent(actual: u64, max: u64) -> f64 {
    if max == 0 {
        return 0.0;
    }
    ((actual as f64 / max as f64) * 1000.0).round() / 10.0
}

pub fn estimate_odtpl_net_budget(
    shell: &SanitizedDotxShell,
    skeleton: Option<&TemplateSkeleton>,
) -> OdtplNetBudgetReport {
    let mut meta = match shell.existing_meta {
        Some(ref existing) => existing.clone(),
        None => DotxMetadata {
            template_id: "net-budget-estimate".to_string(),
            shell_hash: compute_shell_hash(shell),
            meta_version: ONEDOC_META_VERSION,
            source_kind: "studio_session".to_string(),
            profile: placeholder_style_profile(),
            role_map: DotxRoleMap::default(),
            fonts: shell.fonts.clone(),
            double_numbering: None,
            slot_meta: Some(shell.slot_meta.clone()),
            fields: (!shell.fields.is_empty()).then(|| shell.fields.clone()),
            diagnostics: (!shell.diagnostics.is_empty()).then(|| shell.diagnostics.clone()),
            custom_xml_item_id: shell.existing_item_id.clone(),
            skeleton: None,
            snippets: None,
        },
    };
    if meta.template_id.trim().is_empty() {
        meta.template_id = "net-budget-estimate".to_string();
    }
    if let Some(skel) = skeleton {
        meta.skeleton = Some(skel.clone());
    }

    let media_count = shell.media.len();
    let media_bytes: u64 = shell.media.values().map(|b| b.len() as u64).sum();
    let mut media_sizes: Vec<(&str, usize)> = shell
        .media
        .iter()
        .map(|(p, b)| (p.as_str(), b.len()))
        .collect();
    media_sizes.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
    let largest_media_paths: Vec<String> = media_sizes
        .into_iter()
        .take(5)
        .map(|(p, _)| p.to_string())
        .collect();

    let (estimated_archive_bytes, estimated_entry_count, mut warnings) =
        match assemble_dotx_zip_entries(shell, &meta).and_then(|entries| {
            serialize_dotx_zip_entries(&entries, false).map(|z| (z, entries.len()))
        }) {
            Ok((zip_bytes, entry_count)) => (zip_bytes.len() as u64, entry_count, Vec::new()),
            Err(err) => {
                let raw_total = media_bytes
                    .saturating_add(shell.prefix_xml.len() as u64)
                    .saturating_add(shell.suffix_xml.len() as u64)
                    .saturating_add(
                        shell
                            .headers
                            .values()
                            .chain(shell.footers.values())
                            .map(|s| s.len() as u64)
                            .sum::<u64>(),
                    );
                (
                    raw_total,
                    11usize + shell.headers.len() + shell.footers.len() + media_count,
                    vec![format!("净体积预算估算遭遇异常: {err}")],
                )
            }
        };

    let max_archive_bytes = MAX_DOTX_ARCHIVE_BYTES;
    let max_entry_count = MAX_DOTX_ENTRIES;
    let bytes_ratio_percent = round_ratio_percent(estimated_archive_bytes, max_archive_bytes);
    let entries_ratio_percent =
        round_ratio_percent(estimated_entry_count as u64, max_entry_count as u64);

    let bytes_exceeded = estimated_archive_bytes > max_archive_bytes;
    let entries_exceeded = estimated_entry_count > max_entry_count;
    let bytes_warning = !bytes_exceeded
        && estimated_archive_bytes.saturating_mul(100) >= max_archive_bytes.saturating_mul(80);
    let entries_warning = !entries_exceeded
        && estimated_entry_count.saturating_mul(100) >= max_entry_count.saturating_mul(80);

    let status = if bytes_exceeded || entries_exceeded {
        "exceeded"
    } else if bytes_warning || entries_warning {
        "warning"
    } else {
        "ok"
    }
    .to_string();

    if bytes_exceeded {
        warnings.push(format!(
            "净模板压缩包体积已超出 8 MiB 上限 ({:.2} MiB / 8.00 MiB)：请将更多示例页划入正文替换区或排除冗余区，并精简固定区大图后再保存",
            estimated_archive_bytes as f64 / (1024.0 * 1024.0)
        ));
    } else if bytes_warning {
        warnings.push(format!(
            "净模板压缩包体积已达 8 MiB 上限的 {bytes_ratio_percent:.1}% ({:.2} MiB / 8.00 MiB)：建议检查固定区图片或排除非必要示例页",
            estimated_archive_bytes as f64 / (1024.0 * 1024.0)
        ));
    }

    if entries_exceeded {
        warnings.push(format!(
            "净模板归档文件数已超出 {max_entry_count} 个上限 ({estimated_entry_count} / {max_entry_count})：请合并冗余分节或排除含大量独立资源/媒体的固定区后再保存"
        ));
    } else if entries_warning {
        warnings.push(format!(
            "净模板归档文件数已达 {max_entry_count} 个上限的 {entries_ratio_percent:.1}% ({estimated_entry_count} / {max_entry_count})：建议精简固定区独立图片与分节页眉页脚"
        ));
    }

    OdtplNetBudgetReport {
        status,
        estimated_archive_bytes,
        max_archive_bytes,
        bytes_ratio_percent,
        estimated_entry_count,
        max_entry_count,
        entries_ratio_percent,
        media_count,
        media_bytes,
        warnings,
        largest_media_paths,
    }
}
