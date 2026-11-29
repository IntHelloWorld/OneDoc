use super::events::emit_sidecar_event;
use super::process::{resolve_sidecar_entry, spawn_node_sidecar, SpawnedSidecar};
use super::{PiSidecarExitEvent, PiSidecarManager};
use std::future::Future;
use std::sync::Arc;
use tauri::AppHandle;
use tokio::io::AsyncWriteExt;
use tokio::process::{ChildStderr, ChildStdin, ChildStdout};
use tokio::sync::Mutex;
pub(super) struct SendTarget {
    pub(super) instance_id: u64,
    pub(super) stdin: Arc<Mutex<ChildStdin>>,
    pub(super) io_handles: Option<(u64, ChildStdout, ChildStderr)>,
}

pub(super) struct SendTargetResolution {
    pub(super) target: Result<SendTarget, String>,
    pub(super) exit_event: Option<PiSidecarExitEvent>,
}

impl PiSidecarManager {
    async fn write_command_line(
        delivered_instance_id: u64,
        stdin_arc: Arc<Mutex<ChildStdin>>,
        command_json: &str,
    ) -> Result<u64, String> {
        let mut writer = stdin_arc.lock().await;
        let clean = command_json.trim_end_matches(['\r', '\n']);
        writer.write_all(clean.as_bytes()).await.map_err(|e| {
            format!("写入 Sidecar (instance={delivered_instance_id}) 指令失败: {e}")
        })?;
        writer
            .write_all(b"\n")
            .await
            .map_err(|e| format!("写入换行失败 (instance={delivered_instance_id}): {e}"))?;
        writer.flush().await.map_err(|e| {
            format!("刷新 Sidecar 管道失败 (instance={delivered_instance_id}): {e}")
        })?;
        Ok(delivered_instance_id)
    }

    pub(super) async fn resolve_send_target<F, Fut>(
        &self,
        expected_instance_id: Option<u64>,
        spawn_fn: F,
    ) -> SendTargetResolution
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = Result<SpawnedSidecar, String>>,
    {
        if let Some(expected) = expected_instance_id {
            let mut guard = self.inner.lock().await;
            let exit_event = guard.refresh_running_state();
            if expected > 0 && guard.running && guard.instance_id == expected {
                if let Some(stdin) = guard.stdin.clone() {
                    return SendTargetResolution {
                        target: Ok(SendTarget {
                            instance_id: expected,
                            stdin,
                            io_handles: None,
                        }),
                        exit_event,
                    };
                }
            }
            let err = format!(
                "[SIDECAR_INSTANCE_MISMATCH] 期望 Sidecar 实例 #{expected}，但当前实例为 #{} (running={})，已拒绝写入 stdin 且未触发自动重启",
                guard.instance_id, guard.running
            );
            return SendTargetResolution {
                target: Err(err),
                exit_event,
            };
        }

        // Fast path when no expected instance constraint was provided.
        let fast_target = {
            let mut guard = self.inner.lock().await;
            if let Some(ref mut child) = guard.child {
                match child.try_wait() {
                    Ok(None) => guard.stdin.clone().map(|s| (guard.instance_id, s)),
                    Ok(Some(_)) | Err(_) => None,
                }
            } else {
                None
            }
        };

        if let Some((instance_id, stdin)) = fast_target {
            return SendTargetResolution {
                target: Ok(SendTarget {
                    instance_id,
                    stdin,
                    io_handles: None,
                }),
                exit_event: None,
            };
        }

        match self.start_serialized(spawn_fn).await {
            Ok(outcome) => match outcome.stdin {
                Some(stdin) => SendTargetResolution {
                    target: Ok(SendTarget {
                        instance_id: outcome.status.instance_id,
                        stdin,
                        io_handles: outcome.io_handles,
                    }),
                    exit_event: outcome.exit_event,
                },
                None => SendTargetResolution {
                    target: Err("Sidecar stdin 不可用".to_string()),
                    exit_event: outcome.exit_event,
                },
            },
            Err(err) => SendTargetResolution {
                target: Err(err),
                exit_event: None,
            },
        }
    }

    pub async fn send_command(
        &self,
        app: &AppHandle,
        command_json: String,
        expected_instance_id: Option<u64>,
    ) -> Result<u64, String> {
        let app_clone = app.clone();
        let resolved = self
            .resolve_send_target(expected_instance_id, move || async move {
                let entry = resolve_sidecar_entry(&app_clone)?;
                spawn_node_sidecar(&entry)
            })
            .await;

        if let Some(ev) = resolved.exit_event {
            emit_sidecar_event(app, &self.inner, ev.instance_id, "pi-sidecar-exit", ev).await;
        }

        let target = resolved.target?;
        if let Some((instance_id, stdout, stderr)) = target.io_handles {
            self.spawn_io_readers(app, instance_id, stdout, stderr);
        }

        Self::write_command_line(target.instance_id, target.stdin, &command_json).await
    }
}
