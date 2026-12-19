use super::*;
use serde_json::{json, Value};

fn inline(commands: Value) -> Value {
    json!({
        "kind":"inline", "widthEmu":1, "heightEmu":20_116_800,
        "display":{"width":100, "height":80, "unitsPerInch":600, "commands":commands}
    })
}

fn rectangle() -> Value {
    json!({"op":"rectangle","rect":[-16,1,116,96]})
}

fn font() -> Value {
    json!({
        "op":"font","face":"simsun","height":-48,"width":0,"weight":700,
        "charset":134,"outPrecision":4,"clipPrecision":64,"quality":2,"pitch":34
    })
}

fn label() -> Value {
    json!({"op":"label","x":7,"y":8,"rect":[1,2,99,80],"text":"中 文","advances":[75,51,42]})
}

fn parse(value: &Value) -> ParagraphArtwork {
    let item = ParagraphArtwork::parse_odxml(&value.to_string()).unwrap();
    assert_eq!(&serde_json::to_value(&item).unwrap(), value);
    item
}

fn display(value: &Value) -> DrawingDisplay {
    let ParagraphArtwork::Inline { display, .. } = parse(value) else {
        panic!("expected an inline display");
    };
    display
}

fn reject(value: Value) {
    assert!(ParagraphArtwork::parse_odxml(&value.to_string()).is_err());
    assert!(serde_json::from_value::<ParagraphArtwork>(value).is_err());
}

fn word(bytes: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes(bytes[offset..offset + 2].try_into().unwrap())
}

fn dword(bytes: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap())
}

fn records(bytes: &[u8]) -> Vec<(u16, &[u8])> {
    assert_eq!(dword(bytes, 0), 0x9ac6_cdd7);
    assert_eq!((0..22).step_by(2).fold(0, |s, i| s ^ word(bytes, i)), 0);
    assert_eq!(&bytes[4..10], &[0; 6]);
    assert_eq!(&bytes[16..20], &[0; 4]);
    assert_eq!(&bytes[22..28], &[1, 0, 9, 0, 0, 3]);
    assert_eq!(dword(bytes, 28) as usize * 2, bytes.len() - 22);
    assert_eq!(word(bytes, 38), 0);
    let mut offset = 40;
    let mut result = Vec::new();
    let mut largest = 0;
    while offset < bytes.len() {
        let words = dword(bytes, offset);
        let end = offset + 2 * words as usize;
        assert!(words >= 3 && end <= bytes.len());
        largest = largest.max(words);
        result.push((word(bytes, offset + 4), &bytes[offset + 6..end]));
        offset = end;
    }
    assert_eq!(largest, dword(bytes, 34));
    assert_eq!(result.last(), Some(&(0, &[][..])));
    result
}

