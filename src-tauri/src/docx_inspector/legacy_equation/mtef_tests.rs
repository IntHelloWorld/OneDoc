use super::*;

fn envelope(records: &[u8]) -> Vec<u8> {
    let mut payload = vec![5, 1, 0, 6, 2];
    payload.extend(b"DSMT6\0\x01");
    payload.extend(records);
    let mut stream = 28u16.to_le_bytes().to_vec();
    stream.extend(0x0002_0000u32.to_le_bytes());
    stream.extend(0xc501u16.to_le_bytes());
    stream.extend((payload.len() as u32).to_le_bytes());
    stream.extend([7; 16]);
    stream.extend(payload);
    stream
}

fn token(c: char) -> Vec<u8> {
    let [lo, hi] = (c as u16).to_le_bytes();
    vec![CHAR, 0, 131, lo, hi]
}

fn line(body: &[u8]) -> Vec<u8> {
    [&[LINE, 0][..], body, &[END]].concat()
}

fn equation(body: &[u8]) -> Vec<u8> {
    envelope(&[&[10][..], &line(body), &[END]].concat())
}

fn template(selector: u8, variation: u8, a: &[u8], b: &[u8]) -> Vec<u8> {
    [&[TMPL, 0, selector, variation, 0][..], a, b, &[END]].concat()
}

fn prefs() -> Vec<u8> {
    let mut records = vec![ENCODING_DEF];
    records.extend(b"Codepage\0");
    records.extend([FONT_DEF, 5]);
    records.extend(b"Font\0");
    records.extend([FONT_STYLE_DEF, 1, 0]);
    records.extend([EQN_PREFS, 0]);
    // 13.5pt, 80%, then -1pt.
    records.extend([2, 0x21, 0x3a, 0x5f, 0x48, 0x0f]);
    records.extend([1, 0x2b, 0x1f]);
    records.extend([3, 1, 0, 0, 1, 2]);
    records
}

#[test]
fn reads_definition_references_dimension_arrays_and_varied_sizes() {
    let mut records = prefs();
    records.extend([SIZE, 0, 128]);
    let mut body = vec![CHAR, 0x10, 127, b'v', 0, 9, 1];
    body.extend([SIZE, 100, 1, 5, 0, CHAR, 4, 134, 0x12, 0x22, b'-']);
    body.extend([SIZE, 101, 0x80, 1]);
    body.extend(token('λ'));
    records.extend(line(&body));
    records.push(END);
    assert_eq!(decode(&envelope(&records)).unwrap(), "v−λ");

    // One 5pt dimension occupies three nibbles, plus a zero nibble.
    let mut short = vec![EQN_PREFS, 0, 1, 0x25, 0xf0, 0, 0, 10];
    short.extend(line(&token('k')));
    short.push(END);
    assert_eq!(decode(&envelope(&short)).unwrap(), "k");
}

#[test]
fn supports_two_slot_templates_and_nested_size_changes() {
    let blank = [LINE, 1];
    let index = line(&token('3'));
    let mut radicand = token('q');
    radicand.extend(template(28, 0, &[11, LINE, 1], &index));
    radicand.push(10);
    radicand.extend(token('+'));
    radicand.extend(token('7'));
    let root = template(10, 0, &line(&radicand), &[11, LINE, 1]);
    let nth = template(10, 1, &line(&token('z')), &index);
    let fraction = template(11, 0, &line(&root), &line(&nth));
    assert_eq!(
        decode(&equation(&fraction)).unwrap(),
        r"\frac{\sqrt{q^{3}+7}}{\root{3}{z}}"
    );
    let mut expr = token('B');
    expr.extend(template(27, 0, &index, &blank));
    expr.extend(token('C'));
    expr.extend(template(29, 0, &index, &line(&token('h'))));
    assert_eq!(decode(&equation(&expr)).unwrap(), "B_{3}C_{3}^{h}");
}

#[test]
fn literal_markers_cannot_inject_inline_commands() {
    let chars: Vec<_> = r"\sqrt{3}_^".chars().flat_map(token).collect();
    assert_eq!(decode(&equation(&chars)).unwrap(), r"\\sqrt\{3\}\_\^");
}

