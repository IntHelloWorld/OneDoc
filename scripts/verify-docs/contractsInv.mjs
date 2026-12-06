import {
  compareLex,
  diffSets,
  pascalToSnake,
  readUtf8Lf,
  renderInlineIndexBlock,
  resolveFirstExisting,
  skipQuotedLiteral,
  stripCStyleComments,
  syncAutoGenBlock,
  writeUtf8Lf,
} from "./fsAndMarkdown.mjs";

/**
 * Cross-boundary contract invariants (INV-1, INV-2, INV-3):
 * - INV-1: Tauri commands sync (Rust generate_handler! <-> IPC_AND_SIDECAR_RPC.md)
 * - INV-2: Agent tools sync (ONEDOC_TOOL_DEFINITIONS <-> AGENT_TOOLS_AND_LINTER.md)
 * - INV-3: DocBlock variants three-way equality (TS == Rust == OD_FORMAT_AND_ODXML.md)
 */

// ============================================================================
// INV-3: DocBlock 13-Variant Three-Way Equality (TS == Rust == Spec Doc)
// ============================================================================

export function extractTsDocBlockVariants(tsSource) {
  const cleaned = stripCStyleComments(tsSource, {
    allowSingleQuoteStrings: true,
  });
  const match = /\bexport\s+type\s+DocBlock\s*=/.exec(cleaned);
  if (!match) {
    throw new Error(
      "Could not locate `export type DocBlock =` in TypeScript source"
    );
  }

  let i = match.index + match[0].length;
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  const start = i;
  let end = -1;

  while (i < cleaned.length) {
    const ch = cleaned[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      i = skipQuotedLiteral(cleaned, i);
      continue;
    }
    if (ch === "{") braceDepth += 1;
    else if (ch === "}") braceDepth -= 1;
    else if (ch === "(") parenDepth += 1;
    else if (ch === ")") parenDepth -= 1;
    else if (ch === "[") bracketDepth += 1;
    else if (ch === "]") bracketDepth -= 1;
    else if (
      ch === ";" &&
      braceDepth === 0 &&
      parenDepth === 0 &&
      bracketDepth === 0
    ) {
      end = i;
      break;
    }
    i += 1;
  }

  if (end === -1) {
    throw new Error("Unterminated `export type DocBlock` declaration");
  }

  const unionBody = cleaned.slice(start, end);
  const variants = [];
  const seen = new Set();
  for (const m of unionBody.matchAll(/\btype\s*:\s*["']([a-z0-9_]+)["']/g)) {
    const variant = m[1];
    if (seen.has(variant)) {
      throw new Error(
        `Duplicate DocBlock type "${variant}" in TypeScript source`
      );
    }
    seen.add(variant);
    variants.push(variant);
  }
  if (variants.length === 0) {
    throw new Error("Zero DocBlock variants extracted from TypeScript source");
  }
  return variants.sort(compareLex);
}

export function extractRustDocBlockVariants(rustSource) {
  const cleaned = stripCStyleComments(rustSource);
  const enumMatch = /\bpub\s+enum\s+DocBlock\s*\{/.exec(cleaned);
  if (!enumMatch) {
    throw new Error("Could not locate `pub enum DocBlock {` in Rust source");
  }

  const headerWindow = cleaned.slice(
    Math.max(0, enumMatch.index - 240),
    enumMatch.index
  );
  const hasSerdeTag =
    /#\[serde\([^)]*tag\s*=\s*"type"[^)]*rename_all\s*=\s*"snake_case"[^)]*\)\]/.test(
      headerWindow
    ) ||
    /#\[serde\([^)]*rename_all\s*=\s*"snake_case"[^)]*tag\s*=\s*"type"[^)]*\)\]/.test(
      headerWindow
    );
  if (!hasSerdeTag) {
    throw new Error(
      'Expected `#[serde(tag = "type", rename_all = "snake_case")]` on Rust `pub enum DocBlock`'
    );
  }

  let i = enumMatch.index + enumMatch[0].length;
  let depth = 1;
  const bodyStart = i;
  let bodyEnd = -1;
  while (i < cleaned.length && depth > 0) {
    if (cleaned[i] === '"') {
      i = skipQuotedLiteral(cleaned, i);
      continue;
    }
    if (cleaned[i] === "{") depth += 1;
    else if (cleaned[i] === "}") {
      depth -= 1;
      if (depth === 0) {
        bodyEnd = i;
        break;
      }
    }
    i += 1;
  }
  if (bodyEnd === -1) {
    throw new Error("Unterminated `pub enum DocBlock` body in Rust source");
  }

  const body = cleaned.slice(bodyStart, bodyEnd);
  const variants = [];
  const seen = new Set();

  let pos = 0;
  let innerBrace = 0;
  let innerParen = 0;
  let innerBracket = 0;
  let expectVariant = true;
  let pendingRename = null;

  while (pos < body.length) {
    const ch = body[pos];
    if (ch === '"') {
      pos = skipQuotedLiteral(body, pos);
      continue;
    }
    if (innerBrace > 0 || innerParen > 0 || innerBracket > 0) {
      if (ch === "{") innerBrace += 1;
      else if (ch === "}") innerBrace -= 1;
      else if (ch === "(") innerParen += 1;
      else if (ch === ")") innerParen -= 1;
      else if (ch === "[") innerBracket += 1;
      else if (ch === "]") innerBracket -= 1;
      pos += 1;
      continue;
    }

    if (/\s/.test(ch)) {
      pos += 1;
      continue;
    }
    if (ch === "#" && body[pos + 1] === "[") {
      const attrStart = pos;
      let attrDepth = 1;
      pos += 2;
      while (pos < body.length && attrDepth > 0) {
        if (body[pos] === '"') {
          pos = skipQuotedLiteral(body, pos);
          continue;
        }
        if (body[pos] === "[") attrDepth += 1;
        else if (body[pos] === "]") attrDepth -= 1;
        pos += 1;
      }
      const attrText = body.slice(attrStart, pos);
      const renameMatch = /#\[serde\([^)]*\brename\s*=\s*"([^"]+)"/.exec(
        attrText
      );
      if (renameMatch) {
        pendingRename = renameMatch[1];
      }
      continue;
    }
    if (ch === ",") {
      expectVariant = true;
      pendingRename = null;
      pos += 1;
      continue;
    }
    if (ch === "{") {
      innerBrace = 1;
      pos += 1;
      continue;
    }
    if (ch === "(") {
      innerParen = 1;
      pos += 1;
      continue;
    }

    if (expectVariant && /[A-Z]/.test(ch)) {
      let endIdent = pos + 1;
      while (endIdent < body.length && /[A-Za-z0-9_]/.test(body[endIdent])) {
        endIdent += 1;
      }
      const pascal = body.slice(pos, endIdent);
      const wireName = pendingRename ?? pascalToSnake(pascal);
      if (seen.has(wireName)) {
        throw new Error(
          `Duplicate DocBlock variant "${wireName}" in Rust source`
        );
      }
      seen.add(wireName);
      variants.push(wireName);
      expectVariant = false;
      pendingRename = null;
      pos = endIdent;
      continue;
    }

    pos += 1;
  }

  if (variants.length === 0) {
    throw new Error("Zero DocBlock variants extracted from Rust source");
  }
  return variants.sort(compareLex);
}

