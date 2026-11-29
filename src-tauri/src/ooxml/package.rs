use crate::common::xml::{attr_val, local_name_str};
use crate::common::zip_guard::resolve_ooxml_target;
use quick_xml::events::Event;
use quick_xml::Reader;
use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use zip::ZipArchive;

pub const MAX_XML_ENTRY_BYTES: u64 = 16 * 1024 * 1024;
pub const MAX_TOTAL_XML_READ_BYTES: u64 = 64 * 1024 * 1024;
pub const MAX_IMAGE_ENTRY_BYTES: u64 = 24 * 1024 * 1024;
pub const MAX_TOTAL_IMAGE_READ_BYTES: u64 = 256 * 1024 * 1024;

pub enum ImageReadOutcome {
    Ok(Vec<u8>),
    Missing,
    TooLarge(String),
    ReadError,
}

pub struct DocxPackage {
    archive: ZipArchive<File>,
    total_xml_read: u64,
    total_image_read: u64,
}

impl DocxPackage {
    pub fn open(path: &str) -> Result<Self, String> {
        let file = File::open(path).map_err(|e| format!("无法打开文件 {path}: {e}"))?;
        let archive = ZipArchive::new(file).map_err(|e| format!("无效的 .docx 压缩包: {e}"))?;
        Ok(Self {
            archive,
            total_xml_read: 0,
            total_image_read: 0,
        })
    }

    pub fn read_xml(&mut self, entry_name: &str) -> Result<Option<String>, String> {
        let remaining = MAX_TOTAL_XML_READ_BYTES.saturating_sub(self.total_xml_read);
        let limit = MAX_XML_ENTRY_BYTES.min(remaining);
        let entry = self.archive.by_name(entry_name);
        match entry {
            Ok(f) => {
                let mut bytes = Vec::new();
                let mut limited = f.take(limit.saturating_add(1));
                limited
                    .read_to_end(&mut bytes)
                    .map_err(|e| format!("读取 {entry_name} 失败: {e}"))?;
                if (bytes.len() as u64) > limit {
                    return Err(format!("XML 条目 {entry_name} 超出安全解压大小限制"));
                }
                self.total_xml_read = self.total_xml_read.saturating_add(bytes.len() as u64);
                let s = String::from_utf8(bytes)
                    .unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).to_string());
                Ok(Some(s))
            }
            Err(_) => Ok(None),
        }
    }

    pub fn read_image_bytes(&mut self, entry_name: &str) -> ImageReadOutcome {
        let remaining = MAX_TOTAL_IMAGE_READ_BYTES.saturating_sub(self.total_image_read);
        if remaining == 0 {
            return ImageReadOutcome::TooLarge("超出文档图片总大小上限".to_string());
        }
        let limit = MAX_IMAGE_ENTRY_BYTES.min(remaining);
        let entry = self.archive.by_name(entry_name);
        match entry {
            Ok(f) => {
                if f.size() > limit {
                    return ImageReadOutcome::TooLarge("图片过大未导入".to_string());
                }
                let mut bytes = Vec::new();
                let mut limited = f.take(limit.saturating_add(1));
                if limited.read_to_end(&mut bytes).is_err() {
                    return ImageReadOutcome::ReadError;
                }
                if (bytes.len() as u64) > limit {
                    return ImageReadOutcome::TooLarge("图片过大未导入".to_string());
                }
                self.total_image_read = self.total_image_read.saturating_add(bytes.len() as u64);
                ImageReadOutcome::Ok(bytes)
            }
            Err(_) => ImageReadOutcome::Missing,
        }
    }

    pub fn peek_image_header(&mut self, entry_name: &str) -> Option<(u64, Vec<u8>)> {
        let f = self.archive.by_name(entry_name).ok()?;
        let declared_size = f.size();
        let mut head = Vec::new();
        let _ = f.take(512).read_to_end(&mut head);
        Some((declared_size, head))
    }
}

#[derive(Default)]
pub struct DocumentRels {
    pub images: HashMap<String, String>,
    pub headers: HashMap<String, String>,
    pub footers: HashMap<String, String>,
    pub all_by_id: HashMap<String, String>,
    pub theme_path: Option<String>,
    pub styles_path: Option<String>,
    pub settings_path: Option<String>,
    pub numbering_path: Option<String>,
}

pub fn parse_document_rels(rels_xml: &str) -> DocumentRels {
    let mut rels = DocumentRels::default();
    let mut reader = Reader::from_str(rels_xml);
    let mut buf = Vec::new();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(ref e)) | Ok(Event::Empty(ref e)) => {
                if local_name_str(e.name().as_ref()) == "Relationship" {
                    let target_mode = attr_val(e, "TargetMode").unwrap_or_default();
                    if target_mode.eq_ignore_ascii_case("external") {
                        buf.clear();
                        continue;
                    }
                    let id = attr_val(e, "Id");
                    let rel_type = attr_val(e, "Type").unwrap_or_default();
                    let target = attr_val(e, "Target");
                    if let (Some(id), Some(target)) = (id, target) {
                        if let Some(zip_path) = resolve_ooxml_target("word", &target) {
                            rels.all_by_id.insert(id.clone(), zip_path.clone());
                            if rel_type.ends_with("/image") {
                                rels.images.insert(id, zip_path);
                            } else if rel_type.ends_with("/header") {
                                rels.headers.insert(id, zip_path);
                            } else if rel_type.ends_with("/footer") {
                                rels.footers.insert(id, zip_path);
                            } else if rel_type.ends_with("/theme") && rels.theme_path.is_none() {
                                rels.theme_path = Some(zip_path);
                            } else if rel_type.ends_with("/styles") && rels.styles_path.is_none() {
                                rels.styles_path = Some(zip_path);
                            } else if rel_type.ends_with("/settings")
                                && rels.settings_path.is_none()
                            {
                                rels.settings_path = Some(zip_path);
                            } else if rel_type.ends_with("/numbering")
                                && rels.numbering_path.is_none()
                            {
                                rels.numbering_path = Some(zip_path);
                            }
                        }
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }

    rels
}
