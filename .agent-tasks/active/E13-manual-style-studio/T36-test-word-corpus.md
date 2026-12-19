# E13-T36 · [test] Enforce six DOCX inputs in the Word comparison runner

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T01` · Unblocks `E13-T10`

## Outcome and scope

Use six distinct DOCX cases for the full comparison. The author withdrew one illustrated paper and both compatibility inputs. Remove the compatibility option and its validation path. Retain the converted technical DOCX, individual case selection, integrity checks, portable synthetic tests and strict whole-page comparisons. Leave application file support unchanged.

## Acceptance

Verify the six local fingerprints and the missing case. Test undersized and oversized inventories, duplicate sources, non-DOCX files, unknown options and individual and full comparisons. Run `npm run verify` for Tier 0. Keep files and inventories local. The final six-case desktop gate remains in T13.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `-`
- **Claimed At** — `-`
- **Branch / Base SHA / Worktree** — `-`
- **Modified / Uncommitted** — `-`
- **Last Green Command** — `-`
- **Blocker** — None.
- **Next First Action** — Align the input validator, comparison tests and development guide.
- **Decisions** — The full inventory contains six DOCX documents. Preserve the original comparison threshold.

## 进度日志（追加写）

- `2026-12-19` — Scoped the acceptance change at the author's request.
