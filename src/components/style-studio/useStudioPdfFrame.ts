import { useCallback, useRef, useState } from "react";
import type { PdfSurfaceLoadState } from "../pdf/PdfJsSurface";
import { clampPreviewPage } from "./studioPreviewRender";

interface Frame<T> {
  artifact: T;
  pages: number;
}

// PDF.js double-buffers the visible page. A successful render IPC supplies a
// candidate, but a surface load error must keep the previous PDF's metadata.
export function useStudioPdfFrame<T>() {
  const active = useRef<Frame<T> | null>(null);
  const confirmed = useRef<Frame<T> | null>(null);
  const [candidate, setCandidate] = useState<Frame<T> | null>(null);
  const [visible, setVisible] = useState<Frame<T> | null>(null);
  const [pages, setPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const present = useCallback((frame: Frame<T> | null) => {
    setVisible(frame);
    setPages(frame?.pages ?? 0);
    setCurrentPage(clampPreviewPage(frame?.pages ?? 0));
  }, []);

  const stage = useCallback((artifact: T | null, count = 0) => {
    const next = artifact ? { artifact, pages: count } : null;
    active.current = next;
    if (!next) confirmed.current = null;
    setCandidate(next);
    present(next);
    setLoading(false);
    setUpdating(false);
    setError(null);
  }, [present]);

  const onPages = useCallback((count: number) => {
    if (candidate !== active.current) return;
    if (candidate) candidate.pages = count;
    setPages(count);
    setCurrentPage(clampPreviewPage(count));
  }, [candidate]);

  const onLoad = useCallback((state: PdfSurfaceLoadState) => {
    if (!candidate || active.current !== candidate) return false;
    setLoading(state.loading);
    setUpdating(state.updating);
    if (state.error) {
      // Restore at most once. A broken previous artifact must not loop.
      const previous = confirmed.current === candidate ? null : confirmed.current;
      active.current = previous;
      confirmed.current = previous;
      setCandidate(previous);
      present(previous);
      setError(state.error);
      return true;
    }
    if (state.loading || state.updating) {
      if (confirmed.current) present(confirmed.current);
    } else {
      confirmed.current = candidate;
      present(candidate);
    }
    return false;
  }, [candidate, present]);

  return {
    stage,
    candidate: candidate?.artifact ?? null,
    visible: visible?.artifact ?? null,
    pages,
    onPages,
    currentPage,
    setCurrentPage,
    loading,
    updating,
    error,
    onLoad,
  };
}
