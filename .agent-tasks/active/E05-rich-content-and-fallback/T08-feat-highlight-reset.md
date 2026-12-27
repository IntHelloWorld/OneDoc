# E05-T08 · [feat] Preserve explicit highlight resets in direct Word material

[E05](./EPIC.md) · Depends on `E05-T01` · `task/E05-T08-highlight-reset`

## Outcome and scope

The long original contains explicit highlight resets in text, end marks and structured controls. Preserve supported explicit off values through direct conversion, typed storage, editing and Word emission. Keep omission distinct. A reset alone does not license an unsupported field or structured control.

## Acceptance

Test omission, explicit reset, active highlights outside the supported subset, malformed input, round trip and unchanged legacy fixtures. Recheck the first retained long paragraph and a detached fixture.

Keep the retained originals and desktop evidence local. Run targeted checks and a fresh full verification on the clean task commit. Exercise the affected Studio path on WebView2. An isolated conversion pass does not establish full-document fidelity or replace the E14 original-file gates.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Unclaimed
- **Claimed At** — Pending
- **Branch / Base SHA / Worktree** — Pending
- **Modified / Uncommitted** — None
- **Last Green Command** — Pending
- **Blocker** — None
- **Next First Action** — Reproduce the gap with a synthetic DOCX and check the retained case.
- **Decisions** — Preserve all legacy golden fixtures and reject unsupported combinations explicitly.

## 进度日志（追加写）

- `2026-12-27` — Scoped from the E14-T22 direct authoring preflight.
