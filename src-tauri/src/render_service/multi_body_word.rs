//! A checked, detached compiler input and the bounded feedback loop for
//! linked contents. The desktop render worker owns the actual Word process.
use super::multi_body::{verify_writing, OpenWriting};
use super::toc_converge::checked_linked_pages;
use crate::common::crypto::sha256_hex;
use crate::docx_compiler::{
    compile_multi_body, BodyPlacement, BookmarkInjectionMode, NativeTocOrigin,
};
use crate::models::{DocDocument, FieldCacheHints};
use crate::numbering::{multi_body_outline, OwnedHeading};
use crate::od_format::CheckedDocument;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::OnceLock;
use uuid::Uuid;

const MAX_ROUNDS: usize = 3;
const STALE: &str = "[OD_REVISION_CONFLICT] 目录测量与当前文档输出不匹配";
const UNSTABLE: &str = "目录页码未收敛，无法生成准确的文档";

pub struct WordAssembly {
    pub docx: Vec<u8>,
    pub placement: BodyPlacement,
}

struct Round {
    id: String,
    bytes: WordAssembly,
    origin: NativeTocOrigin,
    labels: BTreeMap<String, usize>,
}

struct Input {
    writing: OpenWriting,
    outline: Vec<OwnedHeading>,
    doc: DocDocument,
    assets: HashMap<String, Vec<u8>>,
    generation: u64,
    instance: Uuid,
}

impl Input {
    fn compile_round(
        &self,
        number: usize,
        hints: Option<&FieldCacheHints>,
    ) -> Result<Round, String> {
        let probe = OnceLock::new();
        let (docx, placement, _) = compile_multi_body(
            &self.writing,
            &self.doc,
            &self.assets,
            &self.outline,
            hints,
            BookmarkInjectionMode::Preview,
            Some(&probe),
        )?;
        let origin = probe.into_inner().ok_or(STALE)?;
        let mut labels = BTreeMap::new();
        if let NativeTocOrigin::Linked(rows) = &origin {
            if rows.is_empty() {
                return Err("目录没有可定位的标题".into());
            }
            for row in rows {
                let page = match hints {
                    Some(h) => *h.heading_pages.get(&row.key).ok_or(STALE)?,
                    None => row.estimate,
                };
                if labels.insert(row.key.clone(), page).is_some() {
                    return Err("目录存在重复的标题标识".into());
                }
            }
        }
        // Two compilations of identical visible text are distinct. Only an
        // observation of these exact bytes in this round can advance it.
        let id = format!(
            "{}:{}:{number}:{}",
            self.instance,
            self.generation,
            sha256_hex(&docx)
        );
        Ok(Round {
            id,
            bytes: WordAssembly { docx, placement },
            origin,
            labels,
        })
    }
}

enum Pagination {
    Unlinked,
    Pending(usize),
    Failed,
    Converged(FieldCacheHints),
}

/// A single immutable source generation. An edit, undo, restore or switch
/// requires a new projection. Construct only from a checked native session.
pub struct WordProjection {
    input: Input,
    current: Round,
    pagination: Pagination,
}

impl WordProjection {
    /// The policy and shell are taken only from the acknowledged archive.
    /// The caller supplies its committed native document and live asset set.
    pub fn new(
        source: &CheckedDocument,
        committed: &DocDocument,
        assets: &BTreeMap<String, Vec<u8>>,
        generation: u64,
    ) -> Result<Self, String> {
        let writing = verify_writing(
            source.snapshot(),
            source.writing_revision(),
            committed,
            assets,
        )?;
        let outline =
            multi_body_outline(writing.policy(), committed, &writing.profile().numbering)?;
        let input = Input {
            writing,
            outline,
            doc: committed.clone(),
            assets: assets
                .iter()
                .map(|(name, bytes)| (name.clone(), bytes.clone()))
                .collect(),
            generation,
            instance: Uuid::new_v4(),
        };
        let current = input.compile_round(1, None)?;
        let pagination = if current.labels.is_empty() {
            Pagination::Unlinked
        } else {
            Pagination::Pending(1)
        };
        Ok(Self {
            input,
            current,
            pagination,
        })
    }

    pub fn outline(&self) -> &[OwnedHeading] {
        &self.input.outline
    }

    pub fn needs_measurement(&self) -> bool {
        matches!(self.pagination, Pagination::Pending(_))
    }

    /// A transient Word input with anchors. It must never be handed to an
    /// export destination before measurement has converged.
    pub fn measurement(&self) -> (&str, &WordAssembly) {
        (&self.current.id, &self.current.bytes)
    }

    /// The worker must return every occurrence of these names. A restart
    /// before a non-heading paragraph has its own temporary destination.
    pub fn measurement_destinations(&self) -> BTreeSet<&str> {
        let mut names = BTreeSet::new();
        if let NativeTocOrigin::Linked(rows) = &self.current.origin {
            for row in rows {
                names.insert(row.destination.as_str());
                if let Some(origin) = &row.physical_origin {
                    names.insert(origin.as_str());
                }
            }
        }
        names
    }

    /// Permanent heading destinations survive the final compilation.
    /// Section probes and preview-only bookmarks must stay private.
    pub(super) fn linked_destinations(&self) -> BTreeSet<&str> {
        match &self.current.origin {
            NativeTocOrigin::Linked(rows) => {
                rows.iter().map(|row| row.destination.as_str()).collect()
            }
            _ => BTreeSet::new(),
        }
    }

    pub fn measure(
        &mut self,
        render_id: &str,
        physical: impl IntoIterator<Item = (String, usize)>,
        total_pages: usize,
    ) -> Result<(), String> {
        let Pagination::Pending(round) = self.pagination else {
            return Err(STALE.into());
        };
        if render_id != self.current.id {
            return Err(STALE.into());
        }
        let heading_pages =
            checked_linked_pages(&self.input.doc, &self.current.origin, physical, total_pages)?;
        let hints = FieldCacheHints {
            converged: heading_pages == self.current.labels,
            heading_pages,
            total_pages: Some(total_pages),
        };
        if hints.converged {
            self.pagination = Pagination::Converged(hints);
        } else {
            // A valid observation consumes its round, including the last
            // one. Never permit a fourth attempt with the previous stamp.
            self.pagination = Pagination::Failed;
            if round == MAX_ROUNDS {
                return Err(UNSTABLE.into());
            }
            let next = self.input.compile_round(round + 1, Some(&hints))?;
            if next.origin != self.current.origin
                || next.bytes.placement != self.current.bytes.placement
            {
                return Err(STALE.into());
            }
            self.current = next;
            self.pagination = Pagination::Pending(round + 1);
        }
        Ok(())
    }

    pub fn finish(&self, mode: BookmarkInjectionMode) -> Result<WordAssembly, String> {
        let hints = match &self.pagination {
            Pagination::Unlinked => None,
            Pagination::Converged(h) => Some(h),
            Pagination::Failed | Pagination::Pending(_) => return Err(UNSTABLE.into()),
        };
        let (docx, placement, _) = compile_multi_body(
            &self.input.writing,
            &self.input.doc,
            &self.input.assets,
            &self.input.outline,
            hints,
            mode,
            None,
        )?;
        if placement != self.current.bytes.placement {
            return Err(STALE.into());
        }
        Ok(WordAssembly { docx, placement })
    }
}
