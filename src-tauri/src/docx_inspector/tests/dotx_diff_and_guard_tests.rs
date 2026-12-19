use super::helpers::write_synthetic_zip_bytes;
use crate::docx_inspector::{compute_template_reload_diff, import_or_refresh_dotx_package};
use crate::models::{DocBlock, DotxTemplateEntry, TemplateSkeleton, TemplateSnippet, TextRun};
use crate::style_store::presets::preset_gov_gbt9704 as sample_gbt9704_style;
use crate::template_pkg::{
    build_editable_docx_from_dotx, load_dotx_bytes, pin_dotx_snapshot, read_dotx_entry_from_bytes,
    sanitize_dotx_bytes, write_sanitized_dotx_bytes,
};
use std::collections::HashMap;
use std::io::Read;
use zip::ZipArchive;

fn build_editable_dotx_for_diff() -> Vec<u8> {
    let ct = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml\"/><Override PartName=\"/word/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml\"/></Types>";
    let rels = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/></Relationships>";
    let doc_rels = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/></Relationships>";
    let doc = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body><w:p><w:r><w:t>发文机关 {{doc_no}} {{signer}}</w:t></w:r></w:p><w:sdt><w:sdtPr><w:tag w:val=\"od:body\"/></w:sdtPr><w:sdtContent><w:p><w:r><w:t>正文槽位</w:t></w:r></w:p></w:sdtContent></w:sdt><w:p><w:r><w:t>签署落款 {{dept_name}}</w:t></w:r></w:p><w:sectPr/></w:body></w:document>";
    let styles = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><w:styles xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:style w:type=\"paragraph\" w:default=\"1\" w:styleId=\"Normal\"><w:name w:val=\"Normal\"/><w:rPr><w:rFonts w:eastAsia=\"仿宋\"/><w:sz w:val=\"32\"/></w:rPr></w:style></w:styles>";
    let raw = write_synthetic_zip_bytes(&[
        ("[Content_Types].xml", ct.as_bytes()),
        ("_rels/.rels", rels.as_bytes()),
        ("word/_rels/document.xml.rels", doc_rels.as_bytes()),
        ("word/document.xml", doc.as_bytes()),
        ("word/styles.xml", styles.as_bytes()),
    ]);
    let (clean, _) = import_or_refresh_dotx_package(
        &raw,
        &sample_gbt9704_style(),
        "diff-test",
        None,
        None,
        None,
    )
    .unwrap();
    clean
}

fn mutate_zip_text(bytes: &[u8], replacer: &mut dyn FnMut(&str, Vec<u8>) -> Vec<u8>) -> Vec<u8> {
    let mut zip = ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
    let mut items = Vec::new();
    for i in 0..zip.len() {
        let mut f = zip.by_index(i).unwrap();
        let name = f.name().to_string();
        let mut buf = Vec::new();
        f.read_to_end(&mut buf).unwrap();
        let next = replacer(&name, buf);
        items.push((name, next));
    }
    let refs: Vec<(&str, &[u8])> = items
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_slice()))
        .collect();
    write_synthetic_zip_bytes(&refs)
}

#[test]
fn test_strict_custom_xml_rejects_corrupt_duplicate_and_future_version() {
    let base = build_editable_dotx_for_diff();

    // 1. Corrupt XML inside OneDoc customXml fails fast
    let corrupt_xml = mutate_zip_text(&base, &mut |name, buf| {
        if name == "customXml/item1.xml" {
            b"<?xml version=\"1.0\"?><onedocTemplate xmlns=\"urn:onedoc:template:v2\"><broken"
                .to_vec()
        } else {
            buf
        }
    });
    assert!(sanitize_dotx_bytes(&corrupt_xml).is_err());

    // 2. Duplicate OneDoc customXml/item2.xml fails fast
    let dup_xml = {
        let mut zip = ZipArchive::new(std::io::Cursor::new(&base)).unwrap();
        let mut items = Vec::new();
        let mut item1_copy = Vec::new();
        for i in 0..zip.len() {
            let mut f = zip.by_index(i).unwrap();
            let name = f.name().to_string();
            let mut buf = Vec::new();
            f.read_to_end(&mut buf).unwrap();
            if name == "customXml/item1.xml" {
                item1_copy = buf.clone();
            }
            items.push((name, buf));
        }
        items.push(("customXml/item2.xml".to_string(), item1_copy));
        let refs: Vec<(&str, &[u8])> = items
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_slice()))
            .collect();
        write_synthetic_zip_bytes(&refs)
    };
    assert!(sanitize_dotx_bytes(&dup_xml).is_err());

    // 3. Unknown future metaVersion & urn:onedoc:template:v3 rejected
    let future_ver = mutate_zip_text(&base, &mut |name, buf| {
        if name == "customXml/item1.xml" {
            String::from_utf8(buf)
                .unwrap()
                .replace("metaVersion=\"2\"", "metaVersion=\"99\"")
                .into_bytes()
        } else {
            buf
        }
    });
    assert!(sanitize_dotx_bytes(&future_ver).is_err());

    let future_ns = mutate_zip_text(&base, &mut |name, buf| {
        if name == "customXml/item1.xml" {
            String::from_utf8(buf)
                .unwrap()
                .replace("urn:onedoc:template:v2", "urn:onedoc:template:v3")
                .into_bytes()
        } else {
            buf
        }
    });
    assert!(sanitize_dotx_bytes(&future_ns).is_err());
}

