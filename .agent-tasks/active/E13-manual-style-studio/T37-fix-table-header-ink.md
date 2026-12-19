# E13-T37 · [fix] Keep authored header text visible without a table fill

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T10` · Unblocks `E13-T11`

## Outcome and scope

On the detached report, selecting a grid and no header fill emitted white text in all 19 header cells. Use the table header typography when no header shading is painted. Apply the contrast color only to actual header fills. Preserve explicit run colors, three-line tables and mapped native styles.

## Acceptance

Exercise grid and zebra headers with filled and absent backgrounds, explicit run colors, three-line mode and native styles in portable compiler tests. Compare the unaltered diagnostic document in Word before and after the change. Verify fixed forms and the letter control. This change alone cannot close T11.

Run `npm run verify`, update the owning specification and keep evidence in `.agent-acceptance/<YYYY-MM-DD>-E13-T37/`. Repeat the affected authoring and Word checks before closing T11.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `-`
- **Claimed At** — `-`
- **Branch / Base SHA / Worktree** — `-`
- **Modified / Uncommitted** — `-`
- **Last Green Command** — `-`
- **Blocker** — `-`
- **Next First Action** — Reproduce the T11 observation with a portable example.
- **Decisions** — Preserve the full original comparison and the separate changed-document check.

## 进度日志（追加写）

- `2026-12-19` — Split from the technical report investigation.
