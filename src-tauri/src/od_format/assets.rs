use crate::common::image::{
    classify_safe_img_src, decode_data_uri_image, sniff_image_ext_and_mime, ImageSrcKind,
};
use crate::common::zip_guard::{
    accumulate_archive_uncompressed_bytes as zip_accumulate_uncompressed_bytes,
    read_archive_entries_safely as zip_read_archive_entries_safely,
    validate_archive_entry_count as zip_validate_entry_count,
    validate_archive_entry_size as zip_validate_entry_size, validate_zip_entry_path, ZipLimits,
    MAX_ENTRY_UNCOMPRESSED_BYTES, MAX_TOTAL_UNCOMPRESSED_BYTES, MAX_ZIP_ENTRIES,
};
use crate::models::{DocBlock, DocDocument};
use crate::style_store::sha256_hex;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use std::collections::{BTreeMap, HashMap};
use std::fs::File;
use std::io::Read;
use std::path::Path;
use zip::{CompressionMethod, ZipArchive};

pub(super) fn validate_zip_entries_for_write(
    zip_entries: &BTreeMap<String, (Vec<u8>, CompressionMethod)>,
) -> Result<(), String> {
    zip_validate_entry_count(zip_entries.len(), ".od", MAX_ZIP_ENTRIES)?;
    let mut total_uncompressed: u64 = 0;
    for (name, (bytes, _)) in zip_entries {
        validate_zip_entry_path(name)?;
        let size = bytes.len() as u64;
        zip_validate_entry_size(
            name,
            size,
            ".od",
            "未压缩大小",
            MAX_ENTRY_UNCOMPRESSED_BYTES,
        )?;
        zip_accumulate_uncompressed_bytes(
            &mut total_uncompressed,
            size,
            ".od",
            MAX_TOTAL_UNCOMPRESSED_BYTES,
        )?;
    }
    Ok(())
}

pub(super) fn read_all<R: Read + std::io::Seek>(
    archive: &mut ZipArchive<R>,
) -> Result<BTreeMap<String, Vec<u8>>, String> {
    zip_read_archive_entries_safely(archive, ".od", ZipLimits::default_archive(), |_| true)
}

pub(super) fn read_archive_entries_safely<R: Read + std::io::Seek>(
    archive: &mut ZipArchive<R>,
    filter: impl Fn(&str) -> bool,
) -> Result<BTreeMap<String, Vec<u8>>, String> {
    let mut entries =
        zip_read_archive_entries_safely(archive, ".od", ZipLimits::default_archive(), |name| {
            matches!(name, "template.dotx" | "manifest.json") || filter(name)
        })?;
    // Even an asset-only or search read must not expose an unsupported
    // protected document. Legacy partial readers may lack a manifest.
    let protected = match entries.get("manifest.json") {
        Some(bytes) => {
            let manifest = serde_json::from_slice(bytes)
                .map_err(|e| format!("解析 manifest.json 失败: {e}"))?;
            super::protection::is_protected(&manifest)?
        }
        None => false,
    };
    if protected {
        super::container::decode(read_all(archive)?, Path::new(""), String::new())?;
    } else if let Some(bytes) = entries.get("template.dotx") {
        crate::template_pkg::validate_template_dotx_bytes(bytes)?;
    }
    entries.retain(|name, _| filter(name));
    Ok(entries)
}

fn decode_fallback_asset_bytes(asset_key: &str, raw: &str) -> Result<Vec<u8>, String> {
    if !asset_key.starts_with("assets/") {
        return Err(format!("非法缓存资源键: {asset_key}"));
    }
    validate_zip_entry_path(asset_key)?;

    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(format!("缓存资源 {asset_key} 内容为空"));
    }

    let bytes = if trimmed.to_ascii_lowercase().starts_with("data:") {
        match classify_safe_img_src(trimmed)? {
            ImageSrcKind::RasterDataUri(uri) => decode_data_uri_image(&uri)?.0,
            _ => {
                return Err(format!("缓存资源 {asset_key} 不是合法的栅格 data URI 图片"));
            }
        }
    } else {
        let payload: String = trimmed
            .chars()
            .filter(|c| !c.is_ascii_whitespace())
            .collect();
        let decoded = STANDARD
            .decode(payload)
            .map_err(|e| format!("缓存资源 {asset_key} Base64 解码失败: {e}"))?;
        if (decoded.len() as u64) > MAX_ENTRY_UNCOMPRESSED_BYTES {
            return Err(format!("缓存资源 {asset_key} 大小超过 20MB 限制"));
        }
        decoded
    };

    if bytes.is_empty() {
        return Err(format!("缓存资源 {asset_key} 解码结果为空"));
    }
    if sniff_image_ext_and_mime(&bytes, None).is_none() {
        return Err(format!(
            "缓存资源 {asset_key} 不是有效的 PNG / JPEG / GIF / WebP / BMP 图片数据"
        ));
    }

    Ok(bytes)
}

pub(super) fn load_existing_od_assets(path: &Path) -> HashMap<String, Vec<u8>> {
    let Ok(file) = File::open(path) else {
        return HashMap::new();
    };
    let Ok(mut archive) = ZipArchive::new(file) else {
        return HashMap::new();
    };
    let Ok(entries) = read_archive_entries_safely(&mut archive, |name| name.starts_with("assets/"))
    else {
        return HashMap::new();
    };
    entries.into_iter().collect()
}

