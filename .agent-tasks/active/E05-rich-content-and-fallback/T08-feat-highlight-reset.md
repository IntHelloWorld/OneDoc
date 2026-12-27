# E05-T08 · [feat] Preserve explicit highlight resets in direct Word material

[E05](./EPIC.md) · Depends on `E05-T01` · `task/E05-T08-highlight-reset`

## Outcome and scope

The long original contains explicit highlight resets in text, end marks and structured controls. Preserve supported explicit off values through direct conversion, typed storage, editing and Word emission. Keep omission distinct. A reset alone does not license an unsupported field or structured control.

## Acceptance

Test omission, explicit reset, active highlights outside the supported subset, malformed input, round trip and unchanged legacy fixtures. Recheck the first retained long paragraph and a detached fixture.

Keep the retained originals and desktop evidence local. Run targeted checks and a fresh full verification on the clean task commit. Exercise the affected Studio path on WebView2. An isolated conversion pass does not establish full-document fidelity or replace the E14 original-file gates.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E14 unblock
- **Claimed At** — 2026-12-27T12:09:37+08:00
- **Branch / Base SHA / Worktree** — `main` / `3e2780b` / merged task branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on `3e2780b`, independent review and Tier 1 desktop checks passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Represent explicit resets independently of omission. Check Word ownership of the active property, character and parent references and reject unrepresentable character styles on page breaks. Do not enable colored highlights, objects or fields.

## 进度日志（追加写）

- `2026-12-27` — Scoped from the E14-T22 direct authoring preflight.
- `2026-12-27` — Landed `3e2780b [feat] Preserve explicit highlight resets on text and paragraph marks`. Tier 1 highlightB verified the four separate resets on text, paragraph marks and a break after removing the source, reopening and exporting independently. Paired Word references matched both synthetic pages and all three pages of the first original. The long original advanced from child 1 to an independent complex-script switch on child 17. All other retained originals remained unpublished on rejection. Evidence is local under `.agent-acceptance/2026-12-27-E05-T08/`.
