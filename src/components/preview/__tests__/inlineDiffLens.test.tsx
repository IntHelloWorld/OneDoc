// @vitest-environment happy-dom
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";

vi.mock("../../../lib/tauri/runtime", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../../../lib/tauri/runtime")
  >();
  return {
    ...actual,
    isTauriRuntime: () => false,
  };
});

import { useAppStore } from "../../../store/useAppStore";
import type { DocBlock, DocDocument } from "../../../types/document";
import { ModalDialog, resetModalStackForTests } from "../../common/ModalDialog";
import { FindReplaceBar } from "../../FindReplaceBar";
import { PagedPreview } from "../PagedPreview";

const INITIAL_STORE_STATE = useAppStore.getState();

function resetStoreState() {
  useAppStore.setState(INITIAL_STORE_STATE, true);
}

function makeDoc(blocks: DocBlock[]): DocDocument {
  return {
    id: "doc-diff-lens-test",
    title: "测试文档",
    styleProfileId: "academic-thesis",
    updatedAt: "2026-12-06T00:00:00.000Z",
    blocks,
  };
}

function setupSingleParagraphProposal(
  oldText = "底层采用传统静态排版引擎进行输出。",
  newText = "底层采用声明式流式分页引擎进行输出。"
) {
  const baseBlock: DocBlock = {
    type: "paragraph",
    id: "p-diff-1",
    runs: [{ text: oldText }],
  };
  const unchangedBlock: DocBlock = {
    type: "paragraph",
    id: "p-keep-2",
    runs: [{ text: "第二段保持不变，支持双击内联编辑。" }],
  };
  const proposedBlock: DocBlock = {
    type: "paragraph",
    id: "p-diff-1",
    runs: [{ text: newText }],
  };

  act(() => {
    useAppStore.getState().switchDocumentTemplate("academic-thesis");
    useAppStore.setState({
      activeFileKind: "od",
      document: makeDoc([baseBlock, unchangedBlock]),
      selectedBlockIds: [],
      pendingDiff: null,
      findReplaceOpen: false,
    });
    useAppStore
      .getState()
      .applyAgentProposal("优化引擎描述", [proposedBlock, unchangedBlock]);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  resetModalStackForTests();
  resetStoreState();
});

afterEach(() => {
  cleanup();
  resetModalStackForTests();
});

describe("Porcelain Azure v2 Inline AI Diff Lens & Floating FindReplaceBar", () => {
  it("renders luminous azure rim, opaque white floating Lens, Emerald/Crimson inline spans, and toggles block compare", () => {
    setupSingleParagraphProposal();
    const { container } = render(<PagedPreview />);

    const diffBlock = container.querySelector(
      '[data-diff-key][data-block-id="p-diff-1"]'
    ) as HTMLElement;
    expect(diffBlock).toBeTruthy();
    expect(diffBlock.className).toContain("ai-luminous-rim");

    // Inline deletions in Crimson (#C2253A on #FDECEE) & insertions in Emerald (#0E7A5F on #E3F6EF)
    const delEl = diffBlock.querySelector("del") as HTMLElement;
    const insEl = diffBlock.querySelector("ins") as HTMLElement;
    expect(delEl).toBeTruthy();
    expect(insEl).toBeTruthy();
    expect(delEl.className).toContain("bg-[#FDECEE]");
    expect(delEl.className).toContain("text-[#C2253A]");
    expect(insEl.className).toContain("bg-[#E3F6EF]");
    expect(insEl.className).toContain("text-[#0E7A5F]");

    // Lens controls: Cobalt 接受 ⏎, ghost 拒绝 Esc, 对比 ↗
    const acceptBtn = within(diffBlock).getByRole("button", { name: /接受/ });
    const rejectBtn = within(diffBlock).getByRole("button", { name: /拒绝/ });
    const compareBtn = within(diffBlock).getByRole("button", { name: /对比/ });
    expect(acceptBtn.className).toContain("onedoc-cobalt-cta");
    expect(acceptBtn.textContent).toContain("⏎");
    expect(rejectBtn.textContent).toContain("Esc");
    expect(compareBtn.getAttribute("aria-pressed")).toBe("false");

    // Zero pitch-black or indigo/violet classes in preview DOM
    const html = container.innerHTML;
    expect(html).not.toMatch(/bg-zinc-900|bg-black|indigo-|violet-|purple-/);

    // Toggle block compare mode via 对比 ↗
    fireEvent.click(compareBtn);
    expect(compareBtn.getAttribute("aria-pressed")).toBe("true");
    expect(diffBlock.querySelector("del")).toBeNull();
    expect(screen.getByText("底层采用传统静态排版引擎进行输出。")).toBeTruthy();
    expect(screen.getByText("底层采用声明式流式分页引擎进行输出。")).toBeTruthy();

    // Toggle back to inline diff
    fireEvent.click(compareBtn);
    expect(compareBtn.getAttribute("aria-pressed")).toBe("false");
    expect(diffBlock.querySelector("ins")).toBeTruthy();

    // Click 接受 button applies change and clears pendingDiff
    fireEvent.click(acceptBtn);
    expect(useAppStore.getState().pendingDiff).toBeNull();
    const updated = useAppStore.getState().document.blocks[0];
    expect(
      updated.type === "paragraph" ? updated.runs.map((r) => r.text).join("") : ""
    ).toBe("底层采用声明式流式分页引擎进行输出。");
  });

  it("gates Enter/Escape Diff Lens shortcuts by active focus, non-editing state, and empty ModalDialog stack", () => {
    setupSingleParagraphProposal();

    function ShortcutSafetyHarness() {
      const [modalOpen, setModalOpen] = useState(false);
      return (
        <div>
          <input aria-label="outside-input" />
          <button type="button" onClick={() => setModalOpen(true)}>
            open-modal
          </button>
          <PagedPreview />
          <ModalDialog
            open={modalOpen}
            onClose={() => setModalOpen(false)}
            ariaLabel="blocking-modal"
          >
            <div>modal-body</div>
          </ModalDialog>
        </div>
      );
    }

    const { container } = render(<ShortcutSafetyHarness />);
    const diffBlock = container.querySelector(
      '[data-diff-key][data-block-id="p-diff-1"]'
    ) as HTMLElement;
    expect(diffBlock).toBeTruthy();

    // 1. Unfocused / outside input MUST NOT trigger Enter or Escape
    const outsideInput = screen.getByLabelText("outside-input");
    outsideInput.focus();
    fireEvent.keyDown(outsideInput, { key: "Enter" });
    fireEvent.keyDown(outsideInput, { key: "Escape" });
    expect(useAppStore.getState().pendingDiff).not.toBeNull();

    // 2. While inline BlockInlineEditor is active on sibling block (started before proposal arrived),
    //    Enter/Escape MUST NOT trigger Diff Lens
    act(() => {
      useAppStore.setState({ pendingDiff: null });
    });
    const siblingCard = container.querySelector(
      '[data-block-id="p-keep-2"]'
    ) as HTMLElement;
    fireEvent.doubleClick(siblingCard);
    const inlineTa = siblingCard.querySelector("textarea") as HTMLTextAreaElement;
    expect(inlineTa).toBeTruthy();

    act(() => {
      useAppStore.getState().applyAgentProposal("优化引擎描述", [
        {
          type: "paragraph",
          id: "p-diff-1",
          runs: [{ text: "底层采用声明式流式分页引擎进行输出。" }],
        },
        useAppStore.getState().document.blocks[1],
      ]);
    });
    expect(useAppStore.getState().pendingDiff).not.toBeNull();

    inlineTa.focus();
    fireEvent.keyDown(inlineTa, { key: "Enter" });
    fireEvent.keyDown(window, { key: "Enter" });
    expect(useAppStore.getState().pendingDiff).not.toBeNull();
    // Esc cancels inline editor, NOT the pendingDiff
    fireEvent.keyDown(inlineTa, { key: "Escape" });
    expect(siblingCard.querySelector("textarea")).toBeNull();
    expect(useAppStore.getState().pendingDiff).not.toBeNull();

    const activeDiffBlock = container.querySelector(
      '[data-diff-key][data-block-id="p-diff-1"]'
    ) as HTMLElement;

    // 3. While ModalDialog is open, Enter/Escape MUST NOT trigger Diff Lens
    fireEvent.click(activeDiffBlock);
    expect(activeDiffBlock.getAttribute("data-diff-active")).toBe("true");
    fireEvent.click(screen.getByText("open-modal"));
    expect(screen.getByRole("dialog")).toBeTruthy();

    fireEvent.keyDown(window, { key: "Enter" });
    expect(useAppStore.getState().pendingDiff).not.toBeNull();
    // Escape closes ModalDialog first, leaving pendingDiff untouched
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(useAppStore.getState().pendingDiff).not.toBeNull();

    // 4. Focusing a Lens button and pressing Enter does NOT hijack button activation
    const compareBtn = within(activeDiffBlock).getByRole("button", {
      name: /对比/,
    });
    compareBtn.focus();
    fireEvent.keyDown(compareBtn, { key: "Enter" });
    expect(useAppStore.getState().pendingDiff).not.toBeNull();

    // 5. Focused DiffReviewBlock + no modal + non-editing -> Enter accepts
    fireEvent.click(activeDiffBlock);
    expect(document.activeElement).toBe(activeDiffBlock);
    fireEvent.keyDown(activeDiffBlock, { key: "Enter" });
    expect(useAppStore.getState().pendingDiff).toBeNull();

    // 6. Focused DiffReviewBlock -> Escape rejects
    setupSingleParagraphProposal("原文 A", "修订 B");
    const nextDiffBlock = container.querySelector(
      '[data-diff-key][data-block-id="p-diff-1"]'
    ) as HTMLElement;
    fireEvent.click(nextDiffBlock);
    fireEvent.keyDown(nextDiffBlock, { key: "Escape" });
    expect(useAppStore.getState().pendingDiff).toBeNull();
    const kept = useAppStore.getState().document.blocks[0];
    expect(
      kept.type === "paragraph" ? kept.runs.map((r) => r.text).join("") : ""
    ).toBe("原文 A");
  });

  it("FindReplaceBar renders floating top-right Porcelain Azure pill bar, counts/replaces matches, and avoids dark/indigo styles", () => {
    const onCaseChange = vi.fn();
    const onActiveBlock = vi.fn();

    act(() => {
      useAppStore.setState({
        activeFileKind: "od",
        findReplaceOpen: false,
        findReplaceMode: "find",
        findQuery: "",
        replaceQuery: "",
        document: makeDoc([
          {
            type: "paragraph",
            id: "p-find-1",
            runs: [{ text: "第一处排版引擎描述" }],
          },
          {
            type: "paragraph",
            id: "p-find-2",
            runs: [{ text: "第二处排版引擎细节" }],
          },
        ]),
      });
    });

    const { container, rerender } = render(
      <FindReplaceBar
        caseSensitive={false}
        onCaseSensitiveChange={onCaseChange}
        onActiveBlockChange={onActiveBlock}
      />
    );
    expect(container.firstChild).toBeNull();

    act(() => {
      useAppStore.getState().setFindReplaceOpen(true, "replace");
    });

    const region = screen.getByRole("region", { name: "查找与替换" });
    expect(region.className).toContain("bg-white");
    expect(region.className).toContain("onedoc-lens-elevation");
    expect(container.innerHTML).not.toMatch(
      /bg-zinc-900|bg-black|indigo-|violet-|purple-/
    );

    const findInput = screen.getByLabelText("查找") as HTMLInputElement;
    fireEvent.change(findInput, { target: { value: "排版引擎" } });
    expect(screen.getByText("1/2")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "下一个匹配" }));
    expect(screen.getByText("2/2")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "区分大小写" }));
    expect(onCaseChange).toHaveBeenCalledWith(true);

    rerender(
      <FindReplaceBar
        caseSensitive={true}
        onCaseSensitiveChange={onCaseChange}
        onActiveBlockChange={onActiveBlock}
      />
    );

    const replaceInput = screen.getByLabelText("替换为") as HTMLInputElement;
    fireEvent.change(replaceInput, { target: { value: "声明式排版引擎" } });
    fireEvent.click(screen.getByRole("button", { name: "全部替换" }));

    const blocks = useAppStore.getState().document.blocks;
    expect(
      blocks[0].type === "paragraph" ? blocks[0].runs[0].text : ""
    ).toBe("第一处声明式排版引擎描述");
    expect(
      blocks[1].type === "paragraph" ? blocks[1].runs[0].text : ""
    ).toBe("第二处声明式排版引擎细节");

    fireEvent.keyDown(region, { key: "Escape" });
    expect(useAppStore.getState().findReplaceOpen).toBe(false);
    expect(container.firstChild).toBeNull();
  });
});
