# E13-T36 · [test] Enforce six DOCX inputs in the Word comparison runner

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T01` · Unblocks `E13-T10`

## Outcome and scope

Use six distinct DOCX cases for the full comparison. The author withdrew one illustrated paper and both compatibility inputs. Remove the compatibility option and its validation path. Retain the converted technical DOCX, individual case selection, integrity checks, portable synthetic tests and strict whole-page comparisons. Leave application file support unchanged.

## Acceptance

Verify the six local fingerprints and the missing case. Test undersized and oversized inventories, duplicate sources, non-DOCX files, unknown options and individual and full comparisons. Run `npm run verify` for Tier 0. Keep files and inventories local. The final six-case desktop gate remains in T13.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / acceptance scope`
- **Claimed At** — `2026-12-19T15:17:26+08:00`
- **Branch / Base SHA / Worktree** — `main` / `a980d85` / main checkout. The merged local `task/e13-t36-word-corpus` ref is retained until the push succeeds.
- **Modified / Uncommitted** — Runner committed locally. The revised private inventory and withdrawn inputs are outside Git.
- **Last Green Command** — `npm run verify` on the task branch and main. `npm run compare:word -- --all --check-inputs` verified six inputs. The three withdrawn IDs were rejected.
- **Blocker** — The SSH connection closed during `git fetch origin` before publication. Remote operations stopped under Section 4.3 of the task protocol.
- **Next First Action** — After SSH access returns, verify the outgoing commits, fast-forward ancestry and full gate at the current HEAD. Push main, remove the landed task branch and record T36 and T10 completion.
- **Decisions** — The full inventory contains six DOCX documents. Preserve the original comparison threshold.

## 进度日志（追加写）

- `2026-12-19` — Scoped the acceptance change at the author's request.
- `2026-12-19` — `a980d85 [test] require six DOCX files for Word acceptance` passed independent review, both full gates and local inventory checks. Fast-forwarded locally. Publication awaits SSH access. Evidence in `.agent-acceptance/2026-12-19-E13-T36/`.
