use super::comments::{
    attach_comment_to_paragraph, ensure_comments_content_type, ensure_comments_rel,
    max_comment_id_in_xml, merge_comments_xml, replace_occurrence_in_text, PendingComment,
};
use super::diff::{format_text_body_runs, render_diff_runs_xml, TrackChangeMeta};
use super::xml_helpers::{
    inject_ppr_track_marker, scan_paragraphs, strip_sect_pr_from_ppr, ParsedParagraph,
};
use super::{read_docx_entries_safely, DocxPatchOperation, DocxPatchResult};
use crate::common::crypto::current_iso_utc;
use crate::common::xml::escape_xml_attr;
use std::fs::{self, File};
use std::io::{Cursor, Write};
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};
pub fn patch_docx(
    source_path: &str,
    output_path: &str,
    operations: Vec<DocxPatchOperation>,
    author: Option<String>,
) -> Result<DocxPatchResult, String> {
    let entries = {
        let file = File::open(source_path).map_err(|e| format!("读取源 .docx 失败: {e}"))?;
        let mut archive = ZipArchive::new(file).map_err(|e| format!("无效的 .docx 压缩包: {e}"))?;
        read_docx_entries_safely(&mut archive)?
    };

    let doc_xml = entries
        .iter()
        .find(|e| !e.is_dir && e.name == "word/document.xml")
        .ok_or_else(|| "源 .docx 缺少 word/document.xml".to_string())
        .and_then(|e| {
            std::str::from_utf8(&e.bytes)
                .map(|s| s.to_string())
                .map_err(|err| format!("读取 word/document.xml 失败: {err}"))
        })?;

    let existing_comments_xml = entries
        .iter()
        .find(|e| !e.is_dir && e.name == "word/comments.xml")
        .and_then(|e| std::str::from_utf8(&e.bytes).ok().map(|s| s.to_string()));

    let (paragraphs, tc_p_counts, mut max_rev_id) = scan_paragraphs(&doc_xml)?;
    if let Some(ref cxml) = existing_comments_xml {
        max_rev_id = max_rev_id.max(max_comment_id_in_xml(cxml));
    }

    let mut next_id = max_rev_id + 1;
    let default_author = author
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or("OneDoc AI")
        .to_string();
    let date = current_iso_utc();

    #[derive(Clone)]
    struct ParaState {
        orig: ParsedParagraph,
        current_xml: String,
        current_text: String,
        deleted_hard: bool,
        deleted_tracked: bool,
        inserted_after: Vec<String>,
    }

    let mut states: Vec<ParaState> = paragraphs
        .into_iter()
        .map(|p| {
            let current_xml = doc_xml[p.start..p.end].to_string();
            let current_text = p.text.clone();
            ParaState {
                orig: p,
                current_xml,
                current_text,
                deleted_hard: false,
                deleted_tracked: false,
                inserted_after: Vec::new(),
            }
        })
        .collect();

    let mut tc_remaining_counts = tc_p_counts;
    let mut applied_count = 0usize;
    let mut track_changes_count = 0usize;
    let mut pending_comments: Vec<PendingComment> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();

    for op in operations {
        match op {
            DocxPatchOperation::ReplaceParagraph {
                paragraph_index,
                new_text,
                as_track_change,
            } => {
                let Some(st) = states.get_mut(paragraph_index) else {
                    warnings.push(format!(
                        "replace_paragraph: 段落索引 {} 超出范围（共 {} 段）",
                        paragraph_index,
                        states.len()
                    ));
                    continue;
                };
                if st.deleted_hard || st.deleted_tracked {
                    warnings.push(format!(
                        "replace_paragraph: 段落 {} 已被删除，跳过替换",
                        paragraph_index
                    ));
                    continue;
                }
                let track = as_track_change.unwrap_or(true);
                let mut meta = TrackChangeMeta {
                    author: &default_author,
                    date: &date,
                    next_id: &mut next_id,
                    track_count: &mut track_changes_count,
                };
                let runs_xml = render_diff_runs_xml(
                    &st.current_text,
                    &new_text,
                    st.orig.first_rpr_xml.as_deref(),
                    track,
                    &mut meta,
                );
                let preserved: String = st.orig.preserved_non_text_runs.concat();
                let ppr = st.orig.ppr_xml.as_deref().unwrap_or("");
                st.current_xml =
                    format!("{}{}{}{}</w:p>", st.orig.open_tag, ppr, runs_xml, preserved);
                st.current_text = new_text;
                applied_count += 1;
            }
            DocxPatchOperation::FindReplace {
                find,
                replace,
                occurrence,
                as_track_change,
            } => {
                if find.is_empty() {
                    warnings.push("find_replace: 查找内容不能为空".to_string());
                    continue;
                }
                let track = as_track_change.unwrap_or(true);
                let mut seen_matches = 0usize;
                let mut matched_any = false;
                for st in states.iter_mut() {
                    if st.deleted_hard || st.deleted_tracked {
                        continue;
                    }
                    let (new_text, changed) = replace_occurrence_in_text(
                        &st.current_text,
                        &find,
                        &replace,
                        occurrence,
                        &mut seen_matches,
                    );
                    if changed {
                        matched_any = true;
                        let mut meta = TrackChangeMeta {
                            author: &default_author,
                            date: &date,
                            next_id: &mut next_id,
                            track_count: &mut track_changes_count,
                        };
                        let runs_xml = render_diff_runs_xml(
                            &st.current_text,
                            &new_text,
                            st.orig.first_rpr_xml.as_deref(),
                            track,
                            &mut meta,
                        );
                        let preserved: String = st.orig.preserved_non_text_runs.concat();
                        let ppr = st.orig.ppr_xml.as_deref().unwrap_or("");
                        st.current_xml =
                            format!("{}{}{}{}</w:p>", st.orig.open_tag, ppr, runs_xml, preserved);
                        st.current_text = new_text;
                        applied_count += 1;
                    }
                }
                if !matched_any {
                    warnings.push(format!("find_replace: 未找到匹配文本 \"{}\"", find));
                }
            }
            DocxPatchOperation::InsertAfter {
                paragraph_index,
                text,
                style_id,
                as_track_change,
            } => {
                let Some(st) = states.get_mut(paragraph_index) else {
                    warnings.push(format!(
                        "insert_after: 段落索引 {} 超出范围（共 {} 段）",
                        paragraph_index,
                        states.len()
                    ));
                    continue;
                };
                let track = as_track_change.unwrap_or(true);
                let base_ppr = if let Some(ref sid) = style_id {
                    format!(
                        "<w:pPr><w:pStyle w:val=\"{}\"/></w:pPr>",
                        escape_xml_attr(sid)
                    )
                } else if let Some(ref orig_ppr) = st.orig.ppr_xml {
                    strip_sect_pr_from_ppr(orig_ppr)
                } else {
                    String::new()
                };
                let rpr = st.orig.first_rpr_xml.as_deref().unwrap_or("");
                let new_para_xml = if track {
                    let p_mark_id = next_id;
                    let run_ins_id = next_id + 1;
                    next_id += 2;
                    track_changes_count += 1;
                    let esc_author = escape_xml_attr(&default_author);
                    let marker = format!(
                        "<w:ins w:id=\"{}\" w:author=\"{}\" w:date=\"{}\"/>",
                        p_mark_id, esc_author, date
                    );
                    let ppr = inject_ppr_track_marker(
                        if base_ppr.is_empty() {
                            None
                        } else {
                            Some(&base_ppr)
                        },
                        &marker,
                    );
                    format!(
                        "<w:p>{}<w:ins w:id=\"{}\" w:author=\"{}\" w:date=\"{}\"><w:r>{}{}</w:r></w:ins></w:p>",
                        ppr,
                        run_ins_id,
                        esc_author,
                        date,
                        rpr,
                        format_text_body_runs("w:t", &text)
                    )
                } else {
                    format!(
                        "<w:p>{}<w:r>{}{}</w:r></w:p>",
                        base_ppr,
                        rpr,
                        format_text_body_runs("w:t", &text)
                    )
                };
                st.inserted_after.push(new_para_xml);
                applied_count += 1;
            }
            DocxPatchOperation::DeleteParagraph {
                paragraph_index,
                as_track_change,
            } => {
                let Some(st) = states.get_mut(paragraph_index) else {
                    warnings.push(format!(
                        "delete_paragraph: 段落索引 {} 超出范围（共 {} 段）",
                        paragraph_index,
                        states.len()
                    ));
                    continue;
                };
                if st.deleted_hard || st.deleted_tracked {
                    continue;
                }
                let track = as_track_change.unwrap_or(true);
                if track {
                    let p_mark_id = next_id;
                    let del_id = next_id + 1;
                    next_id += 2;
                    track_changes_count += 1;
                    let esc_author = escape_xml_attr(&default_author);
                    let marker = format!(
                        "<w:del w:id=\"{}\" w:author=\"{}\" w:date=\"{}\"/>",
                        p_mark_id, esc_author, date
                    );
                    let ppr = inject_ppr_track_marker(st.orig.ppr_xml.as_deref(), &marker);
                    let rpr = st.orig.first_rpr_xml.as_deref().unwrap_or("");
                    let del_body = if st.current_text.is_empty() {
                        String::new()
                    } else {
                        format!(
                            "<w:del w:id=\"{}\" w:author=\"{}\" w:date=\"{}\"><w:r>{}{}</w:r></w:del>",
                            del_id,
                            esc_author,
                            date,
                            rpr,
                            format_text_body_runs("w:delText", &st.current_text)
                        )
                    };
                    st.current_xml = format!("{}{}{}</w:p>", st.orig.open_tag, ppr, del_body);
                    st.current_text.clear();
                    st.deleted_tracked = true;
                    applied_count += 1;
                } else {
                    if let Some(tid) = st.orig.tc_id {
                        let count = tc_remaining_counts.entry(tid).or_insert(1);
                        if *count <= 1 {
                            st.current_xml = format!(
                                "{}{}</w:p>",
                                st.orig.open_tag,
                                st.orig.ppr_xml.as_deref().unwrap_or("")
                            );
                            st.current_text.clear();
                            warnings.push(format!(
                                "delete_paragraph: 段落 {} 为表格单元格唯一段落，已清空内容并保留空段落占位以保持结构有效",
                                paragraph_index
                            ));
                            applied_count += 1;
                            continue;
                        }
                        *count -= 1;
                    }
                    st.deleted_hard = true;
                    st.current_xml.clear();
                    st.current_text.clear();
                    applied_count += 1;
                }
            }
            DocxPatchOperation::AddComment {
                paragraph_index,
                target_text,
                comment,
                author: op_author,
            } => {
                let Some(st) = states.get_mut(paragraph_index) else {
                    warnings.push(format!(
                        "add_comment: 段落索引 {} 超出范围（共 {} 段）",
                        paragraph_index,
                        states.len()
                    ));
                    continue;
                };
                if st.deleted_hard {
                    warnings.push(format!(
                        "add_comment: 段落 {} 已被删除，无法添加批注",
                        paragraph_index
                    ));
                    continue;
                }
                let cid = next_id;
                next_id += 1;
                let comment_author = op_author
                    .as_deref()
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                    .unwrap_or(&default_author)
                    .to_string();
                st.current_xml = attach_comment_to_paragraph(
                    &st.current_xml,
                    target_text.as_deref(),
                    cid,
                    paragraph_index,
                    &mut warnings,
                );
                pending_comments.push(PendingComment {
                    id: cid,
                    author: comment_author,
                    date: date.clone(),
                    text: comment,
                });
                applied_count += 1;
            }
        }
    }

    // Splice updated paragraphs back into word/document.xml, keeping everything else byte-for-byte
    let mut new_doc_xml = String::with_capacity(doc_xml.len() + 2048);
    let mut cursor = 0usize;
    for st in &states {
        if st.orig.start > cursor {
            new_doc_xml.push_str(&doc_xml[cursor..st.orig.start]);
        }
        new_doc_xml.push_str(&st.current_xml);
        for ins_p in &st.inserted_after {
            new_doc_xml.push_str(ins_p);
        }
        cursor = st.orig.end;
    }
    if cursor < doc_xml.len() {
        new_doc_xml.push_str(&doc_xml[cursor..]);
    }

    let comments_added = pending_comments.len();
    let updated_comments_bytes = if comments_added > 0 {
        Some(merge_comments_xml(
            existing_comments_xml.as_deref(),
            &pending_comments,
        ))
    } else {
        None
    };

    // Rebuild ZIP preserving every untouched entry byte-for-byte
    let out_buf = Cursor::new(Vec::new());
    let mut zip_out = ZipWriter::new(out_buf);
    let mut wrote_comments = false;

    for entry in entries {
        let opts = SimpleFileOptions::default().compression_method(entry.compression);

        if entry.is_dir {
            zip_out
                .add_directory(&entry.name, opts)
                .map_err(|e| e.to_string())?;
            continue;
        }

        let final_bytes: Vec<u8> = if entry.name == "word/document.xml" {
            new_doc_xml.as_bytes().to_vec()
        } else if entry.name == "word/comments.xml" {
            wrote_comments = true;
            updated_comments_bytes.clone().unwrap_or(entry.bytes)
        } else if entry.name == "word/_rels/document.xml.rels" && comments_added > 0 {
            let s = String::from_utf8_lossy(&entry.bytes);
            ensure_comments_rel(&s)
        } else if entry.name == "[Content_Types].xml" && comments_added > 0 {
            let s = String::from_utf8_lossy(&entry.bytes);
            ensure_comments_content_type(&s)
        } else {
            entry.bytes
        };

        zip_out
            .start_file(&entry.name, opts)
            .map_err(|e| e.to_string())?;
        zip_out.write_all(&final_bytes).map_err(|e| e.to_string())?;
    }

    if let Some(ref cbytes) = updated_comments_bytes {
        if !wrote_comments {
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            zip_out
                .start_file("word/comments.xml", opts)
                .map_err(|e| e.to_string())?;
            zip_out.write_all(cbytes).map_err(|e| e.to_string())?;
        }
    }

    let final_zip_bytes = zip_out.finish().map_err(|e| e.to_string())?.into_inner();
    let out_p = Path::new(output_path);
    if let Some(parent) = out_p.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("创建输出目录失败: {e}"))?;
        }
    }
    fs::write(out_p, final_zip_bytes).map_err(|e| format!("写入导出文件失败: {e}"))?;

    Ok(DocxPatchResult {
        output_path: output_path.to_string(),
        applied_count,
        track_changes_count,
        comments_added,
        warnings,
    })
}
