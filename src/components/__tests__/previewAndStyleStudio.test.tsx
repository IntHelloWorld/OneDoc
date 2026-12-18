// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";

const renderSpies = vi.hoisted(() => ({
  pagedPreviewHookCalls: 0,
  styleStudioDraftHookCalls: 0,
}));

vi.mock("../preview/usePreviewBlockActions", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../preview/usePreviewBlockActions")
  >();
  return {
    ...actual,
    usePreviewBlockActions: () => {
      renderSpies.pagedPreviewHookCalls += 1;
      return actual.usePreviewBlockActions();
    },
  };
});

vi.mock("../style-studio/useStyleStudioDraft", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../style-studio/useStyleStudioDraft")
  >();
  return {
    ...actual,
    useStyleStudioDraft: () => {
      renderSpies.styleStudioDraftHookCalls += 1;
      return actual.useStyleStudioDraft();
    },
  };
});

vi.mock("../../lib/tauri/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/tauri/runtime")>();
  return {
    ...actual,
    isTauriRuntime: () => false,
  };
});

import { useAppStore } from "../../store/useAppStore";
import type { DocBlock, DocDocument } from "../../types/document";
import {
  getModalStackDepth,
  resetModalStackForTests,
} from "../common/ModalDialog";
import { PagedPreview } from "../preview/PagedPreview";
import { TemplateStudioOverlay } from "../style-studio/TemplateStudioOverlay";

const INITIAL_STORE_STATE = useAppStore.getState();

function resetStoreState() {
  useAppStore.setState(INITIAL_STORE_STATE, true);
}

function makeTrackedParagraph(
  id: string,
  text: string,
  onRunsRead: () => void
): DocBlock {
  const block: Record<string, unknown> = {
    type: "paragraph",
    id,
  };
  const runs = [{ text }];
  Object.defineProperty(block, "runs", {
    enumerable: true,
    configurable: true,
    get() {
      onRunsRead();
      return runs;
    },
  });
  return block as unknown as DocBlock;
}

function makeDoc(blocks: DocBlock[]): DocDocument {
  return {
    id: "doc-wave5b-test",
    title: "测试文档",
    styleProfileId: "academic-thesis",
    updatedAt: "2026-01-01T00:00:00.000Z",
    blocks,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  renderSpies.pagedPreviewHookCalls = 0;
  renderSpies.styleStudioDraftHookCalls = 0;
  resetModalStackForTests();
  resetStoreState();
});

afterEach(() => {
  cleanup();
  resetModalStackForTests();
});

