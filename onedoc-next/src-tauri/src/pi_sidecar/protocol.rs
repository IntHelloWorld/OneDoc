use super::{Outcome, PiCode};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::io::{BufRead, Read};
use uuid::{Uuid, Variant, Version};

pub(super) const FRAME_LIMIT: usize = 512 * 1024;
const TOOL_LIMIT: usize = 128 * 1024;
pub(super) const MAX_TURNS: u8 = 8;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Kind {
    Configure,
    Check,
    Prompt,
    ToolResult,
    Abort,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Tool {
    GetOutline,
    ReadBlocks,
    Search,
    InsertBlocks,
    EditText,
    EditTable,
    DeleteBlocks,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Scope {
    Selection,
    Document,
    Append,
    EditSelection,
    EditDocument,
}

impl Scope {
    pub(super) fn permits(&self, tool: Tool) -> bool {
        match tool {
            Tool::GetOutline | Tool::ReadBlocks | Tool::Search => true,
            Tool::InsertBlocks | Tool::EditText | Tool::EditTable | Tool::DeleteBlocks => {
                match self {
                    Self::Selection | Self::Document => false,
                    Self::Append | Self::EditSelection | Self::EditDocument => true,
                }
            }
        }
    }
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(
    deny_unknown_fields,
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub(super) enum Action {
    Configure {},
    Check {},
    Abort {},
    Prompt {
        instruction: String,
        material: String,
        scope: Scope,
    },
    ToolResult {
        call_id: String,
        name: Tool,
        is_error: bool,
        result_json: String,
    },
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Command {
    pub instance_id: String,
    pub request_id: String,
    pub revision: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    #[serde(flatten)]
    pub action: Action,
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
        #[serde(skip_serializing_if = "Option::is_none")]
        call_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        name: Option<Tool>,
    },
    Error {
        instance_id: String,
        request_id: String,
        code: PiCode,
    },
    ToolRequest {
        instance_id: String,
        run_id: String,
        revision: u64,
        call_id: String,
        name: Tool,
        arguments_json: String,
    },
    TurnEnd {
        instance_id: String,
        run_id: String,
        revision: u64,
        turn: u8,
    },
    AgentEnd {
        instance_id: String,
        run_id: String,
        revision: u64,
        stop_reason: StopReason,
        had_tool_error: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        code: Option<PiCode>,
        #[serde(skip_serializing_if = "Option::is_none")]
        turns: Option<u8>,
        #[serde(skip_serializing_if = "Option::is_none")]
        input_tokens: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        output_tokens: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        answer: Option<String>,
    },
}

// Keep nulls, positional records and Serde's object representation of unit
// variants out of this flat wire format. Reject duplicate keys before decoding.
fn decode<T: DeserializeOwned>(frame: &[u8]) -> Outcome<T> {
    if frame.len() > FRAME_LIMIT {
        return Err(PiCode::Limit);
    }
    if frame.contains(&b'\n') || frame.contains(&b'\r') {
        return Err(PiCode::Protocol);
    }
    let value = crate::json::parse(frame).map_err(|_| PiCode::Protocol)?;
    if !value.as_object().is_some_and(|fields| {
        fields
            .values()
            .all(|v| v.is_string() || v.is_boolean() || v.is_u64())
    }) {
        return Err(PiCode::Protocol);
    }
    serde_json::from_value(value).map_err(|_| PiCode::Protocol)
}

fn uuid_v4(s: &str) -> bool {
    Uuid::parse_str(s).is_ok_and(|uuid| {
        uuid.get_version() == Some(Version::Random)
            && uuid.get_variant() == Variant::RFC4122
            && uuid.hyphenated().to_string() == s
    })
}

fn object(json: &str) -> Outcome<()> {
    if json.len() > TOOL_LIMIT {
        return Err(PiCode::Limit);
    }
    if !crate::json::parse(json.as_bytes()).is_ok_and(|value| value.is_object()) {
        return Err(PiCode::Protocol);
    }
    Ok(())
}

// ECMAScript trim includes the BOM and excludes NEXT LINE.
fn trimmed(value: &str) -> &str {
    value.trim_matches(|c: char| c == '\u{feff}' || (c != '\u{85}' && c.is_whitespace()))
}

impl Command {
    pub(super) fn parse(instance_id: &str, json: &str) -> Outcome<Self> {
        let command: Self = decode(json.as_bytes())?;
        if !crate::storage::generated_id(&command.instance_id, "")
            || !uuid_v4(&command.request_id)
            || !(1..=9_007_199_254_740_991).contains(&command.revision)
            || match command.action {
                Action::Configure {} => command.run_id.is_some(),
                _ => !command.run_id.as_deref().is_some_and(uuid_v4),
            }
        {
            return Err(PiCode::Protocol);
        }
        if command.instance_id != instance_id {
            return Err(PiCode::Stale);
        }
        match &command.action {
            Action::Prompt {
                instruction,
                material,
                ..
            } => {
                if instruction.len() > 8192 || material.len() > 8192 {
                    return Err(PiCode::Limit);
                }
                if trimmed(instruction).is_empty()
                    || instruction.contains('\0')
                    || material.contains('\0')
                {
                    return Err(PiCode::Protocol);
                }
            }
            Action::ToolResult {
                call_id,
                result_json,
                ..
            } => {
                if !uuid_v4(call_id) {
                    return Err(PiCode::Protocol);
                }
                object(result_json)?;
            }
            Action::Configure {} | Action::Check {} | Action::Abort {} => {}
        }
        Ok(command)
    }

    pub(super) fn line(&self) -> Outcome<Vec<u8>> {
        let mut line = serde_json::to_vec(self).map_err(|_| PiCode::Protocol)?;
        if line.len() > FRAME_LIMIT {
            return Err(PiCode::Limit);
        }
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
    let event: Event = decode(&frame)?;
    match &event {
        Event::ToolRequest {
            call_id,
            arguments_json,
            ..
        } => {
            if !uuid_v4(call_id) {
                return Err(PiCode::Protocol);
            }
            object(arguments_json)?;
        }
        Event::TurnEnd { turn, .. } if !(1..=MAX_TURNS).contains(turn) => {
            return Err(PiCode::Protocol)
        }
        Event::AgentEnd {
            turns,
            input_tokens,
            output_tokens,
            answer,
            ..
        } => {
            if turns.is_some_and(|count| count > MAX_TURNS)
                || input_tokens.is_some_and(|n| n > i32::MAX as u32)
                || output_tokens.is_some_and(|n| n > i32::MAX as u32)
            {
                return Err(PiCode::Protocol);
            }
            if let Some(answer) = answer {
                if answer.len() > 32 * 1024 {
                    return Err(PiCode::Limit);
                }
                if answer.is_empty() || trimmed(answer) != answer || answer.contains('\0') {
                    return Err(PiCode::Protocol);
                }
            }
        }
        Event::Ack { .. } | Event::Error { .. } | Event::TurnEnd { .. } => {}
    }
    Ok(event)
}
