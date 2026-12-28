#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod document;
mod documents;
mod docx;
mod export;
mod provider;
mod render;
mod storage;
mod template;
mod templates;
mod validation;
mod workspace;

fn main() {
    tauri::Builder::default()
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
            provider::cancel_model
        ])
        .run(tauri::generate_context!())
        .expect("OneDoc Next startup failed");
}

#[cfg(test)]
mod tests;
