use super::*;
use crate::common::image::{asset_bytes_to_data_uri, decode_data_uri_image};
use crate::models::StudioDirectDraft;
use crate::style_store::presets::preset_modern_report;
use serde_json::{json, Value};

const ID: &str = "b-0123456789abcdef0123456789abcdef";
const HASH: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const PNG: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const JPEG: &str = "data:image/jpeg;base64,/9j/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAALCAABAAEBAREA/8QAJgABAAAAAAAAAAAAAAAAAAAAABABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAAPwA//9k=";

fn decode(changes: Value) -> Result<StudioDirectChanges, String> {
    let request = json!({"effectiveProfile":preset_modern_report(),"changes":changes});
    serde_json::from_value::<StudioDirectDraft>(request)
        .map(|req| req.changes.unwrap())
        .map_err(|e| e.to_string())
}

fn replay(baseline: Value, operations: Value) -> Result<Value, String> {
    let mut blocks = serde_json::from_value(baseline).unwrap();
    let changes = decode(json!({"baseHash":HASH,"operations":operations}))?;
    apply(&mut blocks, HASH, changes, &mut None, &mut None)?;
    Ok(serde_json::to_value(blocks).unwrap())
}

fn edit(before: &Value, after: &Value) -> Result<Value, String> {
    let ops = json!([{"type":"update","index":0,"id":before["id"],"block":after}]);
    replay(json!([before]), ops).map(|v| v[0].clone())
}

#[test]
fn fixed_edges_reject_omissions_stale_anchors_and_reordered_or_split_content() {
    let blocks = json!([
        {"id":"a","type":"paragraph","runs":[{"text":"重复"}]},
        {"id":"b","type":"paragraph","runs":[{"text":"重复"}]},
        {"id":"c","type":"paragraph","runs":[{"text":""}]},
        {"id":"d","type":"paragraph","runs":[{"text":"尾页"}]}
    ]);
    let prefix = json!({"type":"setFixed","edge":"prefix","index":0,"id":"a","ids":["a","b"]});
    let suffix = json!({"type":"setFixed","edge":"suffix","index":3,"id":"d","ids":["d"]});
    let insert = json!({"type":"insert","index":0,"id":"a","side":"before",
        "block":{"type":"paragraph","id":ID,"runs":[{"text":"新页"}]}});
    assert_eq!(
        replay(blocks.clone(), json!([prefix, suffix])).unwrap(),
        blocks
    );
    for ops in [
        json!([prefix, prefix]),
        json!([insert, prefix]),
        json!([prefix, insert]),
        json!([prefix,suffix,{"type":"remove","index":2,"id":"c"}]),
        json!([prefix,{"type":"setFixed","edge":"suffix","index":2,"id":"c","ids":["c","d"]}]),
        json!([prefix,{"type":"setFixed","edge":"suffix","index":1,"id":"b","ids":["b","c","d"]}]),
        json!([prefix,{"type":"setFixed","edge":"prefix","index":2,"id":"c","ids":[]}]),
        json!([{"type":"setFixed","edge":"prefix","index":1,"id":"b","ids":["b"]}]),
        json!([{"type":"setFixed","edge":"prefix","index":1,"id":"b","ids":["a"]}]),
        json!([{"type":"setFixed","edge":"prefix","index":0,"id":"b","ids":["a","b"]}]),
        json!([{"type":"setFixed","edge":"prefix","index":0,"id":"a","ids":["a","c"]}]),
        json!([{"type":"setFixed","edge":"prefix","index":0,"id":"a","ids":["a","a"]}]),
        json!([{"type":"setFixed","edge":"prefix","index":0,"id":"a","ids":["a","b","c","d"]}]),
        json!([{"type":"setFixed","edge":"suffix","index":3,"id":"d","ids":["d","c"]}]),
        json!([{"type":"setFixed","edge":"suffix","index":3,"id":"d","ids":["0","a","b","c","d"]}]),
        json!([{"type":"setFixed","edge":"suffix","index":3,"id":"d","ids":[]}]),
    ] {
        assert!(replay(blocks.clone(), ops.clone()).is_err(), "{ops}");
    }
    for field in ["edge", "id", "ids", "index"] {
        let mut bad = prefix.clone();
        bad.as_object_mut().unwrap().remove(field);
        assert!(replay(blocks.clone(), json!([bad])).is_err());
    }
    for (field, v) in [
        ("edge", json!("internal")),
        ("ids", Value::Null),
        ("editableFieldKeys", json!(["name"])),
        ("protection", json!({})),
    ] {
        let mut bad = prefix.clone();
        bad[field] = v;
        assert!(replay(blocks.clone(), json!([bad])).is_err());
    }
}

