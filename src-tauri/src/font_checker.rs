#[cfg(target_os = "windows")]
use crate::common::fs_io::hidden_program;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontCheckResult {
    pub font: String,
    pub installed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub matched_file: Option<String>,
}

fn normalize_font_key(s: &str) -> String {
    s.trim()
        .to_lowercase()
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '_' && *c != '-')
        .collect()
}

fn font_aliases(query: &str) -> Vec<String> {
    let q_lower = query.trim().to_lowercase();
    let q_norm = normalize_font_key(query);
    let groups: &[&[&str]] = &[
        &[
            "仿宋_gb2312",
            "仿宋",
            "fangsong_gb2312",
            "fangsong",
            "simfang",
            "stfangsong",
        ],
        &["宋体", "新宋体", "simsun", "nsimsun", "songti", "stsong"],
        &["黑体", "simhei", "heiti", "stheiti"],
        &[
            "楷体_gb2312",
            "楷体",
            "kaiti_gb2312",
            "kaiti",
            "simkai",
            "stkaiti",
        ],
        &["微软雅黑", "microsoft yahei", "msyh", "msyhbd", "msyhl"],
        &["方正小标宋简体", "方正小标宋", "fzxbs", "fzxbsjw", "fzxbsk"],
        &[
            "思源黑体 cn",
            "思源黑体",
            "noto sans cjk sc",
            "noto sans cjk",
            "source han sans",
        ],
        &[
            "思源宋体 cn",
            "思源宋体",
            "noto serif cjk sc",
            "noto serif cjk",
            "source han serif",
        ],
        &["times new roman", "times", "timesbd", "timesi"],
        &["calibri", "carlito"],
        &["arial", "arialbd", "liberation sans"],
        &["consolas", "consola"],
        &["segoe ui", "segoeui"],
        &["georgia"],
        &["inter"],
    ];

    let mut out = vec![q_lower.clone(), q_norm.clone()];
    for grp in groups {
        let hit = grp
            .iter()
            .any(|a| *a == q_lower || normalize_font_key(a) == q_norm);
        if hit {
            for a in *grp {
                out.push(a.to_string());
                out.push(normalize_font_key(a));
            }
        }
    }
    out.sort();
    out.dedup();
    out
}

#[derive(Default)]
struct InstalledFontIndex {
    // normalized key -> full file path or file name
    entries: HashMap<String, String>,
}

impl InstalledFontIndex {
    fn insert(&mut self, key: &str, file_path: &str) {
        let low = key.trim().to_lowercase();
        let norm = normalize_font_key(key);
        if !low.is_empty() {
            self.entries
                .entry(low)
                .or_insert_with(|| file_path.to_string());
        }
        if !norm.is_empty() {
            self.entries
                .entry(norm)
                .or_insert_with(|| file_path.to_string());
        }
    }

    fn find_match(&self, query: &str) -> Option<String> {
        let aliases = font_aliases(query);
        for alias in &aliases {
            if let Some(found) = self.entries.get(alias) {
                return Some(found.clone());
            }
        }
        // Fallback substring match for compound registry names like "SimSun & NSimSun (TrueType)"
        for alias in &aliases {
            if alias.chars().count() < 2 {
                continue;
            }
            for (k, v) in &self.entries {
                if k.contains(alias) {
                    return Some(v.clone());
                }
            }
        }
        None
    }
}

fn scan_font_directory(dir: &Path, index: &mut InstalledFontIndex) {
    if !dir.exists() || !dir.is_dir() {
        return;
    }
    for entry in WalkDir::new(dir).max_depth(3).into_iter().flatten() {
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_lowercase())
            .unwrap_or_default();
        if !matches!(ext.as_str(), "ttf" | "ttc" | "otf" | "woff2" | "fon") {
            continue;
        }
        if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
            let full = path.to_string_lossy().to_string();
            index.insert(stem, &full);
        }
    }
}

