const TRACKED_IGNORE_NAMES = new Set([
  "node_modules",
  "target",
  "dist",
  "build",
  "__pycache__",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
]);

const TRACKED_EXT_RE = /\.(od|docx|pdf|md|markdown|txt|json)$/i;
export const MAX_WORKSPACE_TREE_COMPONENTS = 7;

/**
 * Strip Windows verbatim prefixes (`\\?\` / `\\?\UNC\`) and normalize slashes
 * while preserving original character casing for display purposes.
 */
function cleanPathPreservingCase(p: string): string {
  let clean = p.replace(/\\/g, "/");
  if (/^\/\/\?\/unc\//i.test(clean)) {
    clean = `//${clean.slice(8)}`;
  } else if (clean.startsWith("//?/")) {
    clean = clean.slice(4);
  }
  if (clean.length > 1 && !/^[a-zA-Z]:\/$/.test(clean)) {
    clean = clean.replace(/\/+$/, "");
  }
  return clean;
}

/**
 * Detect whether a filesystem path follows Windows drive-letter, UNC, or verbatim
 * conventions (case-insensitive on Windows, case-sensitive on POSIX).
 */
export function isWindowsStylePath(p: string): boolean {
  const norm = p.replace(/\\/g, "/");
  return (
    /^\/\/\?\//.test(norm) ||
    /^[a-zA-Z]:(?:\/|$)/.test(norm) ||
    norm.startsWith("//")
  );
}

/**
 * Normalize a filesystem path for equality/prefix comparison.
 * - Normalizes `\` to `/` and strips Windows verbatim prefixes
 * - Strips trailing slashes except POSIX `/` and Windows drive roots (`c:/`)
 * - Lowercases ONLY Windows drive/UNC paths; POSIX paths remain case-sensitive
 */
export function normalizeFsPath(p: string): string {
  const clean = cleanPathPreservingCase(p);
  return isWindowsStylePath(clean) ? clean.toLowerCase() : clean;
}

export function pathsEqual(
  a: string | null | undefined,
  b: string | null | undefined
): boolean {
  if (!a || !b) return false;
  return normalizeFsPath(a) === normalizeFsPath(b);
}

export function dirNamesEqualForPath(
  pathContext: string,
  a: string,
  b: string
): boolean {
  if (isWindowsStylePath(pathContext)) {
    return a.toLowerCase() === b.toLowerCase();
  }
  return a === b;
}

export function isPathInsideRoot(filePath: string, rootPath: string): boolean {
  const normFile = normalizeFsPath(filePath);
  const normRoot = normalizeFsPath(rootPath);
  if (!normFile || !normRoot) return false;
  const prefix = normRoot.endsWith("/") ? normRoot : `${normRoot}/`;
  return normFile.startsWith(prefix) && normFile.length > prefix.length;
}

/**
 * Return original-case relative path segments of `filePath` under `rootPath`,
 * or `null` if `filePath` is not strictly inside `rootPath`.
 */
export function getRelativeSegmentsWithinRoot(
  filePath: string,
  rootPath: string
): string[] | null {
  if (!isPathInsideRoot(filePath, rootPath)) {
    return null;
  }
  const cleanRoot = cleanPathPreservingCase(rootPath);
  const cleanFile = cleanPathPreservingCase(filePath);
  const rootSegs = cleanRoot === "/" ? [] : cleanRoot.split("/").filter(Boolean);
  const fileSegs = cleanFile === "/" ? [] : cleanFile.split("/").filter(Boolean);
  if (fileSegs.length <= rootSegs.length) {
    return null;
  }
  return fileSegs.slice(rootSegs.length);
}

export function isWorkspaceTrackedPath(
  filePath: string,
  workspacePath: string
): boolean {
  const segments = getRelativeSegmentsWithinRoot(filePath, workspacePath);
  if (
    !segments ||
    segments.length === 0 ||
    segments.length > MAX_WORKSPACE_TREE_COMPONENTS
  ) {
    return false;
  }
  for (const seg of segments) {
    if (seg.startsWith(".") || TRACKED_IGNORE_NAMES.has(seg.toLowerCase())) {
      return false;
    }
  }
  return TRACKED_EXT_RE.test(segments[segments.length - 1]);
}
