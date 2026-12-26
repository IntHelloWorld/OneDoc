// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { multiBodyToXml } from "../../../lib/odxml/multiBody";
import type { UpgradeReview } from "../../../lib/tauri";
import { MULTI_BODY_FORMAT } from "../../../lib/writingPolicy";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import { enqueueRecoveryOp } from "../../../store/services/odRecoveryStorage";
import { useAppStore } from "../../../store/useAppStore";
import type { DocDocument } from "../../../types/document";
import type { DotxTemplateEntry, MultiBodySession } from "../../../types/style";
import { resetModalStackForTests } from "../../common/ModalDialog";
import { MultiBodyUpgrade } from "../MultiBodyUpgrade";

const ipc = vi.hoisted(() => ({ invoke: vi.fn(), save: vi.fn() }));
vi.mock("@tauri-apps/api/core", async original => ({
  ...await original<typeof import("@tauri-apps/api/core")>(), invoke: ipc.invoke,
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: ipc.save }));

const state = useAppStore.getState;
const initial = state();
const toast = vi.fn();
const refresh = vi.fn(async () => {});
const desktop = window as unknown as Record<string, unknown>;
const target = "C:/work/updated.od";
const key = {
  path: "C:/work/plan.od", generation: 7, docId: "plan", diskRevision: "disk",
  sessionId: "active-session", writingRevision: "writing-version",
};
const profile = { ...BUILTIN_STYLE_PRESETS[0], id: "letter", name: "Original version" };
const updated = { ...profile, name: "Revised version" };
const master: DotxTemplateEntry = {
  id: updated.id, profile: updated, name: updated.name, category: "custom", description: "",
  shellHash: "library-shell", sourceKind: "multibody_master", templateRevision: "installed-version",
  roleMap: {}, fonts: [], warnings: [],
};
const hex = (i: number) => String(i).padStart(32, "0");
const id = (i: number) => "b_" + hex(i) + "_" + hex(1);
const field = "f_" + hex(1);
const occurrence = "o_" + hex(1);
const doc: DocDocument = {
  id: key.docId, title: "Plan", styleProfileId: profile.id, updatedAt: "2026-12-26T00:00:00Z",
  blocks: [
    { type: "paragraph", id: id(1), runs: [{ text: "First edit" }] },
    { type: "paragraph", id: id(2), runs: [{ text: "By " }, { text: "\uFFFC", fieldRef: occurrence }] },
    { type: "paragraph", id: id(3), runs: [{ text: "Second edit" }] },
  ],
  fields: { [field]: "Writer" },
};
const session: MultiBodySession = {
  key, selection: [id(3)], canUndo: true, canRedo: false, dirty: false,
  policy: {
    version: 2, docId: doc.id, editableFieldKeys: [field],
    owners: [
      { kind: "writable", id: "r_" + hex(1), lineageKey: "l_" + hex(1) },
      { kind: "fixed", id: "r_" + hex(2), lineageKey: "l_" + hex(2), blockIds: [id(2)] },
      { kind: "writable", id: "r_" + hex(3), lineageKey: "l_" + hex(3) },
    ],
    form: {
      definitions: [{ key: field, label: "Writer" }],
      occurrences: [{ key: field, occurrenceId: occurrence, blockId: id(2) }],
    },
  },
};
const review: UpgradeReview = {
  key, reviewId: "review-1", previousName: profile.name, nextName: updated.name,
  masterRevision: master.templateRevision!, fixedCount: 1, writableCount: 2, fieldCount: 1,
};
const request = { action: "review", key, masterRevision: review.masterRevision };
const apply = { action: "apply", key, reviewId: review.reviewId, target };
const requests = () => ipc.invoke.mock.calls
  .filter(([name]) => name === "multi_body_upgrade")
  .map(([, args]) => args.request);
const start = () => fireEvent.click(screen.getByRole("button", { name: "检查模板更新" }));
const applyCopy = () => fireEvent.click(screen.getByRole("button", { name: "另存升级副本" }));

function open(live: MultiBodySession = session) {
  useAppStore.setState({
    ...initial, activeFilePath: live.key.path, activeFileKind: "od", document: doc, workspacePath: "C:/work",
    isDirty: live.dirty, odDocXml: multiBodyToXml(live.policy, doc), odDiskRevision: live.key.diskRevision,
    templateSnapshot: profile, effectiveStyle: profile, activeStyleId: profile.id, selectedBlockIds: live.selection,
    showToast: toast, refreshFileTree: refresh, autoSaveEnabled: false,
    // The cached list is stale. Review must read the installed package again.
    dotxTemplates: [{ ...master, templateRevision: "obsolete" }],
    odManifest: {
      format: MULTI_BODY_FORMAT, schemaVersion: 1, requiredCapabilities: ["multi-body-v1", "inline-fields-v1"],
      docId: doc.id, title: doc.title, updatedAt: doc.updatedAt, templateId: profile.id,
      templateName: profile.name, templateHash: "hash",
    },
    activeNativeTemplate: {
      id: profile.id, name: profile.name, profile, sourceKind: "multibody_writing", shellHash: "writing-shell",
      templateRevision: key.writingRevision, category: "custom", description: "", roleMap: {}, fonts: [], warnings: [],
      multiBody: live,
    },
  }, true);
}

