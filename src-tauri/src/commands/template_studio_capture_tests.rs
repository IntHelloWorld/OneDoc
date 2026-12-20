use super::*;
use crate::common::fs_io::write_exclusive_new_file;
use std::path::PathBuf;

// Deliberately different series with the same aspect ratio, so a placement
// transfer that accidentally copies an asset is visible in the Word output.
fn series(values: [usize; 7], ink: [u8; 3]) -> String {
    let mut pixels = Vec::new();
    for y in 0..96 {
        for x in 0..280 {
            let color = if x % 40 >= 8 && x % 40 < 32 && y >= 96 - values[x / 40] {
                ink
            } else if y % 24 == 0 {
                [213, 224, 238]
            } else {
                [245, 248, 252]
            };
            pixels.extend_from_slice(&color);
        }
    }
    let mut png = Vec::new();
    let mut encoder = png::Encoder::new(&mut png, 280, 96);
    encoder.set_color(png::ColorType::Rgb);
    let mut writer = encoder.write_header().unwrap();
    writer.write_image_data(&pixels).unwrap();
    writer.finish().unwrap();
    asset_bytes_to_data_uri("series.png", &png)
}

fn capture_master() -> Vec<u8> {
    let mut profile = preset_modern_report();
    profile.id = format!("tpl-{}", Uuid::new_v4().simple());
    profile.name = "流域监测月报".into();
    profile.description = "监测范围、采样方法与实测结果".into();
    profile.header_footer.show_header = false;
    profile.header_footer.show_footer = false;
    profile.header_footer.show_page_number = false;
    profile.numbering.enabled = true;
    profile.paragraph_layouts = Some(serde_json::from_value(json!([{
        "id":"reading","name":"监测说明","beforeTwips":120,"afterTwips":170,
        "line":{"rule":"exact","value":420},"firstLineChars":150,"align":"justify","keepNext":true
    }])).unwrap());
    let seed = crate::docx_compiler::build_builtin_shell_seed(&profile).unwrap();
    let shell = template_pkg::build_builtin_dotx_from_parts(seed, package::WRITING, None).unwrap();
    let mut blocks = Vec::new();
    for (level, title) in [
        (1, "河口水质监测"),
        (2, "常规采样"),
        (3, "样点分布"),
        (4, "东岸断面"),
    ] {
        blocks.push(
            json!({"type":"heading","id":format!("level-{level}"),"level":level,"text":title,
            "runs":[{"text":title,"color":"#14666D","typography":{"sizeHalfPt":42 - level*4}}]}),
        );
    }
    blocks.extend([
        json!({"type":"paragraph","id":"reading","layoutRef":"reading","runs":[
            {"text":"每日上午九时采集水样，记录水温与溶解氧。","color":"#274264","typography":{"sizeHalfPt":24}},
            {"text":"异常读数需复核。","color":"#AD3922","bold":true,"typography":{"sizeHalfPt":26}}
        ]}),
        json!({"type":"image","id":"source","src":series([30,42,24,52,67,51,78],[16,114,121]),
            "alt":"东岸","align":"right","layout":{"widthEmu":2133600,"heightEmu":731520}}),
        json!({"type":"paragraph","id":"legend","align":"center","runs":[
            {"text":"图一　东岸七日流量","italic":true,"color":"#14666D","typography":{"sizeHalfPt":19}}
        ]}),
        json!({"type":"page_break","id":"next"}),
        json!({"type":"paragraph","id":"section","runs":[{"text":"西岸水质监测"}]}),
        json!({"type":"heading","id":"locations","level":2,"text":"自动采样"}),
        json!({"type":"heading","id":"stations","level":3,"text":"设备分布"}),
        json!({"type":"heading","id":"site","level":4,"text":"西岸断面"}),
        json!({"type":"paragraph","id":"results","runs":[{"text":"浮标每隔十五分钟上报一次数据。"},{"text":"保留原始记录。","color":"#99432E","bold":true}]}),
        json!({"type":"image","id":"target","src":series([81,59,70,65,43,37,24],[36,83,155]),
            "alt":"西岸","caption":"图二　西岸七日流量"}),
    ]);
    let blocks = blocks
        .into_iter()
        .map(|b| serde_json::from_value(b).unwrap())
        .collect();
    package::encode(&shell, blocks, None, None).unwrap()
}

#[test]
fn capture_master_has_distinct_local_exceptions_and_independent_destinations() {
    let tmp = TempTestDir::new("style-master");
    let bytes = capture_master();
    let entry = authoring::import(tmp.path(), &bytes, None).unwrap();
    let manager = TemplateStudioSessionManager::default();
    let req = open_library(tmp.path(), &manager, &entry);
    let preview = print(&manager, &req).unwrap();
    let story = parts(&preview.bytes);
    let text = std::str::from_utf8(&story["word/document.xml"]).unwrap();
    assert!(text.contains("AD3922") && text.contains("99432E"));
    assert!(text.contains("图二") && text.contains(r#"w:line="420""#));
    assert_eq!(text.matches("<wp:inline").count(), 2);
    assert_eq!(preview.doc.blocks.len(), 14);
    // A bound Normal style emits sparse paragraph properties. The body
    // setting must not crop a drawing that is taller than the text line.
    let mut changed = req;
    changed.effective_profile.typography.body.line_spacing_rule = "exact".into();
    changed.effective_profile.typography.body.line_spacing_value = 21.0;
    let printed = print(&manager, &changed).unwrap();
    let story = parts(&printed.bytes);
    let text = std::str::from_utf8(&story["word/document.xml"]).unwrap();
    let host = text
        .split("<wp:inline")
        .next()
        .unwrap()
        .rsplit("<w:p>")
        .next()
        .unwrap();
    assert!(host.contains(r#"w:line="420" w:lineRule="atLeast""#));

    if let Some(path) = std::env::var_os("ONEDOC_STYLE_MASTER_FIXTURES") {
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
        write_exclusive_new_file(&path.join("monitoring.odtpl"), &bytes).unwrap();
    }
}
