import { useEffect, useState } from "react";
import { isTauriRuntime, readFileBase64 } from "../../lib/tauri";
import {
  renderApproxDocxIntoTarget,
  useDocxViewport,
} from "./useDocxViewport";

function base64ToUint8Array(base64: string): Uint8Array {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function isOle2Header(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0
  );
}

export interface UseExternalApproxDocxOptions {
  active: boolean;
  filePath: string;
  reloadNonce: number;
}

/**
 * Manages the approximate `docx-preview` + `paginator` fallback rendering
 * lifecycle for read-only external `.docx` files.
 */
export function useExternalApproxDocx({
  active,
  filePath,
  reloadNonce,
}: UseExternalApproxDocxOptions) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pageCount, setPageCount] = useState(0);

  const viewport = useDocxViewport({
    visible: active,
    pageCount,
  });
  const {
    hostRef,
    scrollRef,
    measureNaturalSize,
    initializeZoomIfNeeded,
    resetViewportForDocSwitch,
    setCurrentPage,
  } = viewport;

  useEffect(() => {
    setPageCount(0);
    setError(null);
    setLoading(false);
    resetViewportForDocSwitch();
    if (hostRef.current) hostRef.current.innerHTML = "";
  }, [filePath, hostRef, resetViewportForDocSwitch]);

  useEffect(() => {
    if (!active) return;

    let cancelled = false;
    const renderApprox = async () => {
      const host = hostRef.current;
      if (!host) return;
      if (!isTauriRuntime()) {
        setError("当前不在 Tauri 桌面端运行时，无法读取本地 .docx 二进制流。");
        setLoading(false);
        setPageCount(0);
        setCurrentPage(1);
        return;
      }

      setLoading(true);
      setError(null);
      setPageCount(0);
      setCurrentPage(1);
      host.innerHTML = "";
      if (scrollRef.current) {
        scrollRef.current.scrollTop = 0;
        scrollRef.current.scrollLeft = 0;
      }

      try {
        const b64 = await readFileBase64(filePath);
        if (cancelled || !hostRef.current) return;

        const bytes = base64ToUint8Array(b64);
        if (isOle2Header(bytes)) {
          if (/\.(doc|dot)$/i.test(filePath)) {
            setError(
              "检测到旧版二进制 Word 文档 (.doc)，近似预览引擎仅支持 OOXML (.docx)；请安装 Microsoft Word、WPS Office 或 LibreOffice 以启用真值预览，或在 Word/WPS 中手动将其另存为 .docx 后再打开。"
            );
            return;
          }
          setError(
            "检测到受密码保护或旧版 OLE2 封装的 .docx 文档，近似预览无法直接解析。"
          );
          return;
        }

        const result = await renderApproxDocxIntoTarget(
          bytes,
          hostRef.current,
          () => cancelled || !hostRef.current
        );
        if (!result) return;

        setPageCount(result.pageCount);
        setCurrentPage(result.pageCount > 0 ? 1 : 0);

        const measured = measureNaturalSize();
        const docWidth = measured.width || result.pageWidthPx;
        if (docWidth > 0) {
          initializeZoomIfNeeded(docWidth);
        }
      } catch (e) {
        if (!cancelled) {
          setError(`渲染 .docx 失败: ${String(e)}`);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void renderApprox();
    return () => {
      cancelled = true;
    };
  }, [
    active,
    filePath,
    reloadNonce,
    hostRef,
    scrollRef,
    measureNaturalSize,
    initializeZoomIfNeeded,
    setCurrentPage,
  ]);

  return {
    viewport,
    loading,
    error,
    pageCount,
  };
}
