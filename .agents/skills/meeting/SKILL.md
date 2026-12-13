---
name: meeting
description: >-
  Convene a multi-model Swarm meeting with the current model, Opus 5.5 High,
  and gpt-6.2-astra (via local pi agent), coordinated by a Meeting Secretary
  subagent that converges on an optimal proposal and stops deadlocks early to
  report unresolved issues to the user. Use when invoked via /meeting or when
  asking multiple models to debate and finalize a proposal.
---

# Multi-Model Swarm Meeting (`/meeting`)

Run a bounded design discussion across three model perspectives -- **current model**, **Opus 5.5 High**, and **`gpt-6.2-astra` via local `pi`** -- moderated by a neutral **Meeting Secretary** (`@secretary`) using `/swarm`.

## Defaults (User-Overridable)

- `MAX_ROUNDS = 4` (hard cap; never run Round 5)
- `STAGNATION_LIMIT = 2` (2 consecutive rounds without stance change or new evidence freezes that dispute immediately)
- Local `pi` target: `$null | pi -p --model openai-codex/gpt-6.2-astra --thinking xhigh --tools "read,grep,find,ls" --no-mcp`

## Workflow

### 1. Preflight & Bootstrap Swarm
1. Distill a clear, self-contained brief covering the proposal/topic, constraints (respect [AGENTS.md](../../../AGENTS.md)), relevant file paths, and numbered decision points (`D1..Dk`).
2. Verify local `pi` readiness before starting:
   ```powershell
   pi auth check --model openai-codex/gpt-6.2-astra
   ```
   If not `ready`, stop and ask the user to run `pi auth login openai-codex`.
3. Enable and initialize Swarm:
   - Call `swarm` `action: "title"` (`"Meeting: <short topic>"`).
   - Load the `swarm_pane` skill before adding workers.
   - Call `swarm` `action: "models", all: true` to look up the exact **Opus 5.5 High** model name. If missing, stop and ask the user which model to use instead (never silently substitute).
4. Pick an ephemeral folder outside the Git repo under `<Artifact Directory Path>/scratch/meeting-<YYYYMMDD-HHMMSS>/` and an alphanumeric `--session-id` (e.g., `meeting-20261207-0035`) to persist Astra's `pi` session across rounds.

### 2. Spawn 4 Read-Only Swarm Workers (`workspace: "inherit"`)
Remind all workers that repository files are strictly **read-only** during `/meeting` (no edits or writes to repo code):

- **`current`** (omit `model` to inherit current model): independent panelist.
- **`opus`** (`model` = exact Opus 5.5 High model from `models`): independent panelist.
- **`astra`** (use a fast/default model): strictly a transparent relay for `gpt-6.2-astra` (never writes its own opinions). On each round, write the round prompt (UTF-8) to `<meetingDir>/round-<N>.md`, run:
  ```powershell
  $null | pi -p --model openai-codex/gpt-6.2-astra --thinking xhigh --tools "read,grep,find,ls" --no-mcp --session-dir "<meetingDir>/pi-sessions" --session-id "<sessionId>" "@<meetingDir>/round-<N>.md" "Respond to the attached meeting prompt."
  ```
  (always pipe `$null |` into `pi -p` so non-TTY `run_command` stdin closes immediately instead of hanging for EOF, quote `"read,grep,find,ls"` so PowerShell does not split comma-separated tools into spaces, and quote `"@..."` so `@` is not parsed as splatting; reuse `--session-dir` and `--session-id` across rounds; run with `WaitMsBeforeAsync: 10000`, `NotificationTimeoutSeconds: 240`), and post `pi`'s stdout verbatim on the board -- or report any non-zero error immediately to `@coordinator` and `@secretary`.
- **`secretary`** (omit `model`): neutral Meeting Secretary subagent that does not take sides, maintains the consensus/dispute ledger across `@current`, `@opus`, and `@astra`, enforces stop rules, and writes the final synthesis and deadlock report.

### 3. Run Bounded Deliberation (Max 4 Rounds, Early Deadlock Stop)
1. **Round 1 (Independent)**: `@current`, `@opus`, and `@astra` receive the identical brief in parallel and post independent analyses with evidence/file citations before reacting to peers. Once all 3 post, wake `@secretary` to lock agreed points and isolate open disputes.
2. **Rounds 2-4 (Focused Convergence)**: Post `@secretary`'s open disputes and prior-round peer positions to all 3 panelists (`@astra` forwards them verbatim via `round-<N>.md`). Panelists MUST reply **only** to open disputes, marking each with `[REVISED]`, `[CONCEDED]`, or `[MAINTAINED - NEW EVIDENCE: ...]`; pure repetition counts as zero progress.
3. **Secretary Stop Rules** (evaluated after every round):
   - **Consensus**: All points agreed -> stop immediately and compile the **Final Optimal Proposal**.
   - **Per-issue deadlock**: Any dispute with **2 consecutive rounds of no stance change and no new evidence** is frozen immediately as unresolved and removed from further debate.
   - **User-judgment shortcut**: Any dispute that reduces to missing user preference, product priority, or risk appetite (unsettleable from codebase facts) is frozen after Round 2.
   - **Hard stop**: Halt the meeting as soon as zero open disputes remain, or after Round 4 at the latest (never debate infinitely). If any panelist or `pi` command fails, halt and report the error immediately.

### 4. Deliver Result & Clean Up
1. Present `@secretary`'s **Final Optimal Proposal** (synthesizing all agreed decisions).
2. If any issues were frozen as deadlocked, report them clearly to the user with each model's stance (`Current Model`, `Opus 5.5 High`, `GPT-6.2-Astra`), core trade-offs, and concrete options for the user to decide.
3. Clean up by calling `swarm` `action: "kill"` on `current`, `opus`, `astra`, and `secretary` once outputs are captured.
