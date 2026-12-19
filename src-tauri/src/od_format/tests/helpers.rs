use crate::models::{DocBlock, DocDocument, TextRun};
use std::fs::File;
use std::io::Write;
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

pub(super) const TINY_PNG_B64: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
pub(super) const TINY_GIF_B64: &str = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

pub(super) fn simple_para_doc(
    id: &str,
    title: &str,
    style_profile_id: &str,
    updated_at: &str,
    text: &str,
) -> DocDocument {
    DocDocument {
        id: id.to_string(),
        title: title.to_string(),
        style_profile_id: style_profile_id.to_string(),
        fields: None,
        updated_at: updated_at.to_string(),
        blocks: vec![DocBlock::Paragraph {
            artwork: None,
            id: "p1".to_string(),
            layout_ref: None,
            runs: vec![TextRun::plain(text)],
            indent: None,
            align: None,
        }],
    }
}

pub(super) fn write_raw_od_zip(
    path: &Path,
    compression: CompressionMethod,
    entries: &[(&str, &[u8])],
) {
    let f = File::create(path).unwrap();
    let mut zw = ZipWriter::new(f);
    let opts = SimpleFileOptions::default().compression_method(compression);
    for (name, bytes) in entries {
        zw.start_file(*name, opts).unwrap();
        zw.write_all(bytes).unwrap();
    }
    zw.finish().unwrap();
}
