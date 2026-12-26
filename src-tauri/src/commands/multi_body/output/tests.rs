use super::*;
use crate::commands::{multi_body::Request as Edit, seed_multi_body};
use crate::test_support::TempTestDir;
use serde_json::json;
use std::fs;

fn seed(dir: &Path) -> (Sessions, Key) {
    let path = dir.join("source.od");
    seed_multi_body(&path);
    let sessions = Sessions::default();
    let view = sessions
        .open(dir, path.to_str().unwrap().to_owned())
        .unwrap();
    (sessions, view.multi_body.unwrap().key)
}

fn begin(reg: &Sessions, dir: &Path, key: &Key, fmt: Format) -> (String, WordProjection) {
    reg.current_output(dir, key, |s| s.begin_output(fmt))
        .unwrap()
}

fn receipt(reg: &Sessions, dir: &Path, key: &Key, id: String) -> Result<Receipt, String> {
    reg.current_output(dir, key, |s| {
        s.finish_output(
            id,
            MultiBodyOutput {
                bytes: b"PDF from worker".to_vec(),
                pages: Some(2),
            },
        )
    })
}

#[test]
fn strict_output_wire_and_no_revision_tracking_or_supplied_authority() {
    let temp = TempTestDir::new("output-wire");
    let dir = temp.path();
    let (_, key) = seed(dir);
    let ok = json!({"action":"prepare","format":"preview","key":key});
    assert!(Request::parse(ok.clone()).is_ok());
    for mut bad in [
        json!({"action":"prepare","key":key,"format":"redline"}),
        json!({"action":"prepare","key":key,"format":"pdf","document":{}}),
        json!({"action":"publish","key":key,"renderId":"id","target":"x.pdf","bytes":[]}),
        json!({"action":"print","key":key,"format":"preview"}),
    ] {
        assert!(Request::parse(bad.clone()).is_err());
        bad["key"]["generation"] = serde_json::Value::Null;
        assert!(Request::parse(bad).is_err())
    }
    let mut bad = ok;
    bad["key"]["writingRevision"] = serde_json::Value::Null;
    assert!(Request::parse(bad).is_err());
}

#[test]
fn superseding_a_render_and_switching_sessions_cannot_publish_or_confirm_old_output() {
    let temp = TempTestDir::new("output-stale");
    let dir = temp.path();
    let (reg, key) = seed(dir);
    let (a, _) = begin(&reg, dir, &key, Format::Pdf);
    assert!(reg.rendering(&key, &a));
    let (b, _) = begin(&reg, dir, &key, Format::Print);
    assert!(!reg.rendering(&key, &a));
    assert!(receipt(&reg, dir, &key, a).is_err());
    let print = receipt(&reg, dir, &key, b.clone()).unwrap();
    let wire = serde_json::to_value(&print).unwrap();
    assert_eq!(wire["pages"], 2);
    assert_eq!(wire["pdfBase64"], STANDARD.encode("PDF from worker"));
    assert!(!wire.as_object().unwrap().contains_key("path"));
    let path = dir.join("print.pdf");
    let out = path.to_str().unwrap().to_owned();
    assert!(reg
        .current_output(dir, &key, |s| s.deliver(b.clone(), Some(out)))
        .is_err());
    assert!(!path.exists());
    reg.current_output(dir, &key, |s| s.deliver(b.clone(), None))
        .unwrap();
    assert!(reg
        .current_output(dir, &key, |s| s.deliver(b, None))
        .is_err());
    let (c, _) = begin(&reg, dir, &key, Format::Preview);
    reg.execute(dir, Edit::Close { key: key.clone() }).unwrap();
    assert!(receipt(&reg, dir, &key, c).is_err());
}

#[test]
fn changed_content_generation_and_identical_disk_replacement_invalidate_tickets() {
    let temp = TempTestDir::new("output-guard");
    let dir = temp.path();
    let (reg, key) = seed(dir);
    let (a, _) = begin(&reg, dir, &key, Format::Pdf);
    let prepared = receipt(&reg, dir, &key, a.clone()).unwrap();
    assert!(prepared.pdf_base64.is_none());
    let new_key = reg
        .execute(
            dir,
            Edit::parse(
                json!({"action":"edit","key":key,"typing":false,"selection":[],
        "operations":[{"kind":"title","before":"Draft","after":"Edited"}]}),
            )
            .unwrap(),
        )
        .unwrap()
        .unwrap()
        .multi_body
        .unwrap()
        .key;
    let path = dir.join("result.pdf");
    let out = path.to_str().unwrap().to_owned();
    fs::write(&path, b"previous").unwrap();
    for k in [&key, &new_key] {
        assert!(reg
            .current_output(dir, k, |s| s.deliver(a.clone(), Some(out.clone())))
            .is_err())
    }
    let (b, _) = begin(&reg, dir, &new_key, Format::Pdf);
    receipt(&reg, dir, &new_key, b.clone()).unwrap();
    let moved = dir.join("original.od");
    fs::rename(&key.path, &moved).unwrap();
    fs::copy(&moved, &key.path).unwrap();
    assert!(reg
        .current_output(dir, &new_key, |s| s.deliver(b, Some(out)))
        .is_err());
    assert_eq!(fs::read(path).unwrap(), b"previous");
}

#[tokio::test]
async fn unlinked_word_export_reopens_in_memory_and_rejects_the_wrong_destination() {
    let temp = TempTestDir::new("output-docx");
    let dir = temp.path();
    let (reg, key) = seed(dir);
    let (id, projection) = begin(&reg, dir, &key, Format::Docx);
    let result = RenderServiceManager::default()
        .render_multi_body_word(projection, id.clone(), false, || true)
        .await
        .unwrap();
    let expected = result.bytes.clone();
    let view = reg
        .current_output(dir, &key, |s| s.finish_output(id.clone(), result))
        .unwrap();
    assert!(view.path.is_none() && view.pages.is_none() && view.pdf_base64.is_none());
    let path = dir.join("result.docx");
    let out = path.to_str().unwrap().to_owned();
    assert!(reg
        .current_output(dir, &key, |s| s.deliver(id.clone(), Some(key.path.clone())))
        .is_err());
    assert!(!path.exists());
    let published = reg
        .current_output(dir, &key, |s| s.deliver(id.clone(), Some(out.clone())))
        .unwrap();
    assert_eq!(published.path.as_deref(), Some(out.as_str()));
    assert_eq!(fs::read(&path).unwrap(), expected);
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(expected)).unwrap();
    assert!(archive.by_name("word/document.xml").is_ok());
    assert!(!archive.file_names().any(|p| p.starts_with("customXml/")));
    assert!(reg
        .current_output(dir, &key, |s| s.deliver(id, Some(out)))
        .is_err());
}
