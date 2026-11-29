use super::{PiSidecarManager, SidecarInner};
use serde::Serialize;
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{ChildStderr, ChildStdout};
use tokio::sync::Mutex;
pub(super) fn tag_sidecar_event_instance_id(val: &mut serde_json::Value, instance_id: u64) {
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

pub(super) async fn emit_sidecar_event<S: Serialize + Clone>(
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

impl PiSidecarManager {
    pub(super) fn spawn_io_readers(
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
}
