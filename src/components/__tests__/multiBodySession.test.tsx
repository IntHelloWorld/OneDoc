// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeTool } from "../../lib/agent/toolRegistry";
import { multiBodyToXml } from "../../lib/odxml/multiBody";
import { useGlobalShortcuts } from "../../hooks/useGlobalShortcuts";
import type { MultiBodyRequest } from "../../lib/tauri";
import { MULTI_BODY_FORMAT } from "../../lib/writingPolicy";
import { BUILTIN_STYLE_PRESETS } from "../../presets/stylePresets";
import { enqueueRecoveryOp } from "../../store/services/odRecoveryStorage";
import { useAppStore } from "../../store/useAppStore";
import type { DocBlock, DocDocument, MultiBodyOperation, OdPackagePayload } from "../../types/document";
import type { MultiBodyPolicy, MultiBodySession } from "../../types/style";
import { DocumentCanvas } from "../canvas/DocumentCanvas";
import { TitleBar } from "../titlebar/TitleBar";

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), pick: vi.fn(), read: vi.fn(), session: vi.fn() }));
vi.mock("pdfjs-dist", () => ({ GlobalWorkerOptions: {} }));
vi.mock("pdfjs-dist/web/pdf_viewer.mjs", () => ({}));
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

function reply({ fields = false, regions = false, generation = 0, fork = false, dirty = false, changed = dirty }: {
  fields?: boolean; regions?: boolean; generation?: number; fork?: boolean; dirty?: boolean; changed?: boolean;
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
    multiBody: { key, dirty, policy, canUndo: false, canRedo: false, selection: [] },
    diskRevision: key.diskRevision,
    manifest: {
      format: MULTI_BODY_FORMAT, schemaVersion: regions ? 2 : 1, docId: id, updatedAt: doc.updatedAt, title: doc.title,
      templateId: profile.id, templateName: profile.name, templateHash: "template-hash",
      requiredCapabilities: ["multi-body-v1", ...(regions ? ["native-regions-v1"] : []), ...(fields ? ["inline-fields-v1"] : [])],
    },
    nativeTemplate: {
      id: profile.id, profile, name: profile.name, sourceKind: "multibody_writing",
      ...(regions && { slotMeta: { kind: "bodyTag" as const, hasPrefix: false, hasSuffix: true, slotSectionIndex: 0 } }),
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
  it.each(["plain", "fields", "regions"])("restores checked XML and only offers targeted editors for %s", async mode => {
    const fields = mode === "fields";
    const p = reply({ fields, regions: mode === "regions" });
    await open(p);
    expect(state().document).toEqual(p.document);
    expect(state().odDocXml).toEqual(p.docXml);
    expect(state().activeNativeTemplate?.multiBody).toEqual(p.multiBody);
    expect(state().odAssets).toEqual(p.assets);
    expect(state().templateUpgradeBanner).toBeNull();
    expect(state().updateOdDocXml(p.docXml)).toBe(false);
    expect(state().updateDocument({ ...p.document, blocks: [] })).toBe(false);
    const tree = await executeTool("od_tree", "{}");
    expect(tree.isError).toBe(false);
    if (mode === "regions") expect(JSON.parse(tree.result)).toMatchObject({ omittedTargetCount: 1, targets: [{ writable: true }, { writable: true }] });
    const full = mode === "regions" ? await executeTool("od_read", "{}") : tree;
    expect(JSON.parse(full.result).targets.map((t: { writable: boolean }) => t.writable))
      .toEqual(fields ? [true, false, true, true] : [true, false, true]);
    expect(await state().exportActiveRedlineDocx()).toBeNull();
    expect(bridge.invoke).toHaveBeenCalledTimes(1);
    const toggleAgent = vi.fn();
    const { container } = render(<><TitleBar onToggleAgentPanel={toggleAgent} /><DocumentCanvas /></>);
    fireEvent.click(screen.getByRole("button", { name: "切换 AI 面板" }));
    expect(toggleAgent).toHaveBeenCalledTimes(1);
    const sections = container.querySelectorAll("[data-owner-kind]");
    expect(Array.from(sections, el => el.getAttribute("data-owner-kind"))).toEqual(["writable", "fixed", "writable"]);
    expect(sections[1].textContent).toContain(fields ? "Alex" : "Fixed prompt");
    expect(container.querySelectorAll("[data-block-id]")).toHaveLength(p.document.blocks.length);
    expect(container.querySelector("textarea,[contenteditable=true]")).toBeNull();
    expect(screen.getAllByLabelText("编辑段落")).toHaveLength(2);
    expect(sections[1].querySelector("button")).toBeNull();
    if (mode === "regions") expect(screen.queryByLabelText("检查模板更新")).toBeNull();
    expect(screen.queryByRole("tablist")).toBeNull();
    fireEvent.click(screen.getByLabelText("更多导出格式"));
    expect(screen.getByText("导出 .docx")).toBeTruthy();
    expect(screen.getByText("导出 PDF")).toBeTruthy();
    expect(screen.getAllByRole("menuitem")).toHaveLength(2);
  });

  it.each([false,true])("checks the native capabilities, version and slot (fields %s)", async fields => {
    const previous = state().document;
    for (const mutate of [
      (p: Reply) => { p.manifest.schemaVersion = 1; },
      (p: Reply) => { p.manifest.requiredCapabilities = ["multi-body-v1"]; },
      (p: Reply) => { p.manifest.requiredCapabilities!.reverse(); },
      (p: Reply) => { p.manifest.requiredCapabilities!.pop(); },
      (p: Reply) => { delete p.nativeTemplate!.slotMeta; },
      (p: Reply) => { p.nativeTemplate!.slotMeta!.hasPrefix = true; },
      (p: Reply) => { p.nativeTemplate!.slotMeta!.hasSuffix = false; },
    ]) {
      const p = reply({ regions: true, fields });
      mutate(p);
      await open(p);
      expect(state().document).toBe(previous);
    }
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
    render(<DocumentCanvas />);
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
    render(<><TitleBar /><DocumentCanvas /></>);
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

function step(p: Reply, change: (copy: Reply) => void) {
  const next = structuredClone(p);
  next.multiBody.key.generation++;
  next.multiBody.canUndo = true;
  next.multiBody.dirty = true;
  change(next);
  next.docXml = multiBodyToXml(next.multiBody.policy, next.document);
  return next;
}

// Precompute each native response independently. No caller postimage is
// accepted by the bridge, and every dirty acknowledgement is checkpointed.
function respond(...frames: Reply[]) {
  let frame: Reply;
  bridge.session.mockImplementation(async (req: MultiBodyRequest) => {
    if (req.action === "checkpoint") {
      expect(req.key).toEqual(frame.multiBody.key);
      expect(req.changes).toEqual([]);
      return frame;
    }
    frame = frames.shift()!;
    return frame;
  });
}

function snapshot() {
  const s = state();
  return structuredClone({
    doc: s.document, xml: s.odDocXml, assets: s.odAssets, selection: s.selectedBlockIds,
    instance: s.activeNativeTemplate?.multiBody, path: s.activeFilePath, disk: s.odDiskRevision,
    dirty: s.isDirty, edits: s.editRevision, content: s.docContentVersion,
    review: s.pendingDiff, undo: s.undoStack, redo: s.redoStack,
  });
}

function Writer() {
  useGlobalShortcuts();
  return <><TitleBar /><DocumentCanvas /></>;
}

const paragraph = (id: string, text: string): DocBlock => ({ id, type: "paragraph", runs: [{ text }] });

function changeText(p: Reply, index: number, text: string) {
  return step(p, copy => {
    const id = copy.document.blocks[index].id;
    copy.document.blocks[index] = paragraph(id, text);
    copy.multiBody.selection = [id];
  });
}

const current = () => state().activeNativeTemplate!.multiBody!;
async function click(button: HTMLElement) {
  await act(async () => { fireEvent.click(button); await drain(); });
}

describe("native multi-body editing", () => {
  it("keeps equations out of text inputs while deleting and appending adjacent text", async () => {
    const p = reply();
    const id = p.document.blocks[0].id;
    const equation = { math: "omml", text: "x^{2}" } as const;
    p.document.blocks[0] = { type: "paragraph", id, runs: [{ text: "Before" }, equation] };
    p.docXml = multiBodyToXml(p.multiBody.policy, p.document);
    const updated = step(p, copy => {
      copy.document.blocks[0] = { type: "paragraph", id, runs: [equation, { text: "After" }] };
      copy.multiBody.selection = [id];
    });
    await open(p);
    respond(updated);
    render(<Writer />);
    await click(screen.getAllByLabelText("编辑段落")[0]);
    const [left, right] = screen.getAllByRole("textbox") as HTMLTextAreaElement[];
    expect(left.value).toBe("Before");
    expect(right.value).toBe("");
    expect(screen.getByText("行内公式 · 只读")).toBeTruthy();
    fireEvent.change(left, { target: { value: "" } });
    fireEvent.change(right, { target: { value: "After" } });
    await click(screen.getByText("应用修改"));
    expect(bridge.session.mock.calls[0][0].operations[0].after).toEqual(updated.document.blocks[0]);
    expect(state().document).toEqual(updated.document);
    expect(state().updateDocument(p.document)).toBe(false);
    expect(state().toast?.text).toContain("对应正文区域");
  });

  it("undoes and redoes native anchor insertion without allowing forward deletion or anchor rebinding", async () => {
    const p = reply();
    const { key, policy } = p.multiBody;
    const ownerId = policy.owners[0].id;
    const anchorId = p.document.blocks[0].id;
    const id = anchorId.slice(0, -1) + "2";
    const picture: Extract<DocBlock, { type: "image" }> = { id, type: "image", src: image,
      layout: { widthEmu: 300, heightEmu: 100, anchor: {
        xEmu: -20, yEmu: 0, horizontal: "column", vertical: "paragraph", wrap: "topAndBottom", zIndex: 7,
      } } };
    const inserted = step(p, r => {
      r.document.blocks.splice(1, 0, picture);
      r.multiBody.selection = [id];
      r.assets = { [image]: uri };
    });
    const undo = step(inserted, r => {
      r.document = p.document;
      r.multiBody.selection = [];
      r.multiBody.dirty = r.multiBody.canUndo = false;
      r.multiBody.canRedo = true;
      r.assets = {};
    });
    const redo = step(undo, r => {
      r.document = inserted.document;
      r.multiBody.selection = [id];
      r.multiBody.canRedo = false;
      r.assets = inserted.assets;
    });
    const rebound = step(redo, r => {
      r.document.blocks[1] = { ...picture, layout: { ...picture.layout!, widthEmu: 500 } };
    });
    await open(p);
    respond(inserted, undo, redo, rebound);
    expect(await state().editMultiBody(key, [{
      kind: "insert", ownerId, anchorId, side: "after",
      block: { ...picture, id: "", src: uri.replace("iVBOR", "iVBO R") },
    }])).toBe(true);
    await drain();
    const stable = snapshot();
    expect(await state().editMultiBody(current().key, [{ kind: "remove", ownerId, before: picture }])).toBe(false);
    expect(snapshot()).toEqual(stable);
    await state().undo();
    expect(current().key).toEqual(undo.multiBody.key);
    expect(state().document).toEqual(p.document);
    expect(state().odAssets).toEqual({});
    expect(state().selectedBlockIds).toEqual([]);
    await state().redo();
    expect(current().key).toEqual(redo.multiBody.key);
    expect(state().document).toEqual(inserted.document);
    expect(state().odAssets).toEqual(inserted.assets);
    expect(state().selectedBlockIds).toEqual([id]);
    const restored = snapshot();
    await state().undo();
    expect(snapshot()).toEqual(restored);
    expect(state().toast?.text).toContain("锚点");
  });

  it("can redo a recovered frame that omits a later addition with anchored artwork", async () => {
    const disk = reply();
    const id = disk.document.blocks[0].id.slice(0, -1) + "2";
    disk.document.blocks.splice(1, 0, { id, type: "paragraph", runs: [{ text: "Later" }], artwork: {
      kind: "wrap", shapes: [{ xEmu: -20, yEmu: 30, widthEmu: 400, heightEmu: 300, zIndex: 2 }],
    } });
    disk.docXml = multiBodyToXml(disk.multiBody.policy, disk.document);
    disk.multiBody.recovery = info;
    const recovered = step(disk, r => {
      delete r.multiBody.recovery;
      r.document.blocks.splice(1, 1);
    });
    const undo = step(recovered, r => {
      r.document = disk.document;
      r.multiBody.dirty = r.multiBody.canUndo = false;
      r.multiBody.canRedo = true;
    });
    const redo = step(undo, r => {
      r.document = recovered.document;
      r.multiBody.canRedo = false;
    });
    await open(disk);
    respond(recovered, undo, redo);
    await state().restoreOdRecoveryDraft();
    expect(current().canUndo).toBe(true);
    await state().undo();
    expect(state().document).toEqual(disk.document);
    await state().redo();
    expect(current().key).toEqual(redo.multiBody.key);
    expect(state().document).toEqual(recovered.document);
  });

  it("refuses noncanonical image data before sending a mutating IPC", async () => {
    const p = reply();
    await open(p);
    const gap = { ownerId: current().policy.owners[0].id, anchorId: p.document.blocks[0].id, side: "after" } as const;
    const stable = snapshot();
    for (const src of [uri.replace("png", "PNG"), uri.slice(0, -1), uri.replace("==", "=A"), "data:image/png;base64,xx=="]) {
      expect(await state().runMultiBodyCommand(current().key, {
        action: "image", gap, read: async () => src, alt: "Logo",
      })).toBe(false);
      expect(snapshot()).toEqual(stable);
    }
    expect(bridge.session).not.toHaveBeenCalled();
  });

  it("clears whole matches with canonical empty paragraph, list and rich table representations", async () => {
    const p = reply();
    const id = (n: number) => p.document.blocks[0].id.slice(0, -1) + n;
    const rich = [{ text: "a", bold: true }];
    const kept = [{ text: "keep", italic: true }];
    p.document.blocks.splice(0, 1,
      paragraph(id(1), "a"),
      { id: id(2), type: "list", ordered: true, items: [rich, kept] },
      { id: id(3), type: "table", headers: ["a"], headerRuns: [rich], rows: [["a"]], rowRuns: [[rich]] },
      { id: id(4), type: "table", grid: {}, headers: [], rows: [["a", "keep"]], rowRuns: [[rich, kept]] },
    );
    p.docXml = multiBodyToXml(p.multiBody.policy, p.document);
    const revised = step(p, r => {
      r.document.blocks.splice(0, 4,
        { id: id(1), type: "paragraph", runs: [] },
        { id: id(2), type: "list", ordered: true, items: [[], kept] },
        { id: id(3), type: "table", headers: [""], rows: [[""]] },
        { id: id(4), type: "table", grid: {}, headers: [], rows: [["", "keep"]], rowRuns: [[[], kept]] },
      );
      r.multiBody.selection = [id(4)];
    });
    await open(p);
    respond(revised);
    expect(await state().runMultiBodyCommand(current().key, {
      action: "replaceAll", ownerId: current().policy.owners[0].id, find: "a", replace: "",
    })).toBe(true);
    const request = bridge.session.mock.calls[0][0];
    expect(request.operations.map((op: { after: DocBlock }) => op.after)).toEqual(revised.document.blocks.slice(0, 4));
    expect(state().odDocXml).toBe(revised.docXml);
  });

  it("edits opposite owners, restores the exact selection and refuses the stale equal-text key", async () => {
    const start = reply();
    const left = changeText(start, 0, "First");
    const both = changeText(left, 2, "Last");
    const undo = step(both, p => {
      p.document = left.document;
      p.multiBody.selection = left.multiBody.selection;
      p.multiBody.canRedo = true;
    });
    const redo = step(undo, p => {
      p.document = both.document;
      p.multiBody.selection = both.multiBody.selection;
      p.multiBody.canRedo = false;
    });
    await open(start);
    respond(left, both, undo, redo);
    render(<Writer />);
    for (const [i, value] of [[0, "First"], [1, "Last"]] as const) {
      await click(screen.getAllByLabelText("编辑段落")[i]);
      fireEvent.change(screen.getByRole("textbox"), { target: { value } });
      await click(screen.getByText("应用修改"));
      expect(screen.getByText(value)).toBeTruthy();
    }
    const edits = bridge.session.mock.calls.map(c => c[0]).filter(req => req.action === "edit");
    expect(edits).toHaveLength(2);
    for (const [i, frame] of [start, left].entries()) {
      const before = frame.document.blocks[2 * i];
      expect(edits[i]).toEqual({ action: "edit", key: frame.multiBody.key, selection: frame.multiBody.selection,
        typing: true, operations: [{ kind: "replace", ownerId: frame.multiBody.policy.owners[2 * i].id, before,
          after: both.document.blocks[2 * i] }] });
    }
    await click(screen.getByLabelText("撤销"));
    expect(state().document).toEqual(left.document);
    expect(state().selectedBlockIds).toEqual(left.multiBody.selection);
    const stable = snapshot();
    const calls = bridge.session.mock.calls.length;
    await act(async () => expect(await state().editMultiBody(left.multiBody.key, edits[1].operations)).toBe(false));
    expect(snapshot()).toEqual(stable);
    expect(bridge.session.mock.calls.length).toBe(calls);
    await act(async () => { fireEvent.keyDown(window, { ctrlKey: true, key: "y" }); await drain(); });
    expect(current().key).toEqual(redo.multiBody.key);
    expect(state().document).toEqual(both.document);
    expect(state().selectedBlockIds).toEqual(both.multiBody.selection);
    expect(state().undoStack).toEqual([]);
    expect(state().redoStack).toEqual([]);
  });

  it("retains invalid source for correction and keeps block identities on success", async () => {
    const p = reply();
    await open(p);
    const revised = changeText(p, 2, "Revised");
    respond(revised);
    render(<Writer />);
    await click(screen.getAllByLabelText("编辑区域源码")[1]);
    const input = screen.getByLabelText("区域源码") as HTMLTextAreaElement;
    const stable = snapshot();
    for (const xml of [p.docXml.slice(0, -5), p.docXml.replace("Before", "Forbidden"),
        p.docXml.replace("Fixed prompt", "Modified"), p.docXml.replace(p.document.blocks[2].id, p.document.blocks[0].id)]) {
      fireEvent.change(input, { target: { value: xml } });
      await click(screen.getByText("应用修改"));
      expect(input.value).toBe(xml);
      const error = screen.getByRole("alert").textContent;
      expect(error).toBeTruthy();
      expect(error).not.toMatch(/Error:|OD_PROTECTED|[0-9a-f]{32}/);
      if (xml.includes("Modified")) expect(error).toContain("固定内容 1 · 第 1 块");
      expect(state().toast).toBeNull();
      expect(snapshot()).toEqual(stable);
    }
    expect(bridge.session).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: revised.docXml } });
    await click(screen.getByText("应用修改"));
    expect(screen.queryByLabelText("区域源码")).toBeNull();
    expect(state().toast).toBeNull();
    expect(state().document).toEqual(revised.document);
    expect(state().document.blocks.map(b => b.id)).toEqual(p.document.blocks.map(b => b.id));
    expect(bridge.session.mock.calls[0][0].operations).toEqual([
      { kind: "source", xml: revised.docXml, ownerId: p.multiBody.policy.owners[2].id },
    ]);
  });

  it.each([false,true])("projects a fixed field, copies text and pastes independent blocks (native %s)", async regions => {
    const p = reply({ fields: true, regions });
    const key = p.multiBody.policy.editableFieldKeys[0];
    const revised = step(p, r => { r.document.fields = { [key]: "Sam" }; });
    const inserted = step(revised, r => {
      const id = r.document.blocks[2].id.slice(0, -1) + "3";
      r.document.blocks.splice(2, 0, paragraph(id, "Assigned to Sam"));
      r.multiBody.selection = [id];
    });
    await open(p);
    respond(revised, inserted);
    const { container } = render(<Writer />);
    expect(screen.getByText("点击填写项修改内容，固定文字受保护")).toBeTruthy();
    expect(screen.getByText("固定内容 1 · 在文档上方修改填写项")).toBeTruthy();
    await click(container.querySelector("[data-field-key]")!);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Sam" } });
    await click(screen.getByText("应用修改"));
    expect(state().document.fields).toEqual(revised.document.fields);
    expect(state().document.blocks).toEqual(p.document.blocks);
    const copy = vi.fn(async (_value: string) => {});
    const [left, prompt, right] = p.document.blocks;
    const actions = state().runMultiBodyCommand;
    await actions(current().key, { action: "copy", blockIds: [left.id, prompt.id, right.id], write: copy });
    expect(copy).toHaveBeenCalledWith("Before\nAssigned to Sam\nAfter");
    const gap = { ownerId: current().policy.owners[2].id, anchorId: right.id, side: "before" } as const;
    await act(async () => {
      expect(await actions(current().key, { action: "paste", gap, read: async () => "Assigned to Sam" })).toBe(true);
    });
    expect(bridge.session.mock.calls[2][0].operations).toEqual([
      { kind: "insert", ...gap, block: paragraph("", "Assigned to Sam") },
    ]);
    expect(state().document).toEqual(inserted.document);
  });

  it("rejects cross-lock intent before IPC and preserves all state on disk conflict", async () => {
    const p = reply({ fields: true });
    const { key, policy } = p.multiBody;
    const [left, fixed, right] = p.document.blocks;
    const ownerId = policy.owners[0].id;
    const rightOwner = policy.owners[2].id;
    const after = paragraph(left.id, "Replaced");
    const good: MultiBodyOperation = { kind: "replace", ownerId, before: left, after };
    const invalid: MultiBodyOperation[] = [
      { kind: "replace", ownerId, before: right, after },
      { kind: "replace", ownerId: policy.owners[1].id, before: fixed, after: { ...fixed, id: fixed.id } },
      { kind: "replace", ownerId, before: left, after: { ...fixed, id: left.id } },
      { kind: "insert", ownerId, anchorId: right.id, side: "before", block: paragraph("", "Wrong side") },
      { kind: "insert", ownerId, anchorId: left.id, side: "after", block: right },
      { kind: "field", fieldKey: "undeclared", after: "new" },
      { kind: "title", before: "wrong", after: "new" },
    ];
    await open(p);
    const stable = snapshot();
    for (const bad of invalid) {
      expect(await state().editMultiBody(key, [bad, good])).toBe(false);
      expect(snapshot()).toEqual(stable);
    }
    const write = vi.fn();
    expect(await state().runMultiBodyCommand(key, { action: "cut", ownerId,
      blockIds: [left.id, fixed.id, right.id], write })).toBe(false);
    expect(write).not.toHaveBeenCalled();
    expect(await state().runMultiBodyCommand(key, { action: "move", blockId: left.id,
      gap: { ownerId: rightOwner, anchorId: right.id, side: "before" } })).toBe(false);
    expect(state().replaceAllInDocument("e", "E")).toBe(0);
    expect(bridge.session).not.toHaveBeenCalled();
    bridge.session.mockRejectedValueOnce("Disk revision conflict");
    expect(await state().editMultiBody(key, [good])).toBe(false);
    expect(state().toast?.text).toContain("Disk revision conflict");
    expect(snapshot()).toEqual(stable);
    expect(bridge.session).toHaveBeenCalledOnce();
  });

  it("requests a same-owner move, edits only that region and restores asset reachability from native history", async () => {
    const p = reply({ fields: true });
    const ownerId = p.multiBody.policy.owners[2].id;
    const [, , right, img] = p.document.blocks;
    const moved = step(p, r => {
      r.document.blocks.splice(2, 2, img, right);
      r.multiBody.selection = [img.id];
    });
    const revised = changeText(moved, 3, "Revised");
    const removed = step(revised, r => {
      r.document.blocks.splice(2, 1);
      r.multiBody.selection = [right.id];
      r.assets = {};
    });
    const undo = step(removed, r => {
      r.document = revised.document;
      r.multiBody.selection = revised.multiBody.selection;
      r.multiBody.canRedo = true;
      r.assets = revised.assets;
    });
    await open(p);
    respond(moved, revised, removed, undo);
    const actions = state().runMultiBodyCommand;
    expect(await actions(current().key, { action: "move", blockId: img.id,
      gap: { ownerId, anchorId: right.id, side: "before" } })).toBe(true);
    expect(await actions(current().key, { action: "replaceAll", ownerId, find: "After", replace: "Revised" })).toBe(true);
    expect(bridge.session.mock.calls[2][0].operations).toEqual([
      { kind: "replace", ownerId, before: right, after: revised.document.blocks[3] },
    ]);
    expect(await actions(current().key, { action: "remove", ownerId, blockIds: [img.id] })).toBe(true);
    expect(state().odAssets).toEqual({});
    await state().undo();
    expect(state().odAssets).toEqual(p.assets);
    expect(state().document).toEqual(revised.document);
    expect(state().selectedBlockIds).toEqual(undo.multiBody.selection);
  });

  it("targets the empty side of a lock, ignores snippet IDs and allocates every insertion natively", async () => {
    const p = reply();
    const [left] = p.document.blocks;
    const ownerId = p.multiBody.policy.owners[0].id;
    const blank = step(p, r => {
      const id = left.id.slice(0, -1) + "2";
      r.document.blocks[0] = { type: "paragraph", id, runs: [] };
      r.multiBody.selection = [id];
    });
    const anchorId = blank.document.blocks[0].id;
    const inserted = step(blank, r => {
      const one = paragraph(left.id.slice(0, -1) + "3", "One");
      const two = paragraph(left.id.slice(0, -1) + "4", "Two");
      r.document.blocks.splice(1, 0, one, two);
      r.multiBody.selection = [one.id];
    });
    await open(p);
    respond(blank, inserted);
    const write = vi.fn(async () => {});
    expect(await state().runMultiBodyCommand(current().key, { action: "cut", ownerId,
      blockIds: [left.id], write })).toBe(true);
    expect(write).toHaveBeenCalledWith("Before");
    expect(state().selectedBlockIds).toEqual([anchorId]);
    const gap = { ownerId, anchorId, side: "after" } as const;
    expect(await state().insertMultiBodySnippet(current().key, gap, {
      id: "snippet", title: "Pair", blocks: [paragraph("snip1", "One"), paragraph("snip2", "Two")],
    })).toBe(true);
    expect(bridge.session.mock.calls[2][0].operations).toEqual([
      { kind: "insert", ...gap, block: paragraph("", "Two") },
      { kind: "insert", ...gap, block: paragraph("", "One") },
    ]);
    expect(state().document.blocks[3]).toEqual(p.document.blocks[1]);
  });

  it.each(["image", "paste"] as const)("discards delayed %s reads after a file switch", async action => {
    const p = reply();
    await open(p);
    let done!: (data: string) => void;
    const read = vi.fn(() => new Promise<string>(resolve => { done = resolve; }));
    const gap = { ownerId: p.multiBody.policy.owners[0].id, anchorId: p.document.blocks[0].id, side: "after" } as const;
    const pending = state().runMultiBodyCommand(current().key, { action, gap, read, alt: "Logo" });
    expect(read).toHaveBeenCalledOnce();
    await state().openFileNode(nextFile);
    const stable = snapshot();
    done(action === "image" ? uri : "Late text");
    expect(await pending).toBe(false);
    expect(snapshot()).toEqual(stable);
    expect(bridge.session).not.toHaveBeenCalled();
  });
});
