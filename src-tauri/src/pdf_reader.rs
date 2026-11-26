use lopdf::Document;
use std::path::Path;

fn clean_page_text(raw: &str) -> String {
    let normalized = raw.replace("\r\n", "\n").replace('\r', "\n");
    let mut lines: Vec<String> = Vec::new();
    let mut blank_run = 0usize;

    for line in normalized.lines() {
        let trimmed_end = line.trim_end();
        if trimmed_end.trim().is_empty() {
            blank_run += 1;
            if !lines.is_empty() && blank_run <= 1 {
                lines.push(String::new());
            }
        } else {
            blank_run = 0;
            lines.push(trimmed_end.to_string());
        }
    }

    while lines.last().map(|l| l.is_empty()).unwrap_or(false) {
        lines.pop();
    }

    lines.join("\n")
}

fn extract_single_page_text(doc: &Document, page_num: u32) -> String {
    match doc.extract_text(&[page_num]) {
        Ok(text) => clean_page_text(&text),
        Err(_) => {
            // Fall back to per-chunk extraction so a single unsupported font encoding
            // does not discard readable chunks on the same page.
            let chunks: Vec<String> = doc
                .extract_text_chunks(&[page_num])
                .into_iter()
                .filter_map(|res| res.ok())
                .collect();
            clean_page_text(&chunks.join(""))
        }
    }
}

pub fn extract_pdf_pages(path: &str) -> Result<Vec<(u32, String)>, String> {
    let p = Path::new(path);
    if !p.exists() || !p.is_file() {
        return Err(format!("PDF 文件不存在: {path}"));
    }

    let mut doc = Document::load(p).map_err(|e| {
        let msg = e.to_string();
        if msg.to_ascii_lowercase().contains("encrypt") {
            "该 PDF 文件已加密或受密码保护，无法直接提取文本".to_string()
        } else {
            format!("读取 PDF 文件失败: {msg}")
        }
    })?;

    if doc.is_encrypted() {
        // Attempt empty-password decryption for owner-restricted PDFs without a user password.
        if doc.decrypt("").is_err() || doc.is_encrypted() {
            return Err("该 PDF 文件已加密或受密码保护，无法直接提取文本".to_string());
        }
    }

    let pages = doc.get_pages();
    if pages.is_empty() {
        return Err("该 PDF 文件不包含任何页面".to_string());
    }

    let mut extracted = Vec::new();
    let mut has_images = false;

    for (&page_num, &page_id) in &pages {
        let text = extract_single_page_text(&doc, page_num);
        if !has_images {
            if let Ok(imgs) = doc.get_page_images(page_id) {
                if !imgs.is_empty() {
                    has_images = true;
                }
            }
        }
        if !text.is_empty() {
            extracted.push((page_num, text));
        }
    }

    if extracted.is_empty() {
        if has_images {
            return Err(
                "该 PDF 为扫描件或纯图片文档（未检测到可提取文本层），请先进行 OCR 文字识别后再导入"
                    .to_string(),
            );
        }
        return Err(
            "未能从该 PDF 中提取到可读文本（可能为扫描件、图片型 PDF 或特殊字体编码）".to_string(),
        );
    }

    Ok(extracted)
}

