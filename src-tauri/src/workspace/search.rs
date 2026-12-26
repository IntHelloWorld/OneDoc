use super::rules::{detect_kind, private_artifact, public_path, reference_path, should_ignore};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSearchHit {
    pub path: String,
    pub relative_path: String,
    pub name: String,
    pub kind: String,
    pub line_number: usize,
    pub snippet: String,
    pub match_count: usize,
}

pub(super) const MAX_PLAIN_TEXT_SEARCH_BYTES: u64 = 2 * 1024 * 1024; // 2 MiB

fn read_searchable_lines(path: &Path, kind: &str) -> Option<Vec<String>> {
    let path_str = reference_path(path.to_str()?).ok()?;
    let path = Path::new(&path_str);
    match kind {
        "md" => {
            let content = fs::read_to_string(path).ok()?;
            Some(content.lines().map(|l| l.to_string()).collect())
        }
        "txt" => {
            let meta = fs::metadata(path).ok()?;
            if meta.len() > MAX_PLAIN_TEXT_SEARCH_BYTES {
                return None;
            }
            let content = fs::read_to_string(path).ok()?;
            Some(content.lines().map(|l| l.to_string()).collect())
        }
        "od" => crate::od_format::extract_od_plain_lines(path).ok(),
        "docx" => {
            let text = crate::docx_inspector::extract_docx_text(&path_str).ok()?;
            Some(text.lines().map(|l| l.to_string()).collect())
        }
        "pdf" => {
            let text = crate::pdf_reader::extract_pdf_text(&path_str).ok()?;
            Some(text.lines().map(|l| l.to_string()).collect())
        }
        _ => None,
    }
}

fn find_char_matches(line: &str, query: &str, case_sensitive: bool) -> (usize, Option<usize>) {
    let line_chars: Vec<char> = if case_sensitive {
        line.chars().collect()
    } else {
        line.chars().flat_map(|c| c.to_lowercase()).collect()
    };
    let query_chars: Vec<char> = if case_sensitive {
        query.chars().collect()
    } else {
        query.chars().flat_map(|c| c.to_lowercase()).collect()
    };

    if query_chars.is_empty() || line_chars.len() < query_chars.len() {
        return (0, None);
    }

    let mut count = 0usize;
    let mut first_pos = None;
    let mut i = 0usize;
    while i + query_chars.len() <= line_chars.len() {
        if line_chars[i..i + query_chars.len()] == query_chars[..] {
            if first_pos.is_none() {
                // Map back approximately to original char index when lengths align
                first_pos = Some(i.min(line.chars().count().saturating_sub(1)));
            }
            count += 1;
            i += query_chars.len();
        } else {
            i += 1;
        }
    }
    (count, first_pos)
}

fn build_snippet(line: &str, first_char_pos: usize) -> String {
    let trimmed = line.trim();
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 140 {
        return trimmed.to_string();
    }
    let leading_ws = line.chars().take_while(|c| c.is_whitespace()).count();
    let center = first_char_pos.saturating_sub(leading_ws).min(chars.len());
    let start = center.saturating_sub(45);
    let end = (start + 130).min(chars.len());
    let mut out = String::new();
    if start > 0 {
        out.push_str("...");
    }
    out.extend(&chars[start..end]);
    if end < chars.len() {
        out.push_str("...");
    }
    out
}

pub fn search_workspace(
    root_path: &str,
    query: &str,
    max_results: Option<usize>,
    case_sensitive: Option<bool>,
) -> Result<Vec<WorkspaceSearchHit>, String> {
    let root = Path::new(root_path);
    if !root.exists() || !root.is_dir() {
        return Err("工作区目录不存在".to_string());
    }
    public_path(root)?;

    let clean_query = query.trim();
    if clean_query.is_empty() {
        return Ok(Vec::new());
    }

    let limit = max_results.unwrap_or(50).clamp(1, 500);
    let case_sensitive = case_sensitive.unwrap_or(false);

    let mut candidate_files: Vec<(PathBuf, String, String, &'static str)> = Vec::new();
    let walker = WalkDir::new(root)
        .max_depth(8)
        .into_iter()
        .filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            let name = entry.file_name().to_string_lossy();
            !should_ignore(&name) && !private_artifact(entry.path())
        });

    for entry in walker.flatten() {
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path().to_path_buf();
        let Some(kind) = detect_kind(&path) else {
            continue;
        };
        let relative_path = path
            .strip_prefix(root)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_string();
        candidate_files.push((path, relative_path, name, kind));
    }

    candidate_files.sort_by(|a, b| a.1.to_lowercase().cmp(&b.1.to_lowercase()));

    let mut hits = Vec::new();
    for (path, relative_path, name, kind) in candidate_files {
        if hits.len() >= limit {
            break;
        }
        let Some(lines) = read_searchable_lines(&path, kind) else {
            continue;
        };
        let full_path = path.to_string_lossy().to_string();
        for (idx, line) in lines.iter().enumerate() {
            let (match_count, first_pos) = find_char_matches(line, clean_query, case_sensitive);
            if match_count > 0 {
                hits.push(WorkspaceSearchHit {
                    path: full_path.clone(),
                    relative_path: relative_path.clone(),
                    name: name.clone(),
                    kind: kind.to_string(),
                    line_number: idx + 1,
                    snippet: build_snippet(line, first_pos.unwrap_or(0)),
                    match_count,
                });
                if hits.len() >= limit {
                    break;
                }
            }
        }
    }

    Ok(hits)
}
