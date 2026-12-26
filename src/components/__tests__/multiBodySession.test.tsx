// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeTool } from "../../lib/agent/toolRegistry";
import { multiBodyToXml } from "../../lib/odxml/multiBody";
import type { MultiBodyRequest } from "../../lib/tauri";
import { MULTI_BODY_FORMAT } from "../../lib/writingPolicy";
import { BUILTIN_STYLE_PRESETS } from "../../presets/stylePresets";
import { enqueueRecoveryOp } from "../../store/services/odRecoveryStorage";
import { useAppStore } from "../../store/useAppStore";
import type { DocBlock, DocDocument, OdPackagePayload } from "../../types/document";
import type { MultiBodyPolicy, MultiBodySession } from "../../types/style";
import { MultiBodyReader } from "../preview/MultiBodyReader";
import { TitleBar } from "../titlebar/TitleBar";

const bridge = vi.hoisted(() => ({
  invoke: vi.fn(), pick: vi.fn(), read: vi.fn(), session: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", async original => ({
  ...await original<typeof import("@tauri-apps/api/core")>(), invoke: bridge.invoke,
}));
vi.mock("../../lib/tauri", async original => ({
  ...await original<typeof import("../../lib/tauri")>(),
  isTauriRuntime: () => true, pickSaveOdPath: bridge.pick,
  readWorkspaceFile: async () => ({ path: "C:/ws/next.txt", name: "next.txt", content: "Other", kind: "txt" }),
}));

const path = "C:/ws/proposal.od";
const copy = "C:/ws/copy.od";
const node = { path, name: "proposal.od", relativePath: "proposal.od", isDir: false, kind: "od" } as const;
const nextFile = { ...node, path: "C:/ws/next.txt", name: "next.txt", kind: "txt" } as const;
const profile = BUILTIN_STYLE_PRESETS[0];
const image = "assets/0000000000000001.png";
const uri = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFgAI/NN/COwAAAABJRU5ErkJggg==";
const info = { revision: "draft-revision", savedAt: "2026-12-26T00:00:00Z" };
const state = useAppStore.getState;
const initial = state();
const drain = () => enqueueRecoveryOp(async () => {});
type Reply = OdPackagePayload & { multiBody: MultiBodySession };

function reply({ fields = false, generation = 0, fork = false, dirty = false, changed = dirty }: {
  fields?: boolean; generation?: number; fork?: boolean; dirty?: boolean; changed?: boolean;
} = {}): Reply {
  const instance = fork ? 5 : 0;
  const hex = (i: number) => String(i).padStart(32, "0");
  const owner = (i: number) => "r_" + hex(i + instance);
  const child = (i: number, j = 1) => "b_" + hex(i + instance) + "_" + hex(j);
  const id = fork ? "doc-copy" : "doc-original";
  const field = "f_" + hex(1);
  const marker = "o_" + hex(1 + instance);
  const blocks: DocBlock[] = [
    { type: "paragraph", id: child(1), runs: [{ text: changed ? "Revised before" : "Before" }] },
    { type: "paragraph", id: child(2), runs: fields ?
      [{ text: "Assigned to " }, { text: "\uFFFC", fieldRef: marker }] : [{ text: "Fixed prompt" }] },
    { type: "paragraph", id: child(3), runs: [{ text: changed ? "Revised after" : "After" }] },
  ];
  const policy: MultiBodyPolicy = {
    version: 2, docId: id, owners: [
      { kind: "writable", id: owner(1), lineageKey: "l_" + hex(1) },
      { kind: "fixed", id: owner(2), lineageKey: "l_" + hex(2), blockIds: [child(2)] },
      { kind: "writable", id: owner(3), lineageKey: "l_" + hex(3) },
    ],
    editableFieldKeys: fields ? [field] : [],
  };
  if (fields) {
    policy.form = {
      definitions: [{ key: field, label: "Name" }],
      occurrences: [{ key: field, blockId: child(2), occurrenceId: marker }],
    };
    blocks.push({ id: child(3, 2), type: "image", src: image, alt: "Logo" });
  }
  const doc: DocDocument = {
    id, styleProfileId: profile.id, blocks, updatedAt: "2026-12-25T00:00:00Z", title: "Proposal",
    ...(fields && { fields: { [field]: "Alex" } }),
  };
  const key = {
    sessionId: fork ? "other" : "session", path: fork ? copy : path, docId: id, generation,
    diskRevision: fork ? "copy-disk" : changed && !dirty ? "saved-disk" : "source-disk",
    writingRevision: fork ? "copy-snapshot" : "source-snapshot",
  };
  return {
    path: key.path, document: doc, docXml: multiBodyToXml(policy, doc),
    multiBody: { key, dirty, policy },
    diskRevision: key.diskRevision,
    manifest: {
      format: MULTI_BODY_FORMAT, schemaVersion: 1, docId: id, updatedAt: doc.updatedAt, title: doc.title,
      templateId: profile.id, templateName: profile.name, templateHash: "template-hash",
      requiredCapabilities: fields ? ["multi-body-v1", "inline-fields-v1"] : ["multi-body-v1"],
    },
    nativeTemplate: {
      id: profile.id, profile, name: profile.name, sourceKind: "multibody_writing",
      templateRevision: key.writingRevision, shellHash: "shell", category: "custom",
      description: "", roleMap: {}, warnings: [], fonts: [],
    },
    templateSnapshot: profile, assets: fields ? { [image]: uri } : {}, warnings: [], docOverrides: {},
  };
}

