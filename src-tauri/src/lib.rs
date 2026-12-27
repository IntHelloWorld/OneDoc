pub mod commands;
pub mod common;
pub mod docx_compiler;
pub mod docx_inspector;
pub mod docx_patcher;
pub mod font_checker;
pub mod models;
pub mod numbering;
pub mod od_format;
pub mod ooxml;
pub mod pdf_exporter;
pub mod pdf_reader;
pub mod pi_sidecar;
pub mod recovery;
pub mod render_service;
pub mod style_store;
pub mod template_pkg;
pub mod workspace;

use commands::template_ops::TemplateEditSessionManager;
use pi_sidecar::PiSidecarManager;
use render_service::{RenderServiceManager, TemplateStudioSessionManager};
use tauri::Manager;
use workspace::watcher::WorkspaceWatcherManager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .manage(PiSidecarManager::default())
        .manage(RenderServiceManager::default())
        .manage(TemplateStudioSessionManager::default())
        .manage(WorkspaceWatcherManager::default())
        .manage(TemplateEditSessionManager::default())
        .manage(commands::multi_body::Sessions::default())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            commands::workspace::scan_workspace,
            commands::workspace::watch_workspace,
            commands::workspace::unwatch_workspace,
            commands::workspace::get_workspace_watch_status,
            commands::workspace::read_workspace_file,
            commands::workspace::read_text_file,
            commands::workspace::write_text_file,
            commands::workspace::read_file_base64,
            commands::workspace::create_sample_workspace,
            commands::workspace::search_workspace,
            commands::document::export_docx,
            commands::document::export_pdf,
            commands::document::check_installed_fonts,
            commands::document::extract_pdf_text,
            commands::document::open_external_url,
            commands::document::open_local_file,
            commands::render::render_docx_pdf,
            commands::render::cancel_render,
            commands::render::get_render_engines,
            commands::style::list_dotx_templates,
            commands::style::import_dotx_template,
            commands::style::delete_dotx_template,
            commands::style::install_embedded_dotx_from_od,
            commands::style::update_dotx_heading_numbering_mode,
            commands::template_ops::export_dotx_edit_copy,
            commands::template_ops::reload_dotx_edit_copy,
            commands::template_ops::commit_dotx_upgrade,
            commands::template_ops::cancel_dotx_edit_copy,
            commands::template_ops::update_dotx_template_payload,
            commands::template_ops::save_document_as_dotx_template,
            commands::template_studio::inspect_docx_body_structure,
            commands::template_studio::inspect_studio_source_format,
            commands::template_studio_export::audit_dotx_template_leak,
            commands::template_studio::save_studio_template,
            commands::template_studio_export::export_odtpl_template,
            commands::template_studio::open_studio_draft_session,
            commands::template_studio::render_studio_draft_pdf,
            commands::template_studio::render_studio_pages,
            commands::template_studio::review_studio_range,
            commands::template_studio::review_studio_source_range,
            commands::template_studio::confirm_studio_source_range,
            commands::template_studio::discard_studio_source_range,
            commands::template_studio::close_studio_draft_session,
            commands::template_studio_fields::inspect_fixed_zone_text_view,
            commands::template_studio_fields::apply_fixed_zone_field_rewrites,
            commands::template_studio_budget::estimate_studio_net_budget,
            commands::template_studio_budget::prepare_builtin_exemplar_docx,
            commands::template_studio_attach::align_attached_exemplar,
            commands::od::read_od_file,
            commands::multi_body::multi_body_session,
            commands::multi_body::output::multi_body_output,
            commands::multi_body::upgrade::multi_body_upgrade,
            commands::od::write_od_file,
            commands::od::create_od_file,
            commands::od::compile_od_preview_base64,
            commands::od::extract_od_text,
            commands::od::read_local_image_data_uri,
            commands::od::save_recovery_draft,
            commands::od::load_recovery_draft,
            commands::od::clear_recovery_draft,
            commands::docx::export_docx_redline,
            commands::docx::extract_docx_style_profile,
            commands::docx::analyze_docx_styles,
            commands::docx::apply_role_mapping_to_profile,
            commands::docx::import_docx_to_ast_with_mapping,
            commands::docx::extract_docx_text,
            commands::agent::pi_start_sidecar,
            commands::agent::pi_send_command,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            let mgr = app_handle.state::<PiSidecarManager>();
            mgr.stop_sync();
            let watcher_mgr = app_handle.state::<WorkspaceWatcherManager>();
            watcher_mgr.stop_sync();
            let render_mgr = app_handle.state::<RenderServiceManager>();
            render_mgr.stop_sync();
            let tpl_edit_mgr = app_handle.state::<TemplateEditSessionManager>();
            tpl_edit_mgr.stop_sync();
            let studio_mgr = app_handle.state::<TemplateStudioSessionManager>();
            studio_mgr.stop_sync();
        }
    });
}

#[cfg(test)]
pub(crate) mod test_support {
    use std::fs;
    use std::path::{Path, PathBuf};
    use uuid::Uuid;

    pub(crate) struct TempTestDir(PathBuf);

    impl TempTestDir {
        pub(crate) fn new(prefix: &str) -> Self {
            let base = std::env::temp_dir();
            for _ in 0..16 {
                let dir = base.join(format!("{prefix}_{}", Uuid::new_v4()));
                match fs::create_dir(&dir) {
                    Ok(()) => return Self(dir),
                    Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                    Err(e) => panic!("create exclusive temp test dir {dir:?}: {e}"),
                }
            }
            panic!("failed to allocate exclusive temp test dir with prefix {prefix}");
        }

        pub(crate) fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempTestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}