#[cfg(target_os = "windows")]
fn scan_windows_font_registry(index: &mut InstalledFontIndex) {
    let keys = [
        r"HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts",
        r"HKCU\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts",
    ];
    let win_fonts = PathBuf::from(r"C:\Windows\Fonts");
    for key in keys {
        let Ok(output) = hidden_program("reg").args(["query", key]).output() else {
            continue;
        };
        if !output.status.success() {
            continue;
        }
        let stdout = String::from_utf8_lossy(&output.stdout);
        for line in stdout.lines() {
            let trimmed = line.trim();
            let Some((name_part, val_part)) = trimmed.split_once("REG_SZ") else {
                continue;
            };
            let display_name = name_part.trim();
            let font_file = val_part.trim();
            if display_name.is_empty() || font_file.is_empty() {
                continue;
            }
            let resolved = if Path::new(font_file).is_absolute() {
                font_file.to_string()
            } else {
                win_fonts.join(font_file).to_string_lossy().to_string()
            };
            // Index full display name + cleaned name without "(TrueType)" / "&" parts
            let clean_display = display_name
                .split('(')
                .next()
                .unwrap_or(display_name)
                .trim();
            index.insert(clean_display, &resolved);
            for part in clean_display.split('&') {
                index.insert(part.trim(), &resolved);
            }
            if let Some(stem) = Path::new(font_file).file_stem().and_then(|s| s.to_str()) {
                index.insert(stem, &resolved);
            }
        }
    }
}

fn build_system_font_index() -> InstalledFontIndex {
    let mut index = InstalledFontIndex::default();

    #[cfg(target_os = "windows")]
    {
        scan_font_directory(Path::new(r"C:\Windows\Fonts"), &mut index);
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            scan_font_directory(
                &PathBuf::from(local).join(r"Microsoft\Windows\Fonts"),
                &mut index,
            );
        }
        scan_windows_font_registry(&mut index);
    }

    #[cfg(target_os = "macos")]
    {
        scan_font_directory(Path::new("/Library/Fonts"), &mut index);
        scan_font_directory(Path::new("/System/Library/Fonts"), &mut index);
        if let Ok(home) = std::env::var("HOME") {
            scan_font_directory(&PathBuf::from(home).join("Library/Fonts"), &mut index);
        }
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        scan_font_directory(Path::new("/usr/share/fonts"), &mut index);
        scan_font_directory(Path::new("/usr/local/share/fonts"), &mut index);
        if let Ok(home) = std::env::var("HOME") {
            let h = PathBuf::from(home);
            scan_font_directory(&h.join(".local/share/fonts"), &mut index);
            scan_font_directory(&h.join(".fonts"), &mut index);
        }
    }

    index
}

pub fn check_installed_fonts(fonts: Vec<String>) -> Result<Vec<FontCheckResult>, String> {
    let index = build_system_font_index();
    let mut seen: HashSet<String> = HashSet::new();
    let mut out = Vec::with_capacity(fonts.len());
    for font in fonts {
        let trimmed = font.trim().to_string();
        if trimmed.is_empty() || !seen.insert(trimmed.clone()) {
            continue;
        }
        let matched = index.find_match(&trimmed);
        out.push(FontCheckResult {
            font: trimmed,
            installed: matched.is_some(),
            matched_file: matched,
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_font_alias_index_matching() {
        let mut idx = InstalledFontIndex::default();
        idx.insert("simfang", r"C:\Windows\Fonts\simfang.ttf");
        idx.insert("Microsoft YaHei", r"C:\Windows\Fonts\msyh.ttc");
        idx.insert("simsun", r"C:\Windows\Fonts\simsun.ttc");

        assert_eq!(
            idx.find_match("仿宋_GB2312").as_deref(),
            Some(r"C:\Windows\Fonts\simfang.ttf")
        );
        assert_eq!(
            idx.find_match("微软雅黑").as_deref(),
            Some(r"C:\Windows\Fonts\msyh.ttc")
        );
        assert_eq!(
            idx.find_match("宋体").as_deref(),
            Some(r"C:\Windows\Fonts\simsun.ttc")
        );
        assert!(idx.find_match("NonExistentFancyFontXYZ_999").is_none());
    }

    #[test]
    fn test_check_installed_fonts_live_system() {
        let results = check_installed_fonts(vec![
            "NonExistentFancyFontXYZ_999".to_string(),
            "Arial".to_string(),
            "仿宋_GB2312".to_string(),
        ])
        .unwrap();
        assert_eq!(results.len(), 3);
        assert!(!results[0].installed);
        assert!(results[0].matched_file.is_none());

        #[cfg(target_os = "windows")]
        {
            assert!(results[1].installed, "Arial should be installed on Windows");
            assert!(results[1].matched_file.is_some());
        }
    }
}