#[test]
fn encodes_fresh_headers_paths_and_saved_object_state() {
    let data = inline(json!([
        {"op":"backgroundColor","color":0x0200_0000}, {"op":"textColor","color":0x123456},
        {"op":"backgroundMode","value":2}, {"op":"fillMode","value":1}, {"op":"stretchMode","value":4},
        {"op":"brush","invisible":false,"color":0xffffff}, {"op":"pen","width":6,"invisible":true,"color":1},
        {"op":"delete","slot":0}, {"op":"pattern","whiteFirst":true,"rows":[255,1,2,3,4,5,6,0]},
        {"op":"select","slot":0}, {"op":"save"},
        {"op":"clip","rect":[2,3,50,70]}, {"op":"patternFill","rect":[4,5,6,8]},
        {"op":"restore"}, {"op":"delete","slot":1}, rectangle(),
        {"op":"polyline","points":[[-1,2],[0,3]]},
        {"op":"polygon","points":[[0,4],[4,2],[0,0]]},
        {"op":"polygons","paths":[[[0,1],[2,3],[4,5]],[[6,7],[8,9],[0,0]]]}
    ]));
    let drawing = display(&data);
    let bytes = drawing.encode_wmf().unwrap();
    assert_eq!(drawing.encode_wmf().unwrap(), bytes);
    assert_eq!(
        [word(&bytes, 10), word(&bytes, 12), word(&bytes, 14)],
        [100, 80, 600]
    );
    assert_eq!(word(&bytes, 32), 2);
    assert_eq!(dword(&bytes, 34), 45);
    let r = records(&bytes);
    assert_eq!(
        r.iter().map(|(tag, _)| *tag).collect::<Vec<_>>(),
        [
            0x20b, 0x20c, 0x201, 0x209, 0x102, 0x106, 0x107, 0x2fc, 0x2fa, 0x1f0, 0x142, 0x12d,
            0x1e, 0x416, 0x61d, 0x127, 0x1f0, 0x41b, 0x325, 0x324, 0x538, 0,
        ]
    );
    assert_eq!(r[0].1, &[0; 4]);
    assert_eq!(r[1].1, &[80, 0, 100, 0]);
    assert_eq!(r[2].1, &[0, 0, 0, 2]);
    assert_eq!(r[3].1, &[0x56, 0x34, 0x12, 0]);
    assert_eq!(r[4].1, &[2, 0, 0, 0]);
    assert_eq!(r[5].1, &[1, 0, 0, 0]);
    assert_eq!(r[6].1, &[4, 0, 0, 0]);
    assert_eq!(r[7].1, &[0, 0, 255, 255, 255, 0, 0, 0]);
    assert_eq!(r[8].1, &[5, 0, 6, 0, 0, 0, 1, 0, 0, 0]);
    let dib = r[10].1;
    assert_eq!(dib.len(), 84);
    assert_eq!(dword(dib, 4), 40);
    assert_eq!(dword(dib, 24), 32);
    assert_eq!(dword(dib, 44), 0xffffff);
    assert_eq!(dword(dib, 48), 0);
    for (i, n) in [255, 1, 2, 3, 4, 5, 6, 0].into_iter().enumerate() {
        assert_eq!(dword(dib, 52 + 4 * i), n);
    }
    assert_eq!(r[13].1, &[70, 0, 50, 0, 3, 0, 2, 0]);
    assert_eq!(r[14].1, &[0x21, 0, 0xf0, 0, 3, 0, 2, 0, 5, 0, 4, 0]);
    assert_eq!(r[15].1, &[255, 255]);
    assert_eq!(r[17].1, &[96, 0, 116, 0, 1, 0, 240, 255]);
    assert_eq!(r[18].1, &[2, 0, 255, 255, 2, 0, 0, 0, 3, 0]);
    assert_eq!(&r[20].1[..10], &[2, 0, 3, 0, 3, 0, 0, 0, 1, 0]);
    assert_eq!(r[20].1.len(), 30);
}

#[test]
fn labels_use_cp936_per_byte_advances_and_zero_padding() {
    let item = inline(json!([font(), {"op":"select","slot":0},label()]));
    let bytes = display(&item).encode_wmf().unwrap();
    let r = records(&bytes);
    assert_eq!(r[2].0, 0x2fb);
    assert_eq!(
        &r[2].1[..22],
        &[208, 255, 0, 0, 0, 0, 0, 0, 188, 2, 0, 0, 0, 134, 4, 64, 2, 34, 203, 206, 204, 229]
    );
    assert_eq!(&r[2].1[22..], &[0; 28]);
    assert_eq!(r[4].0, 0xa32);
    assert_eq!(
        r[4].1,
        &[
            8, 0, 7, 0, 5, 0, 4, 0, 1, 0, 2, 0, 99, 0, 80, 0, 0xd6, 0xd0, 32, 0xce, 0xc4, 0, 75, 0,
            0, 0, 51, 0, 42, 0, 0, 0,
        ]
    );
}

