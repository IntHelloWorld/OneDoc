use std::collections::HashSet;

use crate::models::{DocBlock, TemplateSkeleton, TemplateSnippet};

pub const SUPPORTED_SKELETON_VERSION: u32 = 1;
pub const MAX_TEMPLATE_SNIPPETS: usize = 64;
pub const MAX_TEMPLATE_SNIPPET_BYTES: usize = 256 * 1024;
pub const MAX_CUSTOM_XML_EXTENSION_BYTES: usize = 2 * 1024 * 1024;

pub const IMAGE_BLOCK_REJECT_ERR: &str = "模板初始内容与常用内容暂不支持包含图片区块";
pub const SKELETON_HEADING_ONLY_ERR: &str = "模板初始内容纲要仅允许标题区块（DocBlock::Heading）";

/// Validates that every `DocBlock` in a template snippet is pure text/table/structural content.
/// Uses an exhaustive `match` with no wildcard arm so any new `DocBlock` variant must be
/// explicitly classified at compile time.
pub fn validate_blocks_pure_text_table(
    blocks: &[DocBlock],
    context_label: &str,
) -> Result<(), String> {
    for block in blocks {
        match block {
            DocBlock::Title { .. }
            | DocBlock::Subtitle { .. }
            | DocBlock::Heading { .. }
            | DocBlock::Paragraph { .. }
            | DocBlock::List { .. }
            | DocBlock::Quote { .. }
            | DocBlock::CodeBlock { .. }
            | DocBlock::Table { .. }
            | DocBlock::Divider { .. }
            | DocBlock::PageBreak { .. }
            | DocBlock::Toc { .. }
            | DocBlock::SectionBreak { .. } => {}
            DocBlock::Image { .. } => {
                return Err(format!("{IMAGE_BLOCK_REJECT_ERR}（{context_label}）"));
            }
        }
    }
    Ok(())
}

/// Validates that a template skeleton contains ONLY `DocBlock::Heading` blocks (or empty `[]`).
/// Uses an exhaustive `match` across all 13 `DocBlock` variants with zero wildcard arm.
pub fn validate_template_skeleton(skeleton: &TemplateSkeleton) -> Result<(), String> {
    if skeleton.version != SUPPORTED_SKELETON_VERSION {
        return Err(format!(
            "不支持的模板初始内容版本 v{}（当前支持 v{SUPPORTED_SKELETON_VERSION}）",
            skeleton.version
        ));
    }
    for block in &skeleton.blocks {
        match block {
            DocBlock::Heading { .. } => {}
            DocBlock::Image { .. } => {
                return Err(format!("{IMAGE_BLOCK_REJECT_ERR}（初始内容）"));
            }
            DocBlock::Title { .. }
            | DocBlock::Subtitle { .. }
            | DocBlock::Paragraph { .. }
            | DocBlock::List { .. }
            | DocBlock::Quote { .. }
            | DocBlock::CodeBlock { .. }
            | DocBlock::Table { .. }
            | DocBlock::Divider { .. }
            | DocBlock::PageBreak { .. }
            | DocBlock::Toc { .. }
            | DocBlock::SectionBreak { .. } => {
                return Err(SKELETON_HEADING_ONLY_ERR.to_string());
            }
        }
    }
    Ok(())
}

pub fn validate_template_snippets(snippets: &[TemplateSnippet]) -> Result<(), String> {
    if snippets.len() > MAX_TEMPLATE_SNIPPETS {
        return Err(format!(
            "模板常用内容条目数量超出上限（最多 {MAX_TEMPLATE_SNIPPETS} 条，当前 {} 条）",
            snippets.len()
        ));
    }
    let mut seen_ids = HashSet::new();
    for snippet in snippets {
        let trimmed_id = snippet.id.trim();
        let trimmed_title = snippet.title.trim();
        if trimmed_id.is_empty() {
            return Err("模板常用内容条目缺少有效标识 id".to_string());
        }
        if !seen_ids.insert(trimmed_id.to_string()) {
            return Err(format!("模板常用内容存在重复标识 id: {trimmed_id}"));
        }
        if trimmed_title.is_empty() {
            return Err("模板常用内容条目名称不能为空".to_string());
        }
        validate_blocks_pure_text_table(&snippet.blocks, &format!("常用内容「{trimmed_title}」"))?;
        let serialized = serde_json::to_vec(snippet)
            .map_err(|e| format!("序列化常用内容「{trimmed_title}」失败: {e}"))?;
        if serialized.len() > MAX_TEMPLATE_SNIPPET_BYTES {
            return Err(format!(
                "模板常用内容「{trimmed_title}」大小超出单条上限（最多 {} KiB，当前 {} KiB）",
                MAX_TEMPLATE_SNIPPET_BYTES / 1024,
                serialized.len().div_ceil(1024)
            ));
        }
    }
    Ok(())
}

pub(super) fn validate_template_layouts(
    profile: &crate::models::StyleProfile,
    skeleton: Option<&TemplateSkeleton>,
    snippets: Option<&[TemplateSnippet]>,
) -> Result<(), String> {
    use crate::models::{
        validate_heading_layouts, validate_heading_references, validate_table_layouts,
        validate_table_references,
    };
    validate_heading_layouts(profile.layouts())?;
    validate_table_layouts(profile.table_layouts.as_deref())?;
    if let Some(skeleton) = skeleton {
        validate_heading_references(profile.layouts(), &skeleton.blocks)?;
    }
    for snippet in snippets.into_iter().flatten() {
        validate_heading_references(profile.layouts(), &snippet.blocks)?;
        validate_table_references(profile.table_layouts.as_deref(), &snippet.blocks)?;
    }
    Ok(())
}

pub fn validate_template_payload(
    skeleton: Option<&TemplateSkeleton>,
    snippets: Option<&[TemplateSnippet]>,
) -> Result<(), String> {
    if let Some(skel) = skeleton {
        validate_template_skeleton(skel)?;
    }
    if let Some(items) = snippets {
        validate_template_snippets(items)?;
    }
    Ok(())
}

pub fn validate_custom_xml_extension_size(xml_bytes: &[u8]) -> Result<(), String> {
    if xml_bytes.len() > MAX_CUSTOM_XML_EXTENSION_BYTES {
        return Err(format!(
            "模板扩展元数据超过单条 customXml 上限（最多 {} MiB，当前 {} 字节）",
            MAX_CUSTOM_XML_EXTENSION_BYTES / (1024 * 1024),
            xml_bytes.len()
        ));
    }
    Ok(())
}
