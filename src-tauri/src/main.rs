#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if std::env::args_os()
        .skip(1)
        .any(|arg| arg == "--render-worker")
    {
        let code = onedoc_lib::render_service::run_render_worker_from_stdio();
        std::process::exit(code);
    }
    onedoc_lib::run()
}
