// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import report from "../../resources/report.json";
import water from "../../resources/water.json";
import { App } from "../App";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: async () => () => {} }),
}));

const draft = {
  format: "onedoc-next.document", version: 1, id: "draft",
  name: "未命名文档", blocks: [], template: report,
};
const workspace = {
  paths: { documents: "local/documents", templates: "local/templates", recovery: "local/recovery" },
  document: draft,
  sample: { ...draft, id: "sample", name: "水质监测简报", blocks: water.blocks },
};

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("opens a blank page, navigates the sample outline and returns to untouched content", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(workspace)
    .mockResolvedValueOnce({ entries: [], issues: [] })
    .mockResolvedValueOnce({ entries: [], issues: [] }).mockRejectedValueOnce("[WORD_UNAVAILABLE] 未安装");
  render(<App />);
  const empty = await screen.findByRole("article");
  expect(empty.getAttribute("data-document")).toBe("empty");
  expect(empty.querySelector("[data-block-id]")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "查看示例" }));
  const sample = screen.getByRole("article");
  expect(sample.querySelectorAll("[data-block-id]")).toHaveLength(water.blocks.length);
  expect(within(sample).getByRole("heading", { level: 1 }).textContent).toBe("水质监测简报");
  expect(within(sample).getByRole("cell", { name: "20.1" })).toBeTruthy();
  const outline = screen.getByRole("navigation", { name: "文档大纲" });
  fireEvent.click(within(outline).getByRole("button", { name: "1 监测概况" }));
  expect(document.activeElement?.textContent).toBe("1 监测概况");
  fireEvent.click(screen.getByRole("button", { name: "样式模板" }));
  expect(screen.getByText("图题")).toBeTruthy();
  expect(screen.getByText("表题")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "设置" }));
  for (const path of Object.values(workspace.paths)) expect(screen.getByText(path)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "未命名文档" }));
  expect(screen.getByRole("article").querySelector("[data-block-id]")).toBeNull();
  expect(screen.queryByRole("navigation", { name: "文档大纲" })).toBeNull();
  expect(vi.mocked(invoke).mock.calls.map(([cmd]) => cmd)).toEqual([
    "open_workspace", "list_templates", "list_documents", "render_word",
  ]);
});

it("surfaces failed startup or incompatible replies and supports retry", async () => {
  vi.mocked(invoke)
    .mockRejectedValueOnce("目录不可写")
    .mockResolvedValueOnce({ ...workspace, document: { ...draft, version: 0 } })
    .mockResolvedValueOnce(workspace).mockResolvedValueOnce({ entries: [], issues: [] })
    .mockResolvedValueOnce({ entries: [], issues: [] });
  render(<App />);
  expect((await screen.findByRole("alert")).textContent).toContain("目录不可写");
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect((await screen.findByRole("alert")).textContent).toContain("数据格式不兼容");
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(await screen.findByRole("article")).toBeTruthy();
});
