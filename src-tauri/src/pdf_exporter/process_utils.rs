use crate::docx_compiler::{
    compile_docx_to_file_with_assets, compile_docx_to_file_with_native_shell,
};
use crate::models::{DocDocument, StyleProfile};
use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::Path;
use std::process::{Child, ExitStatus, Stdio};
use std::time::{Duration, Instant};

pub(super) const PROCESS_POLL_INTERVAL: Duration = Duration::from_millis(50);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ChildWaitOutcome {
    Exited(ExitStatus),
    TimedOut,
}

pub(super) fn wait_child_with_timeout(
    child: &mut Child,
    timeout: Duration,
    poll_interval: Duration,
) -> io::Result<ChildWaitOutcome> {
    let deadline = Instant::now() + timeout;
    loop {
        if let Some(status) = child.try_wait()? {
            return Ok(ChildWaitOutcome::Exited(status));
        }
        let now = Instant::now();
        if now >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Ok(ChildWaitOutcome::TimedOut);
        }
        let remaining = deadline.saturating_duration_since(now);
        std::thread::sleep(poll_interval.min(remaining));
    }
}

pub(super) fn run_command_with_timeout(cmd: &mut std::process::Command, timeout: Duration) -> bool {
    let Ok(mut child) = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    else {
        return false;
    };
    matches!(
        wait_child_with_timeout(&mut child, timeout, PROCESS_POLL_INTERVAL),
        Ok(ChildWaitOutcome::Exited(status)) if status.success()
    )
}

pub(super) fn compile_temp_docx(
    doc: &DocDocument,
    style: &StyleProfile,
    tmp_docx: &Path,
    workspace_root: Option<&str>,
    od_assets: Option<&HashMap<String, Vec<u8>>>,
    native_shell: Option<(&[u8], Option<&str>)>,
) -> bool {
    let base_dir = workspace_root
        .filter(|s| !s.trim().is_empty())
        .map(Path::new);
    if let Some((dotx_bytes, hn_mode)) = native_shell {
        compile_docx_to_file_with_native_shell(
            doc,
            style,
            &tmp_docx.to_string_lossy(),
            dotx_bytes,
            hn_mode,
            base_dir,
            od_assets,
        )
        .is_ok()
    } else {
        compile_docx_to_file_with_assets(
            doc,
            style,
            &tmp_docx.to_string_lossy(),
            base_dir,
            od_assets,
        )
        .is_ok()
    }
}

pub(super) fn is_nonempty_file(path: &Path) -> bool {
    path.is_file() && fs::metadata(path).map(|m| m.len() > 0).unwrap_or(false)
}

pub(super) fn ensure_parent_dir(path: &Path) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
}
