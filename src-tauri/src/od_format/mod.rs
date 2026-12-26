mod assets;
mod container;
mod legacy_guard;
mod multi_body;
pub(crate) use legacy_guard::reject_multi_body_xml;
#[cfg(test)]
pub(crate) use multi_body::package::seed as seed_multi_body;
pub use multi_body::package::{open_multi_body, CheckedDocument};
pub(crate) use multi_body::package::{read_for_editor, EditorDocument};
mod picture;
mod protection;
mod revision;
pub(crate) use container::{read_checked, write_reviewed_od};
pub(crate) use protection::{resolve_native_shell_for_export, with_recovery_guard};
mod span;
mod xml_parser;
mod xml_parser_active;
mod xml_parser_state;
mod xml_parser_table;
mod xml_writer;

pub use crate::common::image::{
    asset_bytes_to_data_uri, classify_safe_img_src, is_strict_single_segment_asset_path,
    read_local_image_data_uri, ImageSrcKind,
};
pub use crate::common::xml::is_safe_color_value;
pub use crate::common::zip_guard::validate_zip_entry_path;

pub const OD_FORMAT: &str = "onedoc-document";
pub const OD_SCHEMA_VERSION: u32 = 1;

pub use assets::load_od_assets_map;
pub use container::{
    extract_od_plain_lines, extract_od_text, load_od_template_dotx, read_od_file, write_od_file,
    write_od_file_with_options, write_od_file_with_source, write_od_file_with_template,
    OdTemplateDotxWrite, OdWriteOptions,
};
pub use multi_body::{
    multi_body_from_xml, multi_body_to_xml, validate_multi_body_source, MultiBodySource,
};
pub use xml_parser::{od_xml_to_blocks, od_xml_to_document, ParsedOdDocument};
pub(crate) use xml_writer::try_document_to_od_xml;
pub use xml_writer::{blocks_to_od_xml, document_to_od_xml};

#[cfg(test)]
mod tests;
