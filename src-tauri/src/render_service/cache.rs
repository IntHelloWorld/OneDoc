use super::protocol::PDF_HEADER_MAGIC;
use super::{RenderEngineKind, RenderFieldsMode, RenderMarkupMode};
use crate::common::crypto::sha256_hex;
use crate::common::fs_io::atomic_write;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

pub(super) const DEFAULT_CACHE_MAX_BYTES: u64 = 256 * 1024 * 1024;
pub(super) const DEFAULT_CACHE_MAX_ENTRIES: usize = 200;
const STALE_TMP_AGE_MS: u64 = 300_000;

static MONO_ACCESS_TICK: AtomicU64 = AtomicU64::new(1);

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn next_access_stamp() -> u64 {
    let base = now_epoch_ms().saturating_mul(1_000);
    let tick = MONO_ACCESS_TICK.fetch_add(1, Ordering::Relaxed) % 1_000;
    base.saturating_add(tick)
}

pub(super) fn build_cache_key_material(
    docx_sha256: &str,
    engine: RenderEngineKind,
    engine_version: &str,
    font_fingerprint: &str,
    markup: RenderMarkupMode,
    fields: RenderFieldsMode,
) -> String {
    format!(
        "{}:{}:{}:{}:{}:{}:bm1",
        docx_sha256,
        engine.id_str(),
        engine_version,
        font_fingerprint,
        markup.as_str(),
        fields.as_str(),
    )
}

