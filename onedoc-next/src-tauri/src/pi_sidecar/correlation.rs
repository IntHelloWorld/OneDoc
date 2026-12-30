use super::protocol::{Action, Command, Event, Kind, Scope, StopReason, Tool, MAX_TURNS};
use super::{Outcome, PiCode};
use std::collections::HashSet;

const MAX_CALLS: usize = 16;
const MAX_REQUESTS: usize = 65_536;

// Only identity, scope and disposition survive a write. Do not retain instructions,
// material, tool arguments, results or answers in the native session.
struct Pending {
    kind: Kind,
    request_id: String,
    revision: u64,
    run_id: Option<String>,
    scope: Option<Scope>,
    tool: Option<(String, Tool)>,
    is_error: bool,
}

#[derive(Default)]
struct Run {
    id: String,
    // Only an acknowledged prompt has a scope. A connection check has none.
    scope: Option<Scope>,
    calls: HashSet<String>,
    outstanding: Option<(String, Tool)>,
    turns: u8,
    used_tool: bool,
    last_turn_used_tool: bool,
    had_tool_error: bool,
    rejected: bool,
    cancelling: bool,
    aborted: bool,
}

impl Run {
    fn active_scope(&self) -> Outcome<&Scope> {
        if self.outstanding.is_some()
            || self.aborted
            || self.rejected
            || self.turns == MAX_TURNS
            || (self.turns > 0 && !self.last_turn_used_tool)
        {
            return Err(PiCode::Protocol);
        }
        self.scope.as_ref().ok_or(PiCode::Protocol)
    }

    fn tool(&mut self, id: &str, name: Tool) -> Outcome<()> {
        if !self.active_scope()?.permits(name) {
            return Err(PiCode::Protocol);
        }
        if self.calls.len() == MAX_CALLS {
            return Err(PiCode::Limit);
        }
        if !self.calls.insert(id.to_owned()) {
            return Err(PiCode::Protocol);
        }
        self.outstanding = Some((id.to_owned(), name));
        self.used_tool = true;
        Ok(())
    }

    fn turn(&mut self, turn: u8) -> Outcome<()> {
        self.active_scope()?;
        if turn != self.turns + 1 {
            return Err(PiCode::Protocol);
        }
        self.turns = turn;
        self.last_turn_used_tool = std::mem::take(&mut self.used_tool);
        Ok(())
    }
}

// A fresh ledger belongs to each process. Protect against replay throughout
// its lifetime instead of evicting old IDs that could then be reused.
#[derive(Default)]
pub(super) struct Correlation {
    requests: HashSet<String>,
    runs: HashSet<String>,
    revision: u64,
    pending: Vec<Pending>,
    running: Option<Run>,
}

impl Correlation {
    pub(super) fn reserve(&mut self, command: Command) -> Outcome<()> {
        let Command {
            request_id,
            revision,
            run_id,
            action,
            ..
        } = command;
        if self.requests.contains(&request_id) {
            return Err(PiCode::Stale);
        }
        if self.requests.len() == MAX_REQUESTS {
            return Err(PiCode::Limit);
        }
        if !matches!(action, Action::Configure {}) && revision != self.revision {
            return Err(PiCode::Stale);
        }
        let mut scope = None;
        let mut tool = None;
        let mut error = false;
        let kind = match action {
            Action::Configure {} => {
                self.idle()?;
                if revision <= self.revision {
                    return Err(PiCode::Stale);
                }
                Kind::Configure
            }
            Action::Check {} | Action::Prompt { .. } => {
                self.idle()?;
                if !self.runs.insert(run_id.clone().ok_or(PiCode::Protocol)?) {
                    return Err(PiCode::Stale);
                }
                if let Action::Prompt { scope: grant, .. } = action {
                    scope = Some(grant);
                    Kind::Prompt
                } else {
                    Kind::Check
                }
            }
            Action::Abort {} => {
                // An abort may overtake a host reply still awaiting its ACK.
                self.target(&run_id)?.cancelling = true;
                Kind::Abort
            }
            Action::ToolResult {
                call_id,
                name,
                is_error,
                ..
            } => {
                let active = self.target(&run_id)?;
                tool = Some((call_id, name));
                if active.rejected || active.outstanding != tool || !self.pending.is_empty() {
                    return Err(PiCode::Stale);
                }
                error = is_error;
                Kind::ToolResult
            }
        };
        self.requests.insert(request_id.clone());
        self.pending.push(Pending {
            kind,
            request_id,
            revision,
            run_id,
            scope,
            tool,
            is_error: error,
        });
        Ok(())
    }

    fn idle(&self) -> Outcome<()> {
        if self.running.is_some() || !self.pending.is_empty() {
            return Err(PiCode::Busy);
        }
        Ok(())
    }

    fn target(&mut self, id: &Option<String>) -> Outcome<&mut Run> {
        self.running
            .as_mut()
            .filter(|run| Some(&run.id) == id.as_ref() && !run.cancelling)
            .ok_or(PiCode::Stale)
    }

