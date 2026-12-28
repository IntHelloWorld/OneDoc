use super::*;
use crate::workspace;

#[test]
fn preview_prints_the_exact_returned_package_and_disposes_only_its_own_job() {
    let cache = tempfile::tempdir().unwrap();
    let keep = cache.path().join("existing.docx");
    fs::write(&keep, "preserve").unwrap();
    let (_, mut document) = workspace::initial_documents().unwrap();
    document.template.groups.figure_caption.cjk = "Unavailable Typeface".into();
    let json = serde_json::to_string(&document).unwrap();
    let mut received = Vec::new();
    let pdf = b"%PDF-1.7\nmock\n%%EOF\n";
    let result = render_in(cache.path(), &json, |job| {
        assert_eq!(job.parent(), Some(cache.path()));
        received = fs::read(job.join("document.docx")).unwrap();
        fs::write(job.join("preview.pdf"), pdf).unwrap();
        fs::write(
            job.join("fonts.json"),
            r#"["arial","SimHei","宋体","Times New Roman"]"#,
        )
        .unwrap();
        Ok(())
    })
    .unwrap();
    assert_eq!(STANDARD.decode(result.docx).unwrap(), received);
    assert_eq!(STANDARD.decode(result.pdf).unwrap(), pdf);
    assert_eq!(result.missing_fonts, ["Unavailable Typeface"]);
    assert_eq!(fs::read_dir(cache.path()).unwrap().count(), 1);
    assert_eq!(fs::read_to_string(keep).unwrap(), "preserve");
}

#[test]
fn validation_fails_before_starting_word_and_worker_failures_are_explicit() {
    let cache = tempfile::tempdir().unwrap();
    let (mut document, _) = workspace::initial_documents().unwrap();
    document.version = 2;
    let invalid = serde_json::to_string(&document).unwrap();
    assert!(render_in(cache.path(), &invalid, |_| panic!(
        "invalid input reached Office"
    ))
    .is_err());
    assert!(render_in(cache.path(), "null", |_| panic!(
        "invalid input reached Office"
    ))
    .is_err());
    document.version = 1;
    let json = serde_json::to_string(&document).unwrap();
    for code in [10, 11, 12, 13, 14, 15, 16] {
        let err = render_in(cache.path(), &json, |_| Err(worker_error(Some(code))))
            .err()
            .unwrap();
        assert_eq!(
            err.starts_with("[WORD_UNAVAILABLE]"),
            code == 10 || code == 11
        );
        assert_eq!(fs::read_dir(cache.path()).unwrap().count(), 0);
    }
    for pdf in ["", "%PDF-1.7", "html\n%%EOF"] {
        assert!(render_in(cache.path(), &json, |job| {
            fs::write(job.join("preview.pdf"), pdf).unwrap();
            Ok(())
        })
        .err()
        .unwrap()
        .contains("PDF"));
        assert_eq!(fs::read_dir(cache.path()).unwrap().count(), 0);
    }
}

#[test]
fn font_aliases_preserve_distinct_families() {
    let mut groups = workspace::initial_documents().unwrap().0.template.groups;
    let fonts = [
        "simhei",
        "SimSun",
        "Times New Roman",
        "Arial",
        "Microsoft YaHei",
    ]
    .map(str::to_owned);
    assert!(missing_fonts(&groups, &fonts).is_empty());
    groups.title.cjk = "微软雅黑".into();
    groups.table.header.cjk = "新宋体".into();
    groups.table.cell.cjk = "新宋体".into();
    assert_eq!(missing_fonts(&groups, &fonts), ["新宋体"]);
}

#[test]
fn worker_verifies_ownership_disables_macros_and_refuses_to_quit_in_use_word() {
    let script = include_str!("word.ps1");
    let mut rest = script;
    for step in [
        "$ownerId -ne $new[0].Id",
        "$before = @([Diagnostics.Process]::GetProcessesByName('WINWORD')",
        "$word = New-Object -ComObject Word.Application",
        "$server = Confirm-WordServer $word $before",
        "$word.AutomationSecurity = 3",
        "if ($word.AutomationSecurity -ne 3)",
        "$inputFile, $false, $true, $false",
        "'OpenNoRepairDialog'",
        "$document.FullName -ne $inputFile",
        "$document.ExportAsFixedFormat(",
        "$document.FullName -eq $inputFile",
        "InvokeMember('Close'",
        "$word.Visible -or $word.UserControl -or $word.Documents.Count -ne 0",
        "$word.ProtectedViewWindows.Count -ne 0",
        "throw 'Word is in use. Refusing to quit.'",
        "InvokeMember('Quit'",
    ] {
        rest = rest
            .split_once(step)
            .unwrap_or_else(|| panic!("missing or out of order: {step}"))
            .1;
    }
    assert_eq!(script.matches("InvokeMember('Quit'").count(), 1);
    assert!(!script.contains("Stop-Process"));
}