pub(super) fn hash_cache_key(material: &str) -> String {
    sha256_hex(material.as_bytes())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CacheEntryMeta {
    key_hash: String,
    bytes: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pages: Option<u32>,
    engine: RenderEngineKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    engine_version: Option<String>,
    created_at_ms: u64,
    last_accessed_ms: u64,
}

#[derive(Debug, Clone)]
pub(super) struct CachedPdfHit {
    pub(super) pdf_path: PathBuf,
    pub(super) pages: Option<u32>,
    pub(super) engine_version: Option<String>,
}

pub(super) struct RenderCache {
    dir: PathBuf,
    max_bytes: u64,
    max_entries: usize,
    lock: Mutex<()>,
}

impl RenderCache {
    pub(super) fn new(dir: PathBuf) -> Self {
        Self::with_limits(dir, DEFAULT_CACHE_MAX_BYTES, DEFAULT_CACHE_MAX_ENTRIES)
    }

    pub(super) fn with_limits(dir: PathBuf, max_bytes: u64, max_entries: usize) -> Self {
        Self {
            dir,
            max_bytes,
            max_entries,
            lock: Mutex::new(()),
        }
    }

    fn pdf_path(&self, key_hash: &str) -> PathBuf {
        self.dir.join(format!("{key_hash}.pdf"))
    }

    fn meta_path(&self, key_hash: &str) -> PathBuf {
        self.dir.join(format!("{key_hash}.meta.json"))
    }

    fn has_valid_pdf_header(path: &Path) -> bool {
        let Ok(mut f) = fs::File::open(path) else {
            return false;
        };
        let mut head = [0u8; 5];
        f.read_exact(&mut head).is_ok() && &head == PDF_HEADER_MAGIC
    }

    pub(super) fn lookup(&self, key_hash: &str) -> Option<CachedPdfHit> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let pdf_path = self.pdf_path(key_hash);
        if !pdf_path.is_file() || !Self::has_valid_pdf_header(&pdf_path) {
            return None;
        }
        let meta_path = self.meta_path(key_hash);
        let size = fs::metadata(&pdf_path).map(|m| m.len()).ok()?;
        if size == 0 {
            return None;
        }

        let mut pages = None;
        let mut engine_version = None;
        if let Ok(raw) = fs::read_to_string(&meta_path) {
            if let Ok(mut meta) = serde_json::from_str::<CacheEntryMeta>(&raw) {
                pages = meta.pages;
                engine_version = meta.engine_version.clone();
                meta.last_accessed_ms = next_access_stamp();
                if let Ok(updated) = serde_json::to_vec(&meta) {
                    let _ = atomic_write(&meta_path, &updated);
                }
            }
        }

        Some(CachedPdfHit {
            pdf_path,
            pages,
            engine_version,
        })
    }

    pub(super) fn put(
        &self,
        key_hash: &str,
        pdf_bytes: &[u8],
        pages: Option<u32>,
        engine: RenderEngineKind,
        engine_version: Option<&str>,
    ) -> Result<PathBuf, String> {
        if !pdf_bytes.starts_with(PDF_HEADER_MAGIC) {
            return Err("拒绝写入无效 PDF 到渲染缓存".to_string());
        }
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        fs::create_dir_all(&self.dir).map_err(|e| format!("创建渲染缓存目录失败: {e}"))?;

        let pdf_path = self.pdf_path(key_hash);
        let meta_path = self.meta_path(key_hash);
        atomic_write(&pdf_path, pdf_bytes)?;

        let stamp = next_access_stamp();
        let meta = CacheEntryMeta {
            key_hash: key_hash.to_string(),
            bytes: pdf_bytes.len() as u64,
            pages,
            engine,
            engine_version: engine_version.map(ToOwned::to_owned),
            created_at_ms: stamp / 1_000,
            last_accessed_ms: stamp,
        };
        let meta_bytes =
            serde_json::to_vec(&meta).map_err(|e| format!("序列化缓存元数据失败: {e}"))?;
        atomic_write(&meta_path, &meta_bytes)?;

        self.evict_locked(Some(key_hash));
        Ok(pdf_path)
    }

    pub(super) fn dir(&self) -> &Path {
        &self.dir
    }

    pub(super) fn remove_entry_by_pdf_path(&self, pdf_path: &Path) {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(stem) = pdf_path.file_stem().and_then(|s| s.to_str()) {
            let _ = fs::remove_file(self.pdf_path(stem));
            let _ = fs::remove_file(self.meta_path(stem));
        }
        if pdf_path.parent() != Some(self.dir.as_path()) {
            let _ = fs::remove_file(pdf_path);
        }
    }

    fn sweep_stale_tmp_subdir(&self) {
        let tmp_dir = self.dir.join("tmp");
        let Ok(tmp_entries) = fs::read_dir(&tmp_dir) else {
            return;
        };
        for entry in tmp_entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let stale = entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| SystemTime::now().duration_since(t).ok())
                .is_some_and(|age| age.as_millis() as u64 > STALE_TMP_AGE_MS);
            if stale {
                let _ = fs::remove_file(&path);
            }
        }
    }

    fn evict_locked(&self, protect_key: Option<&str>) {
        self.sweep_stale_tmp_subdir();
        let Ok(read_dir) = fs::read_dir(&self.dir) else {
            return;
        };
        let now_ms = now_epoch_ms();
        let mut records: Vec<(String, u64, u64, PathBuf, PathBuf)> = Vec::new();

        for entry in read_dir.flatten() {
            let path = entry.path();
            let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            if name.starts_with('.') && name.ends_with(".tmp") {
                let stale = entry
                    .metadata()
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|t| SystemTime::now().duration_since(t).ok())
                    .is_some_and(|age| age.as_millis() as u64 > STALE_TMP_AGE_MS);
                if stale {
                    let _ = fs::remove_file(&path);
                }
                continue;
            }
            if let Some(key) = name.strip_suffix(".meta.json") {
                if !self.pdf_path(key).is_file() {
                    let _ = fs::remove_file(&path);
                }
                continue;
            }
            let Some(key) = name.strip_suffix(".pdf") else {
                continue;
            };
            let bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
            let meta_path = self.meta_path(key);
            let accessed = fs::read_to_string(&meta_path)
                .ok()
                .and_then(|raw| serde_json::from_str::<CacheEntryMeta>(&raw).ok())
                .map(|m| m.last_accessed_ms)
                .unwrap_or_else(|| {
                    entry
                        .metadata()
                        .and_then(|m| m.modified())
                        .ok()
                        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                        .map(|d| (d.as_millis() as u64).saturating_mul(1_000))
                        .unwrap_or(now_ms.saturating_mul(1_000))
                });
            records.push((key.to_string(), accessed, bytes, path, meta_path));
        }

        let mut total_bytes: u64 = records.iter().map(|r| r.2).sum();
        let mut count = records.len();
        if count <= self.max_entries && total_bytes <= self.max_bytes {
            return;
        }

        // Oldest last_accessed_ms first for deterministic LRU eviction.
        records.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| a.0.cmp(&b.0)));

        for (key, _, bytes, pdf_p, meta_p) in records {
            if count <= self.max_entries && total_bytes <= self.max_bytes {
                break;
            }
            if protect_key == Some(key.as_str()) {
                continue;
            }
            let _ = fs::remove_file(&pdf_p);
            let _ = fs::remove_file(&meta_p);
            count = count.saturating_sub(1);
            total_bytes = total_bytes.saturating_sub(bytes);
        }
    }
}
