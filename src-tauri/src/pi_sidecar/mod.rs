mod events;
mod process;
mod protocol;

#[cfg(test)]
mod tests;

use serde::Serialize;
use std::collections::BTreeSet;
use std::sync::Arc;
use tokio::process::{Child, ChildStdin};
use tokio::sync::Mutex;
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PiSidecarStatus {
    pub running: bool,
    pub instance_id: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub entry_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PiSidecarExitEvent {
    pub instance_id: u64,
    pub reason: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
}

const MAX_TRACKED_EXITED_INSTANCES: usize = 64;

#[derive(Default)]
pub(super) struct SidecarInner {
    pub(super) child: Option<Child>,
    pub(super) stdin: Option<Arc<Mutex<ChildStdin>>>,
    pub(super) running: bool,
    pub(super) instance_id: u64,
    pub(super) emitted_exit_instances: BTreeSet<u64>,
    pub(super) evicted_exit_watermark: u64,
    pub(super) entry_path: Option<String>,
    pub(super) last_error: Option<String>,
}

impl SidecarInner {
    pub(super) fn begin_instance(&mut self, entry_path: String) -> u64 {
        self.instance_id = self.instance_id.saturating_add(1);
        self.running = true;
        self.entry_path = Some(entry_path);
        self.last_error = None;
        self.instance_id
    }

    pub(super) fn refresh_running_state(&mut self) -> Option<PiSidecarExitEvent> {
        if let Some(ref mut child) = self.child {
            match child.try_wait() {
                Ok(None) => {
                    self.running = true;
                    None
                }
                Ok(Some(status)) => {
                    let exited_id = self.instance_id;
                    self.mark_instance_exited(exited_id, format!("Sidecar 进程已退出 ({status})"))
                }
                Err(err) => {
                    let exited_id = self.instance_id;
                    self.mark_instance_exited(
                        exited_id,
                        format!("检测 Sidecar 进程状态失败: {err}"),
                    )
                }
            }
        } else {
            self.running = false;
            None
        }
    }

    pub(super) fn mark_instance_exited(
        &mut self,
        exited_instance_id: u64,
        reason: String,
    ) -> Option<PiSidecarExitEvent> {
        if exited_instance_id == 0 {
            return None;
        }
        let captured_error = if self.instance_id == exited_instance_id {
            // Only clear live handles if this exit belongs to the active instance so a
            // late stdout EOF from an older instance never clobbers a restarted process.
            self.running = false;
            self.stdin = None;
            self.child = None;
            self.last_error.clone()
        } else {
            None
        };
        if exited_instance_id <= self.evicted_exit_watermark
            || !self.emitted_exit_instances.insert(exited_instance_id)
        {
            return None;
        }
        while self.emitted_exit_instances.len() > MAX_TRACKED_EXITED_INSTANCES {
            if let Some(oldest) = self.emitted_exit_instances.pop_first() {
                self.evicted_exit_watermark = self.evicted_exit_watermark.max(oldest);
            }
        }
        Some(PiSidecarExitEvent {
            instance_id: exited_instance_id,
            reason,
            last_error: captured_error,
        })
    }
}

#[derive(Clone, Default)]
pub struct PiSidecarManager {
    pub(super) inner: Arc<Mutex<SidecarInner>>,
    pub(super) lifecycle_lock: Arc<Mutex<()>>,
}
