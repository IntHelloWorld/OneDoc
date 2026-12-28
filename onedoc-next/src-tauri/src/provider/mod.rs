mod protocol;
#[cfg(windows)]
mod worker;

use serde::Deserialize;
use std::collections::VecDeque;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, LazyLock, Mutex,
};
use std::time::Duration;
use tauri::ipc::{InvokeBody, Request};

// Only these constants cross the error boundary. In particular, do not
// serialize parser, network, subprocess, join or provider diagnostics.
const INPUT: &str = "MODEL_INPUT";
const BUSY: &str = "MODEL_BUSY";
const CANCELLED: &str = "MODEL_CANCELLED";
const TIMEOUT: &str = "MODEL_TIMEOUT";
const CONNECTION: &str = "MODEL_CONNECTION";
const AUTH: &str = "MODEL_AUTH";
const RATE_LIMIT: &str = "MODEL_RATE_LIMIT";
const HTTP: &str = "MODEL_HTTP";
const RESPONSE: &str = "MODEL_RESPONSE";
const CREDENTIAL: &str = "MODEL_CREDENTIAL";
const MAX_RESPONSE: usize = 1024 * 1024;
const TIME_LIMIT: Duration = Duration::from_secs(90);
type Outcome<T> = Result<T, &'static str>;

struct Active {
    id: String,
    cancelled: Arc<AtomicBool>,
}

// A synchronous cancellation can overtake a queued async invocation. Retain
// IDs only, bounded even when an invocation never arrives. A separate history
// of resolved tickets distinguishes late cancellation from early cancellation.
const RECENT: usize = 64;

#[derive(Default)]
struct Requests {
    active: Option<Active>,
    pending: VecDeque<String>,
    finished: VecDeque<String>,
}

fn remember(ids: &mut VecDeque<String>, id: String) {
    if ids.len() == RECENT {
        ids.pop_front();
    }
    ids.push_back(id);
}

#[derive(Default)]
struct Session(Mutex<Requests>);
static SESSION: LazyLock<Session> = LazyLock::new(Session::default);

struct Ticket<'a> {
    owner: &'a Session,
    cancelled: Arc<AtomicBool>,
}

impl Session {
    fn reserve(&self, id: &str) -> Outcome<Ticket<'_>> {
        let mut requests = self.0.lock().map_err(|_| CONNECTION)?;
        if let Some(index) = requests.pending.iter().position(|queued| queued == id) {
            requests.pending.remove(index);
            remember(&mut requests.finished, id.to_owned());
            return Err(CANCELLED);
        }
        if requests.active.is_some() {
            return Err(BUSY);
        }
        requests.finished.retain(|finished| finished != id);
        let cancelled = Arc::new(AtomicBool::new(false));
        requests.active = Some(Active {
            id: id.to_owned(),
            cancelled: cancelled.clone(),
        });
        Ok(Ticket {
            owner: self,
            cancelled,
        })
    }

    fn cancel(&self, id: &str) -> Outcome<bool> {
        let mut requests = self.0.lock().map_err(|_| CONNECTION)?;
        if let Some(active) = requests.active.as_ref().filter(|active| active.id == id) {
            active.cancelled.store(true, Ordering::Release);
        } else if requests.finished.iter().any(|finished| finished == id) {
            return Ok(false);
        } else if !requests.pending.iter().any(|queued| queued == id) {
            remember(&mut requests.pending, id.to_owned());
        }
        Ok(true)
    }
}

impl Drop for Ticket<'_> {
    fn drop(&mut self) {
        let mut requests = self.owner.0.lock().unwrap_or_else(|e| e.into_inner());
        let active = requests
            .active
            .take()
            .expect("ticket owns the active request");
        remember(&mut requests.finished, active.id);
    }
}

impl Ticket<'_> {
    fn complete(self, input: protocol::Input, limit: Duration) -> Outcome<String> {
        let cancelled = self.cancelled.clone();
        let result = self.send(input, limit);
        // Release while holding the same lock used by cancel(), then take a
        // final reading. A successful cancellation always wins this race.
        drop(self);
        if cancelled.load(Ordering::Acquire) {
            Err(CANCELLED)
        } else {
            result
        }
    }

    fn send(&self, input: protocol::Input, limit: Duration) -> Outcome<String> {
        let request = input.prepare()?;
        if self.cancelled.load(Ordering::Acquire) {
            return Err(CANCELLED);
        }
        #[cfg(windows)]
        {
            let bytes = worker::post(&request, &self.cancelled, limit)?;
            protocol::content(&bytes, request.api_key.as_deref())
        }
        #[cfg(not(windows))]
        {
            let _ = (request, limit);
            Err(CONNECTION)
        }
    }
}

#[tauri::command]
pub async fn model_complete(request: Request<'_>) -> Result<String, &'static str> {
    let InvokeBody::Json(value) = request.body() else {
        return Err(INPUT);
    };
    let input = protocol::parse(value)?;
    let ticket = SESSION.reserve(&input.request_id)?;
    tauri::async_runtime::spawn_blocking(move || ticket.complete(input, TIME_LIMIT))
        .await
        .map_err(|_| CONNECTION)?
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Cancellation {
    request_id: String,
}

#[tauri::command]
pub fn cancel_model(request: Request<'_>) -> Result<bool, &'static str> {
    let InvokeBody::Json(value) = request.body() else {
        return Err(INPUT);
    };
    if !value.is_object() {
        return Err(INPUT);
    }
    let cancellation = Cancellation::deserialize(value).map_err(|_| INPUT)?;
    protocol::check_id(&cancellation.request_id)?;
    SESSION.cancel(&cancellation.request_id)
}

#[cfg(test)]
mod tests;
