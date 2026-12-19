import { beforeEach, expect, it, vi } from "vitest";
import { importDocxToAstWithMapping } from "../documentApi";

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), ask: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: bridge.invoke }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: bridge.ask }));

const document = { id: "converted", blocks: [] };
const convert = () => importDocxToAstWithMapping("paper.docx", "style");

beforeEach(() => vi.resetAllMocks());

it("uses the exact conversion result without extra requests when no formula loss is reported", async () => {
  bridge.invoke.mockResolvedValue({ document, warnings: [] });
  expect(await convert()).toBe(document);
  expect(bridge.invoke).toHaveBeenCalledTimes(1);
  expect(bridge.ask).not.toHaveBeenCalled();
});

it.each([true, false])("asks before a lossy conversion and respects the answer %s", async (answer) => {
  bridge.invoke.mockResolvedValue({ document, warnings: ["matrix at 2", "object at 3"] });
  bridge.ask.mockResolvedValue(answer);
  expect(await convert()).toBe(answer ? document : null);
  expect(bridge.invoke).toHaveBeenCalledTimes(1);
  expect(bridge.ask).toHaveBeenCalledWith(
    expect.stringContaining("matrix at 2\n\nobject at 3"),
    expect.objectContaining({ kind: "warning" })
  );
});
