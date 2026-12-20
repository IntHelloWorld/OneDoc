use super::body_regions::FldMarker;
use super::source_document::{read_source_document, SourceDocument};
use crate::models::{HfKind, SourceFormatReport, SourceFormatRequest, SourceFormatTarget};

mod paragraphs;
#[cfg(test)]
mod tests;

/// Only the report crosses IPC. The resolver reads exact XML slices from the
/// same normalized source as the structure tree.
#[derive(Debug)]
pub struct SourceFormatContext {
    pub report: SourceFormatReport,
    pub paragraph_xml: String,
    pub run_xml: Vec<String>,
    pub section_xml: Option<String>,
    pub table_style: Option<String>,
}

struct Story<'a> {
    part: &'a str,
    xml: &'a str,
    section_index: usize,
    child_idx: Option<usize>,
    shared_sections: Vec<usize>,
    lock_reasons: Vec<String>,
    field_depth: usize,
}

fn body_story(doc: &SourceDocument, child_idx: usize) -> Result<Story<'_>, String> {
    let child = doc
        .infos
        .get(child_idx)
        .ok_or_else(|| format!("原文块索引 {child_idx} 超出原文范围"))?;
    // A cached field may start in an earlier paragraph or table.
    let field_depth = doc.infos[..child_idx]
        .iter()
        .flat_map(|c| &c.fld_markers)
        .fold(0usize, |depth, marker| match marker {
            FldMarker::Begin => depth + 1,
            FldMarker::End => depth.saturating_sub(1),
        });
    Ok(Story {
        part: "word/document.xml",
        xml: &child.raw_xml,
        section_index: doc.sec_plan.child_section_index[child_idx],
        child_idx: Some(child_idx),
        shared_sections: Vec::new(),
        lock_reasons: Vec::new(),
        field_depth,
    })
}

fn hf_story<'a>(
    doc: &'a SourceDocument,
    section_index: usize,
    zone: &str,
    variant: &str,
) -> Result<Story<'a>, String> {
    if section_index == 0 || section_index > doc.sec_plan.sections.len() {
        return Err(format!("第 {section_index} 节超出原文范围"));
    }
    let store = match zone {
        "header" => &doc.headers,
        "footer" => &doc.footers,
        _ => return Err("原文区域必须是页眉或页脚".to_string()),
    };
    let kind = match variant {
        "default" => HfKind::Default,
        "first" => HfKind::First,
        "even" => HfKind::Even,
        _ => return Err("页眉页脚类型必须是常规页、首页或偶数页".to_string()),
    };
    let mut story = Story {
        part: "",
        xml: "",
        section_index,
        child_idx: None,
        shared_sections: Vec::new(),
        lock_reasons: Vec::new(),
        field_depth: 0,
    };
    if let Some(scope) = doc.header_footer_scopes.iter().find(|scope| {
        scope.section_index == section_index
            && scope.zone == zone
            && scope.header_footer_kind == kind
    }) {
        story.part = &scope.part;
        story.xml = &store[&scope.part];
        story
            .shared_sections
            .clone_from(&scope.sync_section_indices);
        story.lock_reasons.clone_from(&scope.lock_reasons);
    }
    Ok(story)
}

pub fn inspect_source_location(
    bytes: &[u8],
    request: &SourceFormatRequest,
) -> Result<SourceFormatContext, String> {
    let doc = read_source_document(bytes)?;
    let story = match &request.target {
        SourceFormatTarget::Direct { .. } => return Err("应先核对当前模板页面的排版输入".into()),
        SourceFormatTarget::Body { child_idx } => body_story(&doc, *child_idx)?,
        SourceFormatTarget::HeaderFooter {
            section_index,
            zone,
            variant,
        } => hf_story(&doc, *section_index, zone, variant)?,
    };
    let mut warnings = doc.warnings.clone();
    if story.part.is_empty() {
        warnings.push(format!(
            "第 {} 节未启用此页眉页脚，或无法确定对应部件。",
            story.section_index
        ));
    }
    let section = &doc.sec_plan.sections[story.section_index - 1];
    let locked = !story.lock_reasons.is_empty();
    warnings.extend(story.lock_reasons);
    let report = SourceFormatReport {
        effective_profile: None,
        part: story.part.to_string(),
        section_index: story.section_index,
        child_idx: story.child_idx,
        shared_sections: story.shared_sections,
        locked,
        paragraphs: Vec::new(),
        paragraph_index: request.paragraph_index.unwrap_or(0),
        runs: Vec::new(),
        run_index: request.run_index,
        properties: Vec::new(),
        warnings,
    };
    let mut context = SourceFormatContext {
        report,
        paragraph_xml: String::new(),
        run_xml: Vec::new(),
        section_xml: section.section_xml.clone(),
        table_style: None,
    };
    let namespaces = if story.child_idx.is_some() {
        doc.body_namespaces.as_slice()
    } else {
        &[]
    };
    paragraphs::read_paragraphs(&mut context, story.xml, namespaces, story.field_depth)?;
    let report = &mut context.report;
    if report.paragraphs.is_empty() && request.paragraph_index.is_none() {
        if !story.part.is_empty() {
            report
                .warnings
                .push("此处没有可检查的 Word 段落。".to_string());
        }
    } else if report.paragraph_index >= report.paragraphs.len() {
        return Err(format!(
            "段落索引 {} 超出所选原文范围",
            report.paragraph_index
        ));
    }
    if let Some(run_idx) = request.run_index {
        if run_idx >= report.runs.len() {
            return Err(format!("文字片段索引 {run_idx} 超出所选段落范围"));
        }
    }
    Ok(context)
}
