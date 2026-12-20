use super::*;
use crate::common::fs_io::write_exclusive_new_file;
use std::path::PathBuf;

// A self-contained mark for a floating picture host. No file picker, sample
// workspace, Word installation or external asset is needed for these tests.
fn brand_mark() -> String {
    let mut pixels = Vec::new();
    for y in 0..72 {
        for x in 0..180 {
            let color: [u8; 3] = if x >= 154 {
                [16, 159, 168]
            } else if (21..50).contains(&x) && (15..57).contains(&y)
                || (62..130).contains(&x) && (19..26).contains(&y)
                || (62..113).contains(&x) && (34..41).contains(&y)
                || (62..95).contains(&x) && (49..56).contains(&y)
            {
                [245, 247, 253]
            } else {
                [32, 54, 109]
            };
            pixels.extend_from_slice(&color);
        }
    }
    let mut png = Vec::new();
    let mut encoder = png::Encoder::new(&mut png, 180, 72);
    encoder.set_color(png::ColorType::Rgb);
    let mut writer = encoder.write_header().unwrap();
    writer.write_image_data(&pixels).unwrap();
    writer.finish().unwrap();
    asset_bytes_to_data_uri("mark.png", &png)
}

fn sample_master() -> Vec<u8> {
    let mut profile = preset_modern_report();
    profile.id = format!("tpl-{}", Uuid::new_v4().simple());
    profile.name = "项目交付函 · 分页封面".into();
    profile.description = "项目交付函、交付说明和签章".into();
    profile.header_footer.show_header = false;
    profile.header_footer.show_footer = false;
    profile.header_footer.show_page_number = false;
    let seed = crate::docx_compiler::build_builtin_shell_seed(&profile).unwrap();
    let shell = template_pkg::build_builtin_dotx_from_parts(seed, package::WRITING, None).unwrap();
    let blocks = vec![
        serde_json::from_value(
            json!({"id":"cover-title","type":"paragraph","align":"center",
            "runs":[{"text":"项目交付函","bold":true,"typography":{"sizeHalfPt":40}}]}),
        )
        .unwrap(),
        serde_json::from_value(json!({"id":"mark","type":"image","src":brand_mark(),
            "layout":{"widthEmu":914400,"heightEmu":365760,
                "anchor":{"xEmu":5588000,"yEmu":254000,"horizontal":"page","vertical":"page",
                    "wrap":"none","zIndex":7}}}))
        .unwrap(),
        make_paragraph("blank", ""),
        serde_json::from_value(json!({"id":"table","type":"table","grid":{},
            "headers":["交付项目","交付日期"],"rows":[["信息服务平台","2026 年 12 月"]]}))
        .unwrap(),
        make_paragraph("cover-end", "交付单位：工程交付中心"),
        DocBlock::PageBreak {
            id: "page-break".into(),
            layout_ref: None,
        },
        make_paragraph("cover-cont", "交付说明"),
        make_paragraph("details", "本函与交付清单一同归档。"),
        make_paragraph("body", "在此填写本次交付的工作内容。"),
        make_paragraph("body2", "在此说明后续安排。"),
        make_paragraph("closing", "以上内容经双方确认后生效。"),
        make_paragraph("sign", "签收单位（盖章）"),
    ];
    package::encode(&shell, blocks, None, None).unwrap()
}

