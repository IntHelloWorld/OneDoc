use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};

use super::package::{load_dotx_bytes, validate_template_id};
use crate::common::crypto::sha256_hex;

pub const TEMPLATE_CAS_CONFLICT_CODE: &str = "[TEMPLATE_CAS_CONFLICT]";
pub const TEMPLATE_CAS_CONFLICT_MSG: &str =
    "[TEMPLATE_CAS_CONFLICT] 模板版本已被其他会话或操作修改，请重新加载对比后再提交";

/// Computes the whole-package revision SHA-256 over the full serialized `.dotx` archive bytes,
/// covering shell parts, `customXml/item1.xml`, and `docProps/custom.xml`.
pub fn compute_template_revision(bytes: &[u8]) -> String {
    sha256_hex(bytes)
}

/// Serializes library write operations per `template_id` using an in-process mutex registry.
/// Drops the global map lock before acquiring the per-template mutex.
pub fn with_template_write_lock<T, F>(template_id: &str, f: F) -> Result<T, String>
where
    F: FnOnce() -> Result<T, String>,
{
    let valid_id = validate_template_id(template_id)?;
    static WRITE_LOCKS: OnceLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = OnceLock::new();
    let registry = WRITE_LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let id_lock = {
        let mut map = registry
            .lock()
            .map_err(|_| "模板写锁注册表已损坏".to_string())?;
        Arc::clone(
            // Windows paths differing only in ASCII case name the same file.
            map.entry(valid_id.to_ascii_lowercase())
                .or_insert_with(|| Arc::new(Mutex::new(()))),
        )
    };
    let _guard = id_lock
        .lock()
        .map_err(|_| format!("模板 {valid_id} 写互斥锁已损坏"))?;
    f()
}

/// Loads live disk `.dotx` bytes and enforces whole-package CAS when `expected_revision` is
/// supplied (`Some` with trimmed non-empty text).
pub fn verify_disk_template_cas(
    templates_dir: &Path,
    template_id: &str,
    expected_revision: Option<&str>,
) -> Result<Option<Vec<u8>>, String> {
    let disk_opt = load_dotx_bytes(templates_dir, template_id)?;
    let Some(exp) = expected_revision.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(disk_opt);
    };
    let Some(ref disk_bytes) = disk_opt else {
        return Err(TEMPLATE_CAS_CONFLICT_MSG.to_string());
    };
    if !compute_template_revision(disk_bytes).eq_ignore_ascii_case(exp) {
        return Err(TEMPLATE_CAS_CONFLICT_MSG.to_string());
    }
    Ok(disk_opt)
}
