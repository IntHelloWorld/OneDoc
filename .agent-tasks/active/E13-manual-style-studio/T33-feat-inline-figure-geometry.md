# E13-T33 · [feat] Control both figure dimensions and figure and caption paragraph layout

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T29` · Unblocks `E13-T10`

## Outcome and scope

Both PNG assets retain their original bytes and widths. The generated heights differ by 2,556 and 3,810 EMU. The images are 11.70 pt left of their expected positions. The three captions use different line rules, indents and colors. Represent explicit dimensions and paragraph settings without replacing either drawing with a fixed background. Preserve aspect-based sizing when no height was supplied.

## Acceptance

Verify independent width and height, alignment, indentation, preceding and following gaps, caption weight and color. Reject out-of-bounds dimensions. Round-trip assets through a detached document and measure image and caption positions in Word. Do not change the generic image whitelist or ZIP limits.

Pair the change with targeted regression tests and the owning specification. Run `npm run verify`, repeat the affected Word journey and recheck the letter before returning to T10. Preserve the security and cross-language contracts in the Epic. Keep private artifacts under `.agent-acceptance/<YYYY-MM-DD>-E13-T33/`.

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
