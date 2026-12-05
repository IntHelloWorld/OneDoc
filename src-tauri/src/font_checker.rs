use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

/// Resolution status for a requested font family on the local OS.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FontMatchStatus {
    Exact,
    Alias,
    Missing,
}

/// Cross-boundary IPC DTO returned by `check_installed_fonts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontCheckResult {
    pub font: String,
    pub installed: bool,
    pub status: FontMatchStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_family: Option<String>,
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

fn font_alias_candidates(query: &str) -> Vec<String> {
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

    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for grp in groups {
        let hit = grp
            .iter()
            .any(|a| *a == q_lower || normalize_font_key(a) == q_norm);
        if hit {
            for a in *grp {
                let low = a.to_string();
                let norm = normalize_font_key(a);
                if low != q_lower && norm != q_norm {
                    if seen.insert(low.clone()) {
                        out.push(low);
                    }
                    if !norm.is_empty() && seen.insert(norm.clone()) {
                        out.push(norm);
                    }
                }
            }
        }
    }
    out
}

#[derive(Debug, Clone)]
struct IndexedFace {
    families: Vec<(String, fontdb::Language)>,
    file_path: Option<String>,
    is_regular: bool,
}

#[derive(Default)]
struct InstalledFontIndex {
    faces: Vec<IndexedFace>,
    /// Exact OpenType family keys (lowercased and normalized) -> indices into `faces`.
    family_map: HashMap<String, Vec<usize>>,
    /// Alias-only fallback keys (PostScript name, file stem) -> indices into `faces`.
    alias_fallback_map: HashMap<String, Vec<usize>>,
}

impl InstalledFontIndex {
    fn from_database(db: &fontdb::Database) -> Self {
        let mut index = Self::default();
        for face in db.faces() {
            let file_path = match &face.source {
                fontdb::Source::File(path) | fontdb::Source::SharedFile(path, _) => {
                    Some(path.to_string_lossy().to_string())
                }
                fontdb::Source::Binary(_) => None,
            };
            let is_regular = face.style == fontdb::Style::Normal
                && face.weight == fontdb::Weight::NORMAL
                && face.stretch == fontdb::Stretch::Normal;
            index.push_face(
                face.families.clone(),
                face.post_script_name.clone(),
                file_path,
                is_regular,
            );
        }
        index
    }

    fn push_face(
        &mut self,
        families: Vec<(String, fontdb::Language)>,
        post_script_name: String,
        file_path: Option<String>,
        is_regular: bool,
    ) {
        if families.is_empty() {
            return;
        }
        let face_idx = self.faces.len();

        for (family, _) in &families {
            Self::insert_key(&mut self.family_map, family, face_idx);
        }
        if !post_script_name.trim().is_empty() {
            Self::insert_key(&mut self.alias_fallback_map, &post_script_name, face_idx);
        }
        if let Some(ref path) = file_path {
            if let Some(stem) = std::path::Path::new(path)
                .file_stem()
                .and_then(|s| s.to_str())
            {
                Self::insert_key(&mut self.alias_fallback_map, stem, face_idx);
            }
        }

        self.faces.push(IndexedFace {
            families,
            file_path,
            is_regular,
        });
    }

    fn insert_key(map: &mut HashMap<String, Vec<usize>>, key: &str, face_idx: usize) {
        let low = key.trim().to_lowercase();
        let norm = normalize_font_key(key);
        if !low.is_empty() {
            map.entry(low).or_default().push(face_idx);
        }
        if !norm.is_empty() && norm != key.trim().to_lowercase() {
            map.entry(norm).or_default().push(face_idx);
        }
    }

