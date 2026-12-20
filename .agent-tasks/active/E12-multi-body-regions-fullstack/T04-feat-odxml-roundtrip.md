# E12-T04 · [feat] Preserve ownership through the Rust and TypeScript ODXML codecs

[E12](./EPIC.md) · [Cases](./EPIC.md#shared-acceptance-cases) · Depends on `E12-T02` · `task/E12-T04-odxml-roundtrip`

## Outcome and scope

Implement the approved protected encoding in `od_format` and `src/lib/odxml`. The existing canonical writer can omit block IDs and prior edge restoration uses ordinals. Prove how identity and membership survive a round trip, normalization and ID reconciliation when several spans contain identical content. Keep the display source and canonical disk representation distinct where required.

Add paired positive and negative vectors under the existing fixture layout, separate from all sixteen profile-less Golden cases. Document the encoding, missing-data behavior and read/write rules in [ODXML](../../../docs/specs/OD_FORMAT_AND_ODXML.md).

## Acceptance

- Round-trip duplicated text, empty and split paragraphs, significant spaces, headings, image references, a whole table and linked field hosts. Compare canonical bytes and ordered owners in both languages after repeated saves.
- Reject missing, duplicate, rearranged, fabricated or ambiguous structural evidence before lenient normalization can discard it. A source edit cannot transfer an existing identity across a lock or turn structural markup into ordinary text.
- Keep ordinary and single-body serialization and tolerant legacy reads unchanged. Run both Golden suites and prove the existing fixture files are untouched.

Tier 0. Run `npm run verify` and record the result. If a change affects live UI, preview or end-to-end IPC, also perform targeted Tier 1 under the [desktop protocol](../../../docs/guides/DEVELOPMENT_AND_TESTING.md#4-desktop-functional--visual-acceptance-npm-run-tauri-dev).

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Compare the native canonical writer and restore path to converter, normalizer and reconcile in TypeScript. Mark where evidence could be lost.
- **Decisions** — -

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E12-T04.