#[test]
fn rejects_truncation_bad_envelopes_and_trailing_records() {
    let data = equation(&token('n'));
    for end in 0..data.len() {
        let mut short = data[..end].to_vec();
        if end >= 28 {
            short[8..12].copy_from_slice(&((end - 28) as u32).to_le_bytes());
        }
        assert!(decode(&short).is_err(), "accepted a {end} byte prefix");
    }
    for (offset, value) in [
        (0, 27),
        (4, 1),
        (7, 0),
        (8, 0),
        (28, 3),
        (29, 2),
        (30, 1),
        (31, 3),
        (33, b'X'),
        (39, 2),
    ] {
        let mut bad = data.clone();
        bad[offset] = value;
        assert!(decode(&bad).is_err(), "bad header offset {offset}");
    }
    let mut trailing = data;
    trailing.push(END);
    let length = trailing.len() - 28;
    trailing[8..12].copy_from_slice(&(length as u32).to_le_bytes());
    assert!(decode(&trailing).is_err());
    assert!(decode(&[0; MAX_STREAM + 1]).is_err());
}

#[test]
fn invalid_preferences_cannot_be_skipped_by_searching_for_a_line() {
    for mut prefix in [
        vec![ENCODING_DEF, 0],
        vec![FONT_DEF, 5, b'A', 0],
        vec![FONT_STYLE_DEF, 1, 0],
        vec![FONT_DEF, 255, 1, 0, b'A', 0],
        vec![EQN_PREFS, 0, 1, 0x51, 0xf0, 0, 0],
        vec![EQN_PREFS, 0, 1, 0x21, 0xf1, 0, 0],
        vec![EQN_PREFS, 0, 1, 0x21, 0xcf, 0, 0],
        vec![EQN_PREFS, 0, 0, 0, 1, 1, 0],
        vec![EQN_PREFS, 0, 0, 0, 0, EQN_PREFS, 0, 0, 0, 0],
        vec![99, 10, LINE, 0],
    ] {
        prefix.push(10);
        prefix.extend(line(&token('v')));
        prefix.push(END);
        assert!(decode(&envelope(&prefix)).is_err());
    }
}

#[test]
fn rejects_unsupported_characters_missing_slots_and_malformed_templates() {
    let slot = line(&token('3'));
    let null = [LINE, 1];
    for body in [
        vec![CHAR, 0x20, 131, 65],
        vec![CHAR, 0x14, 131, 65, 0, 65, 0, 65],
        vec![CHAR, 0, 127, 65, 0],
        vec![CHAR, 0, 131, 0, 0xd8],
        token('\u{e000}'),
        token('\u{202e}'),
        vec![4, 0],
        template(10, 0, &slot, &slot),
        template(10, 1, &slot, &null),
        template(11, 0, &null, &slot),
        template(11, 2, &slot, &slot),
        template(28, 0, &null, &slot),
        [token('t'), template(29, 0, &null, &slot)].concat(),
        [token('t'), template(27, 1, &slot, &null)].concat(),
        [
            token('t'),
            template(28, 0, &null, &slot),
            template(28, 0, &null, &slot),
        ]
        .concat(),
    ] {
        assert!(decode(&equation(&body)).is_err());
    }
}

#[test]
fn guards_stream_work_depth_and_canonical_expression_limits() {
    let mut body = token('f');
    for _ in 0..MAX_DEPTH {
        body = template(10, 0, &line(&body), &[LINE, 1]);
    }
    assert!(decode(&equation(&body)).is_ok());
    body = template(10, 0, &line(&body), &[LINE, 1]);
    assert!(decode(&equation(&body)).is_err());
    assert!(decode(&equation(&token('n').repeat(512))).is_ok());
    assert!(decode(&equation(&token('n').repeat(513))).is_err());
    assert!(decode(&equation(&token('−').repeat(1400)))
        .unwrap_err()
        .contains("过长"));
    assert!(decode(&equation(&token('n').repeat(MAX_RECORDS)))
        .unwrap_err()
        .contains("记录"));
}