#[test]
fn fixed_selection_requires_whole_supported_hosts() {
    let op = json!([{"type":"setFixed","edge":"prefix","index":0,"id":"p","ids":["p"]}]);
    let body = json!({"type":"paragraph","id":"body","runs":[{"text":"正文"}]});
    let anchor = json!({"horizontal":"column","vertical":"paragraph","wrap":"none","xEmu":12,"yEmu":23,"zIndex":1});
    for host in [
        json!({"type":"paragraph","id":"p","runs":[{"text":"x","math":"omml"}]}),
        json!({"type":"image","id":"p","src":PNG,"caption":"label"}),
        json!({"type":"image","id":"p","src":PNG,"layout":{"widthEmu":1234,"heightEmu":1234,"anchor":anchor,"text":"host"}}),
        json!({"type":"table","id":"p","headers":["a"],"rows":[["b"]]}),
        json!({"type":"table","id":"p","headers":["a"],"rows":[["b"]],"grid":{},"caption":"label"}),
        json!({"type":"toc","id":"p"}),
        json!({"type":"section_break","id":"p"}),
    ] {
        assert!(replay(json!([host, body]), op.clone()).is_err());
    }
    let page = json!({"type":"page_break","id":"p"});
    let section = json!({"type":"section_break","id":"sect"});
    assert!(replay(json!([page, section, body]), op.clone()).is_err());
    assert!(replay(json!([page, body]), op).is_ok());
}

#[test]
fn reject_unknown_properties_noncanonical_blocks_and_excessive_operations() {
    let block = json!({"type":"paragraph","id":ID,"runs":[{"text":"a"}]});
    let first = json!({"type":"first","block":block});
    let valid = json!({"baseHash":HASH,"operations":[first]});
    assert!(decode(valid.clone()).is_ok());
    for key in 0..4 {
        let mut altered = valid.clone();
        let op = &mut altered["operations"][0];
        match key {
            0 => op["block"]["runs"][0]["other"] = json!("x"),
            1 => op["block"]["align"] = Value::Null,
            2 => op["block"]["extra"] = json!(1),
            _ => op["id"] = json!("x"),
        }
        assert!(decode(altered).is_err());
    }
    for changes in [
        Value::Null,
        json!({"baseHash":HASH,"operations":[]}),
        json!({"baseHash":HASH,"operations":[first],"blocks":[]}),
        json!({"baseHash":HASH,"operations":vec![&first;257]}),
        json!({"baseHash":HASH,"operations":[{"type":"insert","index":0,"id":"p","side":{"after":null},"block":block}]}),
    ] {
        assert!(decode(changes).is_err());
    }
}

