pub mod agent;
mod authoring;
pub mod document;
pub mod docx;
pub mod multi_body;
#[cfg(test)]
mod multi_body_fixture;
pub mod od;
pub mod render;
pub mod style;
pub mod template_ops;
pub mod template_studio;
pub mod template_studio_attach;
pub mod template_studio_budget;
pub mod template_studio_export;
pub mod template_studio_fields;
pub mod workspace;

#[cfg(test)]
fn seed_multi_body(path: &std::path::Path) {
    seed_custom_body(path, |_| {});
}

#[cfg(test)]
fn seed_custom_body(
    path: &std::path::Path,
    prepare: impl FnOnce(&mut crate::render_service::multi_body::MasterBody),
) {
    use crate::models::DocBlock;
    use crate::render_service::multi_body::{build_master, open_master, MasterBody, MasterOwner};
    use crate::style_store::presets::preset_modern_report;
    use crate::template_pkg::{self, authoring, compute_template_revision};
    use crate::{docx_compiler, od_format};
    let mut style = preset_modern_report();
    style.id = "tpl-recovery".into();
    let seed = docx_compiler::build_builtin_shell_seed(&style).unwrap();
    let shell =
        template_pkg::build_builtin_dotx_from_parts(seed, authoring::WRITING, None).unwrap();
    let owners = (1..=3)
        .map(|n| MasterOwner {
            id: format!("r_{n:032x}"),
            lineage_key: format!("l_{n:032x}"),
            fixed: n == 2,
            blocks: vec![DocBlock::Paragraph {
                id: format!("p{n}"),
                runs: vec![],
                indent: None,
                align: None,
                layout_ref: None,
                artwork: None,
            }],
        })
        .collect();
    let mut body = MasterBody {
        owners,
        form: None,
        example_ids: vec![],
    };
    prepare(&mut body);
    let bytes = build_master(&shell, &body).unwrap();
    let master = open_master(&bytes, &compute_template_revision(&bytes)).unwrap();
    let a = master
        .initialize_writing("Draft", "2026-12-26T10:00:00Z")
        .unwrap();
    od_format::seed_multi_body(path, &a.initial, &a.snapshot, &a.revision).unwrap();
}
