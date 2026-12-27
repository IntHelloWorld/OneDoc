# E14-T32 · [spike] Check native retention and passive object boundaries

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T25` · Non-PR investigation

## Outcome and scope

Audit all six unchanged sources and the native dependency closure of one useful ordinary range in each. Distinguish supported fixed markup from unsupported active content. Determine whether an already-present passive representation can be validated independently without loading the embedded object. Keep source and proof material private.

## Acceptance

Record per-input ranges and dependencies locally and sanitized conclusions here. Never activate, carry through or hide active parts. A refusal or lack of safe equivalent is an explicit No-Go for that case. Require a separate reviewed implementation and unchanged paired references before claiming equivalence. Carry the verdict into T28, T23 and T24.

Tier 0 investigation. Keep all evidence and diagnostics local. Do not commit prototype code.

## 实测结论与裁决

**Go for source range checks and narrowly validated passive material. No-Go for carrying embedded objects.** Two offline XML and OPC passes on six unchanged files verified archive hashes before and after inspection. Each file had a candidate ordinary paragraph with nonempty fixed sides and no split bookmark or field. These are structural candidates only. Section counts in manifest order were 1, 2, 3, 5, 21 and 8.

1. Try one paragraph between the two tables. Check the footer page field, both tables and styles.
2. Keep the dynamic field, linked stories and contents references. A generic extraction that drops cached contents is insufficient.
3. Check paired top-level bookmark markers independently from ordinary paragraph ownership.
4. An embedded object has an independent WMF image relationship. Neither PNG is its fallback. No passive equivalence or safe transfer has been proven. Never read or activate the embedded binary or resolve external templates.
5. Floating table placement, many section carriers and an external template attachment require independent validation.
6. Check long bookmark ranges, a URL in a field instruction, symbol runs, varied page settings and linked stories. External relationship inventory alone cannot prove safety.

Keep the six-input investigation as historical evidence. The [MVP](./EPIC.md#mvp-cases) uses cases 1, 3, 4 and 5. Record a reviewed, safe working copy separately from the corresponding original for cases 4 and 5. Defer unsafe objects until a separately verified passive representation exists. Save no source archive, silently stripped object or unvalidated alternative. No editor vocabulary expansion. Local method, inventory and candidate locations are in `.agent-acceptance/2026-12-27-E14-T32/`. Key ordering differed across two inventories. Parsed data matched. No binary payload was opened or rendered.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / offline review
- **Claimed At** — 2026-12-27T17:28:10+08:00
- **Branch / Base SHA / Worktree** — main / 1f85bbf / offline investigation
- **Modified / Uncommitted** — None.
- **Last Green Command** — npm run verify on 1f85bbf and two matching parsed inventories.
- **Blocker** — None for the investigation. The fourth input remains unsafe to publish.
- **Next First Action** — Use the retained first input for a controlled attempt after single-region round-trip checks.
- **Decisions** — Go for checked passive spans. No-Go on embedded object transfer.

## 进度日志（追加写）

- `2026-12-27` — Planned native retention and selective conversion under E14.
- `2026-12-27` — Recorded the six-case verdict and updated T28, T23 and T24. Ten frontend tests timed out on the first run. The unchanged full gate passed on retry.
- `2026-12-27` — Narrowed the release sample to the four MVP cases. The embedded-object No-Go remains in force even when a prepared copy qualifies.