    fn pick_best_face<'a>(&'a self, indices: &[usize]) -> Option<&'a IndexedFace> {
        indices
            .iter()
            .filter_map(|&idx| self.faces.get(idx))
            .min_by(|a, b| {
                b.is_regular
                    .cmp(&a.is_regular)
                    .then_with(|| b.file_path.is_some().cmp(&a.file_path.is_some()))
                    .then_with(|| {
                        let a_low = a.file_path.as_deref().unwrap_or("").to_lowercase();
                        let b_low = b.file_path.as_deref().unwrap_or("").to_lowercase();
                        a_low
                            .len()
                            .cmp(&b_low.len())
                            .then_with(|| a_low.cmp(&b_low))
                    })
            })
    }

    fn pick_exact_family(face: &IndexedFace, query: &str) -> String {
        let q_low = query.trim().to_lowercase();
        let q_norm = normalize_font_key(query);
        for (fam, _) in &face.families {
            if fam.trim().to_lowercase() == q_low {
                return fam.clone();
            }
        }
        for (fam, _) in &face.families {
            if normalize_font_key(fam) == q_norm {
                return fam.clone();
            }
        }
        face.families[0].0.clone()
    }

    fn pick_alias_family(face: &IndexedFace, query: &str, matched_key: &str) -> String {
        let prefer_cjk = !query.is_ascii();
        if prefer_cjk {
            if let Some((fam, _)) = face.families.iter().find(|(_, lang)| {
                matches!(
                    lang,
                    fontdb::Language::Chinese_PeoplesRepublicOfChina
                        | fontdb::Language::Chinese_Taiwan
                        | fontdb::Language::Chinese_HongKongSAR
                        | fontdb::Language::Chinese_Singapore
                        | fontdb::Language::Chinese_MacaoSAR
                )
            }) {
                return fam.clone();
            }
            if let Some((fam, _)) = face.families.iter().find(|(fam, _)| !fam.is_ascii()) {
                return fam.clone();
            }
        } else if let Some((fam, _)) = face
            .families
            .iter()
            .find(|(_, lang)| *lang == fontdb::Language::English_UnitedStates)
        {
            return fam.clone();
        }

        let key_norm = normalize_font_key(matched_key);
        if let Some((fam, _)) = face
            .families
            .iter()
            .find(|(fam, _)| normalize_font_key(fam) == key_norm)
        {
            return fam.clone();
        }
        face.families[0].0.clone()
    }

    fn check_font(&self, query: &str) -> FontCheckResult {
        let trimmed = query.trim().to_string();
        let q_low = trimmed.to_lowercase();
        let q_norm = normalize_font_key(&trimmed);

        // 1. Exact OpenType family match (case-insensitive / separator-normalized)
        for key in [&q_low, &q_norm] {
            if key.is_empty() {
                continue;
            }
            if let Some(indices) = self.family_map.get(key.as_str()) {
                if let Some(face) = self.pick_best_face(indices) {
                    return FontCheckResult {
                        font: trimmed.clone(),
                        installed: true,
                        status: FontMatchStatus::Exact,
                        resolved_family: Some(Self::pick_exact_family(face, &trimmed)),
                        matched_file: face.file_path.clone(),
                    };
                }
            }
        }

        // 2. Alias group match against installed OpenType families, then PostScript/file-stem fallback
        let aliases = font_alias_candidates(&trimmed);
        for map in [&self.family_map, &self.alias_fallback_map] {
            for alias in &aliases {
                if let Some(indices) = map.get(alias.as_str()) {
                    if let Some(face) = self.pick_best_face(indices) {
                        return FontCheckResult {
                            font: trimmed.clone(),
                            installed: true,
                            status: FontMatchStatus::Alias,
                            resolved_family: Some(Self::pick_alias_family(face, &trimmed, alias)),
                            matched_file: face.file_path.clone(),
                        };
                    }
                }
            }
        }

        // 3. Missing
        FontCheckResult {
            font: trimmed,
            installed: false,
            status: FontMatchStatus::Missing,
            resolved_family: None,
            matched_file: None,
        }
    }
}

fn load_system_font_database() -> fontdb::Database {
    let mut db = fontdb::Database::new();
    db.load_system_fonts();

    #[cfg(target_os = "windows")]
    {
        if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
            let local_fonts = PathBuf::from(local_app_data)
                .join("Microsoft")
                .join("Windows")
                .join("Fonts");
            if local_fonts.is_dir() {
                let already_covered = std::env::var_os("USERPROFILE").is_some_and(|home| {
                    let user_local = PathBuf::from(home)
                        .join("AppData")
                        .join("Local")
                        .join("Microsoft")
                        .join("Windows")
                        .join("Fonts");
                    match (
                        std::fs::canonicalize(&local_fonts),
                        std::fs::canonicalize(&user_local),
                    ) {
                        (Ok(a), Ok(b)) => a == b,
                        _ => local_fonts == user_local,
                    }
                });
                if !already_covered {
                    db.load_fonts_dir(&local_fonts);
                }
            }
        }
    }

    db
}

