/**
 * Unified image `src` security policy shared across ODXML validation and preview rendering,
 * aligned with Rust `common::image` and `od_format`.
 *
 * Strictly permits:
 * - Single-segment `.od` archive assets: `assets/<safe-filename>` (excluding `.` and `..`)
 * - Raster Data URIs: `data:image/(png|jpeg|jpg|gif|webp|bmp);base64,...`
 * - Remote `http://` / `https://` URLs (retained as-is; never fetched automatically without explicit user approval)
 *
 * Rejects absolute local paths (`C:\...`, `/...`), UNC paths (`\\host\share`), `file:`,
 * `javascript:`, `data:image/svg+xml`, `data:image/tiff`, `data:text/html`, and relative `..` paths.
 */

export const OD_ASSET_PATH_RE = /^assets\/[A-Za-z0-9._-]+$/;

export const SAFE_RASTER_DATA_URI_RE =
  /^data:image\/(?:png|jpe?g|gif|webp|bmp);base64,[A-Za-z0-9+/=\s]+$/i;

export const REMOTE_HTTP_URL_RE = /^https?:\/\/[^\s<>"]+$/i;

export type ImageSrcKind =
  | "od-asset"
  | "raster-data-uri"
  | "remote-http"
  | "unsafe";

export function isDeclaredOdAssetPath(src: string): boolean {
  const trimmed = src.trim();
  return (
    OD_ASSET_PATH_RE.test(trimmed) &&
    trimmed !== "assets/." &&
    trimmed !== "assets/.."
  );
}

export function isSafeRasterDataUri(src: string): boolean {
  return SAFE_RASTER_DATA_URI_RE.test(src.trim());
}

export function isRemoteHttpUrl(src: string): boolean {
  return REMOTE_HTTP_URL_RE.test(src.trim());
}

export function classifyImageSrc(src: string): ImageSrcKind {
  const trimmed = src.trim();
  if (!trimmed) return "unsafe";
  if (isDeclaredOdAssetPath(trimmed)) return "od-asset";
  if (/^data:/i.test(trimmed)) {
    return isSafeRasterDataUri(trimmed) ? "raster-data-uri" : "unsafe";
  }
  if (isRemoteHttpUrl(trimmed)) return "remote-http";
  return "unsafe";
}

export function isSafeImageSrc(src: string): boolean {
  return classifyImageSrc(src) !== "unsafe";
}

export function formatTruncatedRemoteUrl(url: string): {
  host: string;
  displayUrl: string;
} {
  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {
    host = "";
  }
  const displayUrl = url.length > 64 ? `${url.slice(0, 61)}...` : url;
  return { host, displayUrl };
}
