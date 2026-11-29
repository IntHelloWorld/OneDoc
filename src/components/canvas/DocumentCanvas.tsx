import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { renderAsync } from "docx-preview";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Code2,
  Download,
  FileText,
  History,
  Loader2,
  Maximize2,
  RefreshCw,
  Sparkles,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  paginateDocxContainer,
  waitForDocxResources,
} from "../../lib/docxPaginator";
import {
  buildAssetsCacheKey,
  buildOdPreviewCacheKey,
  odPreviewController,
} from "../../lib/odPreviewController";
import { computeOdXmlRevision } from "../../lib/odXmlCodec";
import { computeStyleFingerprint } from "../../lib/styleOverrides";
import { isTauriRuntime } from "../../lib/tauriBridge";
import { useAppStore } from "../../store/useAppStore";
import type { DocDocument } from "../../types/document";
import type { StyleProfile } from "../../types/style";
import type { ViewMode } from "../../types/workspace";
import { CodeEditor } from "../CodeEditor";
import { DocxPreviewPane } from "../docx/DocxPreviewPane";
import { FindReplaceBar } from "../FindReplaceBar";
import { PagedPreview } from "../PagedPreview";
import { PdfPreviewPane } from "../docx/PdfPreviewPane";
import "../docx-preview.css";

interface DocumentCanvasProps {
  onFocusPromptForBlock?: (blockId: string) => void;
}

const MIN_DOCX_ZOOM = 0.5;
const MAX_DOCX_ZOOM = 1.5;
const DOCX_ZOOM_STEP = 0.1;

function clampDocxZoom(value: number): number {
  return (
    Math.round(Math.min(MAX_DOCX_ZOOM, Math.max(MIN_DOCX_ZOOM, value)) * 100) /
    100
  );
}

function formatRecoveryTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function formatStyleValue(value: unknown): string {
  if (value === undefined) return "(未设置)";
  if (value === null) return "空";
  if (typeof value === "boolean") return value ? "开启" : "关闭";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return value === "" ? "(空文本)" : value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

interface LiveOdDocxPreviewProps {
  visible: boolean;
  doc: DocDocument;
  odDocXml: string;
  activeStyle: StyleProfile;
  odPath: string | null;
  workspacePath: string | null;
  fileName: string;
  docContentVersion: number;
  styleVersion: number;
  odAssets: Record<string, string>;
  isAgentRunning: boolean;
  corruptError: string | null;
  onSwitchToSource: () => void;
}

function LiveOdDocxPreview({
  visible,
  doc,
  odDocXml,
  activeStyle,
  odPath,
  workspacePath,
  fileName,
  docContentVersion,
  styleVersion,
  odAssets,
  isAgentRunning,
  corruptError,
  onSwitchToSource,
}: LiveOdDocxPreviewProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const stagingRef = useRef<HTMLDivElement | null>(null);

  const renderGenRef = useRef(0);
  const prevDocIdentityRef = useRef<string | null>(null);
  const prevReloadNonceRef = useRef(0);
  const prevVisibleRef = useRef(visible);

  const renderedKeyRef = useRef<string | null>(null);
  const inProgressKeyRef = useRef<string | null>(null);
  const pendingBytesRef = useRef<{
    cacheKey: string;
    bytes: Uint8Array;
  } | null>(null);
  const debounceTimerRef = useRef<number | null>(null);
  const idleHandleRef = useRef<{
    kind: "raf" | "idle" | "timeout";
    id: number;
  } | null>(null);

  const hasInitializedZoomRef = useRef(false);
  const userAdjustedZoomRef = useRef(false);
  const pageCountRef = useRef(0);

  const [loading, setLoading] = useState(true);
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(0.9);
  const [pageCount, setPageCount] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [naturalSize, setNaturalSize] = useState<{
    width: number;
    height: number;
  }>({ width: 0, height: 0 });

  const assetsKey = useMemo(() => buildAssetsCacheKey(odAssets), [odAssets]);
  const contentFingerprint = useMemo(
    () => `${computeOdXmlRevision(odDocXml)}:${doc.title}`,
    [docContentVersion, odDocXml, doc.title]
  );
  const styleFingerprint = useMemo(
    () => computeStyleFingerprint(activeStyle).slice(0, 16),
    [styleVersion, activeStyle]
  );
  const targetCacheKey = buildOdPreviewCacheKey({
    odPath,
    docContentVersion: contentFingerprint,
    styleVersion: styleFingerprint,
    assetsKey,
  });
  const docIdentityKey = `${odPath ?? "__unsaved__"}::${doc.id}`;

  const latestRef = useRef({
    visible,
    doc,
    activeStyle,
    odPath,
    workspacePath,
    docContentVersion,
    styleVersion,
    contentFingerprint,
    styleFingerprint,
    assetsKey,
    isAgentRunning,
    corruptError,
    targetCacheKey,
    docIdentityKey,
  });
  latestRef.current = {
    visible,
    doc,
    activeStyle,
    odPath,
    workspacePath,
    docContentVersion,
    styleVersion,
    contentFingerprint,
    styleFingerprint,
    assetsKey,
    isAgentRunning,
    corruptError,
    targetCacheKey,
    docIdentityKey,
  };

  const clearDebounceTimer = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  const clearIdleSchedule = useCallback(() => {
    const handle = idleHandleRef.current;
    if (!handle) return;
    idleHandleRef.current = null;
    if (handle.kind === "raf") {
      cancelAnimationFrame(handle.id);
    } else if (handle.kind === "idle") {
      const win = window as Window & {
        cancelIdleCallback?: (id: number) => void;
      };
      win.cancelIdleCallback?.(handle.id);
    } else {
      window.clearTimeout(handle.id);
    }
  }, []);

  const measureNaturalSize = useCallback(() => {
    const host = hostRef.current;
    if (!host) return { width: 0, height: 0 };
    const wrapper = host.querySelector<HTMLElement>(".docx-wrapper");
    const target = wrapper ?? host;
    const sections = target.querySelectorAll<HTMLElement>(
      ":scope > section.docx"
    );
    let maxSectionWidth = 0;
    sections.forEach((sec) => {
      if (sec.offsetWidth > maxSectionWidth) {
        maxSectionWidth = sec.offsetWidth;
      }
    });
    const width =
      maxSectionWidth > 0
        ? maxSectionWidth
        : Math.max(target.offsetWidth, target.scrollWidth);
    const height = Math.max(target.offsetHeight, target.scrollHeight);
    if (width > 0 && height > 0) {
      setNaturalSize((prev) =>
        Math.abs(prev.width - width) < 1 && Math.abs(prev.height - height) < 1
          ? prev
          : { width, height }
      );
    }
    return { width, height };
  }, []);

  const fitToWidth = useCallback(
    (explicitDocWidth?: number) => {
      const viewport = scrollRef.current;
      const docWidth = explicitDocWidth ?? naturalSize.width;
      if (!viewport || docWidth <= 0) return;
      const availableWidth = Math.max(240, viewport.clientWidth - 64);
      const fitted = clampDocxZoom(Math.min(1, availableWidth / docWidth));
      setZoom(fitted);
    },
    [naturalSize.width]
  );

  const applyBytesToDom = useCallback(
    async (cacheKey: string, bytes: Uint8Array, gen: number) => {
      const host = hostRef.current;
      const staging = stagingRef.current;
      if (!host || !staging) return;
      if (renderGenRef.current !== gen) return;

      const isSameDocUpdate =
        pageCountRef.current > 0 && host.childNodes.length > 0;
      const renderTarget = isSameDocUpdate ? staging : host;

      inProgressKeyRef.current = cacheKey;
      if (!isSameDocUpdate) {
        setLoading(true);
      } else {
        setUpdating(true);
      }
      setError(null);

      try {
        renderTarget.innerHTML = "";
        const buf = bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength
        );

        await renderAsync(buf, renderTarget, undefined, {
          inWrapper: true,
          ignoreWidth: false,
          ignoreHeight: false,
          breakPages: true,
          renderHeaders: true,
          renderFooters: true,
          useBase64URL: true,
        });
        if (renderGenRef.current !== gen || !hostRef.current) {
          renderTarget.innerHTML = "";
          return;
        }

        await waitForDocxResources(renderTarget);
        if (renderGenRef.current !== gen || !hostRef.current) {
          renderTarget.innerHTML = "";
          return;
        }

        const result = paginateDocxContainer(renderTarget);
        if (renderGenRef.current !== gen || !hostRef.current) {
          renderTarget.innerHTML = "";
          return;
        }

        if (isSameDocUpdate) {
          host.replaceChildren(...staging.childNodes);
          staging.innerHTML = "";
        }

        renderedKeyRef.current = cacheKey;
        pageCountRef.current = result.pageCount;
        setPageCount(result.pageCount);
        setCurrentPage((prev) =>
          result.pageCount > 0
            ? Math.min(Math.max(1, prev), result.pageCount)
            : 0
        );

        const measured = measureNaturalSize();
        const docWidth = measured.width || result.pageWidthPx;
        if (
          !hasInitializedZoomRef.current &&
          scrollRef.current &&
          docWidth > 0
        ) {
          hasInitializedZoomRef.current = true;
          const availableWidth = Math.max(
            240,
            scrollRef.current.clientWidth - 64
          );
          const fitRatio = availableWidth / docWidth;
          setZoom(fitRatio < 0.9 ? clampDocxZoom(fitRatio) : 0.9);
        }
      } catch (e) {
        if (isSameDocUpdate && stagingRef.current) {
          stagingRef.current.innerHTML = "";
        }
        if (renderGenRef.current === gen) {
          setError(`实时编译 DOCX 预览失败: ${String(e)}`);
        }
      } finally {
        if (inProgressKeyRef.current === cacheKey) {
          inProgressKeyRef.current = null;
        }
        if (renderGenRef.current === gen) {
          setLoading(false);
          setUpdating(false);
        }
      }
    },
    [measureNaturalSize]
  );

  const scheduleBackgroundDomRender = useCallback(
    (cacheKey: string, bytes: Uint8Array, gen: number) => {
      clearIdleSchedule();
      pendingBytesRef.current = { cacheKey, bytes };

      const runIfReady = () => {
        idleHandleRef.current = null;
        if (renderGenRef.current !== gen) return;
        const latest = latestRef.current;
        if (latest.targetCacheKey !== cacheKey || latest.corruptError) return;
        if (!latest.visible && latest.isAgentRunning) return;
        pendingBytesRef.current = null;
        void applyBytesToDom(cacheKey, bytes, gen);
      };

      if (latestRef.current.visible) {
        runIfReady();
        return;
      }

      if (latestRef.current.isAgentRunning) {
        setLoading(false);
        setUpdating(false);
        return;
      }

      const rafId = requestAnimationFrame(() => {
        if (renderGenRef.current !== gen) return;
        const win = window as Window & {
          requestIdleCallback?: (
            cb: () => void,
            opts?: { timeout?: number }
          ) => number;
        };
        if (typeof win.requestIdleCallback === "function") {
          const idleId = win.requestIdleCallback(
            () => {
              runIfReady();
            },
            { timeout: 600 }
          );
          idleHandleRef.current = { kind: "idle", id: idleId };
        } else {
          const timerId = window.setTimeout(() => {
            runIfReady();
          }, 80);
          idleHandleRef.current = { kind: "timeout", id: timerId };
        }
      });
      idleHandleRef.current = { kind: "raf", id: rafId };
    },
    [applyBytesToDom, clearIdleSchedule]
  );

  const executeCompileAndRender = useCallback(
    async (cacheKey: string, gen: number) => {
      if (renderGenRef.current !== gen) return;
      const latest = latestRef.current;
      if (latest.corruptError || latest.targetCacheKey !== cacheKey) return;
      if (renderedKeyRef.current === cacheKey) return;

      const cached = odPreviewController.peek({
        odPath: latest.odPath,
        docContentVersion: latest.contentFingerprint,
        styleVersion: latest.styleFingerprint,
        assetsKey: latest.assetsKey,
      });
      if (cached) {
        if (latest.visible) {
          pendingBytesRef.current = null;
          await applyBytesToDom(cacheKey, cached, gen);
        } else {
          scheduleBackgroundDomRender(cacheKey, cached, gen);
        }
        return;
      }

      inProgressKeyRef.current = cacheKey;
      if (pageCountRef.current === 0) {
        setLoading(true);
      } else {
        setUpdating(true);
      }
      setError(null);

      let bytes: Uint8Array;
      try {
        bytes = await odPreviewController.getOrCompile({
          odPath: latest.odPath,
          docContentVersion: latest.contentFingerprint,
          styleVersion: latest.styleFingerprint,
          assetsKey: latest.assetsKey,
          doc: latest.doc,
          style: latest.activeStyle,
          workspaceRoot: latest.workspacePath,
        });
      } catch (e) {
        if (inProgressKeyRef.current === cacheKey) {
          inProgressKeyRef.current = null;
        }
        if (renderGenRef.current === gen) {
          setError(`实时编译 DOCX 预览失败: ${String(e)}`);
          setLoading(false);
          setUpdating(false);
        }
        return;
      }

      if (inProgressKeyRef.current === cacheKey) {
        inProgressKeyRef.current = null;
      }
      if (renderGenRef.current !== gen) {
        return;
      }
      const after = latestRef.current;
      if (after.corruptError || after.targetCacheKey !== cacheKey) {
        if (inProgressKeyRef.current === null) {
          setLoading(false);
          setUpdating(false);
        }
        return;
      }

      if (after.visible) {
        pendingBytesRef.current = null;
        await applyBytesToDom(cacheKey, bytes, gen);
      } else {
        scheduleBackgroundDomRender(cacheKey, bytes, gen);
      }
    },
    [applyBytesToDom, scheduleBackgroundDomRender]
  );

  // Effect 1: React to document identity switch, content/style/asset version changes, corruptError, or manual reload
  useEffect(() => {
    const isCrossDocSwitch = prevDocIdentityRef.current !== docIdentityKey;
    const isManualReload = prevReloadNonceRef.current !== reloadNonce;
    prevDocIdentityRef.current = docIdentityKey;
    prevReloadNonceRef.current = reloadNonce;

    if (isCrossDocSwitch) {
      renderGenRef.current += 1;
      clearDebounceTimer();
      clearIdleSchedule();
      renderedKeyRef.current = null;
      inProgressKeyRef.current = null;
      pendingBytesRef.current = null;
      hasInitializedZoomRef.current = false;
      userAdjustedZoomRef.current = false;
      pageCountRef.current = 0;
      setPageCount(0);
      setCurrentPage(1);
      setNaturalSize({ width: 0, height: 0 });
      setError(null);
      setUpdating(false);
      if (hostRef.current) hostRef.current.innerHTML = "";
      if (stagingRef.current) stagingRef.current.innerHTML = "";
      if (scrollRef.current) {
        scrollRef.current.scrollTop = 0;
        scrollRef.current.scrollLeft = 0;
      }
    } else if (isManualReload) {
      renderGenRef.current += 1;
      clearDebounceTimer();
      clearIdleSchedule();
      renderedKeyRef.current = null;
      inProgressKeyRef.current = null;
      pendingBytesRef.current = null;
      odPreviewController.invalidatePath(latestRef.current.odPath);
    }

    if (corruptError) {
      clearDebounceTimer();
      clearIdleSchedule();
      inProgressKeyRef.current = null;
      pendingBytesRef.current = null;
      setLoading(false);
      setUpdating(false);
      setError(null);
      return;
    }

    if (renderedKeyRef.current === targetCacheKey) {
      return;
    }

    clearDebounceTimer();
    clearIdleSchedule();

    const gen = renderGenRef.current;
    const delayMs =
      isCrossDocSwitch || isManualReload
        ? 0
        : latestRef.current.visible
        ? 220
        : 1000;

    if (delayMs === 0) {
      void executeCompileAndRender(targetCacheKey, gen);
    } else {
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        void executeCompileAndRender(targetCacheKey, gen);
      }, delayMs);
    }
  }, [
    docIdentityKey,
    targetCacheKey,
    corruptError,
    reloadNonce,
    clearDebounceTimer,
    clearIdleSchedule,
    executeCompileAndRender,
  ]);

  // Effect 2: Handle visibility transitions (0ms flush / 0ms instant open) and agent pause release
  useEffect(() => {
    const wasVisible = prevVisibleRef.current;
    prevVisibleRef.current = visible;

    if (corruptError) return;

    if (visible) {
      if (debounceTimerRef.current !== null) {
        clearDebounceTimer();
        void executeCompileAndRender(targetCacheKey, renderGenRef.current);
        return;
      }

      if (pendingBytesRef.current?.cacheKey === targetCacheKey) {
        clearIdleSchedule();
        const { bytes } = pendingBytesRef.current;
        pendingBytesRef.current = null;
        void applyBytesToDom(targetCacheKey, bytes, renderGenRef.current);
        return;
      }

      if (renderedKeyRef.current === targetCacheKey) {
        if (!wasVisible && pageCountRef.current > 0) {
          requestAnimationFrame(() => {
            const measured = measureNaturalSize();
            if (!userAdjustedZoomRef.current) {
              fitToWidth(measured.width || undefined);
            }
          });
        }
        return;
      }

      if (inProgressKeyRef.current !== targetCacheKey) {
        void executeCompileAndRender(targetCacheKey, renderGenRef.current);
      }
      return;
    }

    if (
      !isAgentRunning &&
      pendingBytesRef.current?.cacheKey === targetCacheKey &&
      idleHandleRef.current === null &&
      inProgressKeyRef.current !== targetCacheKey
    ) {
      const { bytes } = pendingBytesRef.current;
      scheduleBackgroundDomRender(
        targetCacheKey,
        bytes,
        renderGenRef.current
      );
    }
  }, [
    visible,
    isAgentRunning,
    targetCacheKey,
    corruptError,
    clearDebounceTimer,
    clearIdleSchedule,
    executeCompileAndRender,
    applyBytesToDom,
    scheduleBackgroundDomRender,
    measureNaturalSize,
    fitToWidth,
  ]);

  // Effect 3: Unmount cleanup
  useEffect(() => {
    return () => {
      renderGenRef.current += 1;
      clearDebounceTimer();
      clearIdleSchedule();
    };
  }, [clearDebounceTimer, clearIdleSchedule]);

  useEffect(() => {
    if (!visible) return;
    const host = hostRef.current;
    if (!host || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      measureNaturalSize();
    });
    observer.observe(host);
    return () => observer.disconnect();
  }, [visible, measureNaturalSize]);

  // Mount scroll page tracking ONLY when visible && pageCount > 0
  useEffect(() => {
    const scrollEl = scrollRef.current;
    if (!visible || !scrollEl || pageCount <= 0) return;

    let rafId = 0;
    const updateVisiblePage = () => {
      rafId = 0;
      const host = hostRef.current;
      if (!host) return;
      const pages = host.querySelectorAll<HTMLElement>(
        ".docx-wrapper > section.docx"
      );
      if (pages.length === 0) return;

      const viewportRect = scrollEl.getBoundingClientRect();
      const focalY = viewportRect.top + viewportRect.height * 0.35;

      let activeIdx = 0;
      let bestDist = Number.POSITIVE_INFINITY;

      pages.forEach((pageEl, idx) => {
        const rect = pageEl.getBoundingClientRect();
        if (rect.top <= focalY && rect.bottom >= focalY) {
          activeIdx = idx;
          bestDist = 0;
          return;
        }
        const dist = Math.min(
          Math.abs(rect.top - focalY),
          Math.abs(rect.bottom - focalY)
        );
        if (dist < bestDist) {
          bestDist = dist;
          activeIdx = idx;
        }
      });

      setCurrentPage(activeIdx + 1);
    };

    const onScroll = () => {
      if (rafId === 0) {
        rafId = requestAnimationFrame(updateVisiblePage);
      }
    };

    scrollEl.addEventListener("scroll", onScroll, { passive: true });
    updateVisiblePage();

    return () => {
      scrollEl.removeEventListener("scroll", onScroll);
      if (rafId !== 0) cancelAnimationFrame(rafId);
    };
  }, [visible, pageCount, zoom]);

  const hiddenContainerProps = !visible
    ? ({
        "aria-hidden": true,
        inert: true,
        style: {
          position: "absolute",
          inset: 0,
          visibility: "hidden",
          pointerEvents: "none",
          zIndex: -10,
          contain: "layout paint style",
        },
      } as const)
    : {};

  const scaledWidth =
    naturalSize.width > 0 ? Math.ceil(naturalSize.width * zoom) : undefined;
  const scaledHeight =
    naturalSize.height > 0 ? Math.ceil(naturalSize.height * zoom) : undefined;

  return (
    <div
      {...hiddenContainerProps}
      className={
        visible
          ? "flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden bg-[#F2F3F5]"
          : "no-print flex flex-col overflow-hidden bg-[#F2F3F5]"
      }
    >
      {visible && corruptError ? (
        <div className="flex-1 min-h-0 flex items-center justify-center p-6 bg-[#F2F3F5]">
          <div className="max-w-md w-full p-5 rounded-xl bg-white border border-rose-200/85 shadow-xs text-center space-y-3">
            <div className="w-10 h-10 rounded-xl bg-rose-50 border border-rose-200/70 flex items-center justify-center mx-auto text-rose-600">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-zinc-900">
                doc.xml 语法错误，暂无法编译 DOCX 预览
              </h3>
              <p className="text-xs text-rose-700 leading-relaxed break-words">
                {corruptError}
              </p>
            </div>
            <button
              type="button"
              onClick={onSwitchToSource}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-rose-600 hover:bg-rose-700 text-white transition-colors cursor-pointer"
            >
              <Code2 className="w-3.5 h-3.5" />
              <span>切到 XML 源码修复</span>
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Live DOCX preview toolbar */}
          <div className="no-print h-10 shrink-0 bg-white/95 backdrop-blur-xs border-b border-zinc-200/75 px-3.5 flex items-center justify-between gap-2.5 overflow-hidden">
            <div className="flex items-center gap-2 min-w-0">
              <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-md bg-indigo-50/85 text-indigo-700 border border-indigo-200/70 shrink-0">
                <FileText className="w-3 h-3" />
                <span>实时 DOCX 预览</span>
              </span>
              <span
                className="text-xs font-medium text-zinc-700 truncate"
                title={`${fileName} · ${activeStyle.name}`}
              >
                {activeStyle.name}
              </span>
              {!error && pageCount > 0 && (
                <span
                  className="text-[11px] font-medium text-zinc-500 tabular-nums bg-zinc-100/80 border border-zinc-200/60 rounded-md px-2 py-0.5 shrink-0"
                  title={`第 ${currentPage} 页，共 ${pageCount} 页`}
                >
                  第 {currentPage} / {pageCount} 页
                </span>
              )}
              {(loading || updating) && (
                <span className="inline-flex items-center gap-1 text-[11px] text-indigo-600 shrink-0">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span>{pageCount > 0 ? "更新中..." : "编译中..."}</span>
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <div className="flex items-center gap-0.5 bg-zinc-100/80 border border-zinc-200/60 rounded-lg p-0.5">
                <button
                  type="button"
                  onClick={() => {
                    userAdjustedZoomRef.current = true;
                    setZoom((z) => clampDocxZoom(z - DOCX_ZOOM_STEP));
                  }}
                  disabled={zoom <= MIN_DOCX_ZOOM}
                  title="缩小预览"
                  className="p-1 rounded-md text-zinc-600 hover:text-zinc-900 hover:bg-white/80 disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    userAdjustedZoomRef.current = true;
                    setZoom(1);
                  }}
                  title="重置为 100%"
                  className="text-[11px] font-medium text-zinc-700 hover:text-zinc-900 hover:bg-white/80 rounded-md px-1.5 py-0.5 min-w-[42px] text-center tabular-nums transition-colors cursor-pointer"
                >
                  {Math.round(zoom * 100)}%
                </button>
                <button
                  type="button"
                  onClick={() => {
                    userAdjustedZoomRef.current = true;
                    setZoom((z) => clampDocxZoom(z + DOCX_ZOOM_STEP));
                  }}
                  disabled={zoom >= MAX_DOCX_ZOOM}
                  title="放大预览"
                  className="p-1 rounded-md text-zinc-600 hover:text-zinc-900 hover:bg-white/80 disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
                <span className="w-px h-3.5 bg-zinc-200/80 mx-0.5" />
                <button
                  type="button"
                  onClick={() => {
                    userAdjustedZoomRef.current = false;
                    fitToWidth();
                  }}
                  disabled={naturalSize.width <= 0}
                  title="适应页面宽度"
                  className="p-1 rounded-md text-zinc-600 hover:text-zinc-900 hover:bg-white/80 disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer"
                >
                  <Maximize2 className="w-3.5 h-3.5" />
                </button>
              </div>

              <button
                type="button"
                onClick={() => setReloadNonce((n) => n + 1)}
                disabled={loading || updating}
                title="立即重新编译 DOCX 预览"
                className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 disabled:opacity-40 transition-colors cursor-pointer"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${
                    loading || updating ? "animate-spin" : ""
                  }`}
                />
              </button>
            </div>
          </div>

          {/* Scrollable desk canvas */}
          <div className="flex-1 min-h-0 relative overflow-hidden">
            {visible && loading && pageCount === 0 && (
              <div className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-[#F2F3F5]/85 backdrop-blur-[1px] text-xs font-medium text-zinc-500">
                <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
                <span>正在调用 Rust 引擎编译并分页渲染 Word 文档...</span>
              </div>
            )}

            <div ref={scrollRef} className="h-full w-full overflow-auto py-8 px-6">
              {error && (
                <div className="max-w-lg mx-auto mt-10 p-4 rounded-xl bg-rose-50/90 border border-rose-200/80 text-xs text-rose-700 leading-relaxed">
                  {error}
                </div>
              )}

              <div
                style={{
                  width: scaledWidth ? `${scaledWidth}px` : undefined,
                  height: scaledHeight ? `${scaledHeight}px` : undefined,
                  margin: "0 auto",
                  position: "relative",
                  display: error ? "none" : undefined,
                }}
              >
                <div
                  style={{
                    width:
                      naturalSize.width > 0
                        ? `${naturalSize.width}px`
                        : undefined,
                    transform: `scale(${zoom})`,
                    transformOrigin: "top left",
                    opacity: loading && pageCount === 0 ? 0 : 1,
                    position: "relative",
                  }}
                  className="transition-opacity duration-150"
                >
                  <div ref={hostRef} className="onedoc-docx-host select-text" />
                  <div
                    ref={stagingRef}
                    aria-hidden="true"
                    className="onedoc-docx-host"
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      visibility: "hidden",
                      pointerEvents: "none",
                      zIndex: -1,
                    }}
                  />
                </div>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

export function DocumentCanvas({ onFocusPromptForBlock }: DocumentCanvasProps) {
  const workspacePath = useAppStore((s) => s.workspacePath);
  const activeFilePath = useAppStore((s) => s.activeFilePath);
  const activeFileName = useAppStore((s) => s.activeFileName);
  const activeFileKind = useAppStore((s) => s.activeFileKind);
  const viewMode = useAppStore((s) => s.viewMode);
  const setViewMode = useAppStore((s) => s.setViewMode);
  const zoom = useAppStore((s) => s.zoom);
  const setZoom = useAppStore((s) => s.setZoom);
  const rawText = useAppStore((s) => s.rawText);
  const odDocXml = useAppStore((s) => s.odDocXml);
  const odAssets = useAppStore((s) => s.odAssets);
  const odCorruptError = useAppStore((s) => s.odCorruptError);
  const docContentVersion = useAppStore((s) => s.docContentVersion);
  const styleVersion = useAppStore((s) => s.styleVersion);
  const isAgentRunning = useAppStore((s) => s.isAgentRunning);
  const pendingOdRecoveryDraft = useAppStore((s) => s.pendingOdRecoveryDraft);
  const templateUpgradeBanner = useAppStore((s) => s.templateUpgradeBanner);
  const templateSnapshot = useAppStore((s) => s.templateSnapshot);
  const docOverrides = useAppStore((s) => s.docOverrides);
  const stylesLoaded = useAppStore((s) => s.stylesLoaded);
  const doc = useAppStore((s) => s.document);
  const isDirty = useAppStore((s) => s.isDirty);
  const lastSavedAt = useAppStore((s) => s.lastSavedAt);

  const updateRawText = useAppStore((s) => s.updateRawText);
  const updateOdDocXml = useAppStore((s) => s.updateOdDocXml);
  const restoreOdRecoveryDraft = useAppStore((s) => s.restoreOdRecoveryDraft);
  const discardOdRecoveryDraft = useAppStore((s) => s.discardOdRecoveryDraft);
  const syncUpgradedTemplate = useAppStore((s) => s.syncUpgradedTemplate);
  const dismissTemplateUpgradeBanner = useAppStore(
    (s) => s.dismissTemplateUpgradeBanner
  );
  const installEmbeddedTemplate = useAppStore((s) => s.installEmbeddedTemplate);
  const saveActiveFile = useAppStore((s) => s.saveActiveFile);
  const getActiveStyle = useAppStore((s) => s.getActiveStyle);
  const getAllStyles = useAppStore((s) => s.getAllStyles);
  const activeStyleId = useAppStore((s) => s.activeStyleId);
  const customStyles = useAppStore((s) => s.customStyles);

  const [findCaseSensitive, setFindCaseSensitive] = useState(false);
  const [activeFindBlockId, setActiveFindBlockId] = useState<string | null>(
    null
  );
  const [conflictsExpanded, setConflictsExpanded] = useState(true);
  const [conflictResolutions, setConflictResolutions] = useState<
    Record<string, "override" | "template">
  >({});
  const [installingEmbedded, setInstallingEmbedded] = useState(false);
  const [dismissedEmbeddedKey, setDismissedEmbeddedKey] = useState<
    string | null
  >(null);

  useEffect(() => {
    if (!templateUpgradeBanner) {
      setConflictResolutions({});
      return;
    }
    const defaults: Record<string, "override" | "template"> = {};
    for (const c of templateUpgradeBanner.conflicts) {
      defaults[c.pointer] = "override";
    }
    setConflictResolutions(defaults);
    setConflictsExpanded(templateUpgradeBanner.conflicts.length > 0);
  }, [templateUpgradeBanner]);

  void activeStyleId;
  void customStyles;
  void docOverrides;

  if (activeFileKind === "docx" && activeFilePath) {
    return (
      <DocxPreviewPane filePath={activeFilePath} fileName={activeFileName} />
    );
  }

  if (activeFileKind === "pdf" && activeFilePath) {
    return (
      <PdfPreviewPane filePath={activeFilePath} fileName={activeFileName} />
    );
  }

  const desktopRuntime = isTauriRuntime();
  const activeStyle = getActiveStyle();
  const allStyles = getAllStyles();
  const isRichSemanticDoc =
    activeFileKind === "od" || activeFileKind === "welcome";
  const isPlainTextJson =
    activeFileKind === "txt" &&
    activeFileName.trim().toLowerCase().endsWith(".json");
  const effectiveViewMode: ViewMode = isPlainTextJson
    ? "source"
    : !isRichSemanticDoc && viewMode === "docx_preview"
    ? "preview"
    : viewMode;

  const embeddedBannerKey = `${activeFilePath ?? doc.id}::${templateSnapshot.id}`;
  const showUninstalledTemplateBanner =
    activeFileKind === "od" &&
    (stylesLoaded || !desktopRuntime) &&
    !allStyles.some((s) => s.id === templateSnapshot.id) &&
    dismissedEmbeddedKey !== embeddedBannerKey;

  const sectionBreakCount = doc.blocks.filter(
    (b) => b.type === "section_break"
  ).length;
  const charCount = isPlainTextJson
    ? rawText.length
    : doc.blocks.reduce((acc, b) => {
        if ("text" in b && typeof b.text === "string") return acc + b.text.length;
        if (b.type === "paragraph")
          return acc + b.runs.reduce((s, r) => s + r.text.length, 0);
        return acc;
      }, 0);

  const saveIndicator = isDirty
    ? "未保存更改"
    : lastSavedAt
    ? "已自动保存"
    : "";

  const handleInstallEmbeddedTemplate = async () => {
    if (installingEmbedded) return;
    setInstallingEmbedded(true);
    try {
      const installed = await installEmbeddedTemplate();
      if (installed) {
        setDismissedEmbeddedKey(embeddedBannerKey);
      }
    } finally {
      setInstallingEmbedded(false);
    }
  };

  const keepBackgroundDocxPreviewMounted =
    activeFileKind === "od" && desktopRuntime;

  return (
    <main className="flex-1 min-w-0 flex flex-col h-full overflow-hidden bg-[#F2F3F5]">
      {/* Non-intrusive contextual top banners */}
      {odCorruptError && (
        <div
          role="alert"
          className="no-print shrink-0 bg-rose-50/95 border-b border-rose-200/80 px-3.5 py-2 flex items-center justify-between gap-3 text-xs text-rose-800"
        >
          <div className="flex items-start gap-2 min-w-0">
            <AlertTriangle className="w-3.5 h-3.5 text-rose-600 shrink-0 mt-0.5" />
            <div className="min-w-0 leading-snug">
              <span className="font-semibold text-rose-900">
                doc.xml 解析错误：
              </span>
              <span className="break-words">{odCorruptError}</span>
              <span className="text-rose-600/90 ml-1.5">
                （请在 XML 源码视图修复后保存，当前修改已暂存为恢复草稿）
              </span>
            </div>
          </div>
          {viewMode !== "source" && (
            <button
              type="button"
              onClick={() => setViewMode("source")}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-rose-600 hover:bg-rose-700 text-white transition-colors shrink-0 cursor-pointer"
            >
              <Code2 className="w-3 h-3" />
              <span>切到 XML 源码修复</span>
            </button>
          )}
        </div>
      )}

      {pendingOdRecoveryDraft && (
        <div className="no-print shrink-0 bg-amber-50/95 border-b border-amber-200/80 px-3.5 py-2 flex items-center justify-between gap-3 text-xs text-amber-900">
          <div className="flex items-center gap-2 min-w-0">
            <History className="w-3.5 h-3.5 text-amber-600 shrink-0" />
            <span className="truncate">
              检测到较新的未保存{" "}
              <code className="font-mono text-[11px] bg-amber-100/80 px-1 py-0.5 rounded">
                doc.xml
              </code>{" "}
              恢复草稿（保存于{" "}
              <span className="tabular-nums font-medium">
                {formatRecoveryTimestamp(pendingOdRecoveryDraft.savedAt)}
              </span>
              ）
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={discardOdRecoveryDraft}
              className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-white/90 hover:bg-white text-amber-800 border border-amber-200/90 transition-colors cursor-pointer"
            >
              丢弃
            </button>
            <button
              type="button"
              onClick={restoreOdRecoveryDraft}
              className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-amber-600 hover:bg-amber-700 text-white transition-colors cursor-pointer"
            >
              恢复草稿
            </button>
          </div>
        </div>
      )}

      {templateUpgradeBanner && (
        <div className="no-print shrink-0 bg-indigo-50/90 border-b border-indigo-200/75 px-3.5 py-2 text-xs text-indigo-950">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0">
              <Sparkles className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
              <span className="truncate">
                关联样式模板《
                <strong className="font-semibold">
                  {templateUpgradeBanner.templateName}
                </strong>
                》已更新
                {templateUpgradeBanner.conflicts.length > 0 && (
                  <span className="text-indigo-700 ml-1">
                    （含 {templateUpgradeBanner.conflicts.length} 项覆写冲突）
                  </span>
                )}
              </span>
              {templateUpgradeBanner.conflicts.length > 0 && (
                <button
                  type="button"
                  onClick={() => setConflictsExpanded((v) => !v)}
                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[11px] font-medium text-indigo-700 hover:bg-indigo-100/80 transition-colors shrink-0 cursor-pointer"
                >
                  {conflictsExpanded ? (
                    <ChevronDown className="w-3 h-3" />
                  ) : (
                    <ChevronRight className="w-3 h-3" />
                  )}
                  <span>{conflictsExpanded ? "收起冲突" : "查看冲突"}</span>
                </button>
              )}
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={dismissTemplateUpgradeBanner}
                className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-white/90 hover:bg-white text-zinc-600 border border-indigo-200/80 transition-colors cursor-pointer"
              >
                忽略
              </button>
              <button
                type="button"
                onClick={() => syncUpgradedTemplate(conflictResolutions)}
                className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-indigo-600 hover:bg-indigo-700 text-white transition-colors cursor-pointer"
              >
                同步最新模板
              </button>
            </div>
          </div>

          {conflictsExpanded && templateUpgradeBanner.conflicts.length > 0 && (
            <div className="mt-2 pt-2 border-t border-indigo-200/70 space-y-1.5 max-h-40 overflow-y-auto">
              {templateUpgradeBanner.conflicts.map((conflict) => {
                const choice = conflictResolutions[conflict.pointer] ?? "override";
                return (
                  <div
                    key={conflict.pointer}
                    className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white/85 border border-indigo-200/60"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-[11.5px] font-medium text-zinc-900">
                        {conflict.label}
                      </div>
                      <div className="text-[10.5px] text-zinc-500 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 mt-0.5">
                        <span>
                          本文档覆写：
                          <strong className="font-medium text-indigo-700">
                            {formatStyleValue(conflict.overrideValue)}
                          </strong>
                        </span>
                        <span>
                          新模板值：
                          <strong className="font-medium text-emerald-700">
                            {formatStyleValue(conflict.newTemplateValue)}
                          </strong>
                        </span>
                        <span className="text-zinc-400">
                          原模板：{formatStyleValue(conflict.oldTemplateValue)}
                        </span>
                      </div>
                    </div>

                    <div className="inline-flex items-center bg-zinc-100/90 p-0.5 rounded-lg border border-zinc-200/70 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          setConflictResolutions((prev) => ({
                            ...prev,
                            [conflict.pointer]: "override",
                          }))
                        }
                        className={`px-2 py-0.5 rounded-[5px] text-[10.5px] font-medium transition-colors cursor-pointer ${
                          choice === "override"
                            ? "bg-white text-indigo-700 shadow-2xs"
                            : "text-zinc-500 hover:text-zinc-800"
                        }`}
                      >
                        保留本文档覆写
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setConflictResolutions((prev) => ({
                            ...prev,
                            [conflict.pointer]: "template",
                          }))
                        }
                        className={`px-2 py-0.5 rounded-[5px] text-[10.5px] font-medium transition-colors cursor-pointer ${
                          choice === "template"
                            ? "bg-white text-emerald-700 shadow-2xs"
                            : "text-zinc-500 hover:text-zinc-800"
                        }`}
                      >
                        采用新模板值
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {showUninstalledTemplateBanner && (
        <div className="no-print shrink-0 bg-sky-50/90 border-b border-sky-200/75 px-3.5 py-1.5 flex items-center justify-between gap-3 text-xs text-sky-950">
          <div className="flex items-center gap-2 min-w-0">
            <Download className="w-3.5 h-3.5 text-sky-600 shrink-0" />
            <span className="truncate">
              此文档使用未安装的样式模板《
              <strong className="font-semibold">{templateSnapshot.name}</strong>
              》（当前已通过文档内嵌快照正常排版）
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void handleInstallEmbeddedTemplate()}
              disabled={installingEmbedded}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-sky-700 hover:bg-sky-800 text-white disabled:opacity-50 transition-colors cursor-pointer"
            >
              {installingEmbedded && (
                <Loader2 className="w-3 h-3 animate-spin" />
              )}
              <span>安装到本机模板库</span>
            </button>
            <button
              type="button"
              onClick={() => setDismissedEmbeddedKey(embeddedBannerKey)}
              title="暂时隐藏提示"
              aria-label="关闭提示"
              className="p-1 rounded-md text-sky-600/80 hover:text-sky-900 hover:bg-sky-100/80 transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      <FindReplaceBar
        caseSensitive={findCaseSensitive}
        onCaseSensitiveChange={setFindCaseSensitive}
        onActiveBlockChange={setActiveFindBlockId}
      />

      <div className="flex-1 min-h-0 relative isolate flex overflow-hidden">
        {keepBackgroundDocxPreviewMounted && (
          <LiveOdDocxPreview
            visible={effectiveViewMode === "docx_preview"}
            doc={doc}
            odDocXml={odDocXml}
            activeStyle={activeStyle}
            odPath={activeFilePath}
            workspacePath={workspacePath}
            fileName={activeFileName}
            docContentVersion={docContentVersion}
            styleVersion={styleVersion}
            odAssets={odAssets}
            isAgentRunning={isAgentRunning}
            corruptError={odCorruptError}
            onSwitchToSource={() => setViewMode("source")}
          />
        )}

        {effectiveViewMode === "docx_preview" ? (
          !keepBackgroundDocxPreviewMounted &&
          (!desktopRuntime ? (
            <div className="flex-1 min-h-0 flex items-center justify-center p-6 bg-[#F2F3F5]">
              <div className="max-w-md w-full p-5 rounded-xl bg-white border border-zinc-200/85 shadow-xs text-center space-y-3">
                <div className="w-10 h-10 rounded-xl bg-indigo-50 border border-indigo-200/70 flex items-center justify-center mx-auto text-indigo-600">
                  <FileText className="w-5 h-5" />
                </div>
                <div className="space-y-1">
                  <h3 className="text-sm font-semibold text-zinc-900">
                    实时真 DOCX 预览需要桌面端引擎
                  </h3>
                  <p className="text-xs text-zinc-500 leading-relaxed">
                    当前处于浏览器预览环境，无法调用本地 Rust OOXML 引擎实时编译
                    Word 文档。请在 Tauri 桌面端中使用此视图，或切回「语义编辑」。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setViewMode("preview")}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 text-white transition-colors cursor-pointer"
                >
                  <span>返回语义编辑</span>
                </button>
              </div>
            </div>
          ) : (
            <LiveOdDocxPreview
              visible={true}
              doc={doc}
              odDocXml={odDocXml}
              activeStyle={activeStyle}
              odPath={null}
              workspacePath={workspacePath}
              fileName={activeFileName}
              docContentVersion={docContentVersion}
              styleVersion={styleVersion}
              odAssets={odAssets}
              isAgentRunning={isAgentRunning}
              corruptError={odCorruptError}
              onSwitchToSource={() => setViewMode("source")}
            />
          ))
        ) : (
          <>
            {(effectiveViewMode === "source" ||
              effectiveViewMode === "split") && (
              <div
                className={`no-print ${
                  effectiveViewMode === "split"
                    ? "w-1/2 border-r border-zinc-200/75"
                    : "w-full"
                } h-full min-w-0`}
              >
                {activeFileKind === "od" ? (
                  <CodeEditor
                    value={odDocXml}
                    onChange={(next) => {
                      updateOdDocXml(next);
                    }}
                    onSave={() => void saveActiveFile()}
                    language="xml"
                  />
                ) : (
                  <CodeEditor
                    value={rawText}
                    onChange={updateRawText}
                    onSave={() => void saveActiveFile()}
                    language={
                      isPlainTextJson || activeFileKind === "txt"
                        ? "text"
                        : "markdown"
                    }
                  />
                )}
              </div>
            )}

            {(effectiveViewMode === "preview" ||
              effectiveViewMode === "split") &&
              !isPlainTextJson && (
                <div
                  className={
                    effectiveViewMode === "split"
                      ? "w-1/2 h-full min-w-0"
                      : "w-full h-full min-w-0"
                  }
                >
                  <PagedPreview
                    onFocusPromptForBlock={onFocusPromptForBlock}
                    findCaseSensitive={findCaseSensitive}
                    activeFindBlockId={activeFindBlockId}
                  />
                </div>
              )}
          </>
        )}
      </div>

      {/* Bottom status bar — Quiet Precision */}
      <footer className="no-print h-8 shrink-0 bg-white/95 backdrop-blur-xs border-t border-zinc-200/75 px-3.5 flex items-center justify-between gap-3 text-[11px] text-zinc-500">
        <div className="flex items-center gap-3 min-w-0 overflow-hidden tabular-nums">
          <span className="truncate">
            版式{" "}
            <strong className="font-medium text-zinc-800">
              {activeStyle.page.size}
            </strong>{" "}
            <span className="text-zinc-400">
              ({activeStyle.page.widthMm}×{activeStyle.page.heightMm}mm)
            </span>
          </span>
          <span className="w-px h-3 bg-zinc-200/80 shrink-0" />
          <span className="truncate">
            正文{" "}
            <strong className="font-medium text-zinc-800">
              {activeStyle.typography.body.fontZh}
            </strong>{" "}
            <span className="text-zinc-600">
              {activeStyle.typography.body.sizePt}pt
            </span>
          </span>
          <span className="w-px h-3 bg-zinc-200/80 shrink-0 hidden sm:inline-block" />
          <span className="shrink-0 hidden sm:inline">
            区块{" "}
            <strong className="font-medium text-zinc-800">
              {doc.blocks.length}
            </strong>
          </span>
          {sectionBreakCount > 0 && (
            <span className="shrink-0 hidden md:inline">
              分节符{" "}
              <strong className="font-medium text-indigo-700">
                {sectionBreakCount}
              </strong>
            </span>
          )}
          <span className="shrink-0">
            字数 <strong className="font-medium text-zinc-800">{charCount}</strong>
          </span>
          {saveIndicator && (
            <>
              <span className="w-px h-3 bg-zinc-200/80 shrink-0 hidden md:inline-block" />
              <span
                className={`shrink-0 hidden md:inline-flex items-center gap-1.5 ${
                  isDirty ? "text-amber-600" : "text-emerald-600"
                }`}
                title={
                  lastSavedAt
                    ? `最近保存: ${new Date(lastSavedAt).toLocaleTimeString()}`
                    : undefined
                }
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    isDirty ? "bg-amber-500" : "bg-emerald-500"
                  }`}
                />
                <span>{saveIndicator}</span>
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          {effectiveViewMode === "docx_preview" ? (
            <span className="hidden lg:inline text-zinc-400">
              本地 Rust 引擎实时编译预览 · 与导出 .docx 一致
            </span>
          ) : (
            <>
              <span className="hidden lg:inline text-zinc-400">
                单击区块选中 · 双击直接微调文字
              </span>
              <div className="flex items-center gap-0.5 bg-zinc-100/80 border border-zinc-200/60 rounded-lg p-0.5">
                <button
                  type="button"
                  onClick={() => setZoom(zoom - 0.1)}
                  className="p-0.5 rounded-md text-zinc-600 hover:text-zinc-900 hover:bg-white/80 transition-colors cursor-pointer"
                  title="缩小预览"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoom(1)}
                  className="min-w-[40px] px-1 text-center font-medium text-zinc-700 hover:text-zinc-900 hover:bg-white/80 rounded-md tabular-nums transition-colors cursor-pointer"
                  title="重置缩放为 100%"
                >
                  {Math.round(zoom * 100)}%
                </button>
                <button
                  type="button"
                  onClick={() => setZoom(zoom + 0.1)}
                  className="p-0.5 rounded-md text-zinc-600 hover:text-zinc-900 hover:bg-white/80 transition-colors cursor-pointer"
                  title="放大预览"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
              </div>
            </>
          )}
        </div>
      </footer>
    </main>
  );
}
