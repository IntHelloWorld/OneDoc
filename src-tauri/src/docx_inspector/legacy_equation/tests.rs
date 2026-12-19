use super::*;
use std::io::Write;

fn change(mutator: impl FnOnce(&mut cfb::CompoundFile<Cursor<Vec<u8>>>)) -> Vec<u8> {
    let mut file = cfb::CompoundFile::open_strict(Cursor::new(sample_container())).unwrap();
    mutator(&mut file);
    file.into_inner().into_inner()
}

#[test]
fn reads_only_the_root_native_stream_with_or_without_object_properties() {
    assert_eq!(decode(&sample_container()).unwrap(), "x+1");
    let with_properties = change(|file| {
        for name in ["\u{1}Ole", "\u{1}CompObj", "\u{3}ObjInfo"] {
            file.create_stream(name)
                .unwrap()
                .write_all(b"opaque")
                .unwrap();
        }
    });
    assert_eq!(decode(&with_properties).unwrap(), "x+1");
}

#[test]
fn rejects_nested_or_unrecognized_storage_even_with_a_valid_equation() {
    let nested = change(|file| {
        file.create_storage("Other").unwrap();
        file.create_stream("Other/Equation Native")
            .unwrap()
            .write_all(b"other")
            .unwrap();
    });
    assert!(decode(&nested).is_err());
    let extra = change(|file| {
        file.create_stream("Unknown")
            .unwrap()
            .write_all(b"data")
            .unwrap();
    });
    assert!(decode(&extra).is_err());
    let foreign = change(|file| file.set_storage_clsid("/", Uuid::nil()).unwrap());
    assert!(decode(&foreign).is_err());
    let missing = change(|file| file.remove_stream(NATIVE).unwrap());
    assert!(decode(&missing).is_err());
}

#[test]
fn rejects_oversized_native_and_auxiliary_streams_and_invalid_native_data() {
    for (name, size) in [
        (NATIVE, mtef::MAX_STREAM + 1),
        ("\u{1}CompObj", MAX_AUX_BYTES as usize + 1),
        (NATIVE, 64),
        (NATIVE, 0),
    ] {
        let malformed = change(|file| {
            file.create_stream(name)
                .unwrap()
                .write_all(&vec![0; size])
                .unwrap();
        });
        assert!(decode(&malformed).is_err());
    }
}

#[test]
fn rejects_detached_or_aliased_equations_and_corrupt_directory_links() {
    let bytes = sample_container();
    let root = (number(&bytes, 48) as usize + 1) * 512;
    let equation = root + 128;
    // A second allocated slot is not necessarily reachable from the root.
    let mut detached = bytes.clone();
    detached.copy_within(equation..equation + 128, equation + 128);
    assert!(decode(&detached).is_err());
    let mut shared = change(|file| {
        file.create_stream("\u{1}Ole")
            .unwrap()
            .write_all(b"property")
            .unwrap();
    });
    shared.copy_within(equation + 116..equation + 120, equation + 128 + 116);
    assert!(decode(&shared).is_err());
    let mut alias = bytes.clone();
    alias[equation] = b'e';
    assert!(decode(&alias).is_err());
    let mut child = bytes.clone();
    child[equation + 76..equation + 80].copy_from_slice(&1u32.to_le_bytes());
    assert!(decode(&child).is_err());
    let mut short = bytes.clone();
    short[equation + 120..equation + 124].copy_from_slice(&14u32.to_le_bytes());
    assert!(decode(&short).is_err());
    let mut long = bytes;
    long[equation + 124] = 1;
    assert!(decode(&long).is_err());
}

#[test]
fn rejects_bad_container_framing_before_stream_allocation() {
    let bytes = sample_container();
    for n in [0, 511, 512, bytes.len() - 1] {
        assert!(decode(&bytes[..n]).is_err());
    }
    for (offset, val) in [
        (0, 0),
        (26, 7),
        (30, 3),
        (44, 0),
        (48, 255),
        (72, 1),
        (76, 254),
    ] {
        let mut bad = bytes.clone();
        bad[offset] = val;
        assert!(decode(&bad).is_err(), "header at {offset}");
    }
    let mut large = bytes;
    large.resize(MAX_CONTAINER_BYTES + 512, 0);
    assert!(decode(&large).is_err());
}
