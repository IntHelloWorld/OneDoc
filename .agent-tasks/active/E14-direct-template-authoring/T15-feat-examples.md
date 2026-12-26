# E14-T15 · [feat] Keep examples in the authoring master only

[E14](./EPIC.md) · [Design](../../../docs/specs/TEMPLATE_AUTHORING.md) · Depends on `E14-T11`, `E14-T12`, `E14-T13` · `task/E14-T15-examples`

## Outcome and scope

Mark a selected range as example-only, edit it, restore it to ordinary content or replace it with neutral examples. Include heading levels, paragraphs, pictures, captions and tables, retaining reusable styles and an empty writing start where needed. Show affected fields or locks before conversion. Store and reopen authoring samples separately under the reviewed contract.

Show what the master retains when saving or sharing, with an explicit removal or substitution action. Build the writing instance from allowed content and referenced assets. Exclude author-only data from its embedded template, attached assets, history, recovery, search, outline, counts, exported files, writing Agent context and tools.

## Acceptance

- Include private sample headings in numbering diagnostics and exercise direct Agent reads of known proof paths alongside workspace search. Inspect pending proposals, recovery and asset names. Verify projection occurs before any writing state is published.
- Seed distinct synthetic text, field values and binary assets. Verify author and full proof input retain them after source-free reopen, while every writing surface and exported package excludes them. Retain assets also referenced by live content. Check a sample-only body yields a writable start with the intended styles.
- Exercise conflict cancellation, undo, replacing private samples before sharing, deleted sample headings, empty content and templates without examples. Prove no unintended field defaults or orphan relationships survive.

Tier 1. Run `npm run verify` and exercise the affected path in `npm run tauri dev`. Keep lossless screenshots, transition frames and error logs local. Confirm zero unexpected console, page or IPC errors.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E14
- **Claimed At** — `2026-12-26T22:19:43+08:00`
- **Branch / Base SHA / Worktree** — `main` / `7d426bd` / merged task branch and worktree removed
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on `7d426bd`, independent review and Tier 1 desktop checks passed.
- **Blocker** — None.
- **Next First Action** — None for this subtask.
- **Decisions** — Keep ordered example IDs in the master only. Remove affected bindings and clear linked defaults on confirmation. Resolve writing references through the active document, workspace or explicit attachments, excluding Studio artifacts.

## 进度日志（追加写）

- `2026-12-20` — Planned the scope and acceptance criteria for E14-T15.
- `2026-12-26` — Landed `7d426bd [feat] Isolate Studio proofs and private references from writing tools`. Includes `aea8166` for the master and writing projection. Independent review, Windows full verification and Tier 1 passed. Reopened without the original and checked five samples, cancellation, restore, neutral replacement, deletion and undo. Inspected the master, new `.od`, independent DOCX and neutral share for private markers, initial values and both image hashes. Three known private paths were denied, while a public control file was readable and searchable. See `.agent-acceptance/2026-12-26-E14-T15/exampleVerified/` for 8 screenshots, 592 frames and local audits.
