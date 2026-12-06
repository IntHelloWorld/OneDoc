mod alignment;
mod diff;
mod redline;
mod redline_part_rels;
mod redline_pkg;
mod redline_xml;
mod xml_helpers;

use crate::common::zip_guard::{
    read_archive_ordered_entries_safely, SafeZipEntry as SafeDocxEntry, ZipLimits,
};
use std::io::Read;
use zip::ZipArchive;

pub use redline::{
    export_docx_redline, export_docx_redline_with_shell,
    export_docx_redline_with_shell_and_options, FixedZoneRedlinePolicy, RedlineExportOptions,
};
fn read_docx_entries_safely<R: Read + std::io::Seek>(
    archive: &mut ZipArchive<R>,
) -> Result<Vec<SafeDocxEntry>, String> {
    read_archive_ordered_entries_safely(archive, ".docx", ZipLimits::default_archive())
}

#[cfg(test)]
mod tests;
