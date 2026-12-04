## Summary

- **PR Type (strictly single-type; pick one):** `[feat]` / `[fix]` / `[perf]` / `[refactor]` / `[docs]` / `[test]` / `[chore]`
- **Core Changes:**
- **Related Issues / ADRs:**

---

## Pre-Merge Checklist

- [ ] **PR Type Purity:** `[refactor]` includes zero behavior or threading-model changes and leaves existing assertions and Golden fixture contents intact; `[fix]` / `[perf]` / `[feat]` includes targeted automated tests.
- [ ] **Engineering Invariants:** Pure Rust with zero C/C++ native build dependencies; `DocBlock` and `OneDocToolName` exhaustiveness preserved without `_ =>` wildcards or defensive fallbacks; zero dead code or permanent shims.
- [ ] **Code-to-Doc Sync:** Checked [AGENTS.md#code-to-doc-ownership](../AGENTS.md#code-to-doc-ownership) and updated all impacted SSOT documents.
- [ ] **English-Only Documentation:** All modified documentation (except `README.zh-CN.md`) is written in English and passes `INV-7`.
- [ ] **Local Windows Gate Passing:** Executed `npm run verify` (`verify:fe`, `test:rust`, `check:rust`, `check:docs`) with exit code `0`, and verified zero trailing whitespace or CRLF contamination (`git diff --check`).
- [ ] **Desktop Smoke Verification (as applicable):** For UI / IPC / style / Agent changes, verified affected steps in the [12-step desktop smoke checklist](../docs/guides/DEVELOPMENT_AND_TESTING.md) under `npm run tauri dev`.

---

## Local Verification Output

```text
# Paste key passing summary from `npm run verify` (and desktop smoke results when applicable)
```
