//! Read just the Equation Native stream of a small, flat MathType compound
//! document. No OLE server, object properties or preview data participate.
mod mtef;

use std::io::{Cursor, Read};
use uuid::Uuid;

pub(super) const MAX_CONTAINER_BYTES: usize = 128 * 1024;
const NATIVE: &str = "Equation Native";
const EQUATION_CLASS: Uuid = Uuid::from_u128(0x0002ce03_0000_0000_c000_000000000046);
const MAX_STREAMS: usize = 4;
const MAX_AUX_BYTES: u64 = 4096;
const BAD_FILE: &str = "旧版公式的复合文件无效或超出限制";
const BAD_DIR: &str = "旧版公式含非预期的目录、对象或数据流";
const END_OF_CHAIN: u32 = 0xffff_fffe;

// All callers provide a checked 512-byte header, 128-byte directory slot,
// or complete FAT sector and an offset bounded by its size.
fn number(data: &[u8], offset: usize) -> u32 {
    let b = &data[offset..offset + 4];
    u32::from_le_bytes([b[0], b[1], b[2], b[3]])
}

// cfb validates directory links but enumerates only reachable objects. Count
// physical slots independently so detached streams cannot hide a second
// candidate. At this size the entire FAT index must fit inside the header.
fn allocated_streams(bytes: &[u8]) -> Result<usize, &'static str> {
    if !(512..=MAX_CONTAINER_BYTES).contains(&bytes.len()) {
        return Err(BAD_FILE);
    }
    let sector_size = match &bytes[26..28] {
        [3, 0] => 512,
        [4, 0] => 4096,
        _ => return Err(BAD_FILE),
    };
    if !bytes.len().is_multiple_of(sector_size)
        || number(bytes, 68) != END_OF_CHAIN
        || number(bytes, 72) != 0
        || !(1..=2).contains(&number(bytes, 44))
    {
        return Err(BAD_FILE);
    }
    let sector = |id: u32| {
        if id as usize >= bytes.len() / sector_size - 1 {
            return Err(BAD_FILE);
        }
        let start = (id as usize + 1) * sector_size;
        Ok(&bytes[start..start + sector_size])
    };

    let mut dir = number(bytes, 48);
    let mut slots = 0;
    let mut starts = Vec::new();
    while dir != END_OF_CHAIN {
        let page = sector(dir)?;
        for slot in page.chunks_exact(128) {
            slots += 1;
            if slots > 32 {
                return Err(BAD_DIR);
            }
            let size = number(slot, 120) as usize;
            match slot[66] {
                5 if slots == 1 && number(slot, 68) == u32::MAX && number(slot, 72) == u32::MAX => {
                }
                0 => continue,
                2 if starts.len() < MAX_STREAMS && number(slot, 76) == u32::MAX => {
                    // Regular and mini streams use separate sector address spaces.
                    let start = (size < 4096, number(slot, 116));
                    if size == 0 || starts.contains(&start) {
                        return Err(BAD_DIR);
                    }
                    starts.push(start);
                }
                _ => return Err(BAD_DIR),
            }
            if number(slot, 124) != 0 || size > bytes.len() {
                return Err(BAD_DIR);
            }
        }
        let offset = dir as usize * 4;
        let fat = sector(number(bytes, 76 + (offset / sector_size) * 4))?;
        dir = number(fat, offset % sector_size);
    }
    Ok(starts.len())
}

pub(super) fn decode(bytes: &[u8]) -> Result<String, String> {
    let expected = allocated_streams(bytes)?;
    let mut file = cfb::OpenOptions::new()
        .strict()
        .max_buffer_size(mtef::MAX_STREAM)
        .open_with(Cursor::new(bytes))
        .map_err(|_| BAD_FILE)?;
    let root = file.root_entry();
    if *root.clsid() != EQUATION_CLASS || root.name() != "Root Entry" {
        return Err(BAD_DIR.into());
    }

    let mut seen = Vec::new();
    let mut native_size = None;
    for item in file.read_root_storage() {
        if !item.is_stream() || item.is_empty() || seen.len() == expected {
            return Err(BAD_DIR.into());
        }
        let name = item.name();
        if seen.iter().any(|previous| previous == name) {
            return Err(BAD_DIR.into());
        }
        match name {
            NATIVE if item.len() <= mtef::MAX_STREAM as u64 => native_size = Some(item.len()),
            "\u{1}Ole" | "\u{1}CompObj" | "\u{3}ObjInfo" if item.len() <= MAX_AUX_BYTES => {}
            _ => return Err(BAD_DIR.into()),
        }
        seen.push(name.to_owned());
    }
    if seen.len() != expected {
        return Err(BAD_DIR.into());
    }
    let len = native_size.ok_or(BAD_DIR)?;
    let mut stream = file.open_stream(NATIVE).map_err(|_| BAD_DIR)?;
    if stream.len() != len {
        return Err(BAD_DIR.into());
    }
    let mut native = vec![0; len as usize];
    stream.read_exact(&mut native).map_err(|_| BAD_FILE)?;
    mtef::decode(&native)
}

#[cfg(test)]
pub(super) fn sample_container() -> Vec<u8> {
    use std::io::Write;

    let body = b"\x05\x01\x00\x06\x00DSMT6\0\x01\x0a\x01\x00\
                 \x02\x00\x83x\x00\x02\x00\x86+\x00\x02\x00\x881\x00\x00\x00";
    let mut native = vec![0; 28];
    native[0] = 28;
    native[4] = 2;
    native[7] = 0xc5;
    native[8..12].copy_from_slice(&(body.len() as u32).to_le_bytes());
    native.extend(body);
    let mut file =
        cfb::CompoundFile::create_with_version(cfb::Version::V3, Cursor::new(Vec::new())).unwrap();
    file.set_storage_clsid("/", EQUATION_CLASS).unwrap();
    file.create_stream(NATIVE)
        .unwrap()
        .write_all(&native)
        .unwrap();
    file.into_inner().into_inner()
}

#[cfg(test)]
mod tests;