    fn take(&mut self, request: &str) -> Outcome<Pending> {
        let index = self
            .pending
            .iter()
            .position(|p| p.request_id == request)
            .ok_or(PiCode::Protocol)?;
        Ok(self.pending.swap_remove(index))
    }

    fn current(&mut self, id: &str, revision: u64) -> Outcome<&mut Run> {
        self.running
            .as_mut()
            .filter(|run| run.id == id && revision == self.revision)
            .ok_or(PiCode::Protocol)
    }

    fn acknowledge(&mut self, pending: Pending) -> Outcome<()> {
        let Pending {
            kind,
            revision,
            run_id,
            scope,
            tool,
            is_error,
            ..
        } = pending;
        match kind {
            Kind::Configure => self.revision = revision,
            Kind::Prompt | Kind::Check => {
                self.running = Some(Run {
                    id: run_id.ok_or(PiCode::Protocol)?,
                    scope,
                    ..Run::default()
                });
            }
            Kind::Abort => {
                self.current(&run_id.ok_or(PiCode::Protocol)?, revision)?
                    .aborted = true
            }
            Kind::ToolResult => {
                let run = self.current(&run_id.ok_or(PiCode::Protocol)?, revision)?;
                if run.aborted || run.outstanding != tool {
                    return Err(PiCode::Protocol);
                }
                run.outstanding = None;
                run.had_tool_error |= is_error;
            }
        }
        Ok(())
    }

    pub(super) fn accept(&mut self, instance: &str, event: &mut Event) -> Outcome<()> {
        let incoming = match &*event {
            Event::Ack { instance_id, .. }
            | Event::Error { instance_id, .. }
            | Event::ToolRequest { instance_id, .. }
            | Event::TurnEnd { instance_id, .. }
            | Event::AgentEnd { instance_id, .. } => instance_id,
        };
        if incoming != instance {
            return Err(PiCode::Protocol);
        }
        match event {
            Event::Ack {
                request_id,
                command,
                revision,
                run_id,
                call_id,
                name,
                ..
            } => {
                let pending = self.take(request_id)?;
                if *command != pending.kind
                    || *revision != pending.revision
                    || *run_id != pending.run_id
                    || call_id.as_ref() != pending.tool.as_ref().map(|(id, _)| id)
                    || *name != pending.tool.as_ref().map(|(_, name)| *name)
                {
                    return Err(PiCode::Protocol);
                }
                self.acknowledge(pending)?;
            }
            Event::Error {
                request_id, code, ..
            } => {
                let pending = self.take(request_id)?;
                if pending.kind == Kind::Abort && self.running.is_none() && *code != PiCode::Stale {
                    return Err(PiCode::Protocol);
                }
                if pending.kind == Kind::ToolResult {
                    // A timeout or abort can already have ended this run. A
                    // late rejection settles only its request, never a new run.
                    if let Some(active) = self.running.as_mut() {
                        active.rejected = true;
                    }
                }
            }
            Event::ToolRequest {
                run_id,
                revision,
                call_id,
                name,
                ..
            } => {
                self.current(run_id, *revision)?.tool(call_id, *name)?;
            }
            Event::TurnEnd {
                run_id,
                revision,
                turn,
                ..
            } => {
                self.current(run_id, *revision)?.turn(*turn)?;
            }
            Event::AgentEnd {
                run_id,
                revision,
                stop_reason,
                had_tool_error,
                code,
                turns,
                input_tokens,
                output_tokens,
                answer,
                ..
            } => {
                let delivered = self.pending.is_empty();
                let crossing_abort = matches!(self.pending.as_slice(), [pending]
                    if pending.kind == Kind::Abort && pending.revision == *revision
                    && pending.run_id.as_ref() == Some(&*run_id));
                let run = self.current(run_id, *revision)?;
                let success = *stop_reason == StopReason::Stop;
                let ready = if run.cancelling {
                    crossing_abort
                } else {
                    delivered
                };
                let prompt = run.scope.is_some();
                if *turns != prompt.then_some(run.turns)
                    || (!prompt && (input_tokens.is_some() || output_tokens.is_some()))
                    || answer.is_some() != (prompt && success)
                    || (run.aborted && *stop_reason != StopReason::Aborted)
                    || (run.had_tool_error && !*had_tool_error)
                {
                    return Err(PiCode::Protocol);
                }
                if success
                    && (code.is_some()
                        || *had_tool_error
                        || !ready
                        || run.rejected
                        || run.outstanding.is_some()
                        || run.used_tool
                        || run.last_turn_used_tool
                        || (prompt && run.turns == 0))
                {
                    return Err(PiCode::Protocol);
                }
                // The child may already have written a valid stop when the
                // host reserves abort. Suppress the answer and leave that one
                // request pending for the child's STALE rejection.
                if success && run.cancelling {
                    *stop_reason = StopReason::Aborted;
                    *answer = None;
                }
                self.running = None;
            }
        }
        Ok(())
    }
}