#[test]
fn enforce_current_ordinal_fresh_identity_and_closed_insertion_forms() {
    let original = json!({"type":"paragraph","id":"p","runs":[{"text":"同名"}]});
    let block = json!({"type":"paragraph","id":ID,"runs":[{"text":"同名"}]});
    let insert = json!({"type":"insert","index":0,"id":"p","side":"before","block":block});
    let remove = json!({"type":"remove","index":0,"id":ID});
    let current = json!([original]);
    for ops in [
        json!([insert,{"type":"remove","index":0,"id":"p"}]),
        json!([insert, remove, insert]),
        json!([{"type":"first","block":block}]),
        json!([{"type":"remove","index":1,"id":"p"}]),
        json!([{"type":"update","index":0,"id":"p","block":block}]),
    ] {
        assert!(replay(current.clone(), ops).is_err());
    }
    assert_eq!(
        replay(current.clone(), json!([insert, remove])).unwrap(),
        current
    );
    for forbidden in [
        json!({"type":"paragraph","id":"forged","runs":[{"text":"X"}]}),
        json!({"type":"paragraph","id":ID,"runs":[{"text":"X","bold":true}]}),
        json!({"type":"paragraph","id":ID,"runs":[{"text":"X\n"}]}),
        json!({"type":"heading","id":ID,"level":1,"text":"X"}),
        json!({"type":"page_break","id":ID}),
        json!({"type":"table","id":ID,"headers":[],"rows":[["x"],[]],"grid":{}}),
        json!({"type":"table","id":ID,"headers":[],"rows":[["x"]]}),
    ] {
        assert!(replay(json!([]), json!([{"type":"first","block":forbidden}])).is_err());
    }
    let boundary = json!({"type":"page_break","id":"p"});
    assert!(replay(json!([boundary]), json!([insert])).is_err());
}

#[test]
fn update_only_selected_text_preserving_styles_and_mark_order() {
    let before = json!({"type":"paragraph","id":"p","align":"center","runs":[
        {"text":"重复\t","bold":true},{"text":"重复","italic":true},{"text":"\n重复"}]});
    let mut next = before.clone();
    next["runs"][1]["text"] = json!("新内容😀");
    assert_eq!(edit(&before, &next).unwrap(), next);
    for (i, v) in [
        (0, json!({"text":"重复\t"})),
        (0, json!({"text":"重复","bold":true})),
        (1, json!({"text":"新内容","underline":true})),
        (1, json!({"text":"新内容\r"})),
        (2, json!({"text":"\n重复","italic":true})),
    ] {
        let mut bad = next.clone();
        bad["runs"][i] = v;
        assert!(edit(&before, &bad).is_err());
    }
    next["align"] = json!("left");
    assert!(edit(&before, &next).is_err());
    let a = json!({"type":"heading","id":"p","level":2,"text":"原名","numPrefix":"1."});
    let mut b = a.clone();
    b["text"] = json!("重命名");
    assert_eq!(edit(&a, &b).unwrap(), b);
    b["numPrefix"] = json!("2.");
    assert!(edit(&a, &b).is_err());
    for kind in ["title", "subtitle"] {
        let a = json!({"type":kind,"id":"t","text":"原名"});
        let b = json!({"type":kind,"id":"t","text":"改名"});
        assert_eq!(edit(&a, &b).unwrap(), b);
        let blank = json!({"type":kind,"id":"t","text":" "});
        assert!(edit(&a, &blank).is_err());
    }
}

#[test]
fn table_tracks_one_rich_origin_without_touching_grid_or_other_runs() {
    let table = json!({"type":"table","id":"t","headers":["A","B"],"rows":[["xx",""]],
        "grid":{"cells":[{"row":1,"col":0,"colSpan":2}]},"colWidths":[1,2],
        "headerRuns":[[{"text":"A","bold":true}],[{"text":"B"}]],
        "rowRuns":[[[{"text":"xx","italic":true}],[]]]});
    let mut next = table.clone();
    next["headers"][0] = json!("A2");
    next["headerRuns"][0][0]["text"] = json!("A2");
    assert!(edit(&table, &next).is_ok());
    next["rows"][0][0] = json!("yy");
    next["rowRuns"][0][0][0]["text"] = json!("yy");
    assert!(edit(&table, &next).is_err());
    next["headers"] = table["headers"].clone();
    next["headerRuns"] = table["headerRuns"].clone();
    assert!(edit(&table, &next).is_ok());
    next["headerRuns"][0][0]["bold"] = json!(false);
    assert!(edit(&table, &next).is_err());
    next["headerRuns"] = table["headerRuns"].clone();
    next["grid"] = json!({});
    assert!(edit(&table, &next).is_err());
    let mut covered = table.clone();
    covered["rows"][0][1] = json!("x");
    covered["rowRuns"][0][1] = json!([{"text":"x"}]);
    assert!(edit(&table, &covered).is_err());
}

