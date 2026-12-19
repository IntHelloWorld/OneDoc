# E13-T20 · [spike] Establish an editable inline equation path and a separate legacy appearance verdict

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T18` · Unblocks `E13-T10`

## Outcome and scope

Distinguish native Office Math from the observed embedded equation and its WMF display. Investigate a bounded, typed import into an editable representation without starting an OLE server. Check whether unsupported legacy formats can retain an isolated validated static display, with explicit author consent and a clear loss-of-editability warning. Do not conflate a preview with an editable expression. Preserve the inline baseline, extent, surrounding text and equation numbering. Do not silently retain the original body in the template.

## Acceptance

Prove save, reopen, edit, export and formula round trip in Word separately from pixel equivalence. Include negative tests for unsupported embedding types, linked objects and untrusted relationships. Record whether native equation editing is possible without loss, with a separate implementation task for approved changes. Keep T10 blocked until the required appearance and reuse journey is verified.

Run `npm run verify`. This is a non-PR investigation. Record a Go or No-Go decision here and update T10 before closing. Keep private artifacts under `.agent-acceptance/<YYYY-MM-DD>-E13-T20/`.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `-`
- **Claimed At** — `-`
- **Branch / Base SHA / Worktree** — `-`
- **Modified / Uncommitted** — `-`
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Reproduce the specific T10 observation on a minimal example.
- **Decisions** — Require zero changed pixels for the full case before accepting T10.

## 进度日志（追加写）

- `2026-12-19` — Split from the measured academic acceptance gaps in E13-T10.