export function extractSpecDocBlockVariants(markdown) {
  const startMarker = "<!-- VERIFY:DOCBLOCK-VARIANTS:START -->";
  const endMarker = "<!-- VERIFY:DOCBLOCK-VARIANTS:END -->";
  const startIdx = markdown.indexOf(startMarker);
  const endIdx = markdown.indexOf(endMarker);

  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    throw new Error(
      `Missing or malformed ${startMarker} ... ${endMarker} section in OD_FORMAT_AND_ODXML.md`
    );
  }

  const section = markdown.slice(startIdx + startMarker.length, endIdx);
  const variants = [];
  const seen = new Set();
  let seenSeparator = false;

  for (const rawLine of section.split("\n")) {
    const line = rawLine.trim();
    if (!line.startsWith("|")) continue;
    if (/^\|[\s:|-]+\|$/.test(line)) {
      seenSeparator = true;
      continue;
    }
    if (!seenSeparator) continue;

    const cells = line
      .split("|")
      .slice(1, -1)
      .map((c) => c.trim());
    if (cells.length === 0) continue;
    const firstCell = cells[0];
    const m = /^`([a-z0-9_]+)`$/.exec(firstCell);
    if (!m) {
      throw new Error(
        `Invalid DocBlock table first cell "${firstCell}" inside VERIFY:DOCBLOCK-VARIANTS`
      );
    }
    const variant = m[1];
    if (seen.has(variant)) {
      throw new Error(
        `Duplicate DocBlock variant "${variant}" in spec doc table`
      );
    }
    seen.add(variant);
    variants.push(variant);
  }

  if (variants.length === 0) {
    throw new Error("Zero DocBlock variants extracted from spec doc table");
  }
  return variants.sort(compareLex);
}