#[test]
fn test_step_a_and_step_b_preserve_skeleton_snippets_and_compute_reload_diff() {
    let base_raw = build_editable_dotx_for_diff();
    let shell = sanitize_dotx_bytes(&base_raw).unwrap();
    let mut meta = shell.existing_meta.clone().unwrap();
    let skel = TemplateSkeleton {
        version: 1,
        blocks: vec![DocBlock::Heading {
            id: "sk1".to_string(),
            level: 1,
            text: "初始章节标题".to_string(),
            num_prefix: None,
            runs: None,
            layout_ref: None,
            numbered: None,
        }],
    };
    let snips = vec![TemplateSnippet {
        id: "sn1".to_string(),
        title: "常用声明".to_string(),
        description: None,
        blocks: vec![DocBlock::Paragraph {
            artwork: None,
            id: "snp1".to_string(),
            layout_ref: None,
            runs: vec![TextRun::plain("特此说明。")],
            indent: None,
            align: None,
        }],
    }];
    meta.skeleton = Some(skel.clone());
    meta.snippets = Some(snips.clone());
    let base_dotx = write_sanitized_dotx_bytes(&shell, &meta).unwrap();
    let base_entry: DotxTemplateEntry = read_dotx_entry_from_bytes(&base_dotx).unwrap();

    // Mutate prefix, styles, and fields ({{signer}} removed, {{reviewer}} added)
    let edit_docx = build_editable_docx_from_dotx(&base_dotx).unwrap();
    let edited_docx = mutate_zip_text(&edit_docx, &mut |name, buf| {
        if name == "word/document.xml" {
            String::from_utf8(buf)
                .unwrap()
                .replace(
                    "发文机关 {{doc_no}} {{signer}}",
                    "新红头机关 {{doc_no}} {{reviewer}}",
                )
                .into_bytes()
        } else if name == "word/styles.xml" {
            String::from_utf8(buf)
                .unwrap()
                .replace("仿宋", "楷体")
                .into_bytes()
        } else {
            buf
        }
    });

    let (cand_bytes, cand_entry) = import_or_refresh_dotx_package(
        &edited_docx,
        &sample_gbt9704_style(),
        &base_entry.name,
        None,
        None,
        Some(&base_entry.name),
    )
    .unwrap();

    // Step B preserved skeleton & snippets
    assert_eq!(cand_entry.skeleton, Some(skel));
    assert_eq!(cand_entry.snippets, Some(snips));

    let mut filled = HashMap::new();
    filled.insert("signer".to_string(), "张三".to_string());
    filled.insert("doc_no".to_string(), "国办〔2026〕1号".to_string());
    filled.insert("unused_empty".to_string(), "   ".to_string());

    let diff = compute_template_reload_diff(
        "edit-1",
        "cand-1",
        &base_dotx,
        &base_entry,
        &cand_bytes,
        &cand_entry,
        Some(&filled),
    )
    .unwrap();

    assert!(diff.prefix_changed);
    assert!(!diff.suffix_changed);
    assert!(diff.style_changed);
    assert!(!diff.style_diff_summary.is_empty());
    assert_eq!(
        diff.field_diff
            .added
            .iter()
            .map(|f| f.key.as_str())
            .collect::<Vec<_>>(),
        vec!["reviewer"]
    );
    assert_eq!(
        diff.field_diff
            .removed
            .iter()
            .map(|f| f.key.as_str())
            .collect::<Vec<_>>(),
        vec!["signer"]
    );
    assert_eq!(diff.field_diff.affected_filled_keys, vec!["signer"]);
    assert!(!diff.skeleton_changed);
    assert!(!diff.snippets_changed);

    // Keep unused imports check clean if needed
    let _ = (load_dotx_bytes, pin_dotx_snapshot);
}
