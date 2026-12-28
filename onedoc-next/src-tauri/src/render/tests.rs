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
