# E13-T34 · [feat] Preserve native equation typography and inline position

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T29` · Unblocks `E13-T10`

## Outcome and scope

The semantic radical, exponent, eight math characters, surrounding spaces and number remain. The equation is still 10.56 pt in a 12 pt paragraph, and its ink is 134 by 21 pixels instead of 153 by 24. Preserve supported face, size, upright and italic math runs and control formatting, the distinct paragraph line rule and the baseline positions on the adjoining runs. Keep native Office Math first and retain the bounded MathType reader.

## Acceptance

Verify the direct native import and the legacy conversion with the same structured controls. Reopen and edit in Word. Check measured math ink, the exponent, surrounding run positions and the equation number. Keep unsupported forms explicit. Never activate or forward an embedded payload. Preserve the established security limits and golden fixtures.

Pair the change with targeted regression tests and the owning specification. Run `npm run verify`, repeat the affected Word journey and recheck the letter before returning to T10. Preserve the security and cross-language contracts in the Epic. Keep private artifacts under `.agent-acceptance/<YYYY-MM-DD>-E13-T34/`.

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
