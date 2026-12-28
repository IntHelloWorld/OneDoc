# E16-T01 · [feat] Start OneDoc Next independently and separate content from style

[E16](./EPIC.md) · [MVP requirements](../../../onedoc-next/MVP.md) · Acceptance A1 · Depends on no prior task

## Scope

Give `onedoc-next/` its own dependency manifests, locked dependencies, desktop identity, development ports, data roots and local launch, build and verification commands. Keep the existing app runnable. Avoid loading its store, template library, recovery files or Sidecar. Document verification from a fresh copy of the directory. Preserve root checks and explicitly cover the new directory in its own checks.

Open an empty body and a small example through the desktop shell. Define the smallest content and template contracts needed by the eight groups, numbering, page settings and image ownership. Decide the native save format and version boundary for new documents before other tasks rely on it. Validate external input, fail explicitly on incompatible versions and retain exhaustive handling across TypeScript and Rust.

Use existing implementations as references. Migrate only the required behavior and its tests. Avoid copying the old workspace or creating a shared framework.

## Acceptance

- Run the documented setup, build and tests from a clean copy of the new directory without ancestor dependencies. Confirm the example renders in the new shell.
- Launch both versions together. Confirm separate ports, writable data locations and recovery locations. Check that no storage is shared implicitly. Repeat the check with saved documents in T06.
- Round-trip representative document and style data separately. Test invalid content and ensure a style change leaves authored content untouched.

Follow the [Epic verification and exit criteria](./EPIC.md#verification-and-exit). Include automated coverage and a Tier 1 desktop demonstration for this milestone.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — Codex / E16
- **Claimed At** — 2026-12-28T17:34:30.9975397+08:00
- **Branch / Base SHA / Worktree** — main / c92f03e / E:/Projects/OneDoc
- **Modified / Uncommitted** — None. Task branch retired after publication.
- **Last Green Command** — npm run verify in both projects, followed by npm run verify -- --reuse on main and live desktop checks.
- **Blocker** — None
- **Next First Action** — Use the water sample to compare report and brief under Word in E16-T02.
- **Decisions** — Use independent com.onedoc.next storage and v1 UTF-8 JSON .odn documents with embedded images and template snapshots, plus .odnt templates. Decode strict named records before native validation.

## 进度日志（追加写）

- `2026-12-28` — Defined scope and acceptance for A1. Planning only.
- `2026-12-28` — `c92f03e [feat] Launch OneDoc Next with independent document and style contracts`. A1 passed. Fresh independent npm ci, npm run verify and desktop:build plus a live release run matched the dev sample. Root verify:changed and clean verification passed, as did 7 Next frontend and 6 native tests and independent review. Tier 1 exercised both apps together under a shared disposable home, separate WebViews and ports, file and recovery isolation, a failed startup and retry, the empty draft, all eleven sample blocks, outline and group navigation. 15 PNGs and 194 frames, no blank frames, unexpected errors or new leftover processes. The legacy development page requested its optional missing favicon.
