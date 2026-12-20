// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenderStudioPagesRequest, StudioDraftSessionInfo, StudioPagination } from "../../../types/studioCompare";
import { StudioWordPages } from "../studioWordPages";
import { StudioWordInspection } from "../StudioWordInspection";

const renderPages = vi.hoisted(() => vi.fn<(request: RenderStudioPagesRequest) => Promise<StudioPagination>>());
const raster = vi.hoisted(() => vi.fn());
const destroy = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../../../lib/tauri", () => ({ renderStudioPages: renderPages }));
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  getDocument: () => ({
    destroy,
    promise: Promise.resolve({
      numPages: 81,
      getPage: async (pageNumber: number) => ({
        pageNumber, view: [10, 20, 610, 820], rotate: 90, userUnit: 1,
        getViewport: ({ scale }: { scale: number }) => ({ width: 800 * scale, height: 600 * scale }),
        render: () => ({ promise: Promise.resolve(raster(pageNumber)) }),
        cleanup: vi.fn(),
      }),
    }),
  }),
}));

const request = {
  sessionId: "s", documentId: "letter", mode: "authoring", revision: 1, engine: "word",
  expectedFieldRevision: 0,
  draft: { doc: { id: "letter" }, effectiveProfile: {} },
} as RenderStudioPagesRequest;

async function pagination(req: RenderStudioPagesRequest, digits = "10:01"): Promise<StudioPagination> {
  const content = "%PDF-" + digits;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
  return {
    sessionId: req.sessionId, documentId: req.documentId, mode: req.mode, revision: req.revision,
    engine: "word", generation: crypto.randomUUID(), fieldRevision: req.expectedFieldRevision,
    inputSha256: "a".repeat(64), environmentSha256: "b".repeat(64), pdfBase64: btoa(content),
    pdfSha256: Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join(""),
  };
}

beforeEach(() => {
  renderPages.mockReset().mockImplementation(req => pagination(req));
  raster.mockReset();
  destroy.mockClear();
});
afterEach(cleanup);