pub fn extract_pdf_text(path: &str) -> Result<String, String> {
    let pages = extract_pdf_pages(path)?;
    let formatted: Vec<String> = pages
        .into_iter()
        .map(|(page_num, text)| format!("--- 第 {} 页 ---\n{}", page_num, text))
        .collect();
    Ok(formatted.join("\n\n"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::content::{Content, Operation};
    use lopdf::{dictionary, Object, Stream};
    use std::fs;

    fn build_text_pdf_bytes(page_texts: &[&str]) -> Vec<u8> {
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let font_id = doc.add_object(dictionary! {
            "Type" => "Font",
            "Subtype" => "Type1",
            "BaseFont" => "Courier",
        });
        let resources_id = doc.add_object(dictionary! {
            "Font" => dictionary! {
                "F1" => font_id,
            },
        });

        let mut kids: Vec<Object> = Vec::new();
        for text in page_texts {
            let content = Content {
                operations: vec![
                    Operation::new("BT", vec![]),
                    Operation::new("Tf", vec!["F1".into(), 14.into()]),
                    Operation::new("Td", vec![72.into(), 720.into()]),
                    Operation::new("Tj", vec![Object::string_literal(*text)]),
                    Operation::new("ET", vec![]),
                ],
            };
            let content_id = doc.add_object(Stream::new(dictionary! {}, content.encode().unwrap()));
            let page_id = doc.add_object(dictionary! {
                "Type" => "Page",
                "Parent" => pages_id,
                "Contents" => content_id,
            });
            kids.push(page_id.into());
        }

        let pages = dictionary! {
            "Type" => "Pages",
            "Kids" => kids,
            "Count" => page_texts.len() as i64,
            "Resources" => resources_id,
            "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
        };
        doc.objects.insert(pages_id, Object::Dictionary(pages));
        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        doc.trailer.set("Root", catalog_id);

        let mut out = Vec::new();
        doc.save_to(&mut out).expect("save_to failed");
        out
    }

    #[test]
    fn test_extract_pdf_round_trip() {
        let dir = std::env::temp_dir().join("onedoc_pdf_reader_test");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let pdf_path = dir.join("sample.pdf");
        let bytes = build_text_pdf_bytes(&["OneDoc Page One", "Second Page Content"]);
        fs::write(&pdf_path, bytes).unwrap();

        let pages = extract_pdf_pages(&pdf_path.to_string_lossy()).expect("extract_pdf_pages");
        assert_eq!(pages.len(), 2);
        assert_eq!(pages[0].0, 1);
        assert!(pages[0].1.contains("OneDoc Page One"));
        assert_eq!(pages[1].0, 2);
        assert!(pages[1].1.contains("Second Page Content"));

        let full = extract_pdf_text(&pdf_path.to_string_lossy()).expect("extract_pdf_text");
        assert!(full.contains("--- 第 1 页 ---\nOneDoc Page One"));
        assert!(full.contains("--- 第 2 页 ---\nSecond Page Content"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_scanned_and_encrypted_pdf_errors() {
        let dir = std::env::temp_dir().join("onedoc_pdf_err_test");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        // Scanned / image-only PDF (no text operators, only an Image XObject)
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let img_id = doc.add_object(Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Image",
                "Width" => 10,
                "Height" => 10,
                "ColorSpace" => "DeviceGray",
                "BitsPerComponent" => 8,
            },
            vec![0u8; 100],
        ));
        let resources_id = doc.add_object(dictionary! {
            "XObject" => dictionary! { "Im1" => img_id },
        });
        let content = Content {
            operations: vec![Operation::new("Do", vec!["Im1".into()])],
        };
        let content_id = doc.add_object(Stream::new(dictionary! {}, content.encode().unwrap()));
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "Contents" => content_id,
        });
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => vec![page_id.into()],
                "Count" => 1,
                "Resources" => resources_id,
                "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
            }),
        );
        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
        });
        doc.trailer.set("Root", catalog_id);
        let scanned_path = dir.join("scanned.pdf");
        doc.save(&scanned_path).unwrap();

        let err = extract_pdf_text(&scanned_path.to_string_lossy()).unwrap_err();
        assert!(err.contains("扫描件") || err.contains("图片"));

        // Encrypted PDF marker
        let mut enc_doc = Document::load_mem(&build_text_pdf_bytes(&["Secret"])).unwrap();
        let enc_dict_id = enc_doc.add_object(dictionary! {
            "Filter" => "Standard",
            "V" => 2,
            "R" => 3,
            "Length" => 128,
            "P" => -3904,
            "O" => Object::string_literal("owner_hash_placeholder_32_bytes_"),
            "U" => Object::string_literal("user_hash_placeholder_32_bytes__"),
        });
        enc_doc.trailer.set("Encrypt", enc_dict_id);
        let enc_path = dir.join("encrypted.pdf");
        enc_doc.save(&enc_path).unwrap();

        let enc_err = extract_pdf_text(&enc_path.to_string_lossy()).unwrap_err();
        assert!(enc_err.contains("加密"));

        let _ = fs::remove_dir_all(&dir);
    }
}
