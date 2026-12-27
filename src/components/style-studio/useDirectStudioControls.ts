import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { StudioPageMode } from "../../types/studioCompare";
import type { StudioDirectChanges, StudioDirectContent, StudioDirectOperation } from "../../types/studioPageMap";
import { pickStudioCompareSourceFile } from "../../lib/tauri";
import { useAppStore } from "../../store/useAppStore";
import type { DotxTemplateEntry, StyleProfile } from "../../types/style";
import { getModalStackDepth } from "../common/ModalDialog";
import { fixedGrid, type CellOperation } from "./directCellPlan";
import { isNativeText } from "./directEditTarget";
import { validateNativeFieldOperation } from "./directFieldPlan";
import { validateNativeExampleOperation } from "./directExamplePlan";
import { applyStyleChange, type DirectStyleChange } from "./directStyleCapture";
import type { useStyleStudioDraft } from "./useStyleStudioDraft";
import { useStudioWindowClose } from "./useStudioHistory";

export type Studio = ReturnType<typeof useStyleStudioDraft>;
type Metadata = "name" | "description";
export interface RangeRestore {
  ids: readonly [string, string];
  firstPage: number;
}

interface EditState {
  profile: StyleProfile;
  bodyEdited?: boolean;
  changes?: StudioDirectChanges;
  restoreId?: string;
  restoreRange?: RangeRestore;
}

type History = { past: EditState[]; future: EditState[] };

function appendOperation(
  changes: StudioDirectChanges | undefined, content: StudioDirectContent, operation: StudioDirectOperation,
): StudioDirectChanges {
  if (operation.type !== "setPage" && operation.type !== "applyRange" && (operation.type === "first" ? content.blocks.length > 0
        : content.blocks[operation.index]?.id !== operation.id)) {
    throw new Error("模板内容已更改，请重新选择。");
  }
  if (operation.type === "remove") {
    const before = content.blocks[operation.index - 1];
    const after = content.blocks[operation.index + 1];
    if ((!before && after?.type === "section_break" && after.breakType)
      || (before?.type === "section_break" && (!after || after.type === "section_break"))) {
      throw Error("每节至少需要一段内容，请先移除分节符。");
    }
  }
  return appendChanges(changes, content, [operation]);
}

function appendChanges(
  changes: StudioDirectChanges | undefined, content: StudioDirectContent, added: StudioDirectOperation[],
): StudioDirectChanges {
  if (changes && changes.baseHash !== content.baseHash) {
    throw new Error("模板内容已更改，请重新选择。");
  }
  if (changes?.sourceRange && !content.nativeFixed) throw Error("模板内容已更改，请重新选择。");
  if (content.nativeFixed) {
    for (const op of added) {
      if (op.type === "bind" || op.type === "editField" || op.type === "unbind") {
        validateNativeFieldOperation(content,op);
      } else if (op.type === "setExamples") {
        validateNativeExampleOperation(content,op);
      } else if (op.type !== "update" || !isNativeText(content,content.blocks[op.index]) ||
          op.block.type !== content.blocks[op.index].type || op.block.id !== op.id) {
        throw Error("当前草稿仅支持编辑可写区文字、切换示例用途或设置允许的填写项。");
      }
    }
  }
  const operations = changes ? [...changes.operations, ...added] : added;
  const next = { ...changes, baseHash: content.baseHash, operations };
  if (operations.length > 256 || new TextEncoder().encode(JSON.stringify(next)).length > 16 * 1024 * 1024) {
    throw new Error("本轮编辑内容过多，请先保存模板，重新打开后继续编辑。");
  }
  return next;
}