#[test]
fn pictures_preserve_host_and_refuse_paths_truncation_and_mislabeled_data() {
    let image = json!({"type":"image","id":"p","src":PNG,"caption":"label",
        "layout":{"widthEmu":360000,"heightEmu":720000,"text":"host",
            "anchor":{"xEmu":22,"yEmu":30,"horizontal":"column","vertical":"paragraph","wrap":"none","zIndex":0}}});
    let mut proposed = image.clone();
    proposed["src"] = json!(JPEG);
    assert!(edit(&image, &proposed).is_ok());
    proposed["layout"]["anchor"]["xEmu"] = json!(23);
    assert!(edit(&image, &proposed).is_err());
    assert!(replay(
        json!([image]),
        json!([{"type":"remove","index":0,"id":"p"}])
    )
    .is_err());
    for src in [
        "C:/image.png",
        "assets/image.png",
        "https://example.invalid/",
        ";base64,x",
        "data:image/png;base64,iVBORw0KGgo=",
        "data:image/jpeg;base64,/9j/AA==",
        &PNG.replace("png", "jpeg"),
        &PNG[..PNG.len() - 8],
    ] {
        let invalid = json!({"type":"image","id":ID,"src":src});
        assert!(replay(json!([]), json!([{"type":"first","block":invalid}])).is_err());
    }
}

#[test]
fn require_all_png_chunk_checksums_and_actual_pixel_data() {
    let mut bytes = Vec::new();
    let mut writer = png::Encoder::new(&mut bytes, 2, 1).write_header().unwrap();
    writer.write_chunk(png::chunk::tEXt, b"key\0value").unwrap();
    writer.write_image_data(&[1, 2]).unwrap();
    writer.finish().unwrap();
    let png_uri = |raw: &[u8]| asset_bytes_to_data_uri("file.png", raw);
    raster::validate(&png_uri(&bytes)).unwrap();
    for kind in [b"IHDR", b"tEXt", b"IDAT", b"IEND"] {
        let idx = bytes.windows(4).position(|name| name == kind).unwrap();
        let len = u32::from_be_bytes(bytes[idx - 4..idx].try_into().unwrap());
        let mut invalid = bytes.clone();
        invalid[idx + 4 + len as usize] ^= 1;
        assert!(raster::validate(&png_uri(&invalid)).is_err(), "{kind:?}");
    }
    // The encoder computes a valid CRC around deliberately invalid compressed data.
    for (w, h) in [(1, 1), (4096, 4097)] {
        let mut invalid = Vec::new();
        let mut writer = png::Encoder::new(&mut invalid, w, h)
            .write_header()
            .unwrap();
        writer.write_chunk(png::chunk::IDAT, b"not zlib").unwrap();
        writer.finish().unwrap();
        let error = raster::validate(&png_uri(&invalid)).unwrap_err();
        assert_eq!(error.contains("16,777,216"), w == 4096);
    }
}

#[test]
fn jpeg_decoder_refuses_invalid_scans_and_oversized_frames() {
    let (bytes, _, _) = decode_data_uri_image(JPEG).unwrap();
    raster::validate(JPEG).unwrap();
    let jpeg_uri = |raw: &[u8]| asset_bytes_to_data_uri("file.jpg", raw);
    let frame = bytes.windows(2).position(|p| p == [0xff, 0xc0]).unwrap();
    let scan = bytes.windows(2).position(|p| p == [0xff, 0xda]).unwrap();
    let mut oversize = bytes.clone();
    oversize[frame + 5..frame + 9].copy_from_slice(&[0x10, 0, 0x10, 1]);
    assert!(raster::validate(&jpeg_uri(&oversize))
        .unwrap_err()
        .contains("16,777,216"));
    let mut damaged = bytes.clone();
    damaged[scan + 5] = 99;
    assert!(raster::validate(&jpeg_uri(&damaged)).is_err());
    let mut trailing = bytes;
    trailing.extend_from_slice(&[0xff, 0xd9]);
    assert!(raster::validate(&jpeg_uri(&trailing)).is_err());
}
