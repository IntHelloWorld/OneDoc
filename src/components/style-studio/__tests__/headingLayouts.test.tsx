// @vitest-environment happy-dom
import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "../../../store/useAppStore";
import type { DocBlock } from "../../../types/document";
import type { HeadingLayout } from "../../../types/layouts";
import { StudioOutlineSkeletonSection } from "../StudioOutlineSkeletonSection";
import { TemplateStudioOverlay } from "../TemplateStudioOverlay";

vi.mock("../../../lib/tauri/runtime", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../lib/tauri/runtime")>(),
  isTauriRuntime: () => false,
}));

const initial = useAppStore.getState();
afterEach(() => {
  cleanup();
  useAppStore.setState(initial, true);
});

function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

describe("manual heading layout controls", () => {
  it("creates, revises, undoes and removes a layout without editing the live document", async () => {
    useAppStore.getState().openTemplateStudio({ mode: "tune_active_doc", intent: "tune_active_doc" });
    const { container } = render(<TemplateStudioOverlay />);
    const role = (key: string) => fireEvent.click(
      within(screen.getByTestId(`studio-role-row-${key}`)).getByRole("button")
    );
    role("h1");
    fireEvent.click(screen.getByText("新建版式"));
    change("版式名称", "章末");
    expect((screen.getByText("确认版式") as HTMLButtonElement).disabled).toBe(true);
    change("段前（缇）", "0");
    change("悬挂缩进（缇）", "341");
    expect(screen.getByText("17.05 磅")).toBeTruthy();
    fireEvent.click(screen.getByText("确认版式"));
    expect(screen.getByText("段前 0 缇 · 悬挂缩进 341 缇")).toBeTruthy();
    role("h2");
    expect(screen.queryByLabelText("编辑版式 章末")).toBeNull();
    role("h1");
    fireEvent.click(screen.getByLabelText("编辑版式 章末"));
    change("段前（缇）", "");
    change("版式名称", "新名称");
    fireEvent.click(screen.getByText("确认版式"));
    expect(screen.getByText("悬挂缩进 341 缇")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("撤销"));
    await waitFor(() => expect(screen.getByLabelText("编辑版式 章末")).toBeTruthy());
    fireEvent.click(screen.getByLabelText("重做"));
    await waitFor(() => expect(screen.getByLabelText("编辑版式 新名称")).toBeTruthy());
    fireEvent.click(screen.getByLabelText("删除版式 新名称"));
    expect(container.querySelector('[aria-label="编辑版式 新名称"]')).toBeNull();
    expect(useAppStore.getState().document).toBe(initial.document);
    expect(useAppStore.getState().effectiveStyle).toBe(initial.effectiveStyle);
  });

  it("lets the author explicitly bind an initial heading and clears the choice on a level change", () => {
    const layouts: HeadingLayout[] = [
      { id: "last", name: "末章", level: 1, beforeTwips: 0 },
      { id: "next", name: "小节", level: 2, leftTwips: 360, hangingTwips: 340 },
    ];
    function Outline() {
      const [blocks, setBlocks] = useState<DocBlock[]>([]);
      return <StudioOutlineSkeletonSection skeletonBlocks={blocks} onChangeSkeletonBlocks={setBlocks} layouts={layouts} />;
    }
    render(<Outline />);
    fireEvent.click(screen.getByTestId("studio-outline-skeleton-toggle"));
    fireEvent.click(screen.getByTestId("studio-outline-add-h1"));
    change("第 1 项标题版式", "last");
    change("第 1 项标题文本", "改名");
    const picker = () => screen.getByLabelText("第 1 项标题版式") as HTMLSelectElement;
    expect(picker().value).toBe("last");
    change("第 1 项标题级别", "2");
    expect(picker().value).toBe("");
    expect(within(picker()).queryByText("末章")).toBeNull();
    expect(within(picker()).getByText("小节")).toBeTruthy();
  });
});