// A focused input is one edit. Compare the authored values so typing and then
// erasing an alteration does not leave a phantom undo step.
function useDirectHistory(studio: Studio, switchSource: () => void) {
  const { draft, setDraft } = studio;
  const [opened] = useState(draft);
  const [history, setHistory] = useState<History>({ past: [], future: [] });
  const [content, setContent] = useState<Omit<EditState, "profile">>({});
  const current = { ...content, profile: draft };
  const group = useRef<Metadata | undefined>(undefined);
  const finish = () => { group.current = undefined; };

  function apply(next: EditState) {
    const { profile, ...rest } = next;
    if (rest.changes?.sourceRange !== content.changes?.sourceRange) switchSource();
    setContent(rest);
    if (profile !== draft) setDraft(profile);
  }

  function record(next: EditState, field?: Metadata, prior = current) {
    const previous = history.past.at(-1);
    const continuing = previous && field && field === group.current;
    const reverted = continuing && previous.profile[field] === next.profile[field];
    setHistory({
      past: reverted ? history.past.slice(0, -1) : continuing
        ? history.past : [...history.past.slice(-79), prior],
      future: [],
    });
    group.current = reverted ? undefined : field;
    apply({ bodyEdited: current.bodyEdited, ...next });
  }

  function commit(
    snapshot: StudioDirectContent, operation: StudioDirectOperation, restoreRange?: RangeRestore,
  ) {
    if (operation.type === "setPage" || operation.type === "layout" || operation.type === "numberHeading") {
      throw Error("请从页面与目录设置调整版式。");
    }
    const changes = appendOperation(content.changes, snapshot, operation);
    if (operation.type === "setFixed" || operation.type === "setExamples" || operation.type === "applyRange") {
      record({ profile: draft, changes, restoreRange }, undefined, { ...current, restoreId: undefined, restoreRange });
      return;
    }
    const restoreId = operation.type === "remove" ? undefined
      : "block" in operation ? operation.block.id : operation.id;
    const prior = { ...current, restoreRange: undefined, restoreId: operation.type === "first" ? undefined : operation.id };
    record({ profile: draft, changes, restoreId }, undefined, prior);
  }

  function commitCells(snapshot: StudioDirectContent, operations: CellOperation[]) {
    const first = operations[0];
    const block = first && snapshot.blocks[first.index];
    if (snapshot.nativeFixed || !block || first.id !== block.id || !fixedGrid(snapshot, { index:first.index, block }) ||
        operations.some(op => op.index !== first.index || op.id !== first.id)) {
      throw Error("表格或填写权限已改变，请重新选择。");
    }
    const changes = appendChanges(content.changes, snapshot, operations);
    const prior = { ...current, restoreId:first.id, restoreRange:undefined };
    record({ ...prior, changes }, undefined, prior);
  }

  function applyPage(snapshot: StudioDirectContent, profile: StyleProfile, operations: StudioDirectOperation[]) {
    if (snapshot.nativeFixed || content.changes?.sourceRange) throw Error("原稿划区模板不支持调整版式。");
    const changes = operations.length ? appendChanges(content.changes, snapshot, operations) : content.changes;
    record({ profile: { ...draft, numbering: profile.numbering }, changes });
  }

  function applyStyle(id: string, change: DirectStyleChange, inspected: StyleProfile) {
    const prior = { ...current, restoreId: id, restoreRange: undefined };
    const profile = applyStyleChange(draft, change, inspected);
    // Capturing a role equal to the preset is still an explicit replacement
    // of the source default. Carry that choice through every history step.
    const bodyEdited = prior.bodyEdited || ("role" in change && change.role === "body");
    record({ ...prior, profile, bodyEdited }, undefined, prior);
  }

  function change(field: Metadata, value: string) {
    if (draft[field] !== value) record({ ...content, profile: { ...draft, [field]: value } }, field);
  }

  function restore(undo: boolean) {
    const { past, future } = history;
    const target = (undo ? past : future).at(-1);
    if (!target) return;
    finish();
    setHistory({
      past: undo ? past.slice(0, -1) : [...past, current],
      future: undo ? [...future, current] : future.slice(0, -1),
    });
    apply(target);
  }

  return {
    acceptSource(changes: StudioDirectChanges) {
      if (current.changes || !changes.sourceRange) throw Error("原稿已改变，请重新划区。");
      record({ profile: draft, changes });
    },
    undoSource: !!history.past.at(-1)?.changes?.sourceRange,
    redoSource: !!history.future.at(-1)?.changes?.sourceRange,
    change, finish, opened, commit, commitCells, applyStyle, applyPage, changes: content.changes, restoreId: content.restoreId, restoreRange: content.restoreRange,
    canUndo: Boolean(history.past.length), canRedo: Boolean(history.future.length),
    undo: () => restore(true), redo: () => restore(false),
    bodyEdited: content.bodyEdited,
    reset: () => record({ profile: opened, bodyEdited: false }),
  };
}