describe("on-demand Studio Word pages", () => {
  it("draws the visible page first and coalesces navigation without a geometry scan", async () => {
    const viewer = new StudioWordPages();
    await viewer.refresh(request, 41);
    expect(viewer.state.status, viewer.state.error).toBe("ready");
    const page = viewer.state.page!;
    expect(page.canvas.width).toBe(1600);
    expect(page.identity.box).toEqual({ x: 10, y: 20, width: 600, height: 800, rotation: 90, userUnit: 1, origin: "topLeft" });
    expect(raster.mock.calls[0][0]).toBe(41);
    expect(viewer.capture(41, 41)).toBeUndefined();
    await Promise.all([viewer.show(81), viewer.show(81)]);
    expect(renderPages).toHaveBeenCalledTimes(1);
    expect(raster.mock.calls.filter(([n]) => n === 81)).toHaveLength(1);
    expect(raster.mock.calls.length).toBeLessThan(7);
    expect(viewer.state.page!.identity.generation).toBe(page.identity.generation);
    viewer.close();
    expect(destroy).toHaveBeenCalledOnce();
  });

  it("requires every verified member and invalidates forward and reverse intervals on one page replacement", async () => {
    const viewer = new StudioWordPages();
    await viewer.refresh(request);
    const first = viewer.state.page!.identity;
    expect(viewer.pairVerifiedMap(first, "geometry-1")).toBe(true);
    await viewer.show(3);
    expect(viewer.pairVerifiedMap(viewer.state.page!.identity, "geometry-3")).toBe(true);
    expect(viewer.capture(1, 3)).toBeUndefined();
    await viewer.show(2);
    const second = viewer.state.page!.identity;
    expect(viewer.pairVerifiedMap(second, "geometry-2")).toBe(true);
    const forward = viewer.capture(1, 3)!;
    const reverse = viewer.capture(3, 1)!;
    expect(viewer.isCurrent(forward)).toBe(true);
    expect(viewer.isCurrent(reverse)).toBe(true);
    await viewer.show(2, true);
    const replacement = viewer.state.page!.identity;
    expect(replacement.generation).toBe(second.generation);
    expect(replacement.outputId).not.toBe(second.outputId);
    expect(viewer.pairVerifiedMap(second, "geometry-2")).toBe(false);
    expect(viewer.pairVerifiedMap(replacement, "new")).toBe(true);
    expect(viewer.isCurrent(forward)).toBe(false);
    expect(viewer.isCurrent(reverse)).toBe(false);
    expect(viewer.capture(1, 3)).toBeDefined();
    viewer.close();
  });

  it("replaces the generation at the same revision for changed TIME digits and preserves only a stale image on failure", async () => {
    const viewer = new StudioWordPages();
    await viewer.refresh(request);
    const first = viewer.state.page!.identity;
    viewer.pairVerifiedMap(first, "old");
    const interval = viewer.capture(1, 1)!;
    renderPages.mockRejectedValueOnce(new Error("timeout"));
    const retry = viewer.refresh(request);
    expect(viewer.state.stale).toBe(true);
    expect(viewer.isCurrent(interval)).toBe(false);
    await retry;
    expect(viewer.state).toMatchObject({ status: "failed", stale: true, error: "timeout" });
    expect(viewer.state.page!.identity).toBe(first);
    renderPages.mockImplementationOnce(req => pagination(req, "10:02"));
    await viewer.refresh(request);
    const next = viewer.state.page!.identity;
    expect(next.inputSha256).toBe(first.inputSha256);
    expect(next.pdfSha256).not.toBe(first.pdfSha256);
    expect(next.generation).not.toBe(first.generation);
    expect(next.revision).toBe(first.revision);
    expect(next.box).toEqual(first.box);
    expect(viewer.pairVerifiedMap(first, "old")).toBe(false);
    expect(viewer.isCurrent(interval)).toBe(false);
    viewer.close();
  });

  it("discards out-of-order renders on a view switch and a pending reply after close", async () => {
    const viewer = new StudioWordPages();
    let resolve!: (pagination: StudioPagination) => void;
    renderPages.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const older = viewer.refresh(request);
    const proof = { ...request, mode: "complete" } as RenderStudioPagesRequest;
    await viewer.refresh(proof);
    resolve(await pagination(request));
    await older;
    const page = viewer.state.page!.identity;
    expect(page.mode).toBe("complete");
    expect(viewer.pairVerifiedMap(page, "g")).toBe(false);
    const last = viewer.refresh({ ...request, sessionId: "other" });
    expect(viewer.state.page).toBeUndefined();
    viewer.close();
    await last;
    expect(viewer.state.status).toBe("empty");
  });

  it.each([
    { sessionId: "different" }, { documentId: "other" }, { fieldRevision: 3 },
    { revision: 0 }, { mode: "starting" }, { engine: "wps" }, { engine: "approximate" },
    { pdfSha256: "c".repeat(64) },
  ])("refuses unpaired data %o", async (overrides) => {
    const viewer = new StudioWordPages();
    renderPages.mockResolvedValueOnce({ ...await pagination(request), ...overrides } as StudioPagination);
    await viewer.refresh(request);
    expect(viewer.state.status).toBe("failed");
    expect(viewer.state.page).toBeUndefined();
    expect(raster).not.toHaveBeenCalled();
  });

  it("shows a read-only reference and retains the old canvas during retry", async () => {
    const session = { sessionId: "s", sourceDocKey: "studio-src:s" } as StudioDraftSessionInfo;
    render(<StudioWordInspection session={session} fieldRevision={0} initialPage={3} />);
    fireEvent.click(screen.getByTestId("studio-word-inspect"));
    await waitFor(() => expect(screen.getByLabelText("Word 参考范文第 3 页")).toBeTruthy());
    const canvas = screen.getByLabelText("Word 参考范文第 3 页");
    renderPages.mockRejectedValueOnce(new Error("Word 不可用"));
    fireEvent.click(screen.getByTestId("studio-word-refresh"));
    await screen.findByText(/Word 不可用/);
    expect(screen.getByLabelText("Word 参考范文第 3 页")).toBe(canvas);
    fireEvent.click(screen.getByText("重试"));
    await waitFor(() => expect(screen.getByLabelText("Word 参考范文第 3 页")).not.toBe(canvas));
    fireEvent.click(screen.getByTestId("studio-word-close"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
