use super::events::emit_sidecar_event;
use super::{PiSidecarExitEvent, PiSidecarManager, PiSidecarStatus};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use tauri::{AppHandle, Manager};
use tokio::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command};
use tokio::sync::Mutex;
const DEFAULT_STOP_WAIT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);

pub(super) struct SpawnedSidecar {
    pub(super) child: Child,
    pub(super) stdin: ChildStdin,
    pub(super) stdout: ChildStdout,
    pub(super) stderr: ChildStderr,
    pub(super) entry_path: String,
}

pub(super) struct StartSerializedOutcome {
    pub(super) status: PiSidecarStatus,
    pub(super) io_handles: Option<(u64, ChildStdout, ChildStderr)>,
    pub(super) exit_event: Option<PiSidecarExitEvent>,
    pub(super) stdin: Option<Arc<Mutex<ChildStdin>>>,
}

pub(super) fn resolve_sidecar_entry_from_candidates(
    cwd: Option<&Path>,
    exe_dir: Option<&Path>,
    resource_dir: Option<&Path>,
) -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("ONEDOC_PI_SIDECAR_PATH") {
        let p = PathBuf::from(explicit);
        if p.exists() {
            return Some(p);
        }
    }

    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(c) = cwd {
        candidates.push(c.join("agent-sidecar").join("dist").join("server.js"));
        if let Some(parent) = c.parent() {
            candidates.push(parent.join("agent-sidecar").join("dist").join("server.js"));
        }
    }
    if let Some(exe) = exe_dir {
        candidates.push(exe.join("agent-sidecar").join("dist").join("server.js"));
    }
    if let Some(res) = resource_dir {
        candidates.push(res.join("agent-sidecar").join("dist").join("server.js"));
    }

    candidates.into_iter().find(|p| p.exists())
}

pub(super) fn resolve_sidecar_entry(app: &AppHandle) -> Result<PathBuf, String> {
    let cwd = std::env::current_dir().ok();
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()));
    let resource_dir = app.path().resource_dir().ok();

    resolve_sidecar_entry_from_candidates(
        cwd.as_deref(),
        exe_dir.as_deref(),
        resource_dir.as_deref(),
    )
    .ok_or_else(|| {
        "未找到 Pi Agent Sidecar 入口 (agent-sidecar/dist/server.js)，请先运行 npm run build:sidecar"
            .to_string()
    })
}

pub(super) fn spawn_node_sidecar(entry: &Path) -> Result<SpawnedSidecar, String> {
    let node_bin = std::env::var("ONEDOC_NODE_PATH").unwrap_or_else(|_| "node".to_string());

    let mut cmd = Command::new(&node_bin);
    cmd.arg(entry)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(crate::common::fs_io::CREATE_NO_WINDOW);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动 Pi Agent Sidecar 失败 (node={node_bin}): {e}"))?;

    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "无法获取 Sidecar stdin 管道".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "无法获取 Sidecar stdout 管道".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "无法获取 Sidecar stderr 管道".to_string())?;

    Ok(SpawnedSidecar {
        child,
        stdin,
        stdout,
        stderr,
        entry_path: entry.to_string_lossy().to_string(),
    })
}

impl PiSidecarManager {
    pub async fn status(&self) -> PiSidecarStatus {
        let mut guard = self.inner.lock().await;
        if let Some(ref mut child) = guard.child {
            match child.try_wait() {
                Ok(Some(_)) | Err(_) => {
                    guard.running = false;
                    guard.child = None;
                    guard.stdin = None;
                }
                Ok(None) => {
                    guard.running = true;
                }
            }
        }
        PiSidecarStatus {
            running: guard.running,
            instance_id: guard.instance_id,
            entry_path: guard.entry_path.clone(),
            last_error: guard.last_error.clone(),
        }
    }

    /// Serializes check-running + spawn + child installation under `lifecycle_lock`
    /// so concurrent `start` callers never spawn duplicate processes or overwrite
    /// an active child handle.
    pub(super) async fn start_serialized<F, Fut>(
        &self,
        spawn_fn: F,
    ) -> Result<StartSerializedOutcome, String>
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = Result<SpawnedSidecar, String>>,
    {
        let _lifecycle_guard = self.lifecycle_lock.lock().await;

        let exit_event = {
            let mut guard = self.inner.lock().await;
            let exited = guard.refresh_running_state();
            if guard.running && guard.stdin.is_some() {
                let status = PiSidecarStatus {
                    running: true,
                    instance_id: guard.instance_id,
                    entry_path: guard.entry_path.clone(),
                    last_error: guard.last_error.clone(),
                };
                return Ok(StartSerializedOutcome {
                    status,
                    io_handles: None,
                    exit_event: exited,
                    stdin: guard.stdin.clone(),
                });
            }
            exited
        };

        let spawned = spawn_fn().await?;
        let stdin_arc = Arc::new(Mutex::new(spawned.stdin));

        let instance_id = {
            let mut guard = self.inner.lock().await;
            let id = guard.begin_instance(spawned.entry_path.clone());
            guard.child = Some(spawned.child);
            guard.stdin = Some(stdin_arc.clone());
            id
        };

        let status = PiSidecarStatus {
            running: true,
            instance_id,
            entry_path: Some(spawned.entry_path),
            last_error: None,
        };
        Ok(StartSerializedOutcome {
            status,
            io_handles: Some((instance_id, spawned.stdout, spawned.stderr)),
            exit_event,
            stdin: Some(stdin_arc),
        })
    }

