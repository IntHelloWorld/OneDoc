import { useCallback, useEffect, useRef, useState } from "react";
import { renderAsync } from "docx-preview";
import {
  paginateDocxContainer,
  waitForDocxResources,
} from "../../lib/paginator";
import { odPreviewController } from "../../lib/odPreviewController";
import type { DocDocument } from "../../types/document";
import type { StyleProfile } from "../../types/style";
import { useDocxViewport } from "./useDocxViewport";

export interface UseApproxDocxFallbackParams {
  active: boolean;
  visible: boolean;
  doc: DocDocument;
  activeStyle: StyleProfile;
  odPath: string | null;
  workspacePath: string | null;
  contentFingerprint: string;
  styleFingerprint: string;
  assetsKey: string;
  targetCacheKey: string;
  docIdentityKey: string;
  isAgentRunning: boolean;
  corruptError: string | null;
  reloadNonce: number;
}

/**
 * Encapsulates the approximate `docx-preview` + `paginator` rendering pipeline
 * used as fallback when no truth-grade PDF engine is available or active.
 */
export function useApproxDocxFallback({
  active,
  visible,
  doc,
  activeStyle,
  odPath,
  workspacePath,
  contentFingerprint,
  styleFingerprint,
  assetsKey,
  targetCacheKey,
  docIdentityKey,
  isAgentRunning,
  corruptError,
  reloadNonce,
}: UseApproxDocxFallbackParams) {
  const stagingRef = useRef<HTMLDivElement | null>(null);
  const renderGenRef = useRef(0);
  const prevDocIdentityRef = useRef<string | null>(null);
  const prevReloadNonceRef = useRef(0);
  const renderedKeyRef = useRef<string | null>(null);
  const inProgressKeyRef = useRef<string | null>(null);
  const debounceTimerRef = useRef<number | null>(null);
  const pageCountRef = useRef(0);

  const [loading, setLoading] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pageCount, setPageCount] = useState(0);

  const viewport = useDocxViewport({
    visible: active && visible,
    pageCount,
  });
  const {
    hostRef,
    measureNaturalSize,
    initializeZoomIfNeeded,
    resetViewportForDocSwitch,
    setCurrentPage,
  } = viewport;

  const latestRef = useRef({
    active,
    visible,
    doc,
    activeStyle,
    odPath,
    workspacePath,
    contentFingerprint,
    styleFingerprint,
    assetsKey,
    isAgentRunning,
    corruptError,
    targetCacheKey,
  });
  latestRef.current = {
    active,
    visible,
    doc,
    activeStyle,
    odPath,
    workspacePath,
    contentFingerprint,
    styleFingerprint,
    assetsKey,
    isAgentRunning,
    corruptError,
    targetCacheKey,
  };

  const clearTimer = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  const applyBytesToDom = useCallback(
    async (cacheKey: string, bytes: Uint8Array, gen: number) => {
      const host = hostRef.current;
      const staging = stagingRef.current;
      if (!host || !staging || renderGenRef.current !== gen) return;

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
        initializeZoomIfNeeded(measured.width || result.pageWidthPx);
      } catch (e) {
        if (isSameDocUpdate && stagingRef.current) {
          stagingRef.current.innerHTML = "";
        }
        if (renderGenRef.current === gen) {
          setError(`近似 DOCX 预览失败: ${String(e)}`);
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

  const executeRender = useCallback(
    async (cacheKey: string, gen: number) => {
      if (renderGenRef.current !== gen) return;
      const latest = latestRef.current;
      if (!latest.active || latest.corruptError || latest.targetCacheKey !== cacheKey) {
        return;
      }
      if (renderedKeyRef.current === cacheKey) return;

      inProgressKeyRef.current = cacheKey;
      if (pageCountRef.current === 0) {
        setLoading(true);
      } else {
        setUpdating(true);
      }
      setError(null);

      try {
        const bytes = await odPreviewController.getOrCompile({
          odPath: latest.odPath,
          docContentVersion: latest.contentFingerprint,
          styleVersion: latest.styleFingerprint,
          assetsKey: latest.assetsKey,
          doc: latest.doc,
          style: latest.activeStyle,
          workspaceRoot: latest.workspacePath,
        });
        if (renderGenRef.current !== gen) return;
        await applyBytesToDom(cacheKey, bytes, gen);
      } catch (e) {
        if (renderGenRef.current === gen) {
          setError(`近似 DOCX 预览失败: ${String(e)}`);
          setLoading(false);
          setUpdating(false);
        }
      } finally {
        if (inProgressKeyRef.current === cacheKey) {
          inProgressKeyRef.current = null;
        }
      }
    },
    [applyBytesToDom]
  );

  useEffect(() => {
    const isCrossDocSwitch = prevDocIdentityRef.current !== docIdentityKey;
    const isManualReload = prevReloadNonceRef.current !== reloadNonce;
    prevDocIdentityRef.current = docIdentityKey;
    prevReloadNonceRef.current = reloadNonce;

    if (isCrossDocSwitch) {
      renderGenRef.current += 1;
      clearTimer();
      renderedKeyRef.current = null;
      inProgressKeyRef.current = null;
      pageCountRef.current = 0;
      setPageCount(0);
      setError(null);
      setLoading(false);
      setUpdating(false);
      resetViewportForDocSwitch();
      if (hostRef.current) hostRef.current.innerHTML = "";
      if (stagingRef.current) stagingRef.current.innerHTML = "";
    } else if (isManualReload) {
      renderGenRef.current += 1;
      clearTimer();
      renderedKeyRef.current = null;
      inProgressKeyRef.current = null;
      odPreviewController.invalidatePath(odPath);
    }

    if (!active || corruptError) {
      clearTimer();
      return;
    }

    if (renderedKeyRef.current === targetCacheKey) {
      return;
    }

    clearTimer();
    const gen = renderGenRef.current;
    const delayMs = isCrossDocSwitch || isManualReload ? 0 : visible ? 220 : 1200;
    if (delayMs === 0) {
      void executeRender(targetCacheKey, gen);
    } else {
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        void executeRender(targetCacheKey, gen);
      }, delayMs);
    }
  }, [
    active,
    visible,
    docIdentityKey,
    targetCacheKey,
    corruptError,
    reloadNonce,
    odPath,
    clearTimer,
    executeRender,
    hostRef,
    resetViewportForDocSwitch,
  ]);

  useEffect(() => {
    return () => {
      renderGenRef.current += 1;
      clearTimer();
    };
  }, [clearTimer]);

  return {
    stagingRef,
    viewport,
    loading,
    updating,
    error,
    pageCount,
  };
}
