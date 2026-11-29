use serde::Serialize;
use std::collections::BTreeSet;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command};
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
const DEFAULT_STOP_WAIT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);

#[derive(Default)]
struct SidecarInner {
    child: Option<Child>,
    stdin: Option<Arc<Mutex<ChildStdin>>>,
    running: bool,
    instance_id: u64,
    emitted_exit_instances: BTreeSet<u64>,
    evicted_exit_watermark: u64,
    entry_path: Option<String>,
    last_error: Option<String>,
}

impl SidecarInner {
    fn begin_instance(&mut self, entry_path: String) -> u64 {
        self.instance_id = self.instance_id.saturating_add(1);
        self.running = true;
        self.entry_path = Some(entry_path);
        self.last_error = None;
        self.instance_id
    }

    fn refresh_running_state(&mut self) -> Option<PiSidecarExitEvent> {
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

    fn mark_instance_exited(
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

struct SpawnedSidecar {
    child: Child,
    stdin: ChildStdin,
    stdout: ChildStdout,
    stderr: ChildStderr,
    entry_path: String,
}

struct StartSerializedOutcome {
    status: PiSidecarStatus,
    io_handles: Option<(u64, ChildStdout, ChildStderr)>,
    exit_event: Option<PiSidecarExitEvent>,
    stdin: Option<Arc<Mutex<ChildStdin>>>,
}

struct SendTarget {
    instance_id: u64,
    stdin: Arc<Mutex<ChildStdin>>,
    io_handles: Option<(u64, ChildStdout, ChildStderr)>,
}

struct SendTargetResolution {
    target: Result<SendTarget, String>,
    exit_event: Option<PiSidecarExitEvent>,
}

fn tag_sidecar_event_instance_id(val: &mut serde_json::Value, instance_id: u64) {
    if let serde_json::Value::Object(ref mut map) = val {
        map.insert(
            "instanceId".to_string(),
            serde_json::Value::from(instance_id),
        );
        map.insert(
            "sidecarInstanceId".to_string(),
            serde_json::Value::from(instance_id),
        );
    }
}

async fn emit_sidecar_event<S: Serialize + Clone>(
    app: &AppHandle,
    inner: &Arc<Mutex<SidecarInner>>,
    instance_id: u64,
    event_name: &str,
    payload: S,
) {
    if let Err(err) = app.emit(event_name, payload) {
        let msg = format!("发送 Sidecar 事件 {event_name} (instance={instance_id}) 失败: {err}");
        eprintln!("[pi-sidecar] {msg}");
        let mut g = inner.lock().await;
        if g.instance_id == instance_id {
            g.last_error = Some(msg);
        }
    }
}

#[derive(Clone, Default)]
pub struct PiSidecarManager {
    inner: Arc<Mutex<SidecarInner>>,
    lifecycle_lock: Arc<Mutex<()>>,
}

pub fn resolve_sidecar_entry_from_candidates(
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

pub fn resolve_sidecar_entry(app: &AppHandle) -> Result<PathBuf, String> {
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

fn spawn_node_sidecar(entry: &Path) -> Result<SpawnedSidecar, String> {
    let node_bin = std::env::var("ONEDOC_NODE_PATH").unwrap_or_else(|_| "node".to_string());

    let mut cmd = Command::new(&node_bin);
    cmd.arg(entry)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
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
    async fn start_serialized<F, Fut>(&self, spawn_fn: F) -> Result<StartSerializedOutcome, String>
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

    fn spawn_io_readers(
        &self,
        app: &AppHandle,
        instance_id: u64,
        stdout: ChildStdout,
        stderr: ChildStderr,
    ) {
        // Stdout JSON-Line reader (tags EVERY event with monotonic instanceId)
        let app_stdout = app.clone();
        let inner_stdout = self.inner.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            let mut read_err: Option<String> = None;
            loop {
                match lines.next_line().await {
                    Ok(Some(line)) => {
                        let trimmed = line.trim();
                        if trimmed.is_empty() {
                            continue;
                        }
                        match serde_json::from_str::<serde_json::Value>(trimmed) {
                            Ok(mut val) => {
                                let ev_type = val
                                    .get("type")
                                    .and_then(|t| t.as_str())
                                    .unwrap_or("")
                                    .to_string();
                                tag_sidecar_event_instance_id(&mut val, instance_id);
                                if ev_type == "tool_call_request" {
                                    emit_sidecar_event(
                                        &app_stdout,
                                        &inner_stdout,
                                        instance_id,
                                        "pi-tool-request",
                                        val,
                                    )
                                    .await;
                                } else {
                                    emit_sidecar_event(
                                        &app_stdout,
                                        &inner_stdout,
                                        instance_id,
                                        "pi-agent-event",
                                        val,
                                    )
                                    .await;
                                }
                            }
                            Err(err) => {
                                let mut g = inner_stdout.lock().await;
                                if g.instance_id == instance_id {
                                    g.last_error = Some(format!("解析 Sidecar 输出失败: {err}"));
                                }
                            }
                        }
                    }
                    Ok(None) => break,
                    Err(err) => {
                        read_err = Some(err.to_string());
                        break;
                    }
                }
            }

            let exit_event = {
                let mut g = inner_stdout.lock().await;
                let reason = if let Some(err) = read_err {
                    format!("Sidecar stdout 读取异常: {err}")
                } else if g.instance_id == instance_id {
                    match g.child.as_mut().and_then(|c| c.try_wait().ok().flatten()) {
                        Some(status) => format!("Sidecar 进程已退出 ({status})"),
                        None => "Sidecar stdout EOF（连接已断开）".to_string(),
                    }
                } else {
                    "Sidecar stdout EOF（连接已断开）".to_string()
                };
                g.mark_instance_exited(instance_id, reason)
            };

            if let Some(ev) = exit_event {
                emit_sidecar_event(
                    &app_stdout,
                    &inner_stdout,
                    ev.instance_id,
                    "pi-sidecar-exit",
                    ev,
                )
                .await;
            }
        });

        // Stderr diagnostics reader
        let inner_stderr = self.inner.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let trimmed = line.trim();
                if !trimmed.is_empty() {
                    let mut g = inner_stderr.lock().await;
                    if g.instance_id == instance_id {
                        g.last_error = Some(trimmed.to_string());
                    }
                }
            }
        });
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

    async fn resolve_send_target<F, Fut>(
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

    pub async fn stop(&self) -> Result<(), String> {
        self.stop_with_options(DEFAULT_STOP_WAIT_TIMEOUT, |child| child.start_kill())
            .await
    }

    async fn stop_with_options<K>(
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

#[tauri::command]
pub async fn pi_sidecar_status(
    manager: State<'_, PiSidecarManager>,
) -> Result<PiSidecarStatus, String> {
    Ok(manager.status().await)
}

#[tauri::command]
pub async fn pi_start_sidecar(
    app: AppHandle,
    manager: State<'_, PiSidecarManager>,
) -> Result<PiSidecarStatus, String> {
    manager.start(&app).await
}

#[tauri::command]
pub async fn pi_send_command(
    app: AppHandle,
    manager: State<'_, PiSidecarManager>,
    command_json: String,
    expected_instance_id: Option<u64>,
) -> Result<u64, String> {
    manager
        .send_command(&app, command_json, expected_instance_id)
        .await
}

#[tauri::command]
pub async fn pi_stop_sidecar(manager: State<'_, PiSidecarManager>) -> Result<(), String> {
    manager.stop().await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TempTestDir;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn test_resolve_sidecar_entry_from_repo_and_src_tauri() {
        let tmp = TempTestDir::new("onedoc_sidecar_resolve_test");
        let entry = tmp
            .path()
            .join("agent-sidecar")
            .join("dist")
            .join("server.js");
        std::fs::create_dir_all(entry.parent().unwrap()).unwrap();
        std::fs::write(&entry, "// test").unwrap();

        let src_tauri_dir = tmp.path().join("src-tauri");
        std::fs::create_dir_all(&src_tauri_dir).unwrap();

        let found_from_root = resolve_sidecar_entry_from_candidates(Some(tmp.path()), None, None);
        assert_eq!(found_from_root.as_deref(), Some(entry.as_path()));

        let found_from_tauri =
            resolve_sidecar_entry_from_candidates(Some(&src_tauri_dir), None, None);
        assert_eq!(found_from_tauri.as_deref(), Some(entry.as_path()));
    }

    #[test]
    fn test_tag_sidecar_event_instance_id_covers_tool_and_agent_events() {
        let mut tool_req = serde_json::json!({
            "type": "tool_call_request",
            "callId": "call-1",
            "name": "od_tree",
            "args": {}
        });
        tag_sidecar_event_instance_id(&mut tool_req, 7);
        assert_eq!(tool_req.get("instanceId").and_then(|v| v.as_u64()), Some(7));
        assert_eq!(
            tool_req.get("sidecarInstanceId").and_then(|v| v.as_u64()),
            Some(7)
        );

        let mut agent_ev = serde_json::json!({
            "type": "state",
            "sessionId": "sess-1"
        });
        tag_sidecar_event_instance_id(&mut agent_ev, 9);
        assert_eq!(agent_ev.get("instanceId").and_then(|v| v.as_u64()), Some(9));
        assert_eq!(
            agent_ev.get("sidecarInstanceId").and_then(|v| v.as_u64()),
            Some(9)
        );
    }

    #[test]
    fn test_sidecar_instance_id_monotonic_and_exit_event_isolation() {
        let mut inner = SidecarInner::default();

        let id1 = inner.begin_instance("/tmp/server.js".to_string());
        assert_eq!(id1, 1);
        assert!(inner.running);

        inner.last_error = Some("stderr diagnostic".to_string());
        let ev1 = inner.mark_instance_exited(id1, "stdout EOF".to_string());
        assert_eq!(
            ev1,
            Some(PiSidecarExitEvent {
                instance_id: 1,
                reason: "stdout EOF".to_string(),
                last_error: Some("stderr diagnostic".to_string()),
            })
        );
        assert!(!inner.running);

        // Duplicate EOF for the same instance must NOT emit twice
        assert_eq!(
            inner.mark_instance_exited(id1, "duplicate EOF".to_string()),
            None
        );

        // Restart allocates strictly higher instance_id and clears stale error
        let id2 = inner.begin_instance("/tmp/server.js".to_string());
        assert_eq!(id2, 2);
        assert!(inner.running);
        assert_eq!(inner.last_error, None);

        // Late exit notification from older instance 1 must NOT clobber running instance 2
        assert_eq!(
            inner.mark_instance_exited(id1, "late EOF".to_string()),
            None
        );
        assert!(inner.running);
        assert_eq!(inner.instance_id, 2);

        // Exit for instance 2 emits cleanly and clears running state
        let ev2 = inner.mark_instance_exited(id2, "process exited".to_string());
        assert_eq!(
            ev2,
            Some(PiSidecarExitEvent {
                instance_id: 2,
                reason: "process exited".to_string(),
                last_error: None,
            })
        );
        assert!(!inner.running);
    }

    #[tokio::test]
    async fn test_concurrent_start_serialized_without_clobbering_child() {
        let manager = PiSidecarManager::default();
        let spawn_count = Arc::new(AtomicUsize::new(0));

        let mut handles = Vec::new();
        for _ in 0..4 {
            let mgr = manager.clone();
            let counter = spawn_count.clone();
            handles.push(tokio::spawn(async move {
                mgr.start_serialized(move || async move {
                    counter.fetch_add(1, Ordering::SeqCst);
                    // Simulate slow process startup to force contention on lifecycle_lock
                    tokio::time::sleep(std::time::Duration::from_millis(40)).await;
                    let node_bin =
                        std::env::var("ONEDOC_NODE_PATH").unwrap_or_else(|_| "node".to_string());
                    let mut cmd = Command::new(&node_bin);
                    cmd.arg("-e")
                        .arg("setTimeout(() => {}, 10000)")
                        .stdin(Stdio::piped())
                        .stdout(Stdio::piped())
                        .stderr(Stdio::piped())
                        .kill_on_drop(true);
                    let mut child = cmd.spawn().map_err(|e| format!("spawn node failed: {e}"))?;
                    let stdin = child.stdin.take().ok_or_else(|| "no stdin".to_string())?;
                    let stdout = child.stdout.take().ok_or_else(|| "no stdout".to_string())?;
                    let stderr = child.stderr.take().ok_or_else(|| "no stderr".to_string())?;
                    Ok(SpawnedSidecar {
                        child,
                        stdin,
                        stdout,
                        stderr,
                        entry_path: "/mock/server.js".to_string(),
                    })
                })
                .await
            }));
        }

        let mut started_io_count = 0usize;
        for h in handles {
            let outcome = h.await.unwrap().unwrap();
            assert!(outcome.status.running);
            assert_eq!(outcome.status.instance_id, 1);
            if outcome.io_handles.is_some() {
                started_io_count += 1;
            }
        }

        assert_eq!(
            spawn_count.load(Ordering::SeqCst),
            1,
            "Concurrent start calls must spawn exactly one child process"
        );
        assert_eq!(started_io_count, 1);

        manager.stop().await.unwrap();
        let final_status = manager.status().await;
        assert!(!final_status.running);
    }

    fn spawn_mock_node(script: &str) -> Result<SpawnedSidecar, String> {
        let node_bin = std::env::var("ONEDOC_NODE_PATH").unwrap_or_else(|_| "node".to_string());
        let mut cmd = Command::new(&node_bin);
        cmd.arg("-e")
            .arg(script)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let mut child = cmd.spawn().map_err(|e| format!("spawn node failed: {e}"))?;
        let stdin = child.stdin.take().ok_or_else(|| "no stdin".to_string())?;
        let stdout = child.stdout.take().ok_or_else(|| "no stdout".to_string())?;
        let stderr = child.stderr.take().ok_or_else(|| "no stderr".to_string())?;
        Ok(SpawnedSidecar {
            child,
            stdin,
            stdout,
            stderr,
            entry_path: "/mock/server.js".to_string(),
        })
    }

    #[tokio::test]
    async fn test_expected_instance_id_rejects_exited_and_mismatched_without_auto_restart() {
        let manager = PiSidecarManager::default();
        let spawn_count = Arc::new(AtomicUsize::new(0));

        // 1. Start instance #1 that stays alive reading stdin and echoing to stdout.
        let c1 = spawn_count.clone();
        let out1 = manager
            .start_serialized(move || async move {
                c1.fetch_add(1, Ordering::SeqCst);
                spawn_mock_node(
                    "process.stdin.on('data', d => process.stdout.write(d)); setTimeout(() => {}, 10000);",
                )
            })
            .await
            .unwrap();
        assert_eq!(out1.status.instance_id, 1);
        assert_eq!(spawn_count.load(Ordering::SeqCst), 1);

        // Matching expected_instance_id = Some(1) succeeds without spawning.
        let c_unused = spawn_count.clone();
        let ok_res = manager
            .resolve_send_target(Some(1), move || async move {
                c_unused.fetch_add(1, Ordering::SeqCst);
                spawn_mock_node("setTimeout(() => {}, 10000)")
            })
            .await;
        let target1 = ok_res.target.expect("matching instance #1 must succeed");
        assert_eq!(target1.instance_id, 1);
        assert_eq!(spawn_count.load(Ordering::SeqCst), 1);

        // Mismatched expected_instance_id = Some(2) fails BEFORE writing and NEVER spawns.
        let c_mismatch = spawn_count.clone();
        let mismatch_res = manager
            .resolve_send_target(Some(2), move || async move {
                c_mismatch.fetch_add(1, Ordering::SeqCst);
                spawn_mock_node("setTimeout(() => {}, 10000)")
            })
            .await;
        let mismatch_err = mismatch_res
            .target
            .err()
            .expect("mismatched instance must fail");
        assert!(
            mismatch_err.contains("[SIDECAR_INSTANCE_MISMATCH]"),
            "unexpected error: {mismatch_err}"
        );
        assert_eq!(
            spawn_count.load(Ordering::SeqCst),
            1,
            "expected_instance_id mismatch must NEVER trigger auto-restart"
        );

        // 2. Stop instance #1 -> expected_instance_id = Some(1) must reject WITHOUT auto-restarting!
        manager.stop().await.unwrap();
        let c_after_stop = spawn_count.clone();
        let exited_res = manager
            .resolve_send_target(Some(1), move || async move {
                c_after_stop.fetch_add(1, Ordering::SeqCst);
                spawn_mock_node("setTimeout(() => {}, 10000)")
            })
            .await;
        let exited_err = exited_res
            .target
            .err()
            .expect("exited instance #1 must fail");
        assert!(
            exited_err.contains("[SIDECAR_INSTANCE_MISMATCH]"),
            "unexpected error: {exited_err}"
        );
        assert_eq!(
            spawn_count.load(Ordering::SeqCst),
            1,
            "exited expected_instance_id must NEVER trigger auto-restart"
        );

        // 3. Start instance #2 -> expected_instance_id = Some(1) must STILL fail and NEVER write to #2!
        let c2 = spawn_count.clone();
        let out2 = manager
            .start_serialized(move || async move {
                c2.fetch_add(1, Ordering::SeqCst);
                spawn_mock_node("setTimeout(() => {}, 10000)")
            })
            .await
            .unwrap();
        assert_eq!(out2.status.instance_id, 2);

        let c_stale = spawn_count.clone();
        let stale_res = manager
            .resolve_send_target(Some(1), move || async move {
                c_stale.fetch_add(1, Ordering::SeqCst);
                spawn_mock_node("setTimeout(() => {}, 10000)")
            })
            .await;
        let stale_err = stale_res
            .target
            .err()
            .expect("stale instance #1 must fail when #2 is active");
        assert!(stale_err.contains("[SIDECAR_INSTANCE_MISMATCH]"));
        assert_eq!(spawn_count.load(Ordering::SeqCst), 2);

        manager.stop().await.unwrap();
    }

    #[test]
    fn test_emitted_exit_instances_bounded_and_deduplicates_evicted_ids() {
        let mut inner = SidecarInner::default();
        for i in 1..=100u64 {
            let id = inner.begin_instance("/tmp/server.js".to_string());
            assert_eq!(id, i);
            let ev = inner.mark_instance_exited(id, format!("exit {i}"));
            assert!(ev.is_some());
            assert!(inner.emitted_exit_instances.len() <= MAX_TRACKED_EXITED_INSTANCES);
        }
        // Evicted old IDs must still be deduplicated via watermark
        assert_eq!(
            inner.mark_instance_exited(1, "duplicate evicted".to_string()),
            None
        );
        assert_eq!(
            inner.mark_instance_exited(30, "duplicate evicted".to_string()),
            None
        );
        // Recent retained IDs must also be deduplicated
        assert_eq!(
            inner.mark_instance_exited(100, "duplicate recent".to_string()),
            None
        );
        // Next monotonic ID succeeds cleanly
        let id101 = inner.begin_instance("/tmp/server.js".to_string());
        assert_eq!(id101, 101);
        assert!(inner
            .mark_instance_exited(id101, "exit 101".to_string())
            .is_some());
    }

    #[tokio::test]
    async fn test_stop_distinguishes_already_exited_child_without_error() {
        let manager = PiSidecarManager::default();
        let out = manager
            .start_serialized(|| async { spawn_mock_node("process.exit(0)") })
            .await
            .unwrap();
        assert_eq!(out.status.instance_id, 1);
        tokio::time::sleep(std::time::Duration::from_millis(120)).await;

        manager.stop().await.unwrap();
        let status = manager.status().await;
        assert!(!status.running);
        assert_eq!(
            status.last_error, None,
            "Stopping an already-exited child must NOT record a stop failure"
        );
    }

    #[tokio::test]
    async fn test_stop_returns_err_bounded_and_preserves_live_child_on_kill_failure() {
        let manager = PiSidecarManager::default();
        let out = manager
            .start_serialized(|| async { spawn_mock_node("setTimeout(() => {}, 30000)") })
            .await
            .unwrap();
        assert_eq!(out.status.instance_id, 1);

        let started = std::time::Instant::now();
        let res = manager
            .stop_with_options(std::time::Duration::from_millis(80), |_child| {
                Err(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    "simulated start_kill EPERM",
                ))
            })
            .await;
        let elapsed = started.elapsed();

        let err = res.expect_err("stop() must return Err when kill fails and child stays alive");
        assert!(
            err.contains("[SIDECAR_STOP_FAILED]"),
            "expected [SIDECAR_STOP_FAILED] marker, got: {err}"
        );
        assert!(
            elapsed < std::time::Duration::from_millis(1000),
            "stop() must return promptly without unbounded child.wait().await (took {elapsed:?})"
        );

        // lifecycle_lock MUST be released immediately (no deadlock!)
        assert!(
            manager.lifecycle_lock.try_lock().is_ok(),
            "lifecycle_lock must be immediately acquirable after failed stop()"
        );

        // Live child handle & running=true MUST be preserved
        {
            let guard = manager.inner.lock().await;
            assert!(
                guard.child.is_some(),
                "live child handle must be put back into inner.child"
            );
            assert!(
                guard.stdin.is_some(),
                "live stdin handle must be preserved alongside live child"
            );
        }
        let status = manager.status().await;
        assert!(
            status.running,
            "running must remain true while child is still alive"
        );
        assert!(
            status
                .last_error
                .as_deref()
                .unwrap_or("")
                .contains("[SIDECAR_STOP_FAILED]"),
            "last_error must record stop failure, got: {:?}",
            status.last_error
        );

        // Real stop() must subsequently succeed and cleanly reap the surviving process
        manager.stop().await.unwrap();
        let final_status = manager.status().await;
        assert!(!final_status.running);
    }

    #[tokio::test]
    async fn test_stop_returns_err_bounded_and_preserves_live_child_on_wait_timeout() {
        let manager = PiSidecarManager::default();
        let out = manager
            .start_serialized(|| async { spawn_mock_node("setTimeout(() => {}, 30000)") })
            .await
            .unwrap();
        assert_eq!(out.status.instance_id, 1);

        let started = std::time::Instant::now();
        // Simulate a kill call that returns Ok(()) while the child refuses to exit within timeout
        let res = manager
            .stop_with_options(std::time::Duration::from_millis(60), |_child| Ok(()))
            .await;
        let elapsed = started.elapsed();

        let err =
            res.expect_err("stop() must return Err when bounded wait times out on live child");
        assert!(
            err.contains("[SIDECAR_STOP_FAILED]"),
            "expected [SIDECAR_STOP_FAILED] marker, got: {err}"
        );
        assert!(
            elapsed >= std::time::Duration::from_millis(45)
                && elapsed < std::time::Duration::from_millis(1500),
            "stop() wait must be bounded around configured timeout (took {elapsed:?})"
        );

        // lifecycle_lock MUST be released immediately (no deadlock!)
        assert!(
            manager.lifecycle_lock.try_lock().is_ok(),
            "lifecycle_lock must be immediately acquirable after timed-out stop()"
        );

        {
            let guard = manager.inner.lock().await;
            assert!(
                guard.child.is_some(),
                "surviving child handle must be restored after bounded wait timeout"
            );
        }
        let status = manager.status().await;
        assert!(status.running);
        assert!(status
            .last_error
            .as_deref()
            .unwrap_or("")
            .contains("[SIDECAR_STOP_FAILED]"));

        // Clean up the surviving child via real stop()
        manager.stop().await.unwrap();
        let final_status = manager.status().await;
        assert!(!final_status.running);
    }
}
