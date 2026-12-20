import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { pickStudioCompareSourceFile } from "../../lib/tauri";
import { useAppStore } from "../../store/useAppStore";
import type { DotxTemplateEntry, StyleProfile } from "../../types/style";
import { getModalStackDepth } from "../common/ModalDialog";
import type { useStyleStudioDraft } from "./useStyleStudioDraft";
import { useStudioWindowClose } from "./useStudioHistory";

export type Studio = ReturnType<typeof useStyleStudioDraft>;
type Metadata = "name" | "description";
type View = "authoring" | "reference" | "preview";
type History = { past: StyleProfile[]; future: StyleProfile[] };

// A focused input is one edit. Compare the authored values so typing and then
// erasing an alteration does not leave a phantom undo step.
function useMetadataHistory(studio: Studio) {
  const { draft, setDraft } = studio;
  const [opened] = useState(draft);
  const [history, setHistory] = useState<History>({ past: [], future: [] });
  const group = useRef<Metadata | undefined>(undefined);
  const finish = () => { group.current = undefined; };

  function record(next: StyleProfile, field?: Metadata) {
    const previous = history.past.at(-1);
    const continuing = previous && field && field === group.current;
    const reverted = continuing && previous[field] === next[field];
    setHistory({
      past: reverted ? history.past.slice(0, -1) : continuing
        ? history.past : [...history.past.slice(-79), draft],
      future: [],
    });
    group.current = reverted ? undefined : field;
    setDraft(next);
  }

  function change(field: Metadata, value: string) {
    if (draft[field] !== value) record({ ...draft, [field]: value }, field);
  }

  function restore(undo: boolean) {
    const { past, future } = history;
    const target = (undo ? past : future).at(-1);
    if (!target) return;
    finish();
    setHistory({
      past: undo ? past.slice(0, -1) : [...past, draft],
      future: undo ? [...future, draft] : future.slice(0, -1),
    });
    setDraft(target);
  }

  return {
    change, finish, opened,
    canUndo: Boolean(history.past.length), canRedo: Boolean(history.future.length),
    undo: () => restore(true), redo: () => restore(false),
    reset: () => record(opened),
  };
}

export function useDirectStudioControls(studio: Studio, master: DotxTemplateEntry | undefined, ready: boolean) {
  const history = useMetadataHistory(studio);
  const [view, setView] = useState<View>("authoring");
  const [properties, setProperties] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [operation, setOperation] = useState<"pick" | "create">();
  const [error, setError] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  const live = useRef(false);
  const busy = Boolean(operation || studio.savingTemplate || studio.importingDotx || studio.deletingId);
  const closeError = useStudioWindowClose(studio.isDirtyDraft, busy, studio.requestSwitch);
  const saveBlocked = busy || !ready || !studio.draft.name.trim() || Boolean(studio.validationError);

  useLayoutEffect(() => {
    live.current = true;
    first.current?.focus();
    return () => { live.current = false; };
  }, []);

  async function pick() {
    if (busy) return;
    setOperation("pick");
    setError("");
    try {
      const path = await pickStudioCompareSourceFile();
      if (live.current && path) studio.requestSwitch(() => studio.startWordDraft(path));
    } catch (reason) {
      if (live.current) setError(String(reason));
    } finally {
      if (live.current) setOperation(undefined);
    }
  }

  async function create() {
    if (!master || studio.isDirtyDraft || !ready || busy) return;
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
      if (getModalStackDepth()) {
        if (event.key === "Tab") cycleDialogFocus(event);
        return;
      }
      if (busy) return;
      if (event.key === "Escape") {
        event.preventDefault();
        if (properties) closeProperties();
        else if (view !== "authoring") setView("authoring");
        else studio.requestReturnToWorkspace();
      }
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      if (key === "s" && !event.shiftKey) {
        event.preventDefault();
        save();
      } else if (key === "z" || key === "y") {
        event.preventDefault();
        if (key === "y" || event.shiftKey) history.redo();
        else history.undo();
      }
    }
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  });

  return {
    first, trigger, view, setView, history, properties, setProperties, closeProperties,
    resetting, setResetting, busy, saveBlocked, save, create, pick, error: closeError || error,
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
