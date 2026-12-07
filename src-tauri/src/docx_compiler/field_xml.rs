use super::field_emitter::{process_seq_items, FieldEmitCtx};
use crate::common::xml::transform_xml_fragment_with;

pub(super) fn transform_xml_fragment_inner(
    xml: &str,
    ctx: &mut FieldEmitCtx<'_>,
) -> Result<String, String> {
    transform_xml_fragment_with(xml, &mut |items| Ok(process_seq_items(items, ctx)))
}