function renderDocBlockIndex(variants) {
  const items = variants.map((v) => `\`${v}\``).join(" · ");
  return `> **Auto-verified index (${variants.length} variants, alphabetical):** ${items}`;
}

export function checkInv3DocBlock(repoRoot, { write = false } = {}) {
  const errors = [];
  const notes = [];

  const tsFile = resolveFirstExisting(repoRoot, ["src/types/document.ts"]);
  const rustCandidates = [
    "src-tauri/src/models/document.rs",
    "src-tauri/src/models.rs",
  ];
  const existingRustFiles = rustCandidates
    .map((rel) => resolveFirstExisting(repoRoot, [rel]))
    .filter(Boolean);
  const specFile = resolveFirstExisting(repoRoot, [
    "docs/specs/OD_FORMAT_AND_ODXML.md",
  ]);

  if (!tsFile) errors.push("INV-3: Missing src/types/document.ts");
  if (existingRustFiles.length === 0) {
    errors.push(
      "INV-3: Missing src-tauri/src/models/document.rs or src-tauri/src/models.rs"
    );
  }
  if (!specFile) {
    errors.push("INV-3: Missing docs/specs/OD_FORMAT_AND_ODXML.md");
  }
  if (errors.length > 0) {
    return { id: "INV-3", status: "fail", detail: "missing inputs", errors, notes };
  }

  let tsVariants;
  let rustVariants;
  let rustFile = null;
  let specVariants;
  const specMd = readUtf8Lf(specFile.abs);

  try {
    tsVariants = extractTsDocBlockVariants(readUtf8Lf(tsFile.abs));
    let lastLocateErr = null;
    for (const candidate of existingRustFiles) {
      try {
        rustVariants = extractRustDocBlockVariants(readUtf8Lf(candidate.abs));
        rustFile = candidate;
        break;
      } catch (err) {
        if (err.message.includes("Could not locate `pub enum DocBlock {`")) {
          lastLocateErr = err;
          continue;
        }
        throw err;
      }
    }
    if (!rustFile) {
      throw (
        lastLocateErr ??
        new Error("Could not locate `pub enum DocBlock {` in Rust source")
      );
    }
    specVariants = extractSpecDocBlockVariants(specMd);
  } catch (err) {
    return {
      id: "INV-3",
      status: "fail",
      detail: "parse error",
      errors: [`INV-3: ${err.message}`],
      notes,
    };
  }

  const tsSet = new Set(tsVariants);
  const rustSet = new Set(rustVariants);
  const specSet = new Set(specVariants);

  const tsVsRust = diffSets(tsSet, rustSet);
  if (tsVsRust.onlyInLeft.length > 0 || tsVsRust.onlyInRight.length > 0) {
    errors.push(
      `INV-3: TS (${tsFile.rel}) vs Rust (${rustFile.rel}) DocBlock mismatch — only in TS: [${tsVsRust.onlyInLeft.join(", ")}], only in Rust: [${tsVsRust.onlyInRight.join(", ")}]`
    );
  }

  const tsVsSpec = diffSets(tsSet, specSet);
  if (tsVsSpec.onlyInLeft.length > 0 || tsVsSpec.onlyInRight.length > 0) {
    errors.push(
      `INV-3: Code (${tsFile.rel}) vs Spec (${specFile.rel}) DocBlock mismatch — missing in doc: [${tsVsSpec.onlyInLeft.join(", ")}], phantom in doc: [${tsVsSpec.onlyInRight.join(", ")}]`
    );
  }

  if (tsVsRust.onlyInLeft.length === 0 && tsVsRust.onlyInRight.length === 0) {
    const syncRes = syncAutoGenBlock(
      specMd,
      "DOCBLOCK-INDEX",
      renderDocBlockIndex(tsVariants),
      { write }
    );
    if (syncRes.error) {
      errors.push(`INV-3: ${specFile.rel}: ${syncRes.error}`);
    } else if (syncRes.changed && write) {
      writeUtf8Lf(specFile.abs, syncRes.updated);
      notes.push(`Updated AUTO-GEN:DOCBLOCK-INDEX in ${specFile.rel}`);
    }
  }

  return {
    id: "INV-3",
    status: errors.length === 0 ? "pass" : "fail",
    detail: `${tsVariants.length} variants aligned across ${tsFile.rel}, ${rustFile.rel}, ${specFile.rel}`,
    errors,
    notes,
  };
}

