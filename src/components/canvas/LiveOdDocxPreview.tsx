import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { renderAsync } from "docx-preview";
import { Loader2 } from "lucide-react";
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
import type { DocDocument } from "../../types/document";
import type { StyleProfile } from "../../types/style";
import {
  LiveOdDocxCorruptFallback,
  LiveOdDocxToolbar,
} from "./LiveOdDocxChrome";
import { useDocxViewport } from "./useDocxViewport";
import "../docx-preview.css";

export interface LiveOdDocxPreviewProps {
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

export function LiveOdDocxPreview({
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
  const pageCountRef = useRef(0);

  const [loading, setLoading] = useState(true);
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [reloadNonce, setReloadNonce] = useState(0);

  const {
    scrollRef,
    hostRef,
    userAdjustedZoomRef,
    zoom,
    currentPage,
    setCurrentPage,
    naturalSize,
    measureNaturalSize,
    fitToWidth,
    initializeZoomIfNeeded,
    resetViewportForDocSwitch,
    zoomOut,
    zoomReset,
    zoomIn,
    fitWidthAction,
  } = useDocxViewport({ visible, pageCount });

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
        initializeZoomIfNeeded(docWidth);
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
    [hostRef, initializeZoomIfNeeded, measureNaturalSize, setCurrentPage]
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
      pageCountRef.current = 0;
      setPageCount(0);
      setError(null);
      setUpdating(false);
      resetViewportForDocSwitch();
      if (hostRef.current) hostRef.current.innerHTML = "";
      if (stagingRef.current) stagingRef.current.innerHTML = "";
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
    hostRef,
    resetViewportForDocSwitch,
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
    userAdjustedZoomRef,
  ]);

  // Effect 3: Unmount cleanup
  useEffect(() => {
    return () => {
      renderGenRef.current += 1;
      clearDebounceTimer();
      clearIdleSchedule();
    };
  }, [clearDebounceTimer, clearIdleSchedule]);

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
        <LiveOdDocxCorruptFallback
          corruptError={corruptError}
          onSwitchToSource={onSwitchToSource}
        />
      ) : (
        <>
          <LiveOdDocxToolbar
            fileName={fileName}
            activeStyleName={activeStyle.name}
            error={error}
            pageCount={pageCount}
            currentPage={currentPage}
            loading={loading}
            updating={updating}
            zoom={zoom}
            naturalWidth={naturalSize.width}
            onZoomOut={zoomOut}
            onZoomReset={zoomReset}
            onZoomIn={zoomIn}
            onFitWidth={fitWidthAction}
            onReload={() => setReloadNonce((n) => n + 1)}
          />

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