    pub async fn start(&self, app: &AppHandle) -> Result<PiSidecarStatus, String> {
        let app_clone = app.clone();
        let outcome = self
            .start_serialized(move || async move {
                let entry = resolve_sidecar_entry(&app_clone)?;
                spawn_node_sidecar(&entry)
            })
            .await?;

        if let Some(ev) = outcome.exit_event {
            emit_sidecar_event(app, &self.inner, ev.instance_id, "pi-sidecar-exit", ev).await;
        }
        if let Some((instance_id, stdout, stderr)) = outcome.io_handles {
            self.spawn_io_readers(app, instance_id, stdout, stderr);
        }

        Ok(outcome.status)
    }

    pub async fn stop(&self) -> Result<(), String> {
        self.stop_with_options(DEFAULT_STOP_WAIT_TIMEOUT, |child| child.start_kill())
            .await
    }

    pub(super) async fn stop_with_options<K>(
        &self,
        wait_timeout: std::time::Duration,
        kill_fn: K,
    ) -> Result<(), String>
    where
        K: FnOnce(&mut Child) -> std::io::Result<()>,
    {
        let _lifecycle_guard = self.lifecycle_lock.lock().await;
        let (stopped_instance_id, child_to_kill, prev_stdin) = {
            let mut guard = self.inner.lock().await;
            guard.running = false;
            let prev_stdin = guard.stdin.take();
            (guard.instance_id, guard.child.take(), prev_stdin)
        };
        let Some(mut child) = child_to_kill else {
            return Ok(());
        };

        let mut stop_failure: Option<String> = None;
        let mut child_still_alive = false;

        match child.try_wait() {
            Ok(Some(status)) => {
                eprintln!(
                    "[pi-sidecar] stop(instance={stopped_instance_id}): 进程已提前退出 ({status})"
                );
            }
            Ok(None) => match kill_fn(&mut child) {
                Ok(()) => match tokio::time::timeout(wait_timeout, child.wait()).await {
                    Ok(Ok(_status)) => {}
                    Ok(Err(wait_err)) => match child.try_wait() {
                        Ok(Some(_)) => {}
                        Ok(None) => {
                            child_still_alive = true;
                            stop_failure = Some(format!(
                                "[SIDECAR_STOP_FAILED] 等待 Sidecar 实例 #{stopped_instance_id} 退出失败且进程仍存活 (wait): {wait_err}"
                            ));
                        }
                        Err(recheck_err) => {
                            child_still_alive = true;
                            stop_failure = Some(format!(
                                "[SIDECAR_STOP_FAILED] 等待 Sidecar 实例 #{stopped_instance_id} 退出失败 (wait={wait_err}; try_wait={recheck_err})"
                            ));
                        }
                    },
                    Err(_elapsed) => match child.try_wait() {
                        Ok(Some(_)) => {}
                        Ok(None) => {
                            child_still_alive = true;
                            stop_failure = Some(format!(
                                "[SIDECAR_STOP_FAILED] 等待 Sidecar 实例 #{stopped_instance_id} 退出超时 ({}ms) 且进程仍存活",
                                wait_timeout.as_millis()
                            ));
                        }
                        Err(recheck_err) => {
                            child_still_alive = true;
                            stop_failure = Some(format!(
                                "[SIDECAR_STOP_FAILED] 等待 Sidecar 实例 #{stopped_instance_id} 退出超时 ({}ms) 且状态复检失败: {recheck_err}",
                                wait_timeout.as_millis()
                            ));
                        }
                    },
                },
                Err(kill_err) => match child.try_wait() {
                    Ok(Some(status)) => {
                        eprintln!(
                            "[pi-sidecar] stop(instance={stopped_instance_id}): 进程在终止前已退出 ({status})"
                        );
                    }
                    Ok(None) => {
                        child_still_alive = true;
                        stop_failure = Some(format!(
                            "[SIDECAR_STOP_FAILED] 停止 Sidecar 实例 #{stopped_instance_id} 失败且进程仍存活 (start_kill): {kill_err}"
                        ));
                    }
                    Err(recheck_err) => {
                        child_still_alive = true;
                        stop_failure = Some(format!(
                            "[SIDECAR_STOP_FAILED] 停止 Sidecar 实例 #{stopped_instance_id} 失败 (start_kill={kill_err}; try_wait={recheck_err})"
                        ));
                    }
                },
            },
            Err(check_err) => match kill_fn(&mut child) {
                Ok(()) => match tokio::time::timeout(wait_timeout, child.wait()).await {
                    Ok(Ok(_)) => {
                        eprintln!(
                            "[pi-sidecar] stop(instance={stopped_instance_id}): 初始 try_wait 失败 ({check_err})，但 start_kill 与有界 wait 已确认进程退出"
                        );
                    }
                    Ok(Err(wait_err)) => match child.try_wait() {
                        Ok(Some(_)) => {}
                        Ok(None) | Err(_) => {
                            child_still_alive = true;
                            stop_failure = Some(format!(
                                "[SIDECAR_STOP_FAILED] 停止 Sidecar 实例 #{stopped_instance_id} 失败 (try_wait={check_err}; wait={wait_err})"
                            ));
                        }
                    },
                    Err(_elapsed) => match child.try_wait() {
                        Ok(Some(_)) => {}
                        Ok(None) | Err(_) => {
                            child_still_alive = true;
                            stop_failure = Some(format!(
                                "[SIDECAR_STOP_FAILED] 停止 Sidecar 实例 #{stopped_instance_id} 超时 ({}ms) (初始 try_wait={check_err})",
                                wait_timeout.as_millis()
                            ));
                        }
                    },
                },
                Err(kill_err) => {
                    child_still_alive = true;
                    stop_failure = Some(format!(
                        "[SIDECAR_STOP_FAILED] 停止 Sidecar 实例 #{stopped_instance_id} 失败 (try_wait={check_err}; start_kill={kill_err})"
                    ));
                }
            },
        }

        if child_still_alive {
            let err_msg = stop_failure.unwrap_or_else(|| {
                format!(
                    "[SIDECAR_STOP_FAILED] 停止 Sidecar 实例 #{stopped_instance_id} 失败且进程仍存活"
                )
            });
            eprintln!("[pi-sidecar] {err_msg}");
            let mut guard = self.inner.lock().await;
            if guard.instance_id == stopped_instance_id {
                guard.child = Some(child);
                guard.stdin = prev_stdin;
                guard.running = true;
                guard.last_error = Some(err_msg.clone());
            }
            return Err(err_msg);
        }

        if let Some(err_msg) = stop_failure {
            eprintln!("[pi-sidecar] {err_msg}");
            let mut guard = self.inner.lock().await;
            if guard.instance_id == stopped_instance_id {
                guard.last_error = Some(err_msg.clone());
            }
            return Err(err_msg);
        }

        Ok(())
    }