// ============================================================================
// INV-1 (IPC Commands) & INV-2 (Agent Tools)
// Path-resilient source extractors iterate candidates until the active
// registry/definition block is matched (safe across Phase 3/4 splits).
// ============================================================================

export function extractRustTauriCommands(rustSource) {
  const cleaned = stripCStyleComments(rustSource);
  const match = /(?:tauri::)?generate_handler!\s*\[([\s\S]*?)\]/.exec(cleaned);
  if (!match) {
    throw new Error(
      "Could not locate `generate_handler![...]` in Rust source"
    );
  }
  const commands = [];
  const seen = new Set();
  for (const rawItem of match[1].split(",")) {
    const trimmed = rawItem.trim();
    if (!trimmed) continue;
    const cmdName = trimmed.split("::").pop().trim();
    if (!/^[a-z0-9_]+$/.test(cmdName)) {
      throw new Error(
        `Unexpected command identifier "${trimmed}" in generate_handler!`
      );
    }
    if (!seen.has(cmdName)) {
      seen.add(cmdName);
      commands.push(cmdName);
    }
  }
  return commands.sort(compareLex);
}

export function extractSidecarAgentTools(tsSource) {
  const cleaned = stripCStyleComments(tsSource, {
    allowSingleQuoteStrings: true,
  });
  const tools = [];
  const seen = new Set();
  for (const m of cleaned.matchAll(
    /\bname\s*:\s*["']([a-z][a-z0-9_]*)["']\s*,\s*\n?\s*label\s*:/g
  )) {
    const name = m[1];
    if (!seen.has(name)) {
      seen.add(name);
      tools.push(name);
    }
  }
  if (tools.length === 0) {
    throw new Error("Zero Agent tools extracted from sidecar tool definitions");
  }
  return tools.sort(compareLex);
}

export function checkInv1IpcCommands(repoRoot, { write = false } = {}) {
  const candidateFiles = [
    "src-tauri/src/commands/mod.rs",
    "src-tauri/src/lib.rs",
  ]
    .map((rel) => resolveFirstExisting(repoRoot, [rel]))
    .filter(Boolean);

  if (candidateFiles.length === 0) {
    return {
      id: "INV-1",
      status: "fail",
      detail: "missing Rust command registry",
      errors: [
        "INV-1: Missing src-tauri/src/commands/mod.rs and src-tauri/src/lib.rs",
      ],
      notes: [],
    };
  }

  let rustFile = null;
  let commands;
  let lastLocateErr = null;
  try {
    for (const candidate of candidateFiles) {
      try {
        commands = extractRustTauriCommands(readUtf8Lf(candidate.abs));
        rustFile = candidate;
        break;
      } catch (err) {
        if (err.message.includes("Could not locate `generate_handler![...]`")) {
          lastLocateErr = err;
          continue;
        }
        throw err;
      }
    }
    if (!rustFile) {
      throw (
        lastLocateErr ??
        new Error("Could not locate `generate_handler![...]` in Rust source")
      );
    }
  } catch (err) {
    return {
      id: "INV-1",
      status: "fail",
      detail: "parse error",
      errors: [`INV-1: ${err.message}`],
      notes: [],
    };
  }

  const targetDoc = resolveFirstExisting(repoRoot, [
    "docs/specs/IPC_AND_SIDECAR_RPC.md",
  ]);
  if (!targetDoc) {
    return {
      id: "INV-1",
      status: "pending",
      detail: `${commands.length} Tauri commands discovered in ${rustFile.rel}; awaiting docs/specs/IPC_AND_SIDECAR_RPC.md`,
      errors: [],
      notes: [],
    };
  }

  const errors = [];
  const notes = [];
  let md = readUtf8Lf(targetDoc.abs);
  const syncRes = syncAutoGenBlock(
    md,
    "IPC-COMMANDS",
    renderInlineIndexBlock("Auto-verified Tauri Commands Index", commands),
    { write, required: true }
  );
  if (syncRes.error) {
    errors.push(`INV-1: ${targetDoc.rel}: ${syncRes.error}`);
  } else if (syncRes.changed && write) {
    writeUtf8Lf(targetDoc.abs, syncRes.updated);
    md = syncRes.updated;
    notes.push(`Updated AUTO-GEN:IPC-COMMANDS in ${targetDoc.rel}`);
  }

  for (const cmd of commands) {
    if (!md.includes(`\`${cmd}\``)) {
      errors.push(`INV-1: ${targetDoc.rel} missing Tauri command \`${cmd}\``);
    }
  }

  return {
    id: "INV-1",
    status: errors.length === 0 ? "pass" : "fail",
    detail: `${commands.length} Tauri commands (${rustFile.rel}) synced against ${targetDoc.rel}`,
    errors,
    notes,
  };
}

export function checkInv2AgentTools(repoRoot, { write = false } = {}) {
  const candidateFiles = [
    "agent-sidecar/src/protocol/toolSchemas.ts",
    "agent-sidecar/src/tools.ts",
  ]
    .map((rel) => resolveFirstExisting(repoRoot, [rel]))
    .filter(Boolean);

  if (candidateFiles.length === 0) {
    return {
      id: "INV-2",
      status: "fail",
      detail: "missing sidecar tool definitions",
      errors: [
        "INV-2: Missing agent-sidecar/src/protocol/toolSchemas.ts and agent-sidecar/src/tools.ts",
      ],
      notes: [],
    };
  }

  let toolsFile = null;
  let tools;
  let lastEmptyErr = null;
  try {
    for (const candidate of candidateFiles) {
      try {
        tools = extractSidecarAgentTools(readUtf8Lf(candidate.abs));
        toolsFile = candidate;
        break;
      } catch (err) {
        if (err.message.includes("Zero Agent tools extracted")) {
          lastEmptyErr = err;
          continue;
        }
        throw err;
      }
    }
    if (!toolsFile) {
      throw (
        lastEmptyErr ??
        new Error("Zero Agent tools extracted from sidecar tool definitions")
      );
    }
  } catch (err) {
    return {
      id: "INV-2",
      status: "fail",
      detail: "parse error",
      errors: [`INV-2: ${err.message}`],
      notes: [],
    };
  }

  const targetDoc = resolveFirstExisting(repoRoot, [
    "docs/specs/AGENT_TOOLS_AND_LINTER.md",
  ]);
  if (!targetDoc) {
    return {
      id: "INV-2",
      status: "pending",
      detail: `${tools.length} Agent tools discovered in ${toolsFile.rel}; awaiting docs/specs/AGENT_TOOLS_AND_LINTER.md`,
      errors: [],
      notes: [],
    };
  }

  const errors = [];
  const notes = [];
  let md = readUtf8Lf(targetDoc.abs);
  const syncRes = syncAutoGenBlock(
    md,
    "AGENT-TOOLS",
    renderInlineIndexBlock("Auto-verified Agent Tools Index", tools),
    { write, required: true }
  );
  if (syncRes.error) {
    errors.push(`INV-2: ${targetDoc.rel}: ${syncRes.error}`);
  } else if (syncRes.changed && write) {
    writeUtf8Lf(targetDoc.abs, syncRes.updated);
    md = syncRes.updated;
    notes.push(`Updated AUTO-GEN:AGENT-TOOLS in ${targetDoc.rel}`);
  }

  for (const tool of tools) {
    if (!md.includes(`\`${tool}\``)) {
      errors.push(`INV-2: ${targetDoc.rel} missing Agent tool \`${tool}\``);
    }
  }

  return {
    id: "INV-2",
    status: errors.length === 0 ? "pass" : "fail",
    detail: `${tools.length} Agent tools (${toolsFile.rel}) synced against ${targetDoc.rel}`,
    errors,
    notes,
  };
}
