//! Working history and uncommitted suggestions have disjoint lifetimes.
//! Clone the cursor, replay, verify the complete response, then exchange it.
use super::edit::{Effect, Frame, Operation};
use super::journal::{images, verify_live};
use super::{CheckedDocument, DocDocument, Request, INVALID, STALE};
use serde::Serialize;
use std::collections::{BTreeMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};
use uuid::Uuid;

const REVIEW: &str = "[OD_PROTECTED] 请先处理当前审阅建议";
const DEPENDENT: &str = "[OD_PROTECTED] 这些修改互相依赖，请一起处理";
const MAX_STEPS: usize = 4096;
const MAX_HISTORY: usize = 100;

#[derive(Clone, Serialize)]
struct Unit {
    id: String,
    #[serde(flatten)]
    effect: Effect,
    #[serde(skip)]
    op: Operation,
    #[serde(skip)]
    allocation: Option<String>,
}

#[derive(Clone)]
struct Proposal {
    token: String,
    summary: String,
    result: Frame,
    units: Vec<Unit>,
}

#[derive(Serialize)]
pub(super) struct Pending {
    token: String,
    summary: String,
    document: DocDocument,
    units: Vec<Unit>,
    assets: BTreeMap<String, String>,
}

#[derive(Clone)]
pub(super) struct Editor {
    pub live: Arc<Frame>,
    pub issued: HashSet<String>,
    undo: Vec<Arc<Frame>>,
    redo: Vec<Arc<Frame>>,
    typing: Option<(String, Instant)>,
    #[cfg(test)]
    pub(super) test_commit_time: Option<Instant>,
    pending: Option<Arc<Proposal>>,
}

fn token() -> String {
    Uuid::new_v4().simple().to_string()
}

fn apply(
    base: &CheckedDocument,
    live: &mut Frame,
    issued: &mut HashSet<String>,
    operations: Vec<Operation>,
) -> Result<Vec<Unit>, String> {
    if operations.is_empty() || operations.len() > MAX_STEPS {
        return Err(INVALID.into());
    }
    operations
        .into_iter()
        .enumerate()
        .map(|(i, op)| {
            let mut allocation = None;
            let effect = op
                .apply(base, live, issued, &mut allocation)
                .map_err(|e| format!("operations[{i}] {e}"))?;
            Ok(Unit {
                id: token(),
                op,
                effect,
                allocation,
            })
        })
        .collect()
}

fn replay(
    base: &CheckedDocument,
    live: &mut Frame,
    issued: &mut HashSet<String>,
    units: &[Unit],
) -> Result<(), String> {
    for unit in units {
        let mut allocation = unit.allocation.clone();
        let effect = unit
            .op
            .apply(base, live, issued, &mut allocation)
            .map_err(|e| format!("{DEPENDENT} {e}"))?;
        if effect != unit.effect || allocation != unit.allocation {
            return Err(DEPENDENT.into());
        }
    }
    Ok(())
}

impl Editor {
    pub fn new(base: &CheckedDocument) -> Self {
        let live = Arc::new(Frame::initial(base));
        let issued = live.doc.blocks.iter().map(|b| b.id().into()).collect();
        Self {
            live,
            issued,
            undo: vec![],
            redo: vec![],
            typing: None,
            #[cfg(test)]
            test_commit_time: None,
            pending: None,
        }
    }

    pub fn can_undo(&self) -> bool {
        self.pending.is_none() && !self.undo.is_empty()
    }
    pub fn can_redo(&self) -> bool {
        self.pending.is_none() && !self.redo.is_empty()
    }
    pub fn require_idle(&self) -> Result<(), String> {
        if self.pending.is_some() {
            return Err(REVIEW.into());
        }
        Ok(())
    }
    pub fn pending(&self) -> Option<Pending> {
        self.pending.as_ref().map(|p| Pending {
            token: p.token.clone(),
            summary: p.summary.clone(),
            document: p.result.doc.clone(),
            units: p.units.clone(),
            assets: images(&p.result.assets),
        })
    }

    pub fn saved(&self, base: &CheckedDocument) -> Self {
        let mut editor = self.clone();
        editor.typing = None;
        Arc::make_mut(&mut editor.live)
            .doc
            .updated_at
            .clone_from(&base.doc().updated_at);
        editor
    }

    pub fn commit(&mut self, result: Frame, owner: Option<String>) {
        #[cfg(not(test))]
        let now = Instant::now();
        #[cfg(test)]
        let now = self.test_commit_time.take().unwrap_or_else(Instant::now);
        let coalesce = self.typing.as_ref().is_some_and(|(prev, time)| {
            Some(prev) == owner.as_ref() && now.duration_since(*time) < Duration::from_millis(800)
        });
        if !coalesce {
            if self.undo.len() == MAX_HISTORY {
                self.undo.remove(0);
            }
            self.undo.push(self.live.clone());
        }
        self.redo.clear();
        self.typing = owner.map(|o| (o, now));
        self.live = Arc::new(result);
    }