async function reviewDialog() {
  render(<MultiBodyUpgrade disabled={false} />);
  start();
  const dialog = await screen.findByRole("dialog", { name: "核对模板版本" });
  expect(dialog.textContent).toContain(profile.name);
  expect(dialog.textContent).toContain(updated.name);
  expect(dialog.textContent).toContain(key.writingRevision);
  expect(dialog.textContent).toContain(review.masterRevision);
  expect(dialog.textContent).toMatch(/2 处正文.*1 处固定内容.*1 个填写项/);
  expect(requests()).toEqual([request]);
  return dialog;
}

beforeEach(() => {
  vi.resetAllMocks();
  desktop.__TAURI_INTERNALS__ = {};
  open();
  ipc.invoke.mockImplementation(async name => {
    if (name === "list_dotx_templates") return [master];
    if (name === "multi_body_upgrade") return review;
    if (name === "multi_body_session") return null;
    throw new Error("Unexpected call " + name);
  });
  ipc.save.mockResolvedValue(target);
});
afterEach(async () => {
  cleanup();
  resetModalStackForTests();
  useAppStore.setState(initial, true);
  await enqueueRecoveryOp(async () => {});
  delete desktop.__TAURI_INTERNALS__;
});

describe("multi-body template upgrade review", () => {
  it("cancels the exact reviewed version without choosing a destination or mutating the document", async () => {
    const before = state();
    const dialog = await reviewDialog();
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(requests()).toEqual([request, { action: "cancel", key, reviewId: review.reviewId }]);
    expect(ipc.save).not.toHaveBeenCalled();
    expect(state()).toBe(before);
  });

  it("retains review on picker cancellation, applies once and keeps the original open for rollback", async () => {
    const before = state();
    ipc.save.mockResolvedValueOnce(null);
    await reviewDialog();
    await act(async () => { applyCopy(); });
    expect(requests()).toEqual([request]);
    expect(ipc.save).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: "C:/work/plan 升级副本.od" }));
    applyCopy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(requests()).toEqual([request, apply]);
    expect(toast).toHaveBeenCalledWith("success", expect.stringContaining(target));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(state()).toBe(before);
    expect(state().activeNativeTemplate?.multiBody).toBe(session);
  });

  it("blocks disabled, unsaved and recovery sessions before reading the library", async () => {
    const view = render(<MultiBodyUpgrade disabled />);
    start();
    expect(ipc.invoke).not.toHaveBeenCalled();
    view.rerender(<MultiBodyUpgrade disabled={false} />);
    for (const blocked of [{ dirty: true }, { recoveryIssue: "Unverified draft" }]) {
      open({ ...session, ...blocked });
      start();
      await screen.findByRole("alert");
      fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    }
    expect(ipc.invoke).not.toHaveBeenCalled();
  });

  it("rejects missing, ambiguous, unpinned or legacy library entries", async () => {
    render(<MultiBodyUpgrade disabled={false} />);
    for (const rows of [[], [master, master], [{ ...master, templateRevision: undefined }], [{ ...master, sourceKind: "direct_master" }]]) {
      ipc.invoke.mockResolvedValueOnce(rows);
      start();
      await screen.findByRole("alert");
      fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    }
    expect(requests()).toEqual([]);
    expect(ipc.save).not.toHaveBeenCalled();
  });

  it("refuses late checks after an edit and does not offer forged review results", async () => {
    render(<MultiBodyUpgrade disabled={false} />);
    ipc.invoke.mockResolvedValueOnce([master]).mockImplementationOnce(async () => {
      open({ ...session, key: { ...key, generation: 8 } });
      return review;
    });
    start();
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    open();
    for (const forged of [{ fixedCount: 2 }, { masterRevision: "stale" }, { key: { ...key, generation: 9 } }]) {
      ipc.invoke.mockResolvedValueOnce([master]).mockResolvedValueOnce({ ...review, ...forged });
      start();
      await screen.findByRole("alert");
      expect(screen.queryByRole("button", { name: "另存升级副本" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    }
    expect(ipc.save).not.toHaveBeenCalled();
  });

  it("does not retarget the confirmed copy when the same path is reopened during the picker", async () => {
    await reviewDialog();
    ipc.save.mockImplementationOnce(async () => {
      open({ ...session, key: { ...key, sessionId: "replacement" } });
      return target;
    });
    applyCopy();
    await screen.findByRole("alert");
    expect(requests()).toEqual([request]);
    expect(state().activeNativeTemplate?.multiBody?.key.sessionId).toBe("replacement");
    expect(toast).not.toHaveBeenCalled();
  });

  it.each(["refusal", "reply mismatch"])("clears a consumed review after apply %s without claiming success", async failure => {
    const before = state();
    await reviewDialog();
    if (failure === "refusal") ipc.invoke.mockRejectedValueOnce(new Error("Master was replaced"));
    else ipc.invoke.mockResolvedValueOnce({ ...review, reviewId: "other" });
    applyCopy();
    await screen.findByRole("alert");
    expect(screen.queryByRole("button", { name: "另存升级副本" })).toBeNull();
    expect(requests()).toEqual([request, apply]);
    expect(toast).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(state()).toBe(before);
  });
});