#[test]
fn strict_wire_rejects_duplicates_positional_arrays_and_opaque_extensions() {
    let data = inline(json!([{"op":"save"},{"op":"restore"},rectangle()]));
    let raw = data.to_string();
    for (before, after) in [
        (r#""kind":"inline""#, r#""kind":"inline","kind":"inline""#),
        (r#""op":"save""#, r#""op":"save","\u006fp":"save""#),
        (r#""width":100"#, r#""width":100,"\u0077idth":100"#),
        (r#""op":"restore""#, r#""op":"restore","bytes":"AA==""#),
        (r#""width":100"#, r#""width":100.0"#),
        (r#""width":100"#, r#""width":1e2"#),
        (r#""width":100"#, r#""width":null"#),
        (r#""kind":"inline""#, r#""kind":1"#),
        (r#""op":"save""#, r#""op":6"#),
    ] {
        let bad = raw.replace(before, after);
        assert_ne!(raw, bad);
        assert!(ParagraphArtwork::parse_odxml(&bad).is_err(), "{after}");
    }
    let mut positional = data.clone();
    positional["display"] = json!([100, 80, 600, data["display"]["commands"]]);
    reject(positional);
    reject(json!({"kind":"wrap","shapes":[[0,0,1,1,0]]}));
    reject(inline(json!([["rectangle", [0, 0, 1, 1]]])));
    let padded = format!("{raw}{}", " ".repeat(MAX_BYTES - raw.len()));
    assert!(ParagraphArtwork::parse_odxml(&padded).is_ok());
    assert!(ParagraphArtwork::parse_odxml(&(padded + " ")).is_err());
    let nested = format!("{}0{}", "[".repeat(17), "]".repeat(17));
    assert!(ParagraphArtwork::parse_odxml(&nested)
        .unwrap_err()
        .contains("嵌套"));
}

#[test]
fn rejects_unknown_records_modes_colors_coordinates_and_invalid_handles() {
    let brush = json!({"op":"brush","invisible":false,"color":1});
    let select = json!({"op":"select","slot":0});
    let delete = json!({"op":"delete","slot":0});
    for mut sequence in [
        vec![json!({"op":"escape","payload":"x"})],
        vec![json!({"op":"image","url":"https://example.invalid"})],
        vec![json!({"op":"backgroundColor","color":0x01000000})],
        vec![json!({"op":"textColor","color":0x02000001})],
        vec![json!({"op":"stretchMode","value":2})],
        vec![json!({"op":"backgroundMode","value":3})],
        vec![json!({"op":"fillMode","value":0})],
        vec![json!({"op":"pen","invisible":false,"width":257,"color":0})],
        vec![json!({"op":"pattern","whiteFirst":false,"rows":[0,1]})],
        vec![json!({"op":"rectangle","rect":[0,0,0,9]})],
        vec![json!({"op":"clip","rect":[-1,0,2,3]})],
        vec![json!({"op":"polyline","points":[[-17,0],[0,0]]})],
        vec![json!({"op":"polygon","points":[[0,0],[1,1]]})],
        vec![json!({"op":"polygons","paths":[]})],
        vec![select.clone()],
        vec![delete.clone()],
        vec![json!({"op":"select","slot":32})],
        vec![brush.clone(), select.clone(), delete.clone()],
        vec![brush.clone(), delete.clone(), select.clone()],
        vec![
            brush.clone(),
            select.clone(),
            json!({"op":"patternFill","rect":[0,0,1,1]}),
        ],
        vec![
            brush.clone(),
            select.clone(),
            json!({"op":"save"}),
            brush.clone(),
            json!({"op":"select","slot":1}),
            delete,
            json!({"op":"restore"}),
        ],
        vec![brush; 33],
        vec![json!({"op":"save"})],
        vec![json!({"op":"restore"})],
        vec![json!({"op":"save"}); 9]
            .into_iter()
            .chain(vec![json!({"op":"restore"}); 9])
            .collect(),
    ] {
        sequence.push(rectangle());
        reject(inline(json!(sequence)));
    }
    reject(inline(json!([font()])));
    let mut drawing = display(&inline(json!([rectangle()])));
    drawing.commands.push(DrawingCommand::Delete { slot: 255 });
    assert!(drawing.encode_wmf().is_err());
}

#[test]
fn enforces_font_and_label_restrictions_before_export() {
    let mut base = inline(json!([font(), {"op":"select","slot":0}, label()]));
    for (key, value) in [
        ("face", json!("other")),
        ("face", json!({"simsun":null})),
        ("height", json!(-32768)),
        ("height", json!(0)),
        ("width", json!(513)),
        ("weight", json!(600)),
        ("charset", json!(0)),
        ("outPrecision", json!(0)),
        ("clipPrecision", json!(4)),
        ("quality", json!(1)),
        ("pitch", json!(0)),
    ] {
        let mut bad = base.clone();
        bad["display"]["commands"][0][key] = value;
        reject(bad);
    }
    for (key, value) in [
        ("text", json!("A B")),
        ("text", json!("中，文")),
        ("text", json!("中😀文")),
        ("advances", json!([0, 1, 1])),
        ("advances", json!([1, 2])),
        ("advances", json!([1, 2, 1025])),
        ("x", json!(-1)),
        ("y", json!(81)),
        ("rect", json!([0, 0, 101, 80])),
    ] {
        let mut bad = base.clone();
        bad["display"]["commands"][2][key] = value;
        reject(bad);
    }
    reject(inline(json!([label()])));
    let commands = &mut base["display"]["commands"];
    commands[0]["charset"] = json!(0);
    commands[2]["text"] = json!(" ".repeat(128));
    commands[2]["advances"] = json!(vec![64; 128]);
    parse(&base);
    base["display"]["commands"][2]["advances"][0] = json!(65);
    reject(base);
    let mut long = label();
    long["text"] = json!("字".repeat(65));
    long["advances"] = json!(vec![1; 65]);
    reject(inline(json!([font(), {"op":"select","slot":0}, long])));
    let mut commands = vec![font(), json!({"op":"select","slot":0})];
    commands.extend(vec![label(); 64]);
    parse(&inline(json!(commands)));
    commands.push(label());
    reject(inline(json!(commands)));
}

#[test]
fn checks_artwork_counts_dimensions_and_document_area() {
    let shape = json!({"xEmu":-20_116_800,"yEmu":20_116_800,"widthEmu":1,"heightEmu":1,"zIndex":2_147_483_647});
    let pair = parse(&json!({"kind":"wrap","shapes":[shape,shape]}));
    assert!(validate_artwork_budget(std::iter::repeat_n(&pair, 64)).is_ok());
    assert!(validate_artwork_budget(std::iter::repeat_n(&pair, 65)).is_err());
    reject(json!({"kind":"wrap","shapes":[shape,shape,shape]}));
    reject(json!({"kind":"wrap","shapes":[]}));
    for (key, value) in [
        ("xEmu", json!(-20_116_801)),
        ("yEmu", json!(20_116_801)),
        ("widthEmu", json!(0)),
        ("heightEmu", json!(20_116_801)),
        ("zIndex", json!(2_147_483_648u32)),
    ] {
        let mut bad = shape.clone();
        bad[key] = value;
        reject(json!({"kind":"wrap","shapes":[bad]}));
    }
    let mut data = inline(json!([rectangle()]));
    let small = parse(&data);
    assert!(validate_artwork_budget(std::iter::repeat_n(&small, 8)).is_ok());
    assert!(validate_artwork_budget(std::iter::repeat_n(&small, 9)).is_err());
    for (key, value) in [
        ("width", 0),
        ("height", 8193),
        ("unitsPerInch", 71),
        ("unitsPerInch", 2541),
    ] {
        let mut bad = data.clone();
        bad["display"][key] = json!(value);
        reject(bad);
    }
    data["display"]["height"] = json!(8192);
    data["display"]["width"] = json!(8192);
    let full = parse(&data);
    assert!(validate_artwork_budget([&full, &small].into_iter()).is_err());
    data["display"]["unitsPerInch"] = json!(95);
    reject(data);
}

#[test]
fn charges_overdraw_and_restores_the_saved_pen_for_work_limits() {
    let mut data = inline(json!(vec![
        json!({"op":"rectangle","rect":[0,0,4094,4094]});
        4
    ]));
    data["display"]["height"] = json!(4096);
    data["display"]["width"] = json!(4096);
    let heavy = parse(&data);
    assert!(validate_artwork_budget(std::iter::repeat_n(&heavy, 2)).is_ok());
    assert!(validate_artwork_budget(std::iter::repeat_n(&heavy, 3)).is_err());
    let mut scaled = data.clone();
    scaled["display"]["unitsPerInch"] = json!(95);
    reject(scaled);
    let commands = data["display"]["commands"].as_array_mut().unwrap();
    commands.splice(
        0..0,
        [
            json!({"op":"pen","width":2,"invisible":true,"color":0}),
            json!({"op":"save"}),
            json!({"op":"select","slot":0}),
            json!({"op":"restore"}),
        ],
    );
    parse(&data);
    data["display"]["commands"]
        .as_array_mut()
        .unwrap()
        .insert(4, json!({"op":"select","slot":0}));
    reject(data);
}

#[test]
fn limits_vertices_draws_and_total_records_including_window_and_eof() {
    let mode = json!({"op":"fillMode","value":2});
    let mut commands = vec![mode.clone(); 1020];
    commands.push(rectangle());
    let bytes = display(&inline(json!(commands))).encode_wmf().unwrap();
    assert_eq!(records(&bytes).len(), 1024);
    commands.push(mode);
    reject(inline(json!(commands)));
    parse(&inline(json!(vec![rectangle(); 256])));
    reject(inline(json!(vec![rectangle(); 257])));
    let path = json!({"op":"polyline","points":vec![[0,0];2048]});
    parse(&inline(json!([path, path])));
    reject(inline(
        json!([path,path,{"op":"polyline","points":[[0,0],[1,1]]}]),
    ));
}