#[test]
fn copy_worker_receives_only_a_private_fragment_and_cleanup_preserves_neighbors() {
    let cache = tempfile::tempdir().unwrap();
    let keep = cache.path().join("document.docx");
    fs::write(&keep, "preserve").unwrap();
    let (_, document) = workspace::initial_documents().unwrap();
    let json = serde_json::to_string(&document).unwrap();
    let preview = STANDARD.encode(docx::compile(&document).unwrap());
    let copied = copy_in(cache.path(), &json, &preview, 9, 11, |job| {
        assert_eq!(job.parent(), Some(cache.path()));
        assert_eq!(fs::read_dir(job).unwrap().count(), 1);
        let mut zip = zip::ZipArchive::new(File::open(job.join("document.docx")).unwrap()).unwrap();
        let mut xml = String::new();
        zip.by_name("word/document.xml")
            .unwrap()
            .read_to_string(&mut xml)
            .unwrap();
        assert!(xml.contains(">2 </w:t>"));
        assert!(xml.contains(">结果与分析</w:t>"));
        assert!(!xml.contains("监测概况"));
        assert_eq!(xml.matches("<w:tbl>").count(), 1);
        assert!(!xml.contains("sectPr"));
        Ok(())
    })
    .unwrap();
    assert_eq!(
        serde_json::to_value(copied).unwrap(),
        serde_json::json!({"blocks": 3})
    );
    for code in [11, 14, 15, 17, 18, 19] {
        let error = copy_in(cache.path(), &json, &preview, 0, 0, |_| {
            Err(worker_error(Some(code)))
        })
        .err()
        .unwrap();
        assert_eq!(error, worker_error(Some(code)));
        assert_eq!(fs::read_dir(cache.path()).unwrap().count(), 1);
    }
    assert_eq!(fs::read_to_string(keep).unwrap(), "preserve");
}

#[test]
fn copy_rejects_malformed_input_stale_context_or_a_different_preview_before_word() {
    let cache = tempfile::tempdir().unwrap();
    let (_, mut document) = workspace::initial_documents().unwrap();
    let preview = STANDARD.encode(docx::compile(&document).unwrap());
    let reject = |json: &str, expected: &str, first, last| {
        let error = copy_in(cache.path(), json, expected, first, last, |_| {
            panic!("invalid copy reached Word")
        })
        .err()
        .unwrap();
        assert_eq!(fs::read_dir(cache.path()).unwrap().count(), 0);
        error
    };
    let json = serde_json::to_string(&document).unwrap();
    for invalid in [
        "",
        "null",
        r#"{"blocks":[]}"#,
        r#"{"version":1,"version":2}"#,
    ] {
        assert!(reject(invalid, &preview, 0, 0).contains("解析"));
    }
    assert!(reject(&json, &preview, 1, 0).contains("完整"));
    assert!(reject(&json, &preview, 0, 5).contains("DOCX"));
    for wrong in [
        "",
        "not-base64",
        &preview[..preview.len() - 4],
        &format!("{preview}\n"),
    ] {
        assert!(reject(&json, wrong, 1, 1).contains("预览"));
    }
    // The selected heading itself has not changed.
    document.blocks.pop();
    let changed = serde_json::to_string(&document).unwrap();
    assert!(reject(&changed, &preview, 1, 1).contains("预览"));
    document.template.groups.body.first_line_chars = 0.;
    assert!(reject(&serde_json::to_string(&document).unwrap(), &preview, 1, 1).contains("预览"));
}

#[test]
fn copy_only_accepts_the_named_document_print_and_integer_range() {
    use serde_json::json;

    let valid = json!({"documentJson": "{}", "previewDocx": "AA==", "first": 1, "last": 3});
    let request = copy_request(&InvokeBody::Json(valid.clone())).unwrap();
    assert_eq!((request.first, request.last), (1, 3));
    for (field, value) in [
        ("path", json!("other.docx")),
        ("previewDocx", json!(null)),
        ("first", json!(-1)),
        ("last", json!(1.5)),
        ("first", json!("1")),
    ] {
        let mut wrong = valid.clone();
        wrong[field] = value;
        assert!(copy_request(&InvokeBody::Json(wrong)).is_err());
    }
    assert!(copy_request(&InvokeBody::Json(json!(["{}", "AA==", 1, 3]))).is_err());
    assert!(copy_request(&InvokeBody::Raw(Vec::new())).is_err());
}

#[test]
fn native_copy_omits_the_sentinel_and_checks_both_formats_across_word_shutdown() {
    let script = include_str!("word.ps1");
    let mut rest = script;
    for step in [
        "$server = Confirm-WordServer $word $before",
        "$document.FullName -ne $inputFile",
        "$range = $document.Content",
        "$terminal = $document.Paragraphs.Last.Range",
        "$terminal.Start + 1 -ne $range.End",
        "$range.End = $terminal.Start",
        "[WordClipboard]::GetClipboardSequenceNumber() -ne $expected",
        "$range.Copy()",
        "[WordClipboard]::FlushFormats($server.Id)",
        "InvokeMember('Close'",
        "InvokeMember('Quit'",
        "$server.WaitForExit(10000)",
        "[WordClipboard]::FlushFormats(0)",
    ] {
        rest = rest
            .split_once(step)
            .unwrap_or_else(|| panic!("missing or out of order: {step}"))
            .1;
    }
    assert_eq!(script.matches(".Copy()").count(), 1);
    assert!(script.contains("Rich Text Format"));
    assert!(script.contains("CF_UNICODETEXT"));
    assert!(script.contains("if (pid != serverId)"));
    assert!(script.contains("GetClipboardData(format)"));
    assert!(!script.contains("SetClipboard"));
    assert!(!script.contains("EmptyClipboard"));
    // Leave room for the executable path and switches in CreateProcessW.
    assert!((script.encode_utf16().count() * 2).div_ceil(3) * 4 < 31_000);
}
