/**
 * RFC 6901 JSON Pointer operations and pure structural helpers,
 * aligned with Rust `style_store::overrides`.
 */

export const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const ARRAY_INDEX_RE = /^(?:0|[1-9]\d*)$/;

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a).filter((k) => a[k] !== undefined);
    const keysB = Object.keys(b).filter((k) => b[k] !== undefined);
    if (keysA.length !== keysB.length) return false;
    for (const k of keysA) {
      if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
      if (!deepEqual(a[k], b[k])) return false;
    }
    return true;
  }
  return false;
}

/** RFC 6901 §3 token escaping: `~` -> `~0`, `/` -> `~1`. */
export function escapePointerToken(token: string): string {
  return token.replace(/~/g, "~0").replace(/\//g, "~1");
}

/** RFC 6901 §4 token unescaping: `~1` -> `/` MUST run before `~0` -> `~`. */
export function unescapePointerToken(token: string): string {
  return token.replace(/~1/g, "/").replace(/~0/g, "~");
}

/**
 * Parse an RFC 6901 JSON Pointer into reference tokens.
 * Aligned with Rust `style_store::decode_json_pointer`: rejects empty `""`,
 * non-`/` prefixes, malformed `~` escapes, and prototype pollution keys.
 */
export function parseJsonPointer(pointer: string): string[] | null {
  if (!pointer.startsWith("/")) return null;
  const rawTokens = pointer.slice(1).split("/");
  const tokens: string[] = [];
  for (const raw of rawTokens) {
    // Reject malformed escape sequences like `~2` or trailing `~`
    if (/~(?![01])/.test(raw)) return null;
    const unescaped = unescapePointerToken(raw);
    if (UNSAFE_KEYS.has(unescaped)) return null;
    tokens.push(unescaped);
  }
  return tokens;
}

/** Encode reference tokens into an RFC 6901 JSON Pointer. */
export function encodeJsonPointer(tokens: readonly string[]): string {
  if (tokens.length === 0) return "";
  return "/" + tokens.map(escapePointerToken).join("/");
}

/** Read a value addressed by an RFC 6901 JSON Pointer. */
export function getByPointer(
  target: unknown,
  pointer: string
): { exists: boolean; value: unknown } {
  const tokens = parseJsonPointer(pointer);
  if (!tokens) return { exists: false, value: undefined };

  let cur: unknown = target;
  for (const token of tokens) {
    if (Array.isArray(cur)) {
      if (!ARRAY_INDEX_RE.test(token)) {
        return { exists: false, value: undefined };
      }
      const idx = Number(token);
      if (idx < 0 || idx >= cur.length) {
        return { exists: false, value: undefined };
      }
      cur = cur[idx];
    } else if (isPlainObject(cur)) {
      if (!Object.prototype.hasOwnProperty.call(cur, token)) {
        return { exists: false, value: undefined };
      }
      cur = cur[token];
    } else {
      return { exists: false, value: undefined };
    }
  }
  return { exists: true, value: cur };
}

/**
 * Set a value at an RFC 6901 JSON Pointer in-place on `target`.
 * Arrays are replaced as whole values (never deep-merged).
 * Returns `false` if the pointer is invalid, unsafe, or missing parent/target key (unless `createMissing`).
 */
export function setByPointer(
  target: unknown,
  pointer: string,
  value: unknown,
  opts?: { createMissing?: boolean }
): boolean {
  const tokens = parseJsonPointer(pointer);
  if (!tokens || tokens.length === 0) return false;

  let cur: unknown = target;
  for (let i = 0; i < tokens.length - 1; i++) {
    const token = tokens[i];
    if (Array.isArray(cur)) {
      if (!ARRAY_INDEX_RE.test(token)) return false;
      const idx = Number(token);
      if (idx < 0 || idx >= cur.length) return false;
      cur = cur[idx];
    } else if (isPlainObject(cur)) {
      if (!Object.prototype.hasOwnProperty.call(cur, token)) {
        if (opts?.createMissing) {
          cur[token] = {};
        } else {
          return false;
        }
      }
      cur = cur[token];
    } else {
      return false;
    }
  }

  const last = tokens[tokens.length - 1];
  const clonedValue = value === undefined ? undefined : deepClone(value);

  if (Array.isArray(cur)) {
    if (last === "-" && opts?.createMissing) {
      cur.push(clonedValue);
      return true;
    }
    if (!ARRAY_INDEX_RE.test(last)) return false;
    const idx = Number(last);
    if (idx < 0 || idx >= cur.length) return false;
    cur[idx] = clonedValue;
    return true;
  }

  if (isPlainObject(cur)) {
    if (
      !opts?.createMissing &&
      !Object.prototype.hasOwnProperty.call(cur, last)
    ) {
      return false;
    }
    cur[last] = clonedValue;
    return true;
  }

  return false;
}

/** Delete a property or array element addressed by an RFC 6901 JSON Pointer. */
export function deleteByPointer(target: unknown, pointer: string): boolean {
  const tokens = parseJsonPointer(pointer);
  if (!tokens || tokens.length === 0) return false;

  let cur: unknown = target;
  for (let i = 0; i < tokens.length - 1; i++) {
    const token = tokens[i];
    if (Array.isArray(cur)) {
      if (!ARRAY_INDEX_RE.test(token)) return false;
      const idx = Number(token);
      if (idx < 0 || idx >= cur.length) return false;
      cur = cur[idx];
    } else if (isPlainObject(cur)) {
      if (!Object.prototype.hasOwnProperty.call(cur, token)) return false;
      cur = cur[token];
    } else {
      return false;
    }
  }

  const last = tokens[tokens.length - 1];
  if (Array.isArray(cur)) {
    if (!ARRAY_INDEX_RE.test(last)) return false;
    const idx = Number(last);
    if (idx < 0 || idx >= cur.length) return false;
    cur.splice(idx, 1);
    return true;
  }
  if (isPlainObject(cur)) {
    if (!Object.prototype.hasOwnProperty.call(cur, last)) return false;
    delete cur[last];
    return true;
  }
  return false;
}