pub fn load_od_assets_map(od_path: &Path) -> Result<HashMap<String, Vec<u8>>, String> {
    let file = File::open(od_path).map_err(|e| format!("无法打开 .od 文件读取资源: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("无效的 .od 压缩包: {e}"))?;
    let entries = read_archive_entries_safely(&mut archive, |name| name.starts_with("assets/"))?;
    Ok(entries.into_iter().collect())
}

pub(super) fn collect_and_rewrite_doc_assets(
    saved_doc: &mut DocDocument,
    existing_assets: &HashMap<String, Vec<u8>>,
    fallback_assets: Option<&BTreeMap<String, String>>,
    warnings: &mut Vec<String>,
) -> Result<BTreeMap<String, Vec<u8>>, String> {
    let mut final_assets: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    let mut missing_assets: Vec<String> = Vec::new();
    let mut total_asset_bytes: u64 = 0;

    for block in &mut saved_doc.blocks {
        if let DocBlock::Image { src, .. } = block {
            match classify_safe_img_src(src) {
                Ok(ImageSrcKind::Empty) => {
                    *src = String::new();
                }
                Ok(ImageSrcKind::Asset(asset_ref)) => {
                    if final_assets.contains_key(&asset_ref) {
                        *src = asset_ref;
                    } else if let Some(bytes) = existing_assets.get(&asset_ref) {
                        total_asset_bytes = total_asset_bytes.saturating_add(bytes.len() as u64);
                        if total_asset_bytes > MAX_TOTAL_UNCOMPRESSED_BYTES {
                            return Err("安全拦截：内嵌图片资源总大小超过 64MB 上限".to_string());
                        }
                        final_assets.insert(asset_ref.clone(), bytes.clone());
                        *src = asset_ref;
                    } else if let Some(cached_raw) =
                        fallback_assets.and_then(|map| map.get(&asset_ref))
                    {
                        match decode_fallback_asset_bytes(&asset_ref, cached_raw) {
                            Ok(bytes) => {
                                total_asset_bytes =
                                    total_asset_bytes.saturating_add(bytes.len() as u64);
                                if total_asset_bytes > MAX_TOTAL_UNCOMPRESSED_BYTES {
                                    return Err(
                                        "安全拦截：内嵌图片资源总大小超过 64MB 上限".to_string()
                                    );
                                }
                                final_assets.insert(asset_ref.clone(), bytes);
                                *src = asset_ref;
                            }
                            Err(err) => {
                                missing_assets.push(format!("{asset_ref}（{err}）"));
                            }
                        }
                    } else {
                        missing_assets.push(asset_ref);
                    }
                }
                Ok(ImageSrcKind::LegacyAsset(asset_ref)) => {
                    let loaded_bytes = if let Some(bytes) = existing_assets.get(&asset_ref) {
                        Ok(bytes.clone())
                    } else if let Some(cached_raw) =
                        fallback_assets.and_then(|map| map.get(&asset_ref))
                    {
                        decode_fallback_asset_bytes(&asset_ref, cached_raw)
                    } else {
                        Err(String::new())
                    };
                    match loaded_bytes {
                        Ok(bytes) => {
                            if let Some((ext, _)) =
                                sniff_image_ext_and_mime(&bytes, Some(&asset_ref))
                            {
                                let hash16 = &sha256_hex(&bytes)[..16];
                                let canonical_key = format!("assets/{hash16}.{ext}");
                                if !final_assets.contains_key(&canonical_key) {
                                    total_asset_bytes =
                                        total_asset_bytes.saturating_add(bytes.len() as u64);
                                    if total_asset_bytes > MAX_TOTAL_UNCOMPRESSED_BYTES {
                                        return Err("安全拦截：内嵌图片资源总大小超过 64MB 上限"
                                            .to_string());
                                    }
                                    final_assets.insert(canonical_key.clone(), bytes);
                                }
                                warnings.push(format!(
                                    "已将存量多段资产路径 {asset_ref} 迁移为规范单段路径 {canonical_key}"
                                ));
                                *src = canonical_key;
                            } else {
                                missing_assets.push(format!(
                                    "{asset_ref}（不是有效的 PNG / JPEG / GIF / WebP / BMP 图片数据）"
                                ));
                            }
                        }
                        Err(err) if err.is_empty() => {
                            missing_assets.push(asset_ref);
                        }
                        Err(err) => {
                            missing_assets.push(format!("{asset_ref}（{err}）"));
                        }
                    }
                }
                Ok(ImageSrcKind::RasterDataUri(uri)) => match decode_data_uri_image(&uri) {
                    Ok((bytes, ext, _)) => {
                        let hash16 = &sha256_hex(&bytes)[..16];
                        let asset_key = format!("assets/{hash16}.{ext}");
                        if !final_assets.contains_key(&asset_key) {
                            total_asset_bytes =
                                total_asset_bytes.saturating_add(bytes.len() as u64);
                            if total_asset_bytes > MAX_TOTAL_UNCOMPRESSED_BYTES {
                                return Err(
                                    "安全拦截：内嵌图片资源总大小超过 64MB 上限".to_string()
                                );
                            }
                            final_assets.insert(asset_key.clone(), bytes);
                        }
                        *src = asset_key;
                    }
                    Err(err) => {
                        warnings.push(format!("图片 data URI 收编失败（已清除不合法内容）: {err}"));
                        *src = String::new();
                    }
                },
                Ok(ImageSrcKind::HttpUrl(url)) => {
                    // Keep external http(s) URL verbatim; never fetch over the network
                    *src = url;
                }
                Err(reason) => {
                    // Security: NEVER fs::read or fs::metadata local/UNC/file:// paths from doc.xml!
                    warnings.push(reason);
                    *src = String::new();
                }
            }
        }
    }

    if !missing_assets.is_empty() {
        return Err(format!(
            "无法保存 .od 文档：缺少被引用的内嵌图片资源，已拒绝写入不完整文档（{}）",
            missing_assets.join("、")
        ));
    }

    Ok(final_assets)
}
