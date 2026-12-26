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

const TRACKED_EXT_RE = /\.(od|docx|doc|pdf|md|markdown|txt|json)$/i;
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

export function isAbsoluteFsPath(p: string, platform?: string): boolean {
  if (!p) return false;
  if (p.startsWith("/")) return true;
  if (isWindowsStylePath(p, platform)) {
    return /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith("\\\\") || p.startsWith("//");
  }
  return false;
}

/**
 * Join a directory path and child segment using platform-consistent path semantics.
 * On POSIX paths, trailing literal backslashes in `baseDir` (e.g. `/tmp/ws\`) and
 * leading literal backslashes in `child` are NEVER treated as separators or stripped.
 */
export function joinFsPath(
  baseDir: string,
  child: string,
  platform?: string
): string {
  if (!baseDir) return child;
  if (!child) return baseDir;

  if (isWindowsStylePath(baseDir, platform)) {
    const sep = getPathSeparatorForPath(baseDir, platform);
    const cleanChild = child.replace(/^[\\/]+/, "");
    if (!cleanChild) return baseDir;
    const cleanBase = baseDir.replace(/[\\/]+$/, "");
    return cleanBase ? `${cleanBase}${sep}${cleanChild}` : `${sep}${cleanChild}`;
  }

  const cleanChild = child.replace(/^\/+/, "");
  if (!cleanChild) return baseDir;
  if (/^\/+$/.test(baseDir)) {
    return `/${cleanChild}`;
  }
  const cleanBase = baseDir.replace(/\/+$/, "");
  return `${cleanBase}/${cleanChild}`;
}

export function getParentDir(filePath: string, platform?: string): string {
  if (!filePath) return "";
  if (isWindowsStylePath(filePath, platform)) {
    if (/^[a-zA-Z]:[\\/]+$/.test(filePath)) {
      return `${filePath.slice(0, 2)}${getPathSeparatorForPath(filePath, platform)}`;
    }
    const trimmed = filePath.replace(/[\\/]+$/, "");
    const idx = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
    if (idx < 0) return "";
    if (idx === 2 && /^[a-zA-Z]:/.test(trimmed)) {
      return trimmed.slice(0, 3);
    }
    return trimmed.slice(0, idx);
  }

  if (/^\/+$/.test(filePath)) return "/";
  const trimmed = filePath.replace(/\/+$/, "");
  const idx = trimmed.lastIndexOf("/");
  if (idx < 0) return "";
  if (idx === 0) return "/";
  return trimmed.slice(0, idx);
}

export function getBaseName(filePath: string, platform?: string): string {
  if (!filePath) return "";
  if (isWindowsStylePath(filePath, platform)) {
    const trimmed = filePath.replace(/[\\/]+$/, "");
    if (!trimmed) return "";
    const idx = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
    return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
  }

  if (/^\/+$/.test(filePath)) return "/";
  const trimmed = filePath.replace(/\/+$/, "");
  const idx = trimmed.lastIndexOf("/");
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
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

// Keep reference visibility and workspace deletion detection aligned with
// workspace/rules.rs. A private render omitted by a scan is never a deletion.
export function isPrivateReferencePath(path: string, platform?: string): boolean {
  const normalized = cleanPathPreservingCase(path, platform);
  if (/(^|\/)studio-sessions\/[^/]+\/normalized-source\.docx$/i.test(normalized) ||
      /(^|\/)render-cache\/(tmp|legacy-docx)(\/|$)/i.test(normalized) ||
      /(^|\/)render-cache\/[a-f0-9]{64}\.(pdf|meta\.json)$/i.test(normalized) ||
      /(^|\/)template-edits\/[^/]*-edit-[^/]*\.docx$/i.test(normalized)) return true;
  return normalized.split("/").some(part =>
    /^(?:com\.onedoc\.desktop|onedoc_render_cache)$/i.test(part) ||
    /^onedoc_(?:rs_(?:in|out)|rw_(?:doc|lo|conv)|word_pdf|browser_pdf|lo)_/i.test(part));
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
  return TRACKED_EXT_RE.test(segments[segments.length - 1]) && !isPrivateReferencePath(filePath, platform);
}

export function normalizePathSlashes(p: string): string {
  return p.replace(/\\/g, "/");
}

export function resolveExportOutputPath(
  explicitPath: string | undefined,
  workspacePath: string | null,
  defaultFileName: string
): { isExplicit: boolean; path: string } {
  if (explicitPath) {
    const resolved =
      !isAbsoluteFsPath(explicitPath) && workspacePath
        ? joinFsPath(workspacePath, explicitPath)
        : explicitPath;
    return { isExplicit: true, path: resolved };
  }
  const fallback = workspacePath
    ? joinFsPath(workspacePath, defaultFileName)
    : defaultFileName;
  return { isExplicit: false, path: fallback };
}

export function resolveWorkspacePath(
  inputPath: string,
  workspacePath: string | null,
  flatFiles: readonly { path: string; relativePath: string }[] = []
): string {
  const normInput = normalizePathSlashes(inputPath.trim());
  const matched =
    flatFiles.find(
      (f) =>
        f.path === inputPath ||
        f.relativePath === inputPath ||
        normalizePathSlashes(f.path) === normInput ||
        normalizePathSlashes(f.relativePath) === normInput
    ) ?? null;
  if (matched) return matched.path;

  if (!isAbsoluteFsPath(inputPath) && workspacePath) {
    return joinFsPath(workspacePath, inputPath);
  }
  return inputPath;
}
