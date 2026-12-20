import type { DocDocument } from "../types/document";
import type { StyleProfile } from "../types/style";
import { compileOdPreviewBase64 } from "./tauri";

export const DEFAULT_PREVIEW_MAX_ENTRIES = 5;
export const DEFAULT_PREVIEW_MAX_BYTES = 20 * 1024 * 1024; // 20MB

export interface OdPreviewKeyParams {
  odPath: string | null | undefined;
  docContentVersion: number | string;
  styleVersion: number | string;
  assets?: Record<string, string>;
  assetsKey?: string;
  nativeTemplateId?: string | null;
  nativeShellHash?: string | null;
  nativeTemplateRevision?: string;
  headingNumberingMode?: string | null;
}

export interface OdPreviewCompileRequest extends OdPreviewKeyParams {
  doc: DocDocument;
  style: StyleProfile;
  workspaceRoot?: string | null;
}

export type OdPreviewCompilerFn = (
  req: OdPreviewCompileRequest
) => Promise<Uint8Array>;

interface CacheEntry {
  key: string;
  pathKey: string;
  bytes: Uint8Array;
  byteLength: number;
}

interface InFlightEntry {
  pathKey: string;
  promise: Promise<Uint8Array>;
}

/** Decode base64 DOCX payload returned by Rust into raw bytes. */
export function base64ToUint8Array(base64: string): Uint8Array {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function normalizePathKey(odPath: string | null | undefined): string {
  return odPath?.trim() || "__unsaved__";
}

/**
 * Compute a deterministic lightweight key summarizing `.od` embedded assets
 * without hashing multi-megabyte data URIs on every render.
 */
export function buildAssetsCacheKey(
  assets?: Record<string, string>
): string {
  if (!assets) return "";
  const keys = Object.keys(assets).sort();
  if (keys.length === 0) return "";
  return keys
    .map((k) => {
      const val = assets[k] ?? "";
      return `${k}#${val.length}`;
    })
    .join(",");
}

/**
 * Build canonical preview cache key:
 * `${odPath}|${docContentVersion}|${styleVersion}|${assetsKey}[|${nativeTemplateId}[@shellHash[@revision]]|${headingNumberingMode}]`
 */
export function buildOdPreviewCacheKey(params: OdPreviewKeyParams): string {
  const pathPart = normalizePathKey(params.odPath);
  const assetsPart = params.assetsKey ?? buildAssetsCacheKey(params.assets);
  const baseKey = `${pathPart}|${params.docContentVersion}|${params.styleVersion}|${assetsPart}`;
  const nativePart = params.nativeTemplateId?.trim() || "";
  const hashPart = (params.nativeShellHash?.trim() || "") +
    (params.nativeTemplateRevision ? "@" + params.nativeTemplateRevision : "");
  const modePart = params.headingNumberingMode?.trim() || "";
  if (!nativePart && !hashPart && !modePart) return baseKey;
  return hashPart
    ? `${baseKey}|${nativePart}@${hashPart}|${modePart}`
    : `${baseKey}|${nativePart}|${modePart}`;
}

async function defaultCompilePreviewBytes(
  req: OdPreviewCompileRequest
): Promise<Uint8Array> {
  const nativeTemplateId = req.nativeTemplateId?.trim() || undefined;
  const nativeShellHash = req.nativeShellHash?.trim() || undefined;
  const nativeTemplateRevision = req.nativeTemplateRevision;
  const headingNumberingMode = req.headingNumberingMode?.trim() || undefined;
  const opts =
    nativeTemplateId !== undefined ||
    nativeShellHash !== undefined ||
    nativeTemplateRevision !== undefined ||
    headingNumberingMode !== undefined
      ? {
          ...(nativeTemplateId ? { nativeTemplateId } : {}),
          ...(nativeShellHash ? { nativeShellHash } : {}),
          ...(nativeTemplateRevision ? { nativeTemplateRevision } : {}),
          ...(headingNumberingMode ? { headingNumberingMode } : {}),
        }
      : undefined;
  const b64 = await compileOdPreviewBase64(
    req.doc,
    req.style,
    req.odPath,
    req.workspaceRoot,
    ...(opts ? [opts] : [])
  );
  return base64ToUint8Array(b64);
}

/**
 * Store-level background preview compilation controller:
 * - Deduplicates concurrent in-flight compilations for identical document/style/asset keys.
 * - Maintains an LRU byte cache (default cap: 5 documents / 20MB).
 * - Guards against stale cache writes when invalidated or cleared mid-compilation.
 */
export class OdPreviewController {
  private readonly maxEntries: number;
  private readonly maxTotalBytes: number;
  private readonly compiler: OdPreviewCompilerFn;

  private readonly cache = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, InFlightEntry>();
  private readonly pathEpochs = new Map<string, number>();
  private clearEpoch = 0;
  private totalBytes = 0;

  constructor(options?: {
    maxEntries?: number;
    maxTotalBytes?: number;
    compiler?: OdPreviewCompilerFn;
  }) {
    this.maxEntries = Math.max(
      1,
      options?.maxEntries ?? DEFAULT_PREVIEW_MAX_ENTRIES
    );
    this.maxTotalBytes = Math.max(
      1,
      options?.maxTotalBytes ?? DEFAULT_PREVIEW_MAX_BYTES
    );
    this.compiler = options?.compiler ?? defaultCompilePreviewBytes;
  }

  get size(): number {
    return this.cache.size;
  }

  get totalCachedBytes(): number {
    return this.totalBytes;
  }

  get inFlightCount(): number {
    return this.inFlight.size;
  }

  /**
   * Look up compiled DOCX bytes without triggering compilation.
   * Refreshes LRU recency on hit.
   */
  peek(paramsOrKey: OdPreviewKeyParams | string): Uint8Array | null {
    const key =
      typeof paramsOrKey === "string"
        ? paramsOrKey
        : buildOdPreviewCacheKey(paramsOrKey);
    const entry = this.cache.get(key);
    if (!entry) return null;
    // Refresh MRU order
    this.cache.delete(key);
    this.cache.set(key, entry);
    return entry.bytes;
  }

  /**
   * Return cached DOCX bytes, reuse an identical in-flight compilation Promise,
   * or start a new compilation and store the resulting bytes in the LRU cache.
   */
  getOrCompile(req: OdPreviewCompileRequest): Promise<Uint8Array> {
    const key = buildOdPreviewCacheKey(req);
    const cached = this.peek(key);
    if (cached) {
      return Promise.resolve(cached);
    }

    const existing = this.inFlight.get(key);
    if (existing) {
      return existing.promise;
    }

    const pathKey = normalizePathKey(req.odPath);
    const startClearEpoch = this.clearEpoch;
    const startPathEpoch = this.pathEpochs.get(pathKey) ?? 0;

    let trackedEntry: InFlightEntry;
    const promise = this.compiler(req)
      .then((bytes) => {
        if (this.inFlight.get(key) === trackedEntry) {
          this.inFlight.delete(key);
        }
        const currentPathEpoch = this.pathEpochs.get(pathKey) ?? 0;
        if (
          this.clearEpoch === startClearEpoch &&
          currentPathEpoch === startPathEpoch
        ) {
          this.putCacheEntry(key, pathKey, bytes);
        }
        return bytes;
      })
      .catch((err) => {
        if (this.inFlight.get(key) === trackedEntry) {
          this.inFlight.delete(key);
        }
        throw err;
      });

    trackedEntry = { pathKey, promise };
    this.inFlight.set(key, trackedEntry);
    return promise;
  }

  /**
   * Fire-and-forget background precompilation; deduplicates against in-flight
   * compilations and silently absorbs background errors.
   */
  prefetch(req: OdPreviewCompileRequest): void {
    void this.getOrCompile(req).catch(() => {});
  }

  /**
   * Evict all cached and in-flight entries associated with `odPath`.
   */
  invalidatePath(odPath: string | null | undefined): void {
    const pathKey = normalizePathKey(odPath);
    this.pathEpochs.set(pathKey, (this.pathEpochs.get(pathKey) ?? 0) + 1);
    this.evictPathEntries(pathKey);

    for (const [key, entry] of this.inFlight.entries()) {
      if (entry.pathKey === pathKey) {
        this.inFlight.delete(key);
      }
    }
  }

  /**
   * Clear all cached entries and detach all in-flight promises.
   */
  clear(): void {
    this.clearEpoch++;
    this.cache.clear();
    this.inFlight.clear();
    this.pathEpochs.clear();
    this.totalBytes = 0;
  }

  private evictPathEntries(pathKey: string): void {
    for (const [existingKey, existingEntry] of this.cache.entries()) {
      if (existingEntry.pathKey === pathKey) {
        this.cache.delete(existingKey);
        this.totalBytes -= existingEntry.byteLength;
      }
    }
    if (this.totalBytes < 0) this.totalBytes = 0;
  }

  private putCacheEntry(key: string, pathKey: string, bytes: Uint8Array): void {
    // Evict any prior cached versions of this document so edits never crowd out other documents
    this.evictPathEntries(pathKey);

    const byteLength = bytes.byteLength;
    if (byteLength > this.maxTotalBytes) {
      // Single payload exceeds entire cache budget; skip caching without evicting peers
      return;
    }

    while (
      this.cache.size > 0 &&
      (this.cache.size >= this.maxEntries ||
        this.totalBytes + byteLength > this.maxTotalBytes)
    ) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.cache.get(oldestKey);
      this.cache.delete(oldestKey);
      if (oldest) {
        this.totalBytes -= oldest.byteLength;
      }
    }

    this.cache.set(key, { key, pathKey, bytes, byteLength });
    this.totalBytes += byteLength;
  }
}

export const odPreviewController = new OdPreviewController();