/// Checks whether the requested font families are installed on the local system,
/// distinguishing exact OpenType family matches, equivalence-group aliases, and missing fonts.
pub fn check_installed_fonts(fonts: Vec<String>) -> Result<Vec<FontCheckResult>, String> {
    let db = load_system_font_database();
    let index = InstalledFontIndex::from_database(&db);
    let mut seen: HashSet<String> = HashSet::new();
    let mut out = Vec::with_capacity(fonts.len());
    for font in fonts {
        let trimmed = font.trim().to_string();
        if trimmed.is_empty() || !seen.insert(trimmed.clone()) {
            continue;
        }
        out.push(index.check_font(&trimmed));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Builds a minimal valid SFNT binary containing a single `name` table so
    /// `fontdb::Database::load_font_data` parses real OpenType family entries.
    fn build_minimal_ttf_with_names(entries: &[(u16, u16, &str)]) -> Vec<u8> {
        let mut str_blob = Vec::new();
        let mut records = Vec::with_capacity(entries.len());
        for &(name_id, lang_id, text) in entries {
            let offset = str_blob.len() as u16;
            let utf16: Vec<u16> = text.encode_utf16().collect();
            for unit in utf16 {
                str_blob.extend_from_slice(&unit.to_be_bytes());
            }
            let len = (str_blob.len() as u16) - offset;
            records.push((name_id, lang_id, len, offset));
        }

        let count = records.len() as u16;
        let string_offset = 6u16 + count * 12u16;
        let mut name_table = Vec::new();
        name_table.extend_from_slice(&0u16.to_be_bytes()); // format 0
        name_table.extend_from_slice(&count.to_be_bytes());
        name_table.extend_from_slice(&string_offset.to_be_bytes());
        for (name_id, lang_id, len, offset) in records {
            name_table.extend_from_slice(&3u16.to_be_bytes()); // platformID: Windows
            name_table.extend_from_slice(&1u16.to_be_bytes()); // encodingID: Unicode BMP
            name_table.extend_from_slice(&lang_id.to_be_bytes());
            name_table.extend_from_slice(&name_id.to_be_bytes());
            name_table.extend_from_slice(&len.to_be_bytes());
            name_table.extend_from_slice(&offset.to_be_bytes());
        }
        name_table.extend_from_slice(&str_blob);

        let table_offset = 12u32 + 16u32; // offset header + 1 table record
        let table_len = name_table.len() as u32;
        let mut ttf = Vec::new();
        ttf.extend_from_slice(&0x0001_0000u32.to_be_bytes()); // sfntVersion 1.0
        ttf.extend_from_slice(&1u16.to_be_bytes()); // numTables
        ttf.extend_from_slice(&16u16.to_be_bytes()); // searchRange
        ttf.extend_from_slice(&0u16.to_be_bytes()); // entrySelector
        ttf.extend_from_slice(&0u16.to_be_bytes()); // rangeShift
        ttf.extend_from_slice(b"name");
        ttf.extend_from_slice(&0u32.to_be_bytes()); // checkSum
        ttf.extend_from_slice(&table_offset.to_be_bytes());
        ttf.extend_from_slice(&table_len.to_be_bytes());
        ttf.extend_from_slice(&name_table);
        ttf
    }

    #[test]
    fn test_fontdb_parses_localized_zh_cn_opentype_name_table() {
        // Windows LCID 0x0409 = en-US, 0x0804 = zh-CN; Name ID 1 = Family, 6 = PostScript
        let ttf_bytes = build_minimal_ttf_with_names(&[
            (1, 0x0409, "FangSong"),
            (1, 0x0804, "仿宋"),
            (6, 0x0409, "FangSong"),
        ]);

        let mut db = fontdb::Database::new();
        let ids = db.load_font_source(fontdb::Source::Binary(std::sync::Arc::new(ttf_bytes)));
        assert_eq!(ids.len(), 1);

        let idx = InstalledFontIndex::from_database(&db);

        // Localized zh-CN family matches directly as Exact
        let exact_zh = idx.check_font("仿宋");
        assert_eq!(exact_zh.status, FontMatchStatus::Exact);
        assert!(exact_zh.installed);
        assert_eq!(exact_zh.resolved_family.as_deref(), Some("仿宋"));

        // English family matches directly as Exact
        let exact_en = idx.check_font("fangsong");
        assert_eq!(exact_en.status, FontMatchStatus::Exact);
        assert!(exact_en.installed);
        assert_eq!(exact_en.resolved_family.as_deref(), Some("FangSong"));

        // "仿宋_GB2312" is NOT installed -> must report Alias (pointing to "仿宋"), NOT Exact
        let alias = idx.check_font("仿宋_GB2312");
        assert_eq!(alias.status, FontMatchStatus::Alias);
        assert!(alias.installed);
        assert_eq!(alias.resolved_family.as_deref(), Some("仿宋"));

        let missing = idx.check_font("NonExistentFontXYZ");
        assert_eq!(missing.status, FontMatchStatus::Missing);
        assert!(!missing.installed);
        assert!(missing.resolved_family.is_none());
        assert!(missing.matched_file.is_none());
    }

    #[test]
    fn test_three_state_matching_and_regular_face_preference() {
        let mut db = fontdb::Database::new();
        // Add STFangsong and FangSong ("仿宋"): alias lookup for "仿宋_GB2312" must prefer "仿宋"
        db.push_face_info(fontdb::FaceInfo {
            id: fontdb::ID::dummy(),
            source: fontdb::Source::File(PathBuf::from(r"C:\Windows\Fonts\STFANGSO.TTF")),
            index: 0,
            families: vec![(
                "STFangsong".to_string(),
                fontdb::Language::English_UnitedStates,
            )],
            post_script_name: "STFangsong".to_string(),
            style: fontdb::Style::Normal,
            weight: fontdb::Weight::NORMAL,
            stretch: fontdb::Stretch::Normal,
            monospaced: false,
        });
        db.push_face_info(fontdb::FaceInfo {
            id: fontdb::ID::dummy(),
            source: fontdb::Source::File(PathBuf::from(r"C:\Windows\Fonts\simfang.ttf")),
            index: 0,
            families: vec![
                (
                    "FangSong".to_string(),
                    fontdb::Language::English_UnitedStates,
                ),
                (
                    "仿宋".to_string(),
                    fontdb::Language::Chinese_PeoplesRepublicOfChina,
                ),
            ],
            post_script_name: "FangSong".to_string(),
            style: fontdb::Style::Normal,
            weight: fontdb::Weight::NORMAL,
            stretch: fontdb::Stretch::Normal,
            monospaced: false,
        });
        // Add Arial Narrow (Condensed) before regular Arial: regular Normal-stretch face must win
        db.push_face_info(fontdb::FaceInfo {
            id: fontdb::ID::dummy(),
            source: fontdb::Source::File(PathBuf::from(r"C:\Windows\Fonts\ARIALN.TTF")),
            index: 0,
            families: vec![("Arial".to_string(), fontdb::Language::English_UnitedStates)],
            post_script_name: "ArialNarrow".to_string(),
            style: fontdb::Style::Normal,
            weight: fontdb::Weight::NORMAL,
            stretch: fontdb::Stretch::Condensed,
            monospaced: false,
        });
        db.push_face_info(fontdb::FaceInfo {
            id: fontdb::ID::dummy(),
            source: fontdb::Source::File(PathBuf::from(r"C:\Windows\Fonts\arial.ttf")),
            index: 0,
            families: vec![("Arial".to_string(), fontdb::Language::English_UnitedStates)],
            post_script_name: "ArialMT".to_string(),
            style: fontdb::Style::Normal,
            weight: fontdb::Weight::NORMAL,
            stretch: fontdb::Stretch::Normal,
            monospaced: false,
        });

        let idx = InstalledFontIndex::from_database(&db);

        let fangsong_gb = idx.check_font("仿宋_GB2312");
        assert_eq!(fangsong_gb.status, FontMatchStatus::Alias);
        assert!(fangsong_gb.installed);
        assert_eq!(fangsong_gb.resolved_family.as_deref(), Some("仿宋"));
        assert_eq!(
            fangsong_gb.matched_file.as_deref(),
            Some(r"C:\Windows\Fonts\simfang.ttf")
        );

        let arial = idx.check_font("Arial");
        assert_eq!(arial.status, FontMatchStatus::Exact);
        assert!(arial.installed);
        assert_eq!(arial.resolved_family.as_deref(), Some("Arial"));
        assert_eq!(
            arial.matched_file.as_deref(),
            Some(r"C:\Windows\Fonts\arial.ttf")
        );

        let missing = idx.check_font("NonExistentFancyFontXYZ_999");
        let missing_json = serde_json::to_value(&missing).unwrap();
        assert_eq!(missing_json["status"], "missing");
        assert_eq!(missing_json["installed"], false);
        assert!(missing_json.get("resolvedFamily").is_none());
        assert!(missing_json.get("matchedFile").is_none());
    }

    #[test]
    fn test_check_installed_fonts_live_system() {
        let results = check_installed_fonts(vec![
            "NonExistentFancyFontXYZ_999".to_string(),
            "Arial".to_string(),
            " Arial ".to_string(),
            "   ".to_string(),
            "仿宋_GB2312".to_string(),
        ])
        .unwrap();
        assert_eq!(results.len(), 3);
        assert!(!results[0].installed);
        assert_eq!(results[0].status, FontMatchStatus::Missing);
        assert!(results[0].matched_file.is_none());
        assert!(results[0].resolved_family.is_none());

        #[cfg(target_os = "windows")]
        {
            assert!(results[1].installed, "Arial should be installed on Windows");
            assert_eq!(results[1].status, FontMatchStatus::Exact);
            assert_eq!(results[1].resolved_family.as_deref(), Some("Arial"));
            assert!(results[1]
                .matched_file
                .as_deref()
                .is_some_and(|p| p.to_lowercase().ends_with("arial.ttf")));
            assert!(results[2].installed);
            assert!(matches!(
                results[2].status,
                FontMatchStatus::Exact | FontMatchStatus::Alias
            ));
        }
    }
}
