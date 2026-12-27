// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RailRange, RailUnit } from "../../../lib/studioPageMap/selection";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import type { StudioSourceRangeReview } from "../../../types/studioCompare";
import { resetModalStackForTests } from "../../common/ModalDialog";
import { SourceRangeReview } from "../SourceRangeReview";
import type { RailWindow } from "../studioWordPages";

type Api = typeof import("../../../lib/tauri");
const native = vi.hoisted(() => ({
  reviewStudioSourceRange: vi.fn<Api["reviewStudioSourceRange"]>(),
  confirmStudioSourceRange: vi.fn<Api["confirmStudioSourceRange"]>(),
  discardStudioSourceRange: vi.fn<Api["discardStudioSourceRange"]>(),
}));
vi.mock("../../../lib/tauri", () => native);

const accept = vi.fn();
const draft = { profile: BUILTIN_STYLE_PRESETS[0], accept };
const button = (action: string) => screen.getByTestId<HTMLButtonElement>("studio-source-range-" + action);
const region = (startChildIdx: number) => ({ startChildIdx, endChildIdxExclusive: startChildIdx + 1, tables: 0 });
const review = (id: string, index: number, ...all: number[]): StudioSourceRangeReview => ({
  reviewId: id, totalChildren: 12, ...region(index), ...(all.length && { regions: all.map(region) }),
});
const rpc = native.reviewStudioSourceRange;
const release = native.discardStudioSourceRange;
const receipt = { sourceRange: "draft", sourceRegionCount: 3, baseHash: "b".repeat(64), operations: [] };

function windowView(page: number, child?: number, changes = {}, current = () => true, character = false) {
  const identity = {
    pageNumber: page, sessionId: "session", fieldRevision: 4, revision: page, generation: "print-" + page,
    mode: "reference", inputSha256: "same", environmentSha256: "word", pdfSha256: "pdf-" + page, ...changes,
  };
  const unit: RailUnit = {
    kind: "paragraph", complete: true, pieces: [{ pageNumber: page, top: 0, bottom: 1, boxes: [] }],
    owner: {
      childIndex: child ?? 0, blockId: "source:" + child, zone: "source", paragraphStart: 0, paragraphEnd: 1,
      marks: [], unit: { ordinal: child ?? 0, kind: "paragraph", pictureCount: 0 },
    },
  };
  const point = { pageNumber: page, unit, ...(character && { fragment: {
    kind: "text" as const, owner: unit.owner, story: 1, start: 0, end: 1, x: 0, y: 0, width: 1, height: 1, utf16: { start: 0, end: 1 },
  } }) };
  const selection: RailRange = { anchor: point, focus: point, units: [unit], editable: false };
  const sheet = { pages: [{ identity }], rail: { range: () => selection } } as unknown as RailWindow;
  return <SourceRangeReview available={page > 0} sheet={page ? sheet : undefined} draft={draft} live={current}
    feedback={child === undefined ? {} : { selection, sourceCurrent: current }} />;
}

async function add(result: StudioSourceRangeReview) {
  rpc.mockResolvedValueOnce(result);
  fireEvent.click(button("add"));
  await waitFor(() => expect(button("add").disabled).toBe(true));
  await waitFor(() => expect(button("check").disabled).toBe(false));
}

beforeEach(() => {
  vi.resetAllMocks();
  release.mockResolvedValue(undefined);
  native.confirmStudioSourceRange.mockResolvedValue(receipt);
});
afterEach(() => { cleanup(); resetModalStackForTests(); });