async function open(payload: Reply) {
  bridge.read.mockResolvedValueOnce(payload);
  await state().openFileNode(node);
}

function deferred() {
  let resolve!: (payload: Reply) => void;
  const promise = new Promise<Reply>(done => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.resetAllMocks();
  useAppStore.setState({ ...initial, autoSaveEnabled: false }, true);
  bridge.invoke.mockImplementation((cmd: string, args: { request: MultiBodyRequest }) => {
    if (cmd === "read_od_file") return bridge.read();
    if (cmd === "multi_body_session") {
      if (args.request.action === "close") return Promise.resolve(null);
      return bridge.session(args.request);
    }
    throw new Error("Unexpected IPC " + cmd);
  });
});

afterEach(async () => {
  cleanup();
  useAppStore.setState(initial, true);
  await drain();
  vi.useRealTimers();
});

describe("checked multi-body writing sessions", () => {
  it.each([false, true])("restores checked XML and identities without an editor, fields=%s", async fields => {
    const p = reply({ fields });
    await open(p);
    expect(state().document).toEqual(p.document);
    expect(state().odDocXml).toEqual(p.docXml);
    expect(state().activeNativeTemplate?.multiBody).toEqual(p.multiBody);
    expect(state().odAssets).toEqual(p.assets);
    expect(state().templateUpgradeBanner).toBeNull();
    expect(state().updateOdDocXml(p.docXml)).toBe(false);
    expect(state().updateDocument({ ...p.document, blocks: [] })).toBe(false);
    expect((await executeTool("od_tree", "{}")).isError).toBe(true);
    expect(await state().exportActiveDocx()).toBeNull();
    expect(await state().exportActivePdf()).toBeNull();
    expect(await state().exportActiveRedlineDocx()).toBeNull();
    expect(bridge.invoke).toHaveBeenCalledTimes(1);
    const { container } = render(<><TitleBar /><MultiBodyReader /></>);
    const sections = container.querySelectorAll("[data-owner-kind]");
    expect(Array.from(sections, el => el.getAttribute("data-owner-kind"))).toEqual(["writable", "fixed", "writable"]);
    expect(sections[1].textContent).toContain(fields ? "Alex" : "Fixed prompt");
    expect(container.querySelectorAll("[data-block-id]")).toHaveLength(p.document.blocks.length);
    expect(container.querySelector("textarea,[contenteditable=true]")).toBeNull();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByLabelText("更多导出格式")).toBeNull();
  });

  it("refuses missing, forged and contradictory evidence before publishing state", async () => {
    const previous = state().document;
    for (const mutate of [
      (p: Reply) => { delete (p as OdPackagePayload).multiBody; },
      (p: Reply) => { p.multiBody.policy.owners.reverse(); },
      (p: Reply) => { p.multiBody.key.writingRevision = "master"; },
      (p: Reply) => { p.multiBody.key.path = copy; },
      (p: Reply) => { p.multiBody.key.generation++; },
      (p: Reply) => { p.docXml = p.docXml.replace("Before", "Changed"); },
      (p: Reply) => { p.assets = {}; },
      (p: Reply) => { p.manifest.requiredCapabilities = ["multi-body-v1"]; },
    ]) {
      const forged = reply({ fields: true });
      mutate(forged);
      await open(forged);
      expect(state().document).toBe(previous);
    }
    await drain();
    expect(bridge.invoke.mock.calls.filter(([, args]) => args.request?.action === "close")).toHaveLength(7);
  });

  it("requires the advertised revision, flushes through FIFO and commits the latest generation on save", async () => {
    const opened = reply({ fields: true });
    opened.multiBody.recovery = info;
    await open(opened);
    const restored = reply({ fields: true, generation: 1, dirty: true });
    const saved = reply({ fields: true, generation: 2, changed: true });
    bridge.session.mockResolvedValueOnce(restored).mockResolvedValueOnce(restored).mockResolvedValueOnce(saved);
    const originalAssets = state().odAssets;
    expect(await state().saveActiveFile()).toBe(false);
    render(<MultiBodyReader />);
    await act(async () => {
      fireEvent.click(screen.getByText("恢复草稿"));
      await drain();
    });
    expect(screen.getByText("Revised before")).toBeTruthy();
    expect(screen.getByText("Revised after")).toBeTruthy();
    expect(state().isDirty).toBe(true);
    expect(state().odAssets).toBe(originalAssets);
    expect(state().undoStack).toEqual([]);
    expect(state().redoStack).toEqual([]);
    await act(async () => {
      state().flushOdRecoveryDraft();
      expect(await state().saveActiveFile()).toBe(true);
    });
    expect(bridge.session.mock.calls.map(args => args[0])).toEqual([
      { action: "restore", key: opened.multiBody.key, revision: info.revision },
      { action: "checkpoint", key: restored.multiBody.key, changes: [] },
      { action: "save", key: restored.multiBody.key },
    ]);
    expect(state().isDirty).toBe(false);
    expect(state().odDiskRevision).toBe(saved.diskRevision);
    expect(state().activeNativeTemplate?.multiBody?.key).toEqual(saved.multiBody.key);
  });

  it("cancels Save As cleanly, then adopts only a freshly bound copy and closes the old key", async () => {
    const source = reply();
    const fork = reply({ fork: true });
    await open(source);
    bridge.pick.mockResolvedValueOnce(null).mockResolvedValueOnce(path).mockResolvedValueOnce(copy);
    expect(await state().saveActiveFile({ saveAs: true })).toBe(false);
    expect(await state().saveActiveFile({ saveAs: true })).toBe(false);
    expect(bridge.session).not.toHaveBeenCalled();
    expect(state().activeFilePath).toBe(path);
    bridge.session.mockResolvedValueOnce(fork);
    useAppStore.setState({ selectedBlockIds: [source.document.blocks[0].id] });
    expect(await state().saveActiveFile({ saveAs: true })).toBe(true);
    await drain();
    expect(bridge.session).toHaveBeenCalledWith({ action: "saveAs", key: source.multiBody.key, target: copy });
    expect(state().activeFilePath).toBe(copy);
    expect(state().document).toEqual(fork.document);
    expect(state().activeNativeTemplate?.multiBody?.policy).toEqual(fork.multiBody.policy);
    expect(state().selectedBlockIds).toEqual([]);
    expect(bridge.invoke).toHaveBeenCalledWith("multi_body_session", { request: { action: "close", key: source.multiBody.key } });
  });

  it("keeps stale recovery evidence and blocks both saves before opening a dialog", async () => {
    const opened = reply();
    opened.multiBody.recoveryIssue = "草稿与磁盘版本不一致。";
    await open(opened);
    render(<><TitleBar /><MultiBodyReader /></>);
    expect(screen.getByRole("alert").textContent).toContain("暂时无法保存或另存为");
    expect(screen.getByRole("alert").textContent).toContain(opened.multiBody.recoveryIssue);
    for (const name of ["保存", "另存为…"]) {
      expect(screen.getByRole("button", { name }).hasAttribute("disabled")).toBe(true);
    }
    expect(await state().saveActiveFile()).toBe(false);
    expect(await state().saveActiveFile({ saveAs: true })).toBe(false);
    expect(bridge.pick).not.toHaveBeenCalled();
    expect(bridge.session).not.toHaveBeenCalled();
    expect(state().activeNativeTemplate?.multiBody).toEqual(opened.multiBody);
  });

  it("preserves a pending draft on failed restore and requires explicit revision-bound discard", async () => {
    const opened = reply();
    opened.multiBody.recovery = info;
    await open(opened);
    bridge.session.mockRejectedValueOnce(new Error("source replaced")).mockResolvedValueOnce(reply());
    await state().restoreOdRecoveryDraft();
    expect(state().activeNativeTemplate?.multiBody?.recovery).toEqual(info);
    expect(state().isDirty).toBe(false);
    state().discardOdRecoveryDraft();
    await drain();
    expect(bridge.session).toHaveBeenLastCalledWith({ action: "discard", revision: info.revision, key: opened.multiBody.key });
    expect(state().activeNativeTemplate?.multiBody?.recovery).toBeUndefined();
  });

  it.each(["save", "restore"])("retires late %s replies after switching files, including their advanced key", async action => {
    const first = reply();
    if (action === "restore") first.multiBody.recovery = info;
    await open(first);
    const late = deferred();
    bridge.session.mockReturnValueOnce(late.promise);
    const pending = action === "save" ? state().saveActiveFile() : state().restoreOdRecoveryDraft();
    await vi.waitFor(() => expect(bridge.session).toHaveBeenCalledOnce());
    await state().openFileNode(nextFile);
    const other = state().document;
    const retired = reply({ generation: 1, dirty: action === "restore" });
    late.resolve(retired);
    await pending;
    await drain();
    expect(state().activeFilePath).toBe(nextFile.path);
    expect(state().activeNativeTemplate).toBeNull();
    expect(state().document).toBe(other);
    expect(bridge.invoke).toHaveBeenCalledWith("multi_body_session", { request: { action: "close", key: retired.multiBody.key } });
  });

  it("cancels a queued save after switching and never submits the wrong session", async () => {
    await open(reply());
    const blocked = deferred();
    const barrier = enqueueRecoveryOp(() => blocked.promise);
    const save = state().saveActiveFile();
    await state().openFileNode(nextFile);
    blocked.resolve(reply());
    await barrier;
    expect(await save).toBe(false);
    expect(bridge.session).not.toHaveBeenCalled();
  });

  it("uses the restored pins for autosave and refuses a stale desktop response", async () => {
    vi.useFakeTimers();
    useAppStore.setState({ autoSaveEnabled: true });
    const disk = reply();
    disk.multiBody.recovery = info;
    const draft = reply({ generation: 1, dirty: true });
    await open(disk);
    bridge.session.mockResolvedValueOnce(draft).mockResolvedValueOnce(reply());
    await state().restoreOdRecoveryDraft();
    await vi.advanceTimersByTimeAsync(1500);
    expect(bridge.session).toHaveBeenLastCalledWith({ action: "save", key: draft.multiBody.key });
    expect(state().isDirty).toBe(true);
    expect(state().document).toEqual(draft.document);
    expect(state().odDiskRevision).toBe(disk.diskRevision);
  });
});
