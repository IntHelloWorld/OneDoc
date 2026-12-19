# E13-T18 · [spike] Decide how to reproduce fixed artwork and inline equation appearances safely

[E13-manual-style-studio](./EPIC.md) · Depends on `E13-T09` · Unblocks `E13-T10`

## Outcome and scope

A fixed EMF drawing lost its relationship and placement on sanitization. A separate writable equation uses a WMF preview nested inside an OLE object. Investigate whether each individual visible element can be represented by a validated inert rendition at its exact inline extent under ADR-0010. Distinguish ordinary editable PNGs from fixed artwork. Never activate objects, copy embedded binaries, allow vector containers through the raster policy or use a page image.

## Acceptance

Require reproducible Word evidence for each graphic, independent of the surrounding body. Specify safe rejection and an actionable diagnostic when no safe conversion is possible. Record the decision and split approved implementation and tests into separate tasks. Keep T10 blocked until the original visible artwork and the substantive writing region both pass.

Run `npm run verify`. This is a non-PR investigation. Record a Go or No-Go decision here and update T10 before closing. Keep private artifacts under `.agent-acceptance/<YYYY-MM-DD>-E13-T18/`.

## Findings and decision

**No-Go for the current image paths on `34bf91f`.** Two full Word renders of the illustrated document were stable. Independent PDF operator measurements located exactly two isolated forms on the same pages, with identical bounds and operation counts. These observations establish candidates for controlled measurement. A matching rectangle alone does not prove identity or pixel equivalence after re-export.

- The fixed drawing on page one has a single image inside its PDF form. Its rendered extent matches the source drawing. The current sanitizer strips the EMF relationship and placement. A user-supplied safe image could be inserted in a fixed-zone copy, but there is no supported automatic replacement or exact placement guarantee.
- The equation on page nine has five paths and four text operations in its form, with no raster image. The original appearance sits inside a line of text with an explicit baseline shift. The current image block occupies a standalone paragraph. Copying the preview into an ordinary image block cannot reproduce that layout or preserve equation editing.
- **Go for bounded native-format work.** The author requested vector and embedded equation support. The fixed drawing is an EMF with a nested legacy metafile and bitmap data. The inline object is a legacy equation with a distinct WMF preview, not a native Office Math node. Widening only the generic image allowlist would not bind that preview or retain an editable equation. T19 owns native template vector validation. T20 owns editable equation feasibility and the separate display verdict.
- Retain the existing generic image-source restrictions in ADR-0010. Reject unsupported replacements with an explicit location, fixed or editable context and reason. Do not activate OLE, retain its payload, widen the image allowlist or use a page capture. Individual inert appearances must be bound unambiguously to the correct source element, validated within resource limits, placed at the exact extent and baseline, and checked against Word before a product implementation is accepted.
- Keep T10 blocked. Test individual renditions and inline placement separately before committing to a data model. A visual replacement alone would lose native formula editing. No product changes in this investigation. The next tasks must measure the actual native output in Word.

## 接力现场（Handoff，暂停时覆盖写）

- **Claimant / Session** — `Codex / artwork investigation`
- **Claimed At** — `2026-12-19T11:28:39+08:00`
- **Branch / Base SHA / Worktree** — `main` / `34bf91f` / main checkout
- **Modified / Uncommitted** — Task records only. Evidence remains local.
- **Last Green Command** — `npm run verify` on `34bf91f`. Two independent Word PDF measurements found the same two individual graphics.
- **Blocker** — None for the investigation. The two product gaps remain blockers for T10.
- **Next First Action** — T19 validates native fixed drawings. T20 evaluates the embedded equation and its editable representation independently.
- **Decisions** — No-Go for generic file allowlisting. Go for separately validated Word-native graphics and equation work.

## 进度日志（追加写）

- `2026-12-19` — Split from the measured academic acceptance gaps in E13-T10.
- `2026-12-19` — Verified two independently rendered instances of each graphic and isolated the distinct placement and editing constraints. `npm run verify` passed on `34bf91f`. Evidence in `.agent-acceptance/2026-12-19-E13-T18/`.
