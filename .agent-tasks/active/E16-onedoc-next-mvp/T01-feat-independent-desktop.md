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

- **Claimant / Session** — -
- **Claimed At** — -
- **Branch / Base SHA / Worktree** — -
- **Modified / Uncommitted** — -
- **Last Green Command** — -
- **Blocker** — -
- **Next First Action** — Trace startup dependencies and choose isolated application identifiers before creating the smallest runnable shell.
- **Decisions** — See the [product boundaries](../../../onedoc-next/MVP.md#8-boundaries).

## 进度日志（追加写）

- `2026-12-28` — Defined scope and acceptance for A1. Planning only.