#[test]
fn generate_fixed_master_fixture() {
    let tmp = TempTestDir::new("fixed-master");
    let bytes = sample_master();
    let entry = authoring::import(tmp.path(), &bytes, None).unwrap();
    let manager = TemplateStudioSessionManager::default();
    let req = open_library(tmp.path(), &manager, &entry);
    let projected = print(&manager, &req).unwrap();
    assert_eq!(projected.doc.blocks.len(), 12);
    assert!(projected.protection.is_none());
    let story = parts(&projected.bytes);
    let text = std::str::from_utf8(&story["word/document.xml"]).unwrap();
    assert!(
        text.contains("<wp:anchor")
            && text.contains("<w:tbl>")
            && text.contains(r#"<w:br w:type="page""#)
    );
    if let Some(path) = std::env::var_os("ONEDOC_FIXED_MASTER_FIXTURES") {
        let path = PathBuf::from(path);
        assert!(path.is_absolute());
        let path = path.canonicalize().unwrap();
        assert!(
            path.ends_with("workspace")
                && path
                    .ancestors()
                    .nth(2)
                    .is_some_and(|p| p.ends_with(".agent-acceptance"))
        );
        write_exclusive_new_file(&path.join("fixed-preview.odtpl"), &bytes).unwrap();
    }
}

fn set(edge: &str, index: usize, id: &str, ids: &[&str]) -> Value {
    json!({"type":"setFixed","edge":edge,"index":index,"id":id,"ids":ids})
}

const COVER: &[&str] = &[
    "cover-title",
    "mark",
    "blank",
    "table",
    "cover-end",
    "page-break",
    "cover-cont",
];

#[test]
fn fixing_a_cover_and_suffix_survives_review_reopen_and_detached_reflow() {
    let tmp = TempTestDir::new("authoring-fixed");
    let dir = tmp.path();
    let manager = TemplateStudioSessionManager::default();
    let entry = authoring::import(dir, &sample_master(), None).unwrap();
    let req = open_library(dir, &manager, &entry);
    let baseline = print(&manager, &req).unwrap();
    let mut title = serde_json::to_value(&baseline.doc.blocks[0]).unwrap();
    title["runs"][0]["text"] = json!("年度项目交付函");
    let plan = json!([
        set("prefix",6,"cover-cont",COVER),
        set("suffix",10,"closing",&["closing","sign"]),
        {"type":"update","index":0,"id":"cover-title","block":title}
    ]);
    let edit = submit(&req, &baseline.base_hash, plan);
    let preview = print(&manager, &edit).unwrap();
    assert_eq!(preview.base_hash, baseline.base_hash);
    assert_eq!(preview.protection.as_ref().unwrap().prefix_ids, COVER);
    assert_eq!(
        preview.protection.as_ref().unwrap().suffix_ids,
        ["closing", "sign"]
    );
    assert_eq!(serde_json::to_value(&preview.doc.blocks[0]).unwrap(), title);
    assert_eq!(preview.doc.blocks[1..], baseline.doc.blocks[1..]);
    assert!(print(&manager, &req).unwrap().protection.is_none());
    let saved = save_studio_request(dir, &manager, edit).unwrap().entry;
    let reopened = open_library(dir, &manager, &saved);
    let read = print(&manager, &reopened).unwrap();
    assert_eq!(read.doc.blocks, preview.doc.blocks);
    assert_eq!(read.protection, preview.protection);
    let path = dir.join("issued.od");
    create(dir, &path, &saved).unwrap();
    let original = od_format::read_od_file(&path).unwrap();
    let policy = original
        .native_template
        .as_ref()
        .unwrap()
        .writing_policy
        .as_ref()
        .unwrap();
    assert_eq!(policy.prefix_ids.len(), COVER.len());
    assert_eq!(policy.suffix_ids.len(), 2);
    assert_ne!(policy.prefix_ids[1], "mark");
    assert_eq!(policy.prefix_ids[1], original.document.blocks[1].id());
    let save = |payload: &crate::models::OdPackagePayload, doc: &DocDocument| {
        od_format::write_reviewed_od(
            &path,
            doc,
            &payload.template_snapshot,
            &Default::default(),
            &OdWriteOptions {
                source_od_path: Some(&path),
                ..Default::default()
            },
            OdTemplateDotxWrite::InheritExisting,
            Some(&payload.disk_revision),
        )
    };
    let mut body = original.document.clone();
    body.blocks
        .insert(7, make_paragraph("new-body", &"交付材料。".repeat(800)));
    save(&original, &body).unwrap();
    let reflow = od_format::read_od_file(&path).unwrap();
    assert_eq!(reflow.document.blocks.len(), 13);
    assert_eq!(reflow.document.blocks[..7], original.document.blocks[..7]);
    assert_eq!(reflow.document.blocks[11..], original.document.blocks[10..]);
    let prior = fs::read(&path).unwrap();
    let mut moved = reflow.document.clone();
    let DocBlock::Image {
        layout: Some(layout),
        ..
    } = &mut moved.blocks[1]
    else {
        panic!("expected an anchored image")
    };
    layout.anchor.as_mut().unwrap().x_emu += 12700;
    assert!(save(&reflow, &moved).unwrap_err().contains("OD_PROTECTED"));
    let mut styled = reflow.document.clone();
    let DocBlock::Paragraph { runs, .. } = &mut styled.blocks[0] else {
        panic!("expected the revised cover")
    };
    runs[0].bold = None;
    assert!(save(&reflow, &styled).unwrap_err().contains("OD_PROTECTED"));
    let mut deleted = reflow.document.clone();
    deleted.blocks.pop();
    assert!(save(&reflow, &deleted)
        .unwrap_err()
        .contains("OD_PROTECTED"));
    assert_eq!(prior, fs::read(&path).unwrap());

    let entry = reflow.native_template.as_ref().unwrap();
    let shell = od_format::resolve_native_shell_for_export(
        None,
        &mut [&mut reflow.document.clone()],
        &reflow.template_snapshot,
        Some(&entry.id),
        Some(&entry.shell_hash),
        entry.template_revision.as_deref(),
        None,
        Some(&path),
    )
    .unwrap()
    .unwrap();
    let assets = od_format::load_od_assets_map(&path).unwrap();
    let (compiled, _) = crate::docx_compiler::compile_docx_with_native_shell_and_ledger(
        &reflow.document,
        &reflow.template_snapshot,
        &shell,
        None,
        None,
        Some(&assets),
        CompressionMethod::Deflated,
    )
    .unwrap();
    let entries = parts(&compiled);
    let story = std::str::from_utf8(&entries["word/document.xml"]).unwrap();
    assert!(
        story.contains("年度项目交付函")
            && story.contains("<wp:anchor")
            && story.contains(">5588000</wp:posOffset>")
    );
    assert!(story.contains("<w:tbl>") && story.contains(r#"<w:br w:type="page""#));

    let release = submit(
        &reopened,
        &read.base_hash,
        json!([
            set("prefix", 6, "cover-cont", &[]),
            set("suffix", 11, "sign", &[]),
        ]),
    );
    let free = save_studio_request(dir, &manager, release).unwrap().entry;
    let fresh = dir.join("ordinary.od");
    create(dir, &fresh, &free).unwrap();
    let opened = od_format::read_od_file(&fresh).unwrap();
    assert!(opened.native_template.unwrap().writing_policy.is_none());
    assert_eq!(opened.manifest.format, od_format::OD_FORMAT);
    assert_eq!(fs::read(&path).unwrap(), prior);
    assert_eq!(
        od_format::read_od_file(&path)
            .unwrap()
            .native_template
            .unwrap()
            .writing_policy
            .as_ref(),
        Some(policy)
    );
}

#[test]
fn assignment_resize_release_and_undo_replay_only_the_affected_edge() {
    let tmp = TempTestDir::new("resize-fixed");
    let dir = tmp.path();
    let manager = TemplateStudioSessionManager::default();
    let entry = authoring::import(dir, &sample_master(), None).unwrap();
    let req = open_library(dir, &manager, &entry);
    let baseline = print(&manager, &req).unwrap();
    let ops = [
        set("prefix", 0, "cover-title", &COVER[..3]),
        set("suffix", 11, "sign", &["sign"]),
        set("prefix", 5, "page-break", COVER),
        set("suffix", 10, "closing", &["closing", "sign"]),
        set("prefix", 6, "cover-cont", &COVER[..5]),
        set("suffix", 10, "closing", &["sign"]),
        set("prefix", 3, "table", &[]),
        set("suffix", 11, "sign", &[]),
    ];
    let replay = |count: usize| {
        let review = submit(&req, &baseline.base_hash, json!(&ops[..count]));
        let rendered = print(&manager, &review).unwrap();
        assert_eq!(rendered.doc.blocks, baseline.doc.blocks);
        assert_eq!(
            parts(&rendered.bytes)["word/document.xml"],
            parts(&baseline.bytes)["word/document.xml"]
        );
        rendered.protection
    };
    let both = replay(4).unwrap();
    assert_eq!(both.prefix_ids, COVER);
    assert_eq!(both.suffix_ids, ["closing", "sign"]);
    let resized = replay(6).unwrap();
    assert_eq!(resized.prefix_ids, COVER[..5]);
    assert_eq!(resized.suffix_ids, ["sign"]);
    let tail = replay(7).unwrap();
    assert!(tail.prefix_ids.is_empty());
    assert_eq!(tail.suffix_ids, ["sign"]);
    assert!(replay(8).is_none());
    assert_eq!(replay(4), Some(both));
    assert_eq!(replay(6), Some(resized));
    assert!(replay(8).is_none());
    assert!(print(&manager, &req).unwrap().protection.is_none());
}

#[test]
fn extending_retains_existing_exceptions_and_rejects_unattributable_release_atomically() {
    let tmp = TempTestDir::new("edge-exceptions");
    let dir = tmp.path();
    let manager = TemplateStudioSessionManager::default();
    let blocks = vec![
        make_paragraph("a", "甲"),
        make_paragraph("b", "乙"),
        make_paragraph("c", "丙"),
        make_paragraph("z", "丁"),
    ];
    let fixed = Protection {
        prefix_ids: vec!["a".into()],
        suffix_ids: vec!["z".into()],
        editable_field_keys: vec!["contact".into()],
    };
    let req = open(dir, &manager, blocks, Some(fixed));
    let hash = print(&manager, &req).unwrap().base_hash;
    let path = dir.join(format!("{}.dotx", req.template_id.as_ref().unwrap()));
    let before = fs::read(&path).unwrap();
    let grow = set("prefix", 1, "b", &["a", "b"]);
    for invalid in [
        set("prefix", 1, "b", &["a"]),
        set("suffix", 3, "z", &[]),
        set("prefix", 0, "a", &[]),
    ] {
        let bad = submit(&req, &hash, json!([grow, invalid]));
        assert!(save_studio_request(dir, &manager, bad)
            .unwrap_err()
            .contains("填写项"));
        assert_eq!(fs::read(&path).unwrap(), before);
    }
    let good = submit(&req, &hash, json!([grow]));
    let entry = save_studio_request(dir, &manager, good).unwrap().entry;
    let reopened = open_library(dir, &manager, &entry);
    let observed = print(&manager, &reopened).unwrap().protection.unwrap();
    assert_eq!(observed.prefix_ids, ["a", "b"]);
    assert_eq!(observed.suffix_ids, ["z"]);
    assert_eq!(observed.editable_field_keys, ["contact"]);
}
