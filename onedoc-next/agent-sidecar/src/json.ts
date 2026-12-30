const utf8 = new TextEncoder();
export const MAX_TOOL_BYTES = 128 * 1024;
export const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

export function wireText(value: unknown, maxBytes: number): value is string {
  return typeof value === "string" && value.length <= maxBytes &&
    !/[\u0000\p{Cs}]/u.test(value) && utf8.encode(value).byteLength <= maxBytes;
}

function invalid(): never {
  throw new Error("PROTOCOL");
}

// Count unquoted member separators before parsing. A duplicate (including an
// escaped alias) collapses in JSON.parse and makes the decoded count smaller.
export function parseJson(text: string, tool = false): unknown {
  let depth = 0;
  let quoted = false;
  let members = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted && ch === "\\") i++;
    else if (ch === '"') quoted = !quoted;
    else if (!quoted) {
      if (ch === ":") members++;
      // Tools use only unsigned decimal integers. An exponent or fraction
      // can round to an eligible coordinate before a parsed-value check.
      if (tool && (ch === "-" || ch === "." || ((ch === "e" || ch === "E") && /\d/.test(text[i - 1])))) invalid();
      if ((ch === "{" || ch === "[") && ++depth > 64) invalid();
      if (ch === "}" || ch === "]") depth--;
    }
  }
  let value: unknown;
  try {
    value = JSON.parse(text, (_key, part: unknown) => {
      if (part !== null && typeof part === "object" && !Array.isArray(part)) members -= Object.keys(part).length;
      if (typeof part === "number" && !(tool ? Number.isSafeInteger(part) : Number.isFinite(part))) invalid();
      return part;
    });
  } catch {
    return invalid();
  }
  if (members !== 0) invalid();
  return value;
}

export function parseToolObject(text: string): Record<string, unknown> {
  if (!wireText(text, MAX_TOOL_BYTES)) invalid();
  const value = parseJson(text, true);
  if (value === null || typeof value !== "object" || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}