export function useDirectStudioControls(
  studio: Studio, master: DotxTemplateEntry | undefined, ready: boolean, hasSourceBody = false,
) {
  const [chosenView, setView] = useState<StudioPageMode>("authoring");
  const [properties, setProperties] = useState(false);
  const history = useDirectHistory(studio, () => {
    setProperties(false);
    setView("authoring");
  });
  const externalDirty = !!history.changes || (hasSourceBody && !!history.bodyEdited);
  const dirty = studio.isDirtyDraft || externalDirty;
  studio.externalDirtyRef.current = externalDirty;
  const [inspectSource, setInspectSource] = useState(false);
  const reviewing = !master && !history.changes?.sourceRange && (studio.sourceFirst || inspectSource);
  const view = reviewing ? "reference" : chosenView;
  const [resetting, setResetting] = useState(false);
  const [operation, setOperation] = useState<"pick" | "create">();
  const [error, setError] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  const live = useRef(false);
  const busy = Boolean(operation || studio.savingTemplate || studio.importingDotx || studio.deletingId);
  const [editing, setEditing] = useState(false);
  const closeError = useStudioWindowClose(dirty, busy || editing, studio.requestSwitch);
  const saveBlocked = reviewing || busy || !ready || !studio.draft.name.trim() || Boolean(studio.validationError);

  useLayoutEffect(() => {
    live.current = true;
    first.current?.focus();
    return () => { live.current = false; };
  }, []);

  function enterReview() {
    setProperties(false);
    setInspectSource(true);
  }
  function exitReview() {
    if (studio.sourceFirst) studio.requestSwitch(() => studio.startWordDraft(""));
    else setInspectSource(false);
  }

  async function pick(sourceFirst = false) {
    if (busy) return;
    setOperation("pick");
    setError("");
    try {
      const path = await pickStudioCompareSourceFile();
      if (live.current && path) studio.requestSwitch(() => studio.startWordDraft(path, sourceFirst));
    } catch (reason) {
      if (live.current) setError(String(reason));
    } finally {
      if (live.current) setOperation(undefined);
    }
  }

  async function create() {
    if (!master || dirty || !ready || busy) return;
    setOperation("create");
    setError("");
    try {
      await useAppStore.getState().createOdFromSavedTemplate(master, { openAgentPanel: false });
    } catch (reason) {
      if (live.current) setError(String(reason));
    } finally {
      if (live.current) setOperation(undefined);
    }
  }

  function closeProperties() {
    setProperties(false);
    trigger.current?.focus();
  }
  function save() {
    if (!saveBlocked) studio.requestSubmitAction("save_template", "save_only");
  }

  useEffect(() => {
    function keys(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey) return;
      if (reviewing && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        return;
      }
      if (getModalStackDepth()) {
        if (event.key === "Tab") cycleDialogFocus(event);
        return;
      }
      if (busy) return;
      if (event.key === "Escape") {
        event.preventDefault();
        if (properties) closeProperties();
        else if (reviewing) exitReview();
        else if (view !== "authoring") setView("authoring");
        else studio.requestReturnToWorkspace();
      }
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      if (key === "s" && !event.shiftKey) {
        event.preventDefault();
        save();
      } else if (ready && (key === "z" || key === "y")) {
        event.preventDefault();
        if (key === "y" || event.shiftKey) {
          if (!reviewing || history.redoSource) history.redo();
        } else if (!reviewing || history.undoSource) history.undo();
      }
    }
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  });

  return {
    first, trigger, dirty, view, setView, reviewing, enterReview, exitReview, history, properties, setProperties, closeProperties,
    resetting, setResetting, setEditing, busy, saveBlocked, save, create, pick, error: closeError || error,
  };
}

function cycleDialogFocus(event: KeyboardEvent) {
  const active = document.activeElement;
  const dialog = active?.closest('[role="dialog"]');
  if (!dialog) return;
  const fields = dialog.querySelectorAll<HTMLElement>(
    'input:enabled,textarea:enabled,button:enabled,select:enabled,a[href],[tabindex="0"]',
  );
  const first = fields[0];
  const last = fields[fields.length - 1];
  if (active === (event.shiftKey ? first : last)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}