describe("native source selections across Word print windows", () => {
  it("refuses character offsets even if a text fragment reaches the review", () => {
    render(windowView(1, 1, {}, () => true, true));
    expect(button("add").disabled).toBe(true);
    expect(button("check").disabled).toBe(true);
    expect(screen.getByText(/页边选择完整段落/)).toBeTruthy();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("retains reverse selections across loading, rechecks every gap, then transfers only the final receipt", async () => {
    const ui = render(windowView(8, 9));
    await add(review("later", 9));
    expect(rpc).toHaveBeenCalledWith(expect.objectContaining({ retain: true, children: [9], revision: 8 }));
    ui.rerender(windowView(0));
    expect(screen.queryByTestId("studio-source-range-check")).toBeNull();
    expect(release).not.toHaveBeenCalled();
    ui.rerender(windowView(1, 1));
    await add(review("earlier", 1, 1, 9));
    expect(rpc).toHaveBeenLastCalledWith(expect.objectContaining({ retained: ["later"], retain: true, children: [1] }));
    expect(button("list").querySelector("button")!.textContent).toContain("第 1 页");
    ui.rerender(windowView(4));
    rpc.mockResolvedValueOnce(review("check", 1, 1, 9));
    fireEvent.click(button("check"));
    await screen.findByTestId("studio-source-range-confirm");
    expect(button("review").textContent).toContain("两处之间7 项拟固定");
    expect(button("review").textContent).toContain("固定区内的短文字或单元格");
    expect(rpc.mock.calls.at(-1)![0]).toMatchObject({ retained: ["earlier", "later"], children: [], pdfSha256: "pdf-4" });
    fireEvent.click(button("cancel"));
    expect(release.mock.calls).toEqual([["session", 4, "check"]]);
    ui.rerender(windowView(6, 6));
    rpc.mockResolvedValueOnce(review("final", 6, 1, 6, 9));
    fireEvent.click(button("check"));
    fireEvent.click(await screen.findByTestId("studio-source-range-confirm"));
    await waitFor(() => expect(accept).toHaveBeenCalledWith(receipt));
    const args = native.confirmStudioSourceRange.mock.calls[0][0];
    expect(args.source).toEqual(rpc.mock.calls.at(-1)![0]);
    expect(args.review).toEqual(review("final", 6, 1, 6, 9));
    expect(args.source.retain).toBeUndefined();
    expect(args.source.children).toEqual([6]);
    ui.unmount();
    expect(release.mock.calls.map(c => c[2])).toEqual(["check", "earlier", "later"]);
  });

  it("rejects adjacent additions, removes earlier choices and still supports one retained cut", async () => {
    const ui = render(windowView(2, 3));
    await add(review("a", 3));
    ui.rerender(windowView(2, 4));
    expect(button("check").disabled).toBe(true);
    expect(button("add").disabled).toBe(true);
    ui.rerender(windowView(2, 6));
    await add(review("b", 6, 3, 6));
    fireEvent.click(screen.getByLabelText("移除第 2 页第 4 项"));
    expect(release).toHaveBeenCalledWith("session", 4, "a");
    rpc.mockResolvedValueOnce(review("single", 6));
    fireEvent.click(button("check"));
    await screen.findByTestId("studio-source-range-review");
    expect(rpc.mock.calls.at(-1)![0]).toMatchObject({ retained: ["b"], children: [] });
    expect(button("review").textContent).not.toContain("两处之间");
  });

  it("checks only the first region after removing the current second selection", async () => {
    const ui = render(windowView(1, 1));
    await add(review("a", 1));
    ui.rerender(windowView(4, 8));
    await add(review("b", 8, 1, 8));
    fireEvent.click(screen.getByLabelText("移除第 4 页第 9 项"));
    rpc.mockResolvedValueOnce(review("single", 1));
    fireEvent.click(button("check"));
    await screen.findByTestId("studio-source-range-review");
    expect(rpc.mock.calls.at(-1)![0]).toMatchObject({ children: [], retained: ["a"] });
  });

  it("does not re-add a removed active selection or accept an inconsistent native count", async () => {
    render(windowView(2, 3));
    await add(review("a", 3));
    rpc.mockResolvedValueOnce(review("single", 3));
    fireEvent.click(button("check"));
    fireEvent.click(await screen.findByTestId("studio-source-range-confirm"));
    await screen.findByTestId("studio-source-range-error");
    expect(accept).not.toHaveBeenCalled();
    fireEvent.click(button("cancel"));
    fireEvent.click(screen.getByLabelText("移除第 2 页第 4 项"));
    expect(screen.queryByTestId("studio-source-range-list")).toBeNull();
    expect(button("check").disabled).toBe(true);
  });

  it.each([{ fieldRevision: 5 }, { sessionId: "new" }, { inputSha256: "other" }, { environmentSha256: "other" }])(
    "retires witnessed selections when identity changes %j", async change => {
      const ui = render(windowView(1, 1));
      await add(review("a", 1));
      ui.rerender(windowView(2, 4, change));
      expect(button("error").textContent).toContain("更新");
      expect(screen.queryByTestId("studio-source-range-list")).toBeNull();
      expect(release).toHaveBeenCalledWith("session", 4, "a");
    },
  );

  it("discards a late selection and a reordered receipt without clearing valid saved items", async () => {
    const ui = render(windowView(2, 2));
    await add(review("a", 2));
    ui.rerender(windowView(7, 8));
    let resolve!: (r: StudioSourceRangeReview) => void;
    rpc.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    fireEvent.click(button("add"));
    ui.rerender(windowView(8, 9));
    await act(async () => resolve(review("late", 8, 2, 8)));
    expect(release).toHaveBeenCalledWith("session", 4, "late");
    rpc.mockResolvedValueOnce(review("unsorted", 9, 9, 2));
    fireEvent.click(button("check"));
    await screen.findByTestId("studio-source-range-error");
    expect(release.mock.calls.map(c => c[2])).toEqual(["late", "unsorted"]);
    expect(button("list").querySelectorAll("li")).toHaveLength(1);
    expect(native.confirmStudioSourceRange).not.toHaveBeenCalled();
  });
});
