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
 * Determine path semantics BEFORE any separator rewriting:
 * - POSIX absolute paths (`/...` excluding `//...`) are NEVER Windows paths and
 *   NEVER rewrite `\` into `/` (backslashes are legal filename characters on POSIX).
 * - Windows paths match drive letters (`^[a-zA-Z]:[\\/]` or `^[a-zA-Z]:$`),
 *   UNC / verbatim prefixes (`^\\` or `^//`), or an explicit `platform === "win32"`.
 */
export function isWindowsStylePath(p: string, platform?: string): boolean {
  if (p.startsWith("/") && !p.startsWith("//")) {
    return false;
  }
  return (
    /^[a-zA-Z]:(?:[\\/]|$)/.test(p) ||
    p.startsWith("\\\\") ||
    p.startsWith("//") ||
    platform === "win32"
  );
}

export function getPathSeparatorForPath(
  basePath: string | null,
  platform?: string
): "/" | "\\" {
  if (!basePath) {
    return platform === "win32" ? "\\" : "/";
  }
  if (isWindowsStylePath(basePath, platform)) {
    return basePath.includes("/") && !basePath.includes("\\") ? "/" : "\\";
  }
  return "/";
}

/**
 * Clean a filesystem path while preserving original character casing.
 * Only converts `\` to `/` and strips `\\?\` / `\\?\UNC\` for Windows-style paths.
 */
function cleanPathPreservingCase(p: string, platform?: string): string {
  if (isWindowsStylePath(p, platform)) {
    let clean = p.replace(/\\/g, "/");
    if (/^\/\/\?\/unc\//i.test(clean)) {
      clean = `//${clean.slice(8)}`;
    } else if (clean.startsWith("//?/")) {
      clean = clean.slice(4);
    }
    if (clean.length > 1 && !/^[a-zA-Z]:\/$/.test(clean) && clean !== "//") {
      clean = clean.replace(/\/+$/, "");
    }
    return clean;
  }

  // POSIX path: preserve literal backslashes untouched; strip only trailing `/`
  if (p.length > 1) {
    const stripped = p.replace(/\/+$/, "");
    return stripped.length > 0 ? stripped : "/";
  }
  return p;
}

/**
 * Normalize a filesystem path for equality/prefix comparison.
 * - Determines Windows vs POSIX semantics FIRST
 * - Only Windows paths normalize `\` to `/`, strip verbatim prefixes, and lowercase
 * - POSIX paths keep exact casing AND literal backslashes intact
 */
export function normalizeFsPath(p: string, platform?: string): string {
  const win = isWindowsStylePath(p, platform);
  const clean = cleanPathPreservingCase(p, platform);
  return win ? clean.toLowerCase() : clean;
}

export function pathsEqual(
  a: string | null | undefined,
  b: string | null | undefined,
  platform?: string
): boolean {
  if (!a || !b) return false;
  return normalizeFsPath(a, platform) === normalizeFsPath(b, platform);
}

export function dirNamesEqualForPath(
  pathContext: string,
  a: string,
  b: string,
  platform?: string
): boolean {
  if (isWindowsStylePath(pathContext, platform)) {
    return a.toLowerCase() === b.toLowerCase();
  }
  return a === b;
}

export function isPathInsideRoot(
  filePath: string,
  rootPath: string,
  platform?: string
): boolean {
  const normFile = normalizeFsPath(filePath, platform);
  const normRoot = normalizeFsPath(rootPath, platform);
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
  rootPath: string,
  platform?: string
): string[] | null {
  if (!isPathInsideRoot(filePath, rootPath, platform)) {
    return null;
  }
  const cleanRoot = cleanPathPreservingCase(rootPath, platform);
  const cleanFile = cleanPathPreservingCase(filePath, platform);
  const rootSegs = cleanRoot === "/" ? [] : cleanRoot.split("/").filter(Boolean);
  const fileSegs = cleanFile === "/" ? [] : cleanFile.split("/").filter(Boolean);
  if (fileSegs.length <= rootSegs.length) {
    return null;
  }
  return fileSegs.slice(rootSegs.length);
}

export function isWorkspaceTrackedPath(
  filePath: string,
  workspacePath: string,
  platform?: string
): boolean {
  const segments = getRelativeSegmentsWithinRoot(filePath, workspacePath, platform);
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
