// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../../../lib/tauri";
import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../../presets/stylePresets";
import type { DocDocument, RenderDocxPdfResult } from "../../../types/document";
import type { RenderStudioDraftPdfResult, StudioDraftSessionInfo } from "../../../types/studioCompare";
import { useStudioDualCompare, type UseStudioDualCompareParams } from "../useStudioDualCompare";
import { useStudioTruthPreview, type UseStudioTruthPreviewParams } from "../useStudioTruthPreview";

const profile = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
const compact: DocDocument = {
  id: "empty", title: "", styleProfileId: profile.id, updatedAt: "",
  blocks: [{ id: "empty", type: "paragraph", runs: [{ text: "" }] }],
};
const sample: DocDocument = {
  ...compact,
  id: "sample",
  blocks: [{ id: "sample", type: "paragraph", runs: [{ text: "Disposable text" }] }],
};
const session: StudioDraftSessionInfo = {
  fieldRevision: 0, sessionId: "sample-session",
  sourceFilePath: "exemplar.docx",
  sourceRenderPath: "snapshot.docx",
  sourceDocKey: "source",
  draftDocKey: "draft",
  sourceKind: "docx",
  dotxNormalizedInMemory: false,
  convertedFromLegacy: false,
  profile,
  roleMap: { body: "Normal" },
  importedDoc: { ...compact, id: "exemplar" },
  conversionDiagnostics: [],
  anchorMappings: [],
  warnings: [],
};

const dual: UseStudioDualCompareParams = {
  sourceFilePath: session.sourceFilePath,
  manual: true, previewDoc: compact, variant: "compact",
  zoneSelection: { mode: "userTopLevelRange", startChildIdx: 2, endChildIdxExclusive: 3 },
  effectiveDraft: profile, renderEnginePreference: "auto", windowWidth: 1440,
  renderBlocked: false, refreshSequence: 0,
};
const single: UseStudioTruthPreviewParams = {
  previewDoc: compact, effectiveDraft: profile, docIdentityKey: "single",
  targetCacheKey: "initial", variant: "compact", refreshSequence: 0,
};
const word = {
  kind: "word" as const, displayName: "Word", isTruthGrade: true, isDefaultDocxHost: true,
};
const wps = { ...word, kind: "wps" as const, displayName: "WPS" };
const ok: RenderDocxPdfResult = {
  ok: true, cached: true, pdfPath: "source.pdf", durationMs: 12, pages: 8, engine: "word",
};
const loaded = { loading: false, updating: false, error: null };
const draft = (revision: number, pages = 6): RenderStudioDraftPdfResult => ({
  ...ok,
  fieldRevision: 0, sessionId: session.sessionId, revision, docKey: session.draftDocKey,
  pdfPath: "draft-" + revision + ".pdf", warnings: [], pages,
});