    pub fn stop_sync(&self) {
        match self.inner.try_lock() {
            Ok(mut guard) => {
                let stopped_instance_id = guard.instance_id;
                guard.running = false;
                let prev_stdin = guard.stdin.take();
                if let Some(mut child) = guard.child.take() {
                    let mut keep_alive = false;
                    match child.try_wait() {
                        Ok(Some(status)) => {
                            eprintln!(
                                "[pi-sidecar] stop_sync(instance={stopped_instance_id}): 进程已提前退出 ({status})"
                            );
                        }
                        Ok(None) => {
                            if let Err(kill_err) = child.start_kill() {
                                match child.try_wait() {
                                    Ok(Some(status)) => {
                                        eprintln!(
                                            "[pi-sidecar] stop_sync(instance={stopped_instance_id}): 进程在终止前已退出 ({status})"
                                        );
                                    }
                                    Ok(None) | Err(_) => {
                                        let msg = format!(
                                            "[SIDECAR_STOP_FAILED] 同步停止 Sidecar 实例 #{stopped_instance_id} 失败 (start_kill): {kill_err}"
                                        );
                                        eprintln!("[pi-sidecar] {msg}");
                                        guard.last_error = Some(msg);
                                        keep_alive = true;
                                    }
                                }
                            }
                        }
                        Err(check_err) => {
                            let mut msg = format!(
                                "[SIDECAR_STOP_FAILED] 同步停止前检查 Sidecar 实例 #{stopped_instance_id} 状态失败 (try_wait): {check_err}"
                            );
                            if let Err(kill_err) = child.start_kill() {
                                msg.push_str(&format!("; start_kill 失败: {kill_err}"));
                                keep_alive = true;
                            }
                            eprintln!("[pi-sidecar] {msg}");
                            guard.last_error = Some(msg);
                        }
                    }
                    if keep_alive {
                        guard.child = Some(child);
                        guard.stdin = prev_stdin;
                        guard.running = true;
                    }
                }
            }
            Err(err) => {
                eprintln!("[pi-sidecar] stop_sync 无法获取状态锁，跳过同步终止: {err}");
            }
        }
    }
}
