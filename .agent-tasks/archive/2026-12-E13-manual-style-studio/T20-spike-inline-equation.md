# E13-T20 · [spike] Establish an editable inline equation path and a separate legacy appearance verdict

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T18` · Unblocks `E13-T10`

## Outcome and scope

Distinguish native Office Math from the observed embedded equation and its WMF display. Investigate a bounded, typed import into an editable representation without starting an OLE server. Check whether unsupported legacy formats can retain an isolated validated static display, with explicit author consent and a clear loss-of-editability warning. Do not conflate a preview with an editable expression. Preserve the inline baseline, extent, surrounding text and equation numbering. Do not silently retain the original body in the template.

## Acceptance

Prove save, reopen, edit, export and formula round trip in Word separately from pixel equivalence. Include negative tests for unsupported embedding types, linked objects and untrusted relationships. Record whether native equation editing is possible without loss, with a separate implementation task for approved changes. Keep T10 blocked until the required appearance and reuse journey is verified.

Run `npm run verify`. This is a non-PR investigation. Record a Go or No-Go decision here and update T10 before closing. Keep private artifacts under `.agent-acceptance/<YYYY-MM-DD>-E13-T20/`.

## Decision and evidence

- **Go for a bounded editable equation model.** A local read-only diagnostic checked the embedded equation and display relationships, decoded the observed MathType expression records and wrote an isolated Office Math example without copying any embedded parts. Word recognized one inline equation. The variable edit survived a save and reopen with the radical, superscript, adjacent spacing and literal equation number. Word normalized the minus character. The probe assumes a known stream layout and preference length. It is not a general reader.
- **No-Go for exact appearance.** The two unedited native renders matched each other. The isolated native formula ink was 153 by 24 pixels versus 133 by 31 for the source at 144 dpi. After aligning the two ink origins 1,434 pixels differed. This is a diagnostic, not an acceptance render. Baseline and extent equivalence remain unproven. No static conversion or default format has been approved.
- **No-Go for current product reuse.** An editable import, ODXML round trip, adjacent text edit and DOCX export flattened native fraction content with a warning. The legacy object disappeared without a specific warning. A fixed native equation survived separately. A standalone validated WMF control survived only in the fixed story. It does not establish support for the embedded equation display.
- The synthetic probe rebuilt, reopened and exported 14 relationship and object configurations in both retained and replaced regions. All 28 removed wrapped objects, embeddings, display parts and untrusted targets. Two malformed standalone element variants left inert markup. Validation alone accepted a managed ZIP with an unreferenced embedding. The dirty package was never pinned or saved.
- Separate the package validation, conversion warnings, editable representation and legacy import work. Keep the original body out of the master and keep T10 blocked until the full original and varied-content journeys pass. No OLE activation or replay of source payloads.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / equation review`
- **Claimed At** — `2026-12-19T12:04:48+08:00`
- **Branch / Base SHA / Worktree** — `main` / `86ac035` / main checkout
- **Modified / Uncommitted** — None outside task records. Diagnostic materials remain local.
- **Last Green Command** — `npm run verify` on clean `86ac035`. Independent evidence review. Local synthetic harness passed three diagnostic tests.
- **Blocker** — None for this investigation. Legacy export behavior is undecided. T10 stays blocked.
- **Next First Action** — Harden package validation and report formula conversion losses before implementing the typed model.
- **Decisions** — The Word-only edit survived. Existing import and export lose formula structure. No visual equivalence or global image-policy change.

## 进度日志（追加写）

- `2026-12-19` — Split from the measured academic acceptance gaps in E13-T10.
- `2026-12-19` — Verified structured editing in Word outside the product. The product conversion and visual experiments both identified gaps. Evidence in `.agent-acceptance/2026-12-19-E13-T20/`.