describe("Wave 5B RTL component verification (preview/ & style-studio/)", () => {
  it("BlockInlineEditor isolates keystrokes in local draft without re-rendering PagedPreview or sibling BlockCards", () => {
    let siblingRunsReads = 0;
    const p1: DocBlock = {
      type: "paragraph",
      id: "p-edit",
      runs: [{ text: "待编辑段落原文" }],
    };
    const p2 = makeTrackedParagraph("p-sibling", "兄弟段落保持稳定", () => {
      siblingRunsReads += 1;
    });

    act(() => {
      useAppStore.setState({
        activeFileKind: "od",
        document: makeDoc([p1, p2]),
        selectedBlockIds: [],
        pendingDiff: null,
      });
    });

    const { container } = render(<PagedPreview />);
    expect(screen.getByText("待编辑段落原文")).toBeTruthy();
    expect(screen.getByText("兄弟段落保持稳定")).toBeTruthy();

    const p1Card = container.querySelector('[data-block-id="p-edit"]');
    expect(p1Card).toBeTruthy();
    fireEvent.doubleClick(p1Card!);

    const textarea = container.querySelector("textarea") as HTMLTextAreaElement;
    expect(textarea).toBeTruthy();
    expect(textarea.value).toBe("待编辑段落原文");

    const previewRendersBeforeTyping = renderSpies.pagedPreviewHookCalls;
    const siblingReadsBeforeTyping = siblingRunsReads;

    for (let i = 1; i <= 5; i++) {
      fireEvent.change(textarea, {
        target: { value: `草稿内容第 ${i} 次键入` },
      });
    }

    expect(textarea.value).toBe("草稿内容第 5 次键入");
    // Keystrokes stay 100% inside BlockInlineEditor — 0 parent & 0 sibling re-renders
    expect(renderSpies.pagedPreviewHookCalls).toBe(previewRendersBeforeTyping);
    expect(siblingRunsReads).toBe(siblingReadsBeforeTyping);
    // Store document is untouched until explicit commit
    const beforeCommitBlock = useAppStore.getState().document.blocks[0];
    expect(
      beforeCommitBlock.type === "paragraph"
        ? beforeCommitBlock.runs.map((r) => r.text).join("")
        : ""
    ).toBe("待编辑段落原文");

    fireEvent.click(screen.getByRole("button", { name: "完成编辑" }));
    expect(container.querySelector("textarea")).toBeNull();
    const afterCommitBlock = useAppStore.getState().document.blocks[0];
    expect(
      afterCommitBlock.type === "paragraph"
        ? afterCommitBlock.runs.map((r) => r.text).join("")
        : ""
    ).toBe("草稿内容第 5 次键入");
  });

  it("BlockCard React.memo bails out on untouched sibling when selection toggles", () => {
    let siblingRunsReads = 0;
    const p1: DocBlock = {
      type: "paragraph",
      id: "p-1",
      runs: [{ text: "第一段落" }],
    };
    const p2 = makeTrackedParagraph("p-2", "未选中的第二段落", () => {
      siblingRunsReads += 1;
    });

    act(() => {
      useAppStore.setState({
        activeFileKind: "od",
        document: makeDoc([p1, p2]),
        selectedBlockIds: [],
        pendingDiff: null,
      });
    });

    const { container } = render(<PagedPreview />);
    expect(siblingRunsReads).toBeGreaterThan(0);
    const readsAfterInitialRender = siblingRunsReads;

    const p1Card = container.querySelector('[data-block-id="p-1"]')!;
    fireEvent.click(p1Card);
    expect(useAppStore.getState().selectedBlockIds).toEqual(["p-1"]);
    expect(siblingRunsReads).toBe(readsAfterInitialRender);

    fireEvent.click(p1Card);
    expect(useAppStore.getState().selectedBlockIds).toEqual([]);
    expect(siblingRunsReads).toBe(readsAfterInitialRender);
  });

  it("PagedPreview refreshes heading numbering live via useActiveStyle when template switches", () => {
    act(() => {
      useAppStore.getState().switchDocumentTemplate("academic-thesis");
      useAppStore.setState({
        activeFileKind: "od",
        document: makeDoc([
          { type: "heading", id: "h-arch", level: 1, text: "系统架构设计" },
        ]),
        pendingDiff: null,
      });
    });

    const { container } = render(<PagedPreview />);
    const headingCard = container.querySelector('[data-block-id="h-arch"]')!;
    expect(headingCard.textContent).toContain("系统架构设计");
    expect(headingCard.textContent).not.toContain("一、");

    act(() => {
      useAppStore.getState().switchDocumentTemplate("gov-gbt9704");
    });

    expect(headingCard.textContent).toContain("一、");
    expect(headingCard.textContent).toContain("系统架构设计");
  });

  it("StyleStudioModal is Mount-Gated: closed state runs 0 draft hooks, 0 stack entries, and 0 re-renders on store updates", () => {
    act(() => {
      useAppStore.setState({ styleStudioOpen: false });
    });

    const { container } = render(<TemplateStudioOverlay />);
    expect(container.firstChild).toBeNull();
    expect(getModalStackDepth()).toBe(0);
    expect(renderSpies.styleStudioDraftHookCalls).toBe(0);

    act(() => {
      useAppStore.getState().switchDocumentTemplate("gov-gbt9704");
      useAppStore.getState().updateDocument(
        makeDoc([{ type: "paragraph", id: "p-bg", runs: [{ text: "后台变动" }] }]),
        false
      );
    });

    // Still zero mounts/subscriptions while closed
    expect(renderSpies.styleStudioDraftHookCalls).toBe(0);
    expect(getModalStackDepth()).toBe(0);

    act(() => {
      useAppStore.getState().setStyleStudioOpen(true);
    });

    expect(screen.getByTestId("template-studio-overlay")).toBeTruthy();
    expect(getModalStackDepth()).toBe(0);
    expect(screen.getByTestId("studio-object-identity-pill").textContent).toBe(
      "当前文档"
    );
    expect(renderSpies.styleStudioDraftHookCalls).toBeGreaterThan(0);

    act(() => {
      useAppStore.getState().setStyleStudioOpen(false);
    });

    expect(container.firstChild).toBeNull();
    expect(getModalStackDepth()).toBe(0);
  });

  it("StyleStudioModal isolates draft edits in sandbox and discards them cleanly on Escape", () => {
    act(() => {
      useAppStore.getState().switchDocumentTemplate("academic-thesis");
      useAppStore.getState().setStyleStudioOpen(true);
    });

    const originalTemplateId = useAppStore.getState().templateSnapshot.id;
    const originalStyleName = useAppStore.getState().effectiveStyle.name;

    render(<TemplateStudioOverlay />);

    // Edit template name in metadata strip and preview a different built-in template
    const nameInput = screen.getByDisplayValue(originalStyleName);
    fireEvent.change(nameInput, { target: { value: "未提交临时草稿名称" } });
    expect((nameInput as HTMLInputElement).value).toBe("未提交临时草稿名称");

    // Expand folded accordions inside 全局样式
    fireEvent.click(screen.getByTestId("studio-accordion-page-btn"));
    expect(screen.getByText("纸张规格与版心页边距")).toBeTruthy();
    fireEvent.click(screen.getByTestId("studio-accordion-numbering-btn"));
    expect(screen.getByText("多级标题自动编号")).toBeTruthy();

    // Bare Escape on wide viewport never exits Studio (or only closes narrow drawer);
    // dirty exit requires explicit "返回工作区" -> StudioUnsavedExitDialog confirmation
    fireEvent.keyDown(window, { key: "Escape" });
    expect(useAppStore.getState().styleStudioOpen).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "返回工作区" }));
    expect(screen.getByText("模板草稿有未保存修改")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "放弃修改并返回工作区" }));
    expect(useAppStore.getState().styleStudioOpen).toBe(false);
    expect(useAppStore.getState().templateSnapshot.id).toBe(originalTemplateId);
    expect(useAppStore.getState().effectiveStyle.name).toBe(originalStyleName);

    // Re-opening mounts fresh snapshot (cancelled draft did not leak)
    act(() => {
      useAppStore.getState().setStyleStudioOpen(true);
    });
    expect(screen.getByDisplayValue(originalStyleName)).toBeTruthy();
  });

  it("StyleStudioModal + HeadingMigrationDialog isolates nested Escape stack and solidifies headings on confirm", () => {
    act(() => {
      useAppStore.getState().switchDocumentTemplate("academic-thesis");
      useAppStore.setState({
        activeFileKind: "od",
        odCorruptError: null,
        document: makeDoc([
          { type: "heading", id: "h-1", level: 1, text: "系统架构设计" },
          { type: "heading", id: "h-2", level: 2, text: "核心模块拆分" },
        ]),
        styleStudioOpen: true,
      });
    });

    render(<TemplateStudioOverlay />);
    expect(getModalStackDepth()).toBe(0);

    fireEvent.click(screen.getByTestId("studio-accordion-numbering-btn"));
    const numberingToggle = screen.getByLabelText(
      "启用自动编号"
    ) as HTMLInputElement;
    expect(numberingToggle.checked).toBe(true);
    fireEvent.click(numberingToggle);
    expect(numberingToggle.checked).toBe(false);

    // Clicking apply opens nested layer="confirm" HeadingMigrationDialog
    fireEvent.click(screen.getByRole("button", { name: "仅应用到本文档" }));
    expect(getModalStackDepth()).toBe(1);
    expect(screen.getByRole("button", { name: "固化编号并应用" })).toBeTruthy();

    // First Escape closes ONLY the confirm dialog; TemplateStudioOverlay remains open
    fireEvent.keyDown(window, { key: "Escape" });
    expect(getModalStackDepth()).toBe(0);
    expect(useAppStore.getState().styleStudioOpen).toBe(true);
    expect(screen.queryByRole("button", { name: "固化编号并应用" })).toBeNull();
    expect(useAppStore.getState().effectiveStyle.numbering.enabled).toBe(true);

    // Re-trigger confirm and choose "固化编号并应用"
    fireEvent.click(screen.getByRole("button", { name: "仅应用到本文档" }));
    expect(getModalStackDepth()).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "固化编号并应用" }));

    expect(useAppStore.getState().styleStudioOpen).toBe(false);
    expect(getModalStackDepth()).toBe(0);
    expect(useAppStore.getState().effectiveStyle.numbering.enabled).toBe(false);

    const updatedBlocks = useAppStore.getState().document.blocks;
    expect(updatedBlocks[0].type === "heading" ? updatedBlocks[0].text : "").toMatch(
      /1.*系统架构设计/
    );
    expect(updatedBlocks[1].type === "heading" ? updatedBlocks[1].text : "").toMatch(
      /1\.1.*核心模块拆分/
    );
  });

  it("resets inline editing state when active document switches even if both documents share the same block ID", () => {
    act(() => {
      useAppStore.setState({
        activeFileKind: "od",
        document: {
          ...makeDoc([
            { type: "paragraph", id: "p-shared", runs: [{ text: "文档 A 原文" }] },
          ]),
          id: "doc-a",
        },
        selectedBlockIds: [],
        pendingDiff: null,
      });
    });

    const { container } = render(<PagedPreview />);
    fireEvent.doubleClick(container.querySelector('[data-block-id="p-shared"]')!);
    const textarea = container.querySelector("textarea") as HTMLTextAreaElement;
    expect(textarea).toBeTruthy();
    fireEvent.change(textarea, { target: { value: "文档 A 未提交草稿" } });
    expect(textarea.value).toBe("文档 A 未提交草稿");

    act(() => {
      useAppStore.setState({
        document: {
          ...makeDoc([
            { type: "paragraph", id: "p-shared", runs: [{ text: "文档 B 内容" }] },
          ]),
          id: "doc-b",
        },
      });
    });

    expect(container.querySelector("textarea")).toBeNull();
    expect(screen.getByText("文档 B 内容")).toBeTruthy();
    expect(screen.queryByText("文档 A 未提交草稿")).toBeNull();
  });

  it("StyleStudioModal TypographyTab supports atLeast lineSpacingRule with pt unit and default value", () => {
    act(() => {
      useAppStore.getState().switchDocumentTemplate("modern-report");
      useAppStore.getState().setStyleStudioOpen(true);
    });

    render(<TemplateStudioOverlay />);
    const select = screen.getByDisplayValue("多倍行距") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "atLeast" } });

    expect(select.value).toBe("atLeast");
    expect((screen.getByLabelText("行距值") as HTMLInputElement).value).toBe("20");
    expect((screen.getByTestId("studio-quick-body-spacing") as HTMLInputElement).value).toBe("20");

    fireEvent.click(screen.getByRole("button", { name: "仅应用到本文档" }));
    expect(useAppStore.getState().effectiveStyle.typography.body.lineSpacingRule).toBe(
      "atLeast"
    );
    expect(useAppStore.getState().effectiveStyle.typography.body.lineSpacingValue).toBe(
      20
    );
  });
});
