// @vitest-environment happy-dom
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import type { StudioDraftSessionInfo, StudioLibrarySessionInfo } from "../../../types/studioCompare";
import type { DotxTemplateEntry } from "../../../types/style";
import { useDirectStudioSession } from "../useDirectStudioSession";

const api = vi.hoisted(() => ({
  open: vi.fn<(request: object) => Promise<StudioDraftSessionInfo | StudioLibrarySessionInfo>>(),
  close: vi.fn(async (_id: string) => true),
}));
vi.mock("../../../lib/tauri", () => ({
  openStudioDraftSession: api.open, closeStudioDraftSession: api.close, isTauriRuntime: () => true,
}));

const baseProfile = BUILTIN_STYLE_PRESETS[0];
const args = { baseProfile, sourceFilePath: "a.docx", resetKey: "1" };
function source(id: string) {
  return { sessionId: id, sourceDocKey: id+"-source", draftDocKey: id+"-draft" } as StudioDraftSessionInfo;
}

beforeEach(() => { api.open.mockReset(); api.close.mockClear(); });
afterEach(cleanup);

describe("direct Studio session identity", () => {
  it("pins the source on open, closes a late result and always opens anew after a switch", async () => {
    let complete!: (session: StudioDraftSessionInfo) => void;
    api.open.mockResolvedValueOnce(source("a"))
      .mockReturnValueOnce(new Promise(resolve => { complete = resolve; }))
      .mockResolvedValueOnce(source("a2"));
    const hook = renderHook(useDirectStudioSession, { initialProps: args });
    await waitFor(() => expect(hook.result.current.session?.sessionId).toBe("a"));
    hook.rerender({ ...args, baseProfile: { ...baseProfile, name: "a2" } });
    expect(api.open).toHaveBeenCalledTimes(1);
    hook.rerender({ ...args, sourceFilePath: "b.docx" });
    expect(hook.result.current.session).toBeUndefined();
    await waitFor(() => expect(api.open).toHaveBeenCalledTimes(2));
    hook.rerender(args);
    expect(hook.result.current.session).toBeUndefined();
    complete(source("b"));
    await waitFor(() => expect(hook.result.current.session?.sessionId).toBe("a2"));
    hook.unmount();
    expect(api.close.mock.calls.map(([id]) => id)).toEqual(["a","b","a2"]);
  });

  it("retains a versioned master and refuses a replacement without reopening behind the author", async () => {
    const libraryEntry = {
      sourceKind: "direct_master", id: "a", templateRevision: "v1", shellHash: "shell",
    } as DotxTemplateEntry;
    api.open.mockResolvedValue({
      sessionId: "s", draftDocKey: "k", fieldRevision: 0, ordinaryBlocks: [],
      templateId: "a", templateRevision: "v1", shellHash: "shell",
    });
    const initialProps = { baseProfile, resetKey: "x", libraryEntry };
    const hook = renderHook(useDirectStudioSession, { initialProps });
    await waitFor(() => expect(hook.result.current.session?.sessionId).toBe("s"));
    expect(api.open).toHaveBeenCalledWith({ templateId:"a", expectedRevision:"v1", expectedShellHash:"shell" });
    hook.rerender({ ...initialProps, libraryEntry: { ...libraryEntry, templateRevision: "v2" } });
    expect(hook.result.current.error).toMatch(/修改/);
    expect(hook.result.current.session).toBeUndefined();
    expect(api.open).toHaveBeenCalledTimes(1);
    hook.unmount();
    expect(api.close).toHaveBeenCalledWith("s");
  });

  it("retries a failed open and refuses mixed sources", async () => {
    api.open.mockRejectedValueOnce(new Error("read failed")).mockResolvedValueOnce(source("ok"));
    const one = renderHook(() => useDirectStudioSession(args));
    await waitFor(() => expect(one.result.current.error).toContain("read failed"));
    one.result.current.retry();
    await waitFor(() => expect(one.result.current.session?.sessionId).toBe("ok"));
    const mixed = renderHook(() => useDirectStudioSession({ ...args, libraryEntry: {
      sourceKind: "direct_master", id: "x",
    } as DotxTemplateEntry }));
    expect(mixed.result.current.session).toBeUndefined();
    expect(mixed.result.current.error).toBeTruthy();
    expect(api.open).toHaveBeenCalledTimes(2);
  });
});
