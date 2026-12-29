mod correlation;
mod process;
mod protocol;

use crate::workspace::arguments;
use correlation::Correlation;
use process::{Binding, Process};
use protocol::{Command, Event};
use serde::{Deserialize, Serialize};
use std::io::{BufReader, Write};
use std::process::ChildStdout;
use std::sync::{Arc, Mutex, Weak};
use tauri::{ipc::Request, AppHandle, Emitter, State};
use uuid::Uuid;

type Outcome<T> = Result<T, PiCode>;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum PiCode {
    NoKey,
    Profile,
    Node,
    Entry,
    Exit,
    Protocol,
    Busy,
    Stale,
    Timeout,
    Network,
    Denied,
    Limit,
    Echo,
    Provider,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    base_url: String,
    model: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Started {
    instance_id: String,
    #[serde(flatten)]
    profile: Profile,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Exit {
    instance_id: String,
    code: PiCode,
}

enum Notice {
    Event(Event),
    Exit(Exit),
}

type Sink = Box<dyn Fn(Notice) -> Outcome<()> + Send>;

fn desktop(app: AppHandle) -> Sink {
    Box::new(move |notice| {
        match notice {
            Notice::Event(event) => app.emit("next-pi-event", event),
            Notice::Exit(exit) => app.emit("next-pi-exit", exit),
        }
        .map_err(|_| PiCode::Exit)
    })
}

struct Live {
    instance_id: String,
    process: Process,
    correlation: Correlation,
}

#[derive(Default)]
struct Lifecycle {
    live: Option<Live>,
    closing: bool,
}

impl Lifecycle {
    fn active(&mut self, instance: &str) -> Outcome<&mut Live> {
        self.live
            .as_mut()
            .filter(|live| live.instance_id == instance)
            .ok_or(PiCode::Stale)
    }

    fn retire(&mut self) -> Outcome<()> {
        if let Some(live) = self.live.take() {
            live.process.stop()?;
        }
        Ok(())
    }
}

pub struct Supervisor {
    binding: Outcome<Binding>,
    lifecycle: Mutex<Lifecycle>,
}

impl Supervisor {
    pub fn capture() -> Arc<Self> {
        Arc::new(Self {
            binding: Binding::capture(),
            lifecycle: Mutex::default(),
        })
    }

    fn binding(&self) -> Outcome<&Binding> {
        self.binding.as_ref().map_err(|code| *code)
    }

    fn start(
        self: &Arc<Self>,
        spawn: impl FnOnce(&Binding, &str) -> Outcome<(Process, ChildStdout)>,
        sink: Sink,
    ) -> Outcome<Started> {
        let binding = self.binding()?;
        let profile = binding.profile.clone();
        // One lock covers process inspection, spawn, installation and retirement.
        // A reader cannot inspect a partially installed child or clear a successor.
        let mut state = self.lifecycle.lock().map_err(|_| PiCode::Exit)?;
        if state.closing {
            return Err(PiCode::Exit);
        }
        if let Some(live) = state.live.as_mut() {
            if live
                .process
                .child
                .try_wait()
                .map_err(|_| PiCode::Exit)?
                .is_none()
            {
                return Ok(Started {
                    instance_id: live.instance_id.clone(),
                    profile,
                });
            }
            state.retire()?;
        }

        let instance_id = Uuid::new_v4().simple().to_string();
        let (process, output) = spawn(binding, &instance_id)?;
        state.live = Some(Live {
            instance_id: instance_id.clone(),
            process,
            correlation: Correlation::default(),
        });
        let owner = Arc::downgrade(self);
        let id = instance_id.clone();
        if std::thread::Builder::new()
            .name("next-pi-reader".into())
            .spawn(move || Self::read(owner, id, output, sink))
            .is_err()
        {
            state.retire()?;
            return Err(PiCode::Exit);
        }
        Ok(Started {
            instance_id,
            profile,
        })
    }

    fn send(&self, instance: &str, json: &str) -> Outcome<()> {
        let command = Command::parse(instance, json)?;
        let line = command.line()?;
        let input = self
            .lifecycle
            .lock()
            .map_err(|_| PiCode::Exit)?
            .active(instance)?
            .process
            .input
            .clone();
        // Never block shutdown or cancellation on a stalled pipe. Serialize
        // writers per instance and recheck identity after waiting for the writer.
        let mut writer = input.lock().map_err(|_| PiCode::Exit)?;
        self.lifecycle
            .lock()
            .map_err(|_| PiCode::Exit)?
            .active(instance)?
            .correlation
            .reserve(command)?;
        if writer
            .write_all(&line)
            .and_then(|()| writer.flush())
            .is_err()
        {
            self.retire_if_current(instance)?;
            return Err(PiCode::Exit);
        }
        Ok(())
    }

    fn accept(&self, instance: &str, event: &mut Event) -> Outcome<()> {
        self.binding()?.check_content(event)?;
        self.lifecycle
            .lock()
            .map_err(|_| PiCode::Exit)?
            .active(instance)?
            .correlation
            .accept(instance, event)
    }

    // Only the owning reader publishes an exit, once. A stale reader still
    // reports its own instance to settle obsolete calls without touching a new one.
    fn read(owner: Weak<Self>, instance_id: String, output: ChildStdout, sink: Sink) {
        let mut reader = BufReader::new(output);
        let mut code = loop {
            let mut event = match protocol::read_event(&mut reader) {
                Ok(event) => event,
                Err(code) => break code,
            };
            let Some(supervisor) = owner.upgrade() else {
                return;
            };
            if let Err(code) = supervisor.accept(&instance_id, &mut event) {
                break code;
            }
            if let Err(code) = sink(Notice::Event(event)) {
                break code;
            }
        };
        let Some(supervisor) = owner.upgrade() else {
            return;
        };
        if supervisor.retire_if_current(&instance_id).is_err() || code == PiCode::Stale {
            code = PiCode::Exit;
        }
        if sink(Notice::Exit(Exit { instance_id, code })).is_err() {
            eprintln!("[next-pi-exit] EXIT");
        }
    }

    fn retire_if_current(&self, instance: &str) -> Outcome<()> {
        let mut state = self.lifecycle.lock().map_err(|_| PiCode::Exit)?;
        if state
            .live
            .as_ref()
            .is_some_and(|live| live.instance_id == instance)
        {
            state.retire()?;
        }
        Ok(())
    }

    fn stop(&self, instance: &str) -> Outcome<()> {
        let mut state = self.lifecycle.lock().map_err(|_| PiCode::Exit)?;
        if !crate::storage::generated_id(instance, "") {
            return Err(PiCode::Protocol);
        }
        if state.live.is_some() {
            state.active(instance)?;
        }
        state.retire()
    }

    pub fn shutdown(&self) -> Outcome<()> {
        let mut state = self.lifecycle.lock().map_err(|_| PiCode::Exit)?;
        state.closing = true;
        state.retire()
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Empty {}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SendArgs {
    instance_id: String,
    command: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct StopArgs {
    instance_id: String,
}

#[tauri::command]
pub fn pi_profile(request: Request<'_>, state: State<'_, Arc<Supervisor>>) -> Outcome<Profile> {
    arguments::<Empty>(request).map_err(|_| PiCode::Protocol)?;
    Ok(state.binding()?.profile.clone())
}

#[tauri::command]
pub async fn pi_start(
    request: Request<'_>,
    app: AppHandle,
    state: State<'_, Arc<Supervisor>>,
) -> Outcome<Started> {
    arguments::<Empty>(request).map_err(|_| PiCode::Protocol)?;
    let supervisor = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || supervisor.start(Process::start, desktop(app)))
        .await
        .map_err(|_| PiCode::Exit)?
}

#[tauri::command]
pub async fn pi_send(request: Request<'_>, state: State<'_, Arc<Supervisor>>) -> Outcome<()> {
    let args = arguments::<SendArgs>(request).map_err(|_| PiCode::Protocol)?;
    let supervisor = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || supervisor.send(&args.instance_id, &args.command))
        .await
        .map_err(|_| PiCode::Exit)?
}

#[tauri::command]
pub async fn pi_stop(request: Request<'_>, state: State<'_, Arc<Supervisor>>) -> Outcome<()> {
    let args = arguments::<StopArgs>(request).map_err(|_| PiCode::Protocol)?;
    let supervisor = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || supervisor.stop(&args.instance_id))
        .await
        .map_err(|_| PiCode::Exit)?
}

#[cfg(test)]
mod tests;