    fn travel(&mut self, base: &CheckedDocument, undo: bool) -> Result<(), String> {
        self.require_idle()?;
        let (from, to) = if undo {
            (&mut self.undo, &mut self.redo)
        } else {
            (&mut self.redo, &mut self.undo)
        };
        let mut frame = from.pop().ok_or("没有可撤销或重做的操作")?;
        Arc::make_mut(&mut frame)
            .doc
            .updated_at
            .clone_from(&base.doc().updated_at);
        to.push(std::mem::replace(&mut self.live, frame));
        self.typing = None;
        Ok(())
    }

    fn propose(
        &mut self,
        base: &CheckedDocument,
        summary: String,
        parent: Option<String>,
        operations: Vec<Operation>,
    ) -> Result<(), String> {
        if self.pending.as_ref().map(|p| &p.token) != parent.as_ref() {
            return Err(STALE.into());
        }
        if summary.trim().is_empty() {
            return Err("审阅摘要不能为空".into());
        }
        let (mut result, mut units) = match &self.pending {
            Some(p) => (p.result.clone(), p.units.clone()),
            None => ((*self.live).clone(), vec![]),
        };
        if units.len() + operations.len() > MAX_STEPS {
            return Err(INVALID.into());
        }
        units.extend(apply(base, &mut result, &mut self.issued, operations)?);
        verify_live(base, &result, &self.issued)?;
        if self.live.same_content(&result) {
            return Err("建议没有产生变更".into());
        }
        self.pending = Some(Arc::new(Proposal {
            token: token(),
            summary,
            result,
            units,
        }));
        self.typing = None;
        Ok(())
    }

    fn decide(
        &mut self,
        base: &CheckedDocument,
        expected: String,
        ids: Vec<String>,
        accept: bool,
    ) -> Result<(), String> {
        let p = self
            .pending
            .clone()
            .filter(|p| p.token == expected)
            .ok_or(STALE)?;
        let selected: HashSet<_> = ids.iter().collect();
        if ids.is_empty() || selected.len() != ids.len() {
            return Err(INVALID.into());
        }
        let (chosen, others): (Vec<_>, Vec<_>) = p
            .units
            .iter()
            .cloned()
            .partition(|u| selected.contains(&u.id));
        if chosen.len() != ids.len() {
            return Err(STALE.into());
        }
        let mut next = (*self.live).clone();
        if accept {
            replay(base, &mut next, &mut self.issued, &chosen)?;
            verify_live(base, &next, &self.issued)?;
            if next.same_content(&self.live) {
                return Err(DEPENDENT.into());
            }
        }
        let mut result = next.clone();
        replay(base, &mut result, &mut self.issued, &others)?;
        verify_live(base, &result, &self.issued)?;
        if (accept && !p.result.same_content(&result))
            || (!others.is_empty() && next.same_content(&result))
        {
            return Err(DEPENDENT.into());
        }
        self.pending = (!others.is_empty()).then(|| {
            Arc::new(Proposal {
                token: token(),
                summary: p.summary.clone(),
                result,
                units: others,
            })
        });
        if accept {
            self.commit(next, None);
        }
        Ok(())
    }

    pub fn execute(&mut self, base: &CheckedDocument, request: Request) -> Result<(), String> {
        match request {
            Request::Edit {
                operations,
                selection,
                typing,
                ..
            } => {
                self.require_idle()?;
                let owner = if typing {
                    let [op] = operations.as_slice() else {
                        return Err(INVALID.into());
                    };
                    Some(op.typing_owner().ok_or(INVALID)?.to_owned())
                } else {
                    None
                };
                Arc::make_mut(&mut self.live).select(selection)?;
                let mut next = (*self.live).clone();
                apply(base, &mut next, &mut self.issued, operations)?;
                if next.same_content(&self.live) {
                    return Err("修改没有产生变更".into());
                }
                self.commit(next, owner);
            }
            Request::Undo { .. } => self.travel(base, true)?,
            Request::Redo { .. } => self.travel(base, false)?,
            Request::Propose {
                summary,
                parent_token,
                operations,
                ..
            } => self.propose(base, summary, parent_token, operations)?,
            Request::Decide {
                token,
                unit_ids,
                accept,
                ..
            } => self.decide(base, token, unit_ids, accept)?,
            _ => unreachable!("non-editing actions handled by session"),
        }
        verify_live(base, &self.live, &self.issued)?;
        Ok(())
    }
}
