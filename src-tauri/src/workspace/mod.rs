mod fs_ops;
mod rules;
mod sample;
pub mod search;
pub mod watcher;
mod watcher_loop;

pub use fs_ops::{
    read_file_base64, read_text_file, read_workspace_file, scan_workspace, write_text_file,
    write_text_file_with_options,
};
pub(crate) use rules::reference_path;
pub use sample::create_sample_workspace;
pub use search::{search_workspace, WorkspaceSearchHit};

#[cfg(test)]
mod tests;
