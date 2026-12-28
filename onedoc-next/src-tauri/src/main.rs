#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod document;
mod template;
mod validation;
mod workspace;

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![workspace::open_workspace])
        .run(tauri::generate_context!())
        .expect("OneDoc Next startup failed");
}

#[cfg(test)]
mod tests;
