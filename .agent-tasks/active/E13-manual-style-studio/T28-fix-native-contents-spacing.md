# E13-T28 · [fix] Match rebuilt contents geometry to the native Word refresh

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T26` · Unblocks `E13-T10`

## Outcome and scope

The refreshed reference and exported document have the same live heading list. The first contents baseline on page five is about 2.5 points too high in the export. Inspect which paragraph and run settings Word derives on refresh, including tab stops and leader alignment. Keep the independent section transition, labels, field codes and links intact. Avoid any case-specific coordinates or heading names.

## Acceptance

Verify native refreshed layouts and unchanged short contents with synthetic tests. Measure the first displaced baseline and each row on both contents pages in Word. Isolate unavoidable changes to live page values until body pagination agrees. Recheck every link after the body changes.

Pair the change with targeted regression tests and the owning specification. Run `npm run verify`, repeat the affected Word journey and recheck the letter before returning to T10. Preserve the security and cross-language contracts in the Epic. Keep private artifacts under `.agent-acceptance/<YYYY-MM-DD>-E13-T28/`.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / E13 Word fidelity`
- **Claimed At** — `2026-12-19T14:05:56+08:00`
- **Branch / Base SHA / Worktree** — `main` / `ff3ca2e` / main checkout
- **Modified / Uncommitted** — None. Landed, pushed and removed the task branch.
- **Last Green Command** — `npm run verify` on branch and main. Word matched the geometry of all 43 rows, all 43 original-length destinations and the 16 control pages.
- **Blocker** — None.
- **Next First Action** — Track the different direct-outline weight and longer-document print discrepancy separately in T29. Both full comparisons remain required.
- **Decisions** — Use resolved native paragraph styles on a full prefix refresh. Ignore spacing synthesized for a missing level. Preserve direct stops where there is no native geometry. Do not propagate cleared or conflicting stops.

## 进度日志（追加写）

- `2026-12-19` — Split from the measured academic acceptance gaps in E13-T10.
- `2026-12-19` — Landed `ff3ca2e [fix] honor refreshed Word contents spacing and tab stops`. All 43 baselines and right edges match. First baseline 141.98 to 144.50 pt, right edge 511.48 to 538.24 pt. Every link resolves. The longer version has 19 visible page-number errors, also reproduced with byte-identical inputs on the parent. See the T29 decision. This is a geometry pass only. See `.agent-acceptance/2026-12-19-E13-T28/`.
