#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod document;
mod documents;
mod docx;
mod export;
mod json;
mod pi_sidecar;
mod provider;
mod render;
mod storage;
mod template;
mod templates;
mod validation;
#[cfg(windows)]
mod worker;
mod workspace;

fn main() {
    let supervisor = pi_sidecar::Supervisor::capture();
    tauri::Builder::default()
        .manage(supervisor.clone())
        .invoke_handler(tauri::generate_handler![
            workspace::open_workspace,
            render::render_word,
            render::copy_word,
            export::export_docx,
            templates::list_templates,
            templates::save_template,
            documents::list_documents,
            documents::open_document,
            documents::save_document,
            documents::validate_image,
            provider::model_complete,
            provider::cancel_model,
            pi_sidecar::pi_profile,
            pi_sidecar::pi_start,
            pi_sidecar::pi_send,
            pi_sidecar::pi_stop
        ])
        .build(tauri::generate_context!())
        .expect("OneDoc Next startup failed")
        .run(move |_, event| {
            if matches!(event, tauri::RunEvent::Exit) && supervisor.shutdown().is_err() {
                eprintln!("[next-pi-shutdown] EXIT");
            }
        });
}

#[cfg(test)]
mod tests;
