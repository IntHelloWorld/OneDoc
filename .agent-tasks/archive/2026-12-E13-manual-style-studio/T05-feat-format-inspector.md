# E13-T05 · [feat] Inspect effective source formatting beside template settings

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T04` · `task/E13-T05-format-inspector`

## Outcome and scope

Let the author select a paragraph or run in the tree or A and see the effective source formatting next to the current template setting for a deliberately chosen role. Identify the selected part, paragraph, run and section. Selection, navigation and switching roles never apply formatting, generate claims or write to the library.

Resolve document defaults, named style inheritance, theme fonts and explicit paragraph and run properties in the appropriate order. Include East Asian and Latin typefaces, size, weight, alignment, indents and units, line spacing rule and value, paragraph spacing, pagination controls, grid behavior and relevant numbering. Retain raw precision where a rounded display would conceal a difference. Distinguish mixed runs, inherited values, explicit overrides and unknowns. Show where a value comes from and where the current model cannot express it.

Prioritize differences found in T02. Keep fixed, writable and locked context visible. For tables or header/footer content, identify the exact cell or story and show applicable properties. When a property cannot be established, explain the limitation and preserve the native value. Never invent a preset match.

## Integration points

Review `docx_inspector` style resolution, paragraph parsing and theme support, the Studio source mapping, `StudioInspectorPanel` and typed Studio IPC. Reuse existing parsing and keep source observations separate from the authored profile. Review style, frontend and IPC SSOTs.

## Acceptance

Begin with a directly formatted title and body. Selecting the body card on the baseline exposed zone controls without effective source properties. Verify the actual inherited and direct values side by side.

Inspect the letter's directly formatted title and body without a named paragraph style. Compare selected values with Word's formatting controls and the underlying OOXML. Cover a based-on chain, conflicting direct properties, mixed scripts and font runs, exact versus minimum line spacing, a shared header and missing data. Verify zero changes to history, template bytes and B revision while inspecting.

Add targeted tests and run `npm run verify` plus Tier 1 in `npm run tauri dev`. Capture the changed WebView2 interaction, PNGs and transition frames with zero unexpected console or IPC errors under `.agent-acceptance/<YYYY-MM-DD>-E13-T05/`.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / E13 source formatting`
- **Claimed At** — `2026-12-18T13:46:26.344Z`
- **Branch / Base SHA / Worktree** — `main` / `4d2537e` / main checkout
- **Modified / Uncommitted** — None.
- **Last Green Command** — `npm run verify` on the task branch and main. Independent review and Tier 1 passed.
- **Blocker** — None.
- **Next First Action** — Proceed to T06 with explicit initial and specimen content in B. T07 can also start.
- **Decisions** — Read the original session, keep comparison roles local and preserve source units, origins and unsupported values.

## 进度日志（追加写）

- `2026-12-13` — Scoped E13-T05 from design 08 and the manual authoring brief.
- `2026-12-18` — Prioritized inspection of actual source values. Preview rendering moves to T06.
- `2026-12-18` — `4d2537e [feat] inspect original Word formatting beside a chosen template role`. Both full gates passed with 477 frontend, 33 Sidecar, 53 integration and 307 Rust tests. The new session inspector brings the IPC registry to 63 commands. Tier 1 matched 32 grouped Word and OOXML checks over five direct-format paragraphs, located both cells of the issuing table, and resolved regular and even shared headers with mixed runs. Navigation left the template clean and kept B unchanged. Captured 26 stills and 69 final frames with no unexpected runtime errors. See `.agent-acceptance/2026-12-18-E13-T05/report.md`.