function deferred<T>() {
  let resolve!: (result: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { resolve, promise };
}

describe("explicit Studio preview snapshots", () => {
  beforeEach(() => {
    vi.spyOn(api, "isTauriRuntime").mockReturnValue(true);
    vi.spyOn(api, "subscribeRenderProgress").mockResolvedValue(() => {});
    vi.spyOn(api, "cancelRender").mockResolvedValue({
      docKey: "studio-preview", cancelledActive: true, cancelledQueued: false,
    });
    vi.spyOn(api, "openStudioDraftSession").mockResolvedValue(session);
    vi.spyOn(api, "closeStudioDraftSession").mockResolvedValue(true);
    vi.spyOn(api, "getRenderEngines").mockResolvedValue({
      available: true, circuitBroken: false, truthPreviewSupported: true,
      engines: [word, wps], activeEngine: word,
    });
    vi.spyOn(api, "renderDocxPdf").mockResolvedValue(ok);
    vi.spyOn(api, "renderStudioDraftPdf").mockImplementation(async req => draft(req.revision));
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("freezes B while waiting for A and preserves stale state after style, zone or field edits", async () => {
    const pending = deferred<RenderDocxPdfResult>();
    vi.mocked(api.renderDocxPdf).mockReturnValueOnce(pending.promise);
    const { result, rerender } = renderHook(useStudioDualCompare, { initialProps: dual });
    await waitFor(() => expect(api.renderDocxPdf).toHaveBeenCalledTimes(1));
    const chosen = { ...dual, variant: "specimen" as const, previewDoc: sample, refreshSequence: 1 };
    rerender(chosen);
    const edited = cloneStyleProfile(profile);
    edited.typography.body.sizePt = 19;
    rerender({ ...chosen, effectiveDraft: edited });
    expect(api.renderStudioDraftPdf).not.toHaveBeenCalled();
    await act(async () => pending.resolve({ ...ok, engine: "wps" }));
    expect(api.renderStudioDraftPdf).toHaveBeenCalledTimes(1);
    expect(api.renderStudioDraftPdf).toHaveBeenCalledWith(expect.objectContaining({
      doc: sample, effectiveProfile: profile, engine: "wps",
    }));
    expect(result.current).toMatchObject({ stale: true, sourceRenderer: "wps", error: expect.stringContaining("不一致") });
    vi.mocked(api.renderStudioDraftPdf).mockImplementation(async req => ({ ...draft(req.revision), engine: "wps" }));
    await act(async () => result.current.refresh());
    expect(result.current).toMatchObject({ displayedVariant: "specimen", renderer: "wps", stale: false });
    rerender({ ...chosen, effectiveDraft: edited, fixedZoneRevision: 1 });
    expect(result.current.stale).toBe(true);
    rerender({ ...chosen, effectiveDraft: edited, zoneSelection: { mode: "styleOnly" } });
    expect(result.current.stale).toBe(true);
    expect(api.renderDocxPdf).toHaveBeenCalledTimes(1);
    expect(api.renderStudioDraftPdf).toHaveBeenCalledTimes(2);
  });

  it("ignores late cached B, including page count, mode and stale badge while editing", async () => {
    const late = deferred<RenderStudioDraftPdfResult>();
    const newer = deferred<RenderStudioDraftPdfResult>();
    vi.mocked(api.renderStudioDraftPdf)
      .mockReturnValueOnce(late.promise).mockReturnValueOnce(newer.promise);
    const { result, rerender } = renderHook(useStudioDualCompare, { initialProps: dual });
    await waitFor(() => expect(result.current.leftPdfPath).toBe("source.pdf"));
    expect(api.renderStudioDraftPdf).not.toHaveBeenCalled();
    await act(async () => result.current.refresh());
    const chosen = { ...dual, variant: "specimen" as const, previewDoc: sample, refreshSequence: 1 };
    rerender(chosen);
    await waitFor(() => expect(api.renderStudioDraftPdf).toHaveBeenCalledTimes(2));
    rerender({ ...chosen, fixedZoneRevision: 1 });
    await act(async () => newer.resolve(draft(2, 4)));
    await act(async () => late.resolve(draft(1, 88)));
    expect(result.current).toMatchObject({
      displayedVariant: "specimen", rightPdfPath: "draft-2.pdf", rightPages: 4,
      stale: true, refreshing: false, rightBookmarkIds: ["sample"],
    });
    act(() => result.current.setRightCurrentPage(4));
    vi.mocked(api.renderStudioDraftPdf).mockResolvedValueOnce({ ...draft(3, 2), fieldRevision: 1 });
    await act(async () => result.current.refresh());
    expect(result.current).toMatchObject({ rightPages: 2, rightCurrentPage: 2, stale: false });
  });

  it("rejects wrong session revisions and preserves the last visible frame on a surface error", async () => {
    const { result, rerender } = renderHook(useStudioDualCompare, { initialProps: dual });
    await waitFor(() => expect(result.current.leftPdfPath).toBe("source.pdf"));
    await act(async () => result.current.refresh());
    act(() => { result.current.handleRightLoadStateChange(loaded); });
    vi.mocked(api.renderStudioDraftPdf).mockResolvedValueOnce(draft(90, 80));
    await act(async () => result.current.refresh());
    expect(result.current).toMatchObject({
      rightPdfPath: "draft-1.pdf", stale: true, error: expect.stringContaining("版本"),
    });
    const previousCallback = result.current.handleRightLoadStateChange;
    rerender({ ...dual, variant: "specimen", previewDoc: sample, refreshSequence: 1 });
    await waitFor(() => expect(result.current.rightPdfPath).toBe("draft-3.pdf"));
    act(() => { previousCallback({ ...loaded, error: "obsolete" }); });
    expect(result.current.error).toBeNull();
    act(() => { result.current.handleRightLoadStateChange({ ...loaded, updating: true }); });
    expect(result.current).toMatchObject({ refreshing: true, displayedVariant: "compact" });
    act(() => { result.current.handleRightLoadStateChange({ ...loaded, error: "PDF load failed" }); });
    expect(result.current).toMatchObject({
      rightPdfPath: "draft-1.pdf", displayedVariant: "compact", stale: true,
      refreshing: false, error: "PDF load failed",
    });
    expect(api.renderStudioDraftPdf).toHaveBeenCalledTimes(3);
  });

  it("does not guess A's engine and explicitly retries unsupported, missing and switched engines", async () => {
    vi.mocked(api.getRenderEngines).mockResolvedValueOnce({
      available: false, engines: [], truthPreviewSupported: false, circuitBroken: false, fallbackHint: "No engine",
    });
    const { result, rerender } = renderHook(useStudioDualCompare, { initialProps: dual });
    await waitFor(() => expect(result.current.sourceError).toBe("No engine"));
    expect(result.current.sourceTierStatus.tier).toBe("unavailable");
    expect(api.renderDocxPdf).not.toHaveBeenCalled();
    vi.mocked(api.renderDocxPdf).mockResolvedValueOnce({ ...ok, engine: undefined });
    await act(async () => result.current.refresh());
    expect(result.current.sourceError).toContain("无法确认");
    expect(api.renderStudioDraftPdf).not.toHaveBeenCalled();
    await act(async () => result.current.refresh());
    expect(result.current.renderer).toBe("word");
    rerender({ ...dual, renderEnginePreference: "wps" });
    expect(result.current).toMatchObject({ stale: true, renderer: "word" });
    vi.mocked(api.renderDocxPdf).mockResolvedValueOnce({ ...ok, engine: "wps" });
    vi.mocked(api.renderStudioDraftPdf).mockImplementationOnce(async req => ({ ...draft(req.revision), engine: "wps" }));
    await act(async () => result.current.refresh());
    expect(api.openStudioDraftSession).toHaveBeenCalledTimes(1);
    expect(api.renderDocxPdf).toHaveBeenLastCalledWith(expect.objectContaining({ engine: "wps" }));
    expect(result.current).toMatchObject({ sourceRenderer: "wps", renderer: "wps", stale: false });
  });

  it("does not render a standalone copy behind the active A and B session", async () => {
    const { result, rerender } = renderHook(useStudioTruthPreview, {
      initialProps: { ...single, suspended: true },
    });
    act(() => result.current.refresh());
    rerender({ ...single, suspended: true, refreshSequence: 1, variant: "specimen" });
    expect(api.getRenderEngines).not.toHaveBeenCalled();
    expect(api.renderDocxPdf).not.toHaveBeenCalled();
    expect(api.cancelRender).not.toHaveBeenCalled();
    rerender({ ...single, suspended: false });
    await waitFor(() => expect(result.current.pdfPath).toBe("source.pdf"));
    expect(api.renderDocxPdf).toHaveBeenCalledTimes(1);
  });

  it("identifies disposable micro-samples on the displayed frame through role and tab changes", async () => {
    const { result, rerender } = renderHook(useStudioTruthPreview, { initialProps: single });
    await waitFor(() => expect(result.current.pdfPath).toBe("source.pdf"));
    const changed = { ...single, previewDoc: sample, targetCacheKey: "sample", sampleBadge: "仅预览" };
    rerender(changed);
    expect(result.current.sampleBadge).toBeNull();
    await act(async () => result.current.refresh());
    expect(result.current.sampleBadge).toBe("仅预览");
    rerender(single);
    expect(result.current).toMatchObject({ sampleBadge: "仅预览", stale: true });
    await act(async () => result.current.refresh());
    expect(result.current.sampleBadge).toBeNull();
    expect(api.renderDocxPdf).toHaveBeenCalledTimes(3);
  });

  it("keeps the standalone artifact through an edit, failure and a late superseded request", async () => {
    const { result, rerender } = renderHook(useStudioTruthPreview, { initialProps: single });
    await waitFor(() => expect(result.current.pdfPath).toBe("source.pdf"));
    const edited = { ...single, targetCacheKey: "edit-1" };
    rerender(edited);
    expect(result.current).toMatchObject({ stale: true, pagesCount: 8 });
    expect(api.renderDocxPdf).toHaveBeenCalledTimes(1);
    vi.mocked(api.renderDocxPdf).mockRejectedValueOnce(new Error("engine failure"));
    await act(async () => result.current.refresh());
    expect(result.current).toMatchObject({
      stale: true, error: "engine failure", pdfPath: "source.pdf", engineTier: "word_truth",
    });
    const pending = deferred<RenderDocxPdfResult>();
    vi.mocked(api.renderDocxPdf).mockReturnValueOnce(pending.promise).mockResolvedValueOnce({
      ...ok, engine: "libreOffice", pages: 2, pdfPath: "latest.pdf",
    });
    await act(async () => result.current.refresh());
    expect(result.current).toMatchObject({ pdfPath: "source.pdf", refreshing: true });
    const latest = { ...edited, variant: "specimen" as const, previewDoc: sample, refreshSequence: 1 };
    rerender(latest);
    await waitFor(() => expect(result.current.pdfPath).toBe("latest.pdf"));
    rerender({ ...latest, targetCacheKey: "edit-2" });
    await act(async () => pending.resolve({ ...ok, pdfPath: "late.pdf", pages: 50 }));
    expect(result.current).toMatchObject({
      stale: true, error: null, displayedVariant: "specimen", pdfPath: "latest.pdf",
      pagesCount: 2, engineTier: "libreoffice_approx", layoutMapBlockIds: ["sample"],
    });
    expect(api.renderDocxPdf).toHaveBeenCalledTimes(4);
    expect(api.cancelRender).toHaveBeenCalledWith("studio-preview", expect.any(Number));
  });
});
