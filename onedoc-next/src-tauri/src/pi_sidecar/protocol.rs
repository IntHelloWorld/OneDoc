use super::{Outcome, PiCode};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::io::{BufRead, Read};
use uuid::{Uuid, Variant, Version};

pub(super) const FRAME_LIMIT: usize = 512 * 1024;
const MAX_PENDING: usize = 8;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Kind {
    Configure,
    Check,
    Abort,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Command {
    #[serde(rename = "type")]
    kind: Kind,
    instance_id: String,
    request_id: String,
    revision: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    run_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum StopReason {
    Stop,
    Length,
    Aborted,
    Error,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(
    deny_unknown_fields,
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub(super) enum Event {
    Ack {
        instance_id: String,
        request_id: String,
        command: Kind,
        revision: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        run_id: Option<String>,
    },
    Error {
        instance_id: String,
        request_id: String,
        code: PiCode,
    },
    AgentEnd {
        instance_id: String,
        run_id: String,
        revision: u64,
        stop_reason: StopReason,
        had_tool_error: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        code: Option<PiCode>,
    },
}

// Keep nulls, positional records and Serde's object representation of unit
// variants out of this flat wire format. Re-read the original bytes with the
// typed schema so duplicate members cannot disappear into a JSON map.
fn decode<T: DeserializeOwned>(frame: &[u8]) -> Outcome<T> {
    if frame.len() > FRAME_LIMIT {
        return Err(PiCode::Limit);
    }
    if frame.contains(&b'\n') || frame.contains(&b'\r') {
        return Err(PiCode::Protocol);
    }
    let value: serde_json::Value = serde_json::from_slice(frame).map_err(|_| PiCode::Protocol)?;
    if !value.as_object().is_some_and(|fields| {
        fields
            .values()
            .all(|v| v.is_string() || v.is_boolean() || v.is_u64())
    }) {
        return Err(PiCode::Protocol);
    }
    serde_json::from_slice(frame).map_err(|_| PiCode::Protocol)
}

fn uuid_v4(s: &str) -> bool {
    Uuid::parse_str(s).is_ok_and(|uuid| {
        uuid.get_version() == Some(Version::Random)
            && uuid.get_variant() == Variant::RFC4122
            && uuid.hyphenated().to_string() == s
    })
}

impl Command {
    pub(super) fn parse(instance_id: &str, json: &str) -> Outcome<Self> {
        let command: Self = decode(json.as_bytes())?;
        if !crate::storage::generated_id(&command.instance_id, "")
            || !uuid_v4(&command.request_id)
            || !(1..=9_007_199_254_740_991).contains(&command.revision)
            || match command.kind {
                Kind::Configure => command.run_id.is_some(),
                Kind::Check | Kind::Abort => !command.run_id.as_deref().is_some_and(uuid_v4),
            }
        {
            return Err(PiCode::Protocol);
        }
        if command.instance_id != instance_id {
            return Err(PiCode::Stale);
        }
        Ok(command)
    }

    pub(super) fn line(&self) -> Outcome<Vec<u8>> {
        let mut line = serde_json::to_vec(self).map_err(|_| PiCode::Protocol)?;
        line.push(b'\n');
        Ok(line)
    }
}

pub(super) fn read_event(reader: &mut impl BufRead) -> Outcome<Event> {
    let mut frame = Vec::new();
    let count = reader
        .take((FRAME_LIMIT + 1) as u64)
        .read_until(b'\n', &mut frame)
        .map_err(|_| PiCode::Exit)?;
    if count == 0 {
        return Err(PiCode::Exit);
    }
    if frame.pop() != Some(b'\n') {
        return Err(if count > FRAME_LIMIT {
            PiCode::Limit
        } else {
            PiCode::Protocol
        });
    }
    decode(&frame)
}

// An event can only return identifiers already sent by this host to this
// instance. Only a matching check acknowledgement opens a terminal-event slot.
#[derive(Default)]
pub(super) struct Correlation {
    pending: Vec<Command>,
    running: Option<(String, u64)>,
}

impl Correlation {
    pub(super) fn reserve(&mut self, command: Command) -> Outcome<()> {
        if self.pending.len() == MAX_PENDING {
            return Err(PiCode::Busy);
        }
        if self
            .pending
            .iter()
            .any(|p| p.request_id == command.request_id)
        {
            return Err(PiCode::Stale);
        }
        self.pending.push(command);
        Ok(())
    }

    fn take(&mut self, instance_id: &str, request_id: &str) -> Outcome<Command> {
        let index = self
            .pending
            .iter()
            .position(|p| p.instance_id == instance_id && p.request_id == request_id)
            .ok_or(PiCode::Protocol)?;
        Ok(self.pending.swap_remove(index))
    }

    pub(super) fn accept(&mut self, instance: &str, event: &Event) -> Outcome<()> {
        match event {
            Event::Ack {
                instance_id,
                request_id,
                command,
                revision,
                run_id,
            } => {
                let pending = self.take(instance_id, request_id)?;
                if *command != pending.kind
                    || *revision != pending.revision
                    || *run_id != pending.run_id
                {
                    return Err(PiCode::Protocol);
                }
                if *command == Kind::Check {
                    if self.running.is_some() {
                        return Err(PiCode::Protocol);
                    }
                    self.running = Some((pending.run_id.ok_or(PiCode::Protocol)?, *revision));
                }
            }
            Event::Error {
                instance_id,
                request_id,
                ..
            } => {
                self.take(instance_id, request_id)?;
            }
            Event::AgentEnd {
                instance_id,
                run_id,
                revision,
                stop_reason,
                had_tool_error,
                code,
            } => {
                if instance_id != instance
                    || !self
                        .running
                        .as_ref()
                        .is_some_and(|(id, rev)| id == run_id && rev == revision)
                    || (*stop_reason == StopReason::Stop && (*had_tool_error || code.is_some()))
                {
                    return Err(PiCode::Protocol);
                }
                self.running = None;
            }
        }
        Ok(())
    }
}
