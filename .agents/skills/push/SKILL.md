---
name: push
description: >-
  Commit and push repository changes according to OneDoc's commit-batching,
  task-workspace isolation, verification, and push guardrails. Use when invoked
  via /push or when the user asks to commit and push current changes.
---

# OneDoc Safe Commit & Push (`/push`)

Package current working-tree changes into clean, rule-compliant commit(s),
verify required local gates at `HEAD`, and push safely to `origin`.

## Authoritative References

Follow these project rules strictly without overriding them:

- [AGENTS.md](../../../AGENTS.md): PR type purity, adaptive batched commit
  discipline, Code-to-Doc ownership, Pre-Commit checklist, and AI Agent Task
  Workspace rules.
- `.agent-tasks/README.md` Section 4: two-step isolated `chore(tasks)` commits,
  reverse contamination checks, non-`main` branch `.agent-tasks/` ban, and
  graded `git push` guardrails.
- [DEVELOPMENT_AND_TESTING.md](../../../docs/guides/DEVELOPMENT_AND_TESTING.md)
  Sections 1.2 & 2: `git diff --check` hygiene and local verification gates.

## Workflow

1. **Inspect Git State**
   - Run `git status --short --branch`, `git diff --stat`, and
     `git log -n 5 --oneline`.
   - Stop and report immediately on detached `HEAD`, unfinished merge/rebase,
     or unintended scratch/local/sensitive files (never stage
     `.agent-acceptance/` or temporary artifacts).

2. **Run Pre-Commit Hygiene & SSOT Sync**
   - Run `git diff --check` to verify clean `LF` endings and zero whitespace or
     conflict errors.
   - Check modified paths against the Code-to-Doc Ownership table in
     [AGENTS.md](../../../AGENTS.md); if `AUTO-GEN` blocks drifted, run
     `node scripts/verify-docs.mjs --write` before committing.

3. **Partition & Commit Cleanly**
   - If the working tree and index are already clean, skip to Step 4.
   - **Isolate `.agent-tasks/`**:
     - On non-`main` branches, never stage or commit `.agent-tasks/` (enforced
       by `INV-8`).
     - On `main`, commit `.agent-tasks/` lifecycle changes exclusively via the
       two-step `--only` procedure in `.agent-tasks/README.md` Sections 4.1-4.2
       and verify `git diff --cached --name-only -- .agent-tasks/` is empty
       before every non-task commit.
   - **Batch non-task changes**:
     - Follow the single-type PR and adaptive batched commit rules in
       [AGENTS.md](../../../AGENTS.md): keep a single cohesive change in one
       commit; split multi-concern diffs into logically ordered commits paired
       with their tests and coupled SSOT/`AUTO-GEN` updates.
     - Never amend or squash existing `chore(tasks)` commits.

4. **Verify Gates at Clean `HEAD`**
   - Confirm `git status --short` is empty.
   - Fetch remote refs (`git fetch origin`) and inspect the outgoing commit
     diff against `origin/<branch>` (or `main` for a new branch without
     upstream). If nothing is ahead of `origin/<branch>`, report that the
     branch is already clean and up to date, and stop.
   - Run the required gate per `.agent-tasks/README.md` Section 4.3:
     - `.agent-tasks/`-only diff on `main`: `npm run check:docs`.
     - Any non-task change: use `npm run verify -- --reuse` for the full
       gate at the clean push HEAD. This reruns branch-sensitive checks on a
       matching recent full pass and runs the entire gate on a miss.
       Use fresh `npm run verify` for milestone or Epic sign-off.
       A targeted pass or preview cannot authorize a push.
   - If any gate fails, stop and report without pushing.

5. **Enforce Graded Push Guardrails & Push**
   Apply `.agent-tasks/README.md` Section 4.3 strictly:
   - **`main`**: verify `git merge-base --is-ancestor origin/main main`; if
     remote is ahead or diverged, stop and report immediately (never auto-merge
     or force-push `main`). Otherwise run `git push origin main`.
   - **`task/*`**: short-lived `task/*` branches do not require a remote push
     when landing immediately to `main` in the same session; push via
     `git push -u origin <branch>` (`--force-with-lease` allowed only after an
     intentional rebase on `task/*`) for cross-session backup/handoff or
     explicit branch pushes, and delete both local (`git branch -d`) and any
     remote (`git push origin --delete`) refs immediately after `--ff-only`
     landing and pushing `main`.
   - **Other branches**: run `git push -u origin <branch>` only when
     fast-forward; stop and report if diverged.
   - If SSH closes the connection during fetch or push, follow the shared
     retry budget in `.agent-tasks/README.md` Section 4.3. Allow up to three
     retries after the initial attempt. Check the remote ref before resending
     a push. Stop on success and block only after the retries are exhausted.
     Stop and report other failures immediately.

6. **Report Summary**
   - Output the committed/pushed `<sha7> <subject>` list, the verification gate
     that passed, and the updated remote branch ref.
