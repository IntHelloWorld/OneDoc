# E13-T09 · [spike] Validate the government letter through Studio

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T08` · Non-PR investigation

## Outcome and scope

Time-box the letter to one working day. Start with the original DOCX in Studio. Keep the masthead, rules, front table and trailing matter in native flow. Let the user set a meaningful title and body range and mark an actual fixed value. Check that the body remains writable at the intended boundaries.

Inspect the directly formatted paragraphs, including any with no named paragraph style. Compare title and body font, line rule, indents, blank paragraphs and signature alignment. Use only the exposed controls to configure the template. Record any unrepresentable property and affected page.

## Checks

Repeat the T02 recipe through T03–T08 and the normal editor. Watch the transition between fixed and editable material, the page number field and the last table. Diagnose the first discrepancy using the T01 differences and the effective properties shown in T05.

## Acceptance

The letter must pass the [full Word and reuse checks](./EPIC.md). Grow the body past a page break and then shorten it. Verify the signature and trailing table follow without artificial spacers, extra breaks or a stale field. Reopen the clean template again to confirm no authored body has leaked into it.

This investigation has no product commit. Run `npm run verify` for Tier 0 and exercise the actual app with Microsoft Word. Keep private run evidence in `.agent-acceptance/<YYYY-MM-DD>-E13-T09/`. If either check fails, record the blocker, split any required change into its own task and rerun before closing.

## Findings and decision

Record the tested revision, environment, observed result, first failure if any, Go/No-Go decision and follow-up task IDs here. Omit document contents, filenames, hashes and machine-specific paths.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `-`
- **Claimed At** — `-`
- **Branch / Base SHA / Worktree** — `-`
- **Modified / Uncommitted** — `-`
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Confirm the intended title, body, signature and fixed field against the original letter in the tree and A.
- **Decisions** — This is the first complete proof of user-authored layout, including direct formatting and natural reflow.

## 进度日志（追加写）

- `2026-12-13` — Scoped E13-T09 from design 08 and the manual authoring brief.
- `2026-12-18` — Moved template delivery to T08 and made the letter the first end-to-end verdict.
