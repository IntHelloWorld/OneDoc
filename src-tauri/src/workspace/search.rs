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

const MAX_PLAIN_TEXT_SEARCH_BYTES: u64 = 2 * 1024 * 1024; // 2 MiB

fn should_ignore_name(name: &str) -> bool {
    name.starts_with('.')
        || matches!(
            name.to_ascii_lowercase().as_str(),
            "node_modules"
                | "target"
                | "dist"
                | "build"
                | "__pycache__"
                | "package-lock.json"
                | "pnpm-lock.yaml"
                | "yarn.lock"
        )
}

fn detect_searchable_kind(path: &Path) -> Option<&'static str> {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_lowercase())
        .as_deref()
    {
        Some("od") => Some("od"),
        Some("docx") => Some("docx"),
        Some("md") | Some("markdown") => Some("md"),
        Some("txt") | Some("json") => Some("txt"),
        Some("pdf") => Some("pdf"),
        _ => None,
    }
}

fn read_searchable_lines(path: &Path, kind: &str) -> Option<Vec<String>> {
    let path_str = path.to_string_lossy();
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
            !should_ignore_name(&name)
        });

    for entry in walker.flatten() {
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path().to_path_buf();
        let Some(kind) = detect_searchable_kind(&path) else {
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::docx_compiler::compile_docx_to_file;
    use crate::models::{DocBlock, DocDocument, TextRun};
    use crate::style_store::presets::preset_gov_gbt9704 as sample_gbt9704_style;
    use crate::test_support::TempTestDir;
    use lopdf::content::{Content, Operation};
    use lopdf::{dictionary, Document as PdfDoc, Object, Stream};

    #[test]
    fn test_search_workspace_across_supported_types_and_ignores_excluded() {
        let tmp_dir = TempTestDir::new("onedoc_workspace_search_test");
        let dir = tmp_dir.path();
        fs::create_dir_all(dir.join(".git")).unwrap();
        fs::create_dir_all(dir.join("node_modules")).unwrap();
        fs::create_dir_all(dir.join("docs")).unwrap();

        // Ignored & excluded files that contain the keyword
        fs::write(dir.join(".git/config"), "QuantumTarget ignored").unwrap();
        fs::write(dir.join("node_modules/pkg.txt"), "QuantumTarget ignored").unwrap();
        fs::write(dir.join("package-lock.json"), "QuantumTarget ignored").unwrap();
        fs::write(dir.join("budget.xlsx"), "QuantumTarget excluded").unwrap();
        fs::write(dir.join("table.csv"), "QuantumTarget excluded").unwrap();

        // Oversized > 2MB .json/.txt files must be skipped
        let mut oversized = "QuantumTarget ".to_string();
        oversized.push_str(&"x".repeat((MAX_PLAIN_TEXT_SEARCH_BYTES as usize) + 1024));
        fs::write(dir.join("huge.json"), &oversized).unwrap();

        // Supported .md, .txt, and .json (including legacy .onedoc.json as plain txt)
        fs::write(
            dir.join("notes.md"),
            "# 调研记录\n这里包含 QuantumTarget 与 quantumtarget 两次命中\n",
        )
        .unwrap();
        fs::write(
            dir.join("docs/ref.txt"),
            "第二行参考资料\nQuantumTarget 指标说明\n",
        )
        .unwrap();

        // .onedoc.json and .json indexed as plain text (kind == "txt")
        let onedoc = DocDocument {
            id: "d1".to_string(),
            title: "技术方案".to_string(),
            style_profile_id: "gov-gbt9704".to_string(),
            updated_at: "2026-11-27T00:00:00Z".to_string(),
            blocks: vec![DocBlock::Paragraph {
                id: "p1".to_string(),
                runs: vec![TextRun::plain("核心模块实现了 QuantumTarget 调度器。")],
                indent: None,
                align: None,
            }],
        };
        fs::write(
            dir.join("plan.onedoc.json"),
            serde_json::to_string_pretty(&onedoc).unwrap(),
        )
        .unwrap();
        fs::write(dir.join("config.json"), "{\"target\":\"QuantumTarget\"}\n").unwrap();

        // Supported .docx & .od
        let style = sample_gbt9704_style();
        crate::od_format::write_od_file(
            &dir.join("proposal.od"),
            &onedoc,
            &style,
            &std::collections::BTreeMap::new(),
            Some(dir),
        )
        .unwrap();
        compile_docx_to_file(&onedoc, &style, &dir.join("spec.docx").to_string_lossy()).unwrap();

        // Supported .pdf
        let mut pdf = PdfDoc::with_version("1.5");
        let pages_id = pdf.new_object_id();
        let font_id = pdf.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Courier",
        });
        let resources_id = pdf.add_object(dictionary! {
            "Font" => dictionary! { "F1" => font_id },
        });
        let content = Content {
            operations: vec![
                Operation::new("BT", vec![]),
                Operation::new("Tf", vec!["F1".into(), 12.into()]),
                Operation::new("Td", vec![50.into(), 700.into()]),
                Operation::new(
                    "Tj",
                    vec![Object::string_literal("PDF QuantumTarget reference")],
                ),
                Operation::new("ET", vec![]),
            ],
        };
        let content_id = pdf.add_object(Stream::new(dictionary! {}, content.encode().unwrap()));
        let page_id = pdf.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "Contents" => content_id,
        });
        pdf.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => vec![page_id.into()],
                "Count" => 1,
                "Resources" => resources_id,
                "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
            }),
        );
        let catalog_id = pdf.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        pdf.trailer.set("Root", catalog_id);
        pdf.save(dir.join("report.pdf")).unwrap();

        let dir_str = dir.to_string_lossy().to_string();
        let hits = search_workspace(&dir_str, "QuantumTarget", None, Some(false)).unwrap();
        let kinds: Vec<&str> = hits.iter().map(|h| h.kind.as_str()).collect();
        assert!(kinds.contains(&"md"));
        assert!(kinds.contains(&"txt"));
        assert!(kinds.contains(&"od"));
        assert!(!kinds.contains(&"onedoc"));
        assert!(kinds.contains(&"docx"));
        assert!(kinds.contains(&"pdf"));
        let json_hit = hits
            .iter()
            .find(|h| h.name == "plan.onedoc.json")
            .expect("legacy .onedoc.json should still be searchable as txt");
        assert_eq!(json_hit.kind, "txt");
        let cfg_hit = hits
            .iter()
            .find(|h| h.name == "config.json")
            .expect("regular .json should be searchable as txt");
        assert_eq!(cfg_hit.kind, "txt");
        assert!(hits.iter().all(|h| {
            !h.relative_path.contains(".git")
                && !h.relative_path.contains("node_modules")
                && h.name != "package-lock.json"
                && h.name != "huge.json"
                && !h.relative_path.ends_with(".xlsx")
                && !h.relative_path.ends_with(".csv")
        }));

        let md_hit = hits.iter().find(|h| h.kind == "md").unwrap();
        assert_eq!(md_hit.line_number, 2);
        assert_eq!(md_hit.match_count, 2);

        let cs_hits = search_workspace(&dir_str, "QuantumTarget", None, Some(true)).unwrap();
        let cs_md = cs_hits.iter().find(|h| h.kind == "md").unwrap();
        assert_eq!(cs_md.match_count, 1);
    }
}
