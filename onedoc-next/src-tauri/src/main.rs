#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod document;
mod docx;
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
            templates::list_templates,
            templates::save_template
        ])
        .run(tauri::generate_context!())
        .expect("OneDoc Next startup failed");
}

#[cfg(test)]
mod tests;
