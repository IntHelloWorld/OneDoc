# E12-T01 · [docs] Decide how separated writing areas survive edits and upgrades

[E12](./EPIC.md) · [Cases](./EPIC.md#shared-acceptance-cases) · Depends on `E11`, `E14-T02` · `task/E12-T01-writing-contract`

## Outcome and scope

Use the [verified case](../../active/E14-direct-template-authoring/T02-spike-authoring-cases.md#decision-on-protected-interior-writing) and [ADR-0015](../../../docs/adr/0015-direct-template-authoring.md) with [ADR-0016](../../../docs/adr/0016-inline-writing-fields.md). Write a dedicated decision under the next available number in the [ADR index](../../../docs/adr/README.md). Identify exactly which clauses change and preserve prior text. Keep the current format reference accurate until each implementation lands.

Compare at least two ways to represent ownership. Trace a split, extension, release, merge, empty span, undo and reflow with repeated text. Specify authoritative ordering, stable IDs and their lifetimes, insertion affinity, last-block deletion, fresh copies versus moves, field hosts, whole tables, anchors, section inheritance and upgrade conflicts. Define how a writer and an Agent distinguish two targets within one heading. Specify source, proposal, history, recovery, ordinary Word and PDF output obligations. Defer multi-body Word Track Changes export.

## Acceptance

- Draw the complete master → writing snapshot → ODXML and `.od` mapping with one valid and one refused transaction. Define which facts are immutable, which change on edit and how the native boundary proves ownership. Include a stale whole-document rewrite which preserves the fixed text but swaps the two sides.
- Specify required discriminators, prior-reader matrix, budgets, downgrade refusal, migration and rollback. Show actual earlier-reader behavior on disposable candidate envelopes and valid controls. A larger positive schema number or an optional property alone is inadequate. T04 repeats this with real emitted packages.
- Obtain and record an independent technical review, reviewed revision, findings, resolutions and explicit approval here before closing. A negative or inconclusive result keeps implementation gated. Revise the decision and affected task specs and repeat review. No production code, prototype commits or UI changes.

Tier 0. Run `npm run verify` and record the result. Keep the earlier-reader probes and their artifacts local.

## Earlier-reader evidence

On 2026-12-26, built three pinned Rust readers from Git archives in isolated local directories with `cargo build --locked --offline` and disposable harnesses. Checked the original module bytes. Replayed the candidate envelopes with and without fields, a decoy using the old XML root and positive controls. Each reader accepted the ordinary v3 master and five-block document. All three also accepted an ordinary document with schema 99 and an optional multi-body flag.

| Revision | Additional controls opened | Candidate results |
| --- | --- | --- |
| `76b6789` before protection | Ordinary only | Document open refused the manifest. Partial reads refused the template namespace. No recovery guard existed. An unrelated ordinary save replaced a separate scratch copy. |
| `771f139` fixed edges | Fixed-only document | Open, partial reads and recovery refused the manifest. The recovery callback never ran and an independent ordinary write left the scratch copy intact. |
| `f0a6ecb` inline fields | Fixed, field and combined documents plus a field master | Same refusals as the fixed-edge reader. |

All three refused both v4 masters at direct open, library lookup and file import. No rejected master was installed. All refused template, asset, search and plain-text extraction from the candidate documents. Standalone parsers rejected both new XML roots and accepted the five-block control. The original inputs matched byte for byte before and after the probes. The oldest writer's separate overwrite demonstrates the limit of reader refusal. It cannot protect an arbitrary destination from another program.

Local scripts, hashes and results are under `.agent-acceptance/2026-12-26-E12-T01/probes/` in `report.md` and each revision's `final/`, `reader.log` and `xml.log`. These tests cover format discrimination only. T04 must repeat them on sealed production output and verify the current reader before desktop activation.

## Independent technical review

- `2026-12-26` — The independent contract reviewer approved `99e4782` against `450f805` after checking ADR-0017, the scope change and the three reader logs. No blocking conflict. The decision preserves ordinary output and in-app review and defers multi-body Word revisions. Keep T04's production replay and T13's desktop checks. The probes do not cover sealing or desktop restart.
- `2026-12-26` — Two further independent reviews approved `99e4782e092ec27cc27f1592f5e8ca1460587167`. Reviewers checked the clean branch, five ADR files, preserved earlier text, full verification log and matching success record. The evidence review confirmed all 36 original package hashes. Clarified mandatory IDs in T02 and fresh Save As identities in T05. Neither changes the reviewed decision.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E12 architecture
- **Claimed At** — `2026-12-26T16:42:42+08:00`
- **Branch / Base SHA / Worktree** — `main` / `450f805` / main checkout. Task branch and worktree removed.
- **Modified / Uncommitted** — No outstanding ADR edits. Reader artifacts remain local.
- **Last Green Command** — `npm run verify` on `99e4782`, then `npm run verify -- --reuse` on the fast-forwarded main.
- **Blocker** — None for T02. Keep desktop activation closed until the real T04 matrix passes.
- **Next First Action** — Implement the [approved contract](../../../docs/adr/0017-multi-body-writing.md) in both validators and codecs with shared vectors.
- **Decisions** — Approved for implementation. Use ordered owners with mandatory identities, a separate v4 package family and strict XML. Keep existing single-body formats and defer multi-body Track Changes.

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E12-T01.
- `2026-12-20` — Linked the earlier-reader replay to the persistence checks in T04.
- `2026-12-26` — Deferred multi-body Word Track Changes at the user's request. Removed T09 from the active scope and T10 prerequisites. Kept T10 through T13 IDs, ordinary exports, in-app review and single-body regression checks. The deferred spec remains in Git at `5cd07c2`.
- `2026-12-26` — Landed `99e4782 [docs] Define ownership and persistence for independent writing spans`. Independent approval and Tier 0 `npm run verify` passed with 1,249 Vitest, 34 Sidecar, RPC smoke, 53 integration and 686 Rust tests. Confirmed earlier-reader refusal of candidate envelopes without changing the inputs. T04 retains the emitted-file gate.
