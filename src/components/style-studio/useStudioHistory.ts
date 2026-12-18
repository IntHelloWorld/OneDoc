import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { applyFixedZoneFieldRewrites } from "../../lib/tauri";
import { closeAppWindow, interceptAppWindowClose } from "../../lib/tauri/runtime";
import type { FixedZoneFieldRewriteOp, StudioZoneSelection } from "../../types/style";
import { getModalStackDepth } from "../common/ModalDialog";
import type { SessionMarks } from "./studioRangeFields";
import type { useStudioZoning } from "./useStudioZoning";
import type { useStyleStudioDraft } from "./useStyleStudioDraft";
import type { useStudioFixedZoneFields } from "./useStudioFixedZoneFields";

type Studio = Pick<ReturnType<typeof useStyleStudioDraft>,
  "styleSnapshot" | "externalDirtyRef" | "isDirtyDraft" | "savingTemplate" |
  "handleResetToTemplateDefault" | "restoreStyleSnapshot">;
type Zoning = Pick<ReturnType<typeof useStudioZoning>,
  "snapshot" | "zoneSelection" | "report" | "resetToUnassigned" | "restoreSnapshot">;
type Fields = Pick<ReturnType<typeof useStudioFixedZoneFields>, "applying" | "reloadView">;
type Snapshot = {
  style: Studio["styleSnapshot"];
  zoning: Zoning["snapshot"];
  zone?: StudioZoneSelection;
  marks?: SessionMarks;
};
type Timeline = {
  identity: string;
  hydrated: boolean;
  initialZone: string;
  previous: Snapshot[];
  present: Snapshot;
  next: Snapshot[];
};

function start(identity: string, present: Snapshot, hydrated: boolean): Timeline {
  return { identity, hydrated, initialZone: JSON.stringify(present.zoning), present, previous: [], next: [] };
}

// Capture only authored state. Immutable React state and operation batches are shared
// across revisions. Focus, viewports, selection and render status never enter the log.
export function useStudioHistory(
  identity: string,
  studio: Studio,
  zoning: Zoning,
  fields: Fields,
  sessionId: string | undefined,
  onReplay: () => void,
  rangeBusy = false,
) {
  const [fieldEdits, setFieldEdits] = useState<Snapshot["marks"]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = useRef(identity);
  const replaying = useRef(false);
  const [fieldIdentity, setFieldIdentity] = useState(identity);
  if (fieldIdentity !== identity) {
    setFieldIdentity(identity);
    setFieldEdits(undefined);
  }
  const marks = fieldIdentity === identity ? fieldEdits : undefined;
  const current: Snapshot = {
    style: studio.styleSnapshot,
    zoning: zoning.snapshot,
    zone: zoning.zoneSelection,
    marks,
  };

  const [timeline, setTimeline] = useState(() => start(identity, current, Boolean(zoning.report)));
  useLayoutEffect(() => {
    active.current = identity;
    setError("");
    return () => { active.current = ""; };
  }, [identity]);

  useLayoutEffect(() => {
    if (timeline.identity !== identity) {
      setTimeline(start(identity, current, Boolean(zoning.report)));
      return;
    }
    if (zoning.report && !timeline.hydrated) {
      // Opening a large source can finish after a style edit or undo. The
      // structural facts also belong to every earlier unassigned revision.
      const hydrate = (entry: Snapshot): Snapshot => ({
        ...entry, zoning: current.zoning, zone: current.zone,
      });
      setTimeline({
        ...timeline, hydrated: true, initialZone: JSON.stringify(current.zoning),
        present: hydrate(timeline.present),
        previous: timeline.previous.map(hydrate),
        next: timeline.next.map(hydrate),
      });
      return;
    }
    if (JSON.stringify(timeline.present) === JSON.stringify(current)) return;
    setTimeline({
      ...timeline,
      previous: [...timeline.previous.slice(-79), timeline.present],
      present: current,
      next: [],
    });
  });

  const append = useCallback((batch: FixedZoneFieldRewriteOp[]) => {
    const zone = zoning.zoneSelection;
    if (active.current !== identity || !zone) return;
    // The native session holds one rewritten shell. A new target starts
    // from source, while history keeps the prior batches and their own zone.
    setFieldEdits(prev => ({
      zone,
      batches: prev && JSON.stringify(prev.zone) === JSON.stringify(zone)
        ? [...prev.batches, batch] : [batch],
    }));
  }, [identity, zoning.zoneSelection]);

  const zoneDirty = timeline.identity === identity && timeline.initialZone !== JSON.stringify(current.zoning);
  const externallyDirty = zoneDirty || marks !== undefined;
  studio.externalDirtyRef.current = externallyDirty;
  const dirty = studio.isDirtyDraft || externallyDirty;
  const blocked = busy || rangeBusy || fields.applying || studio.savingTemplate || identity !== timeline.identity;

  // Restore the session shell before exposing the corresponding authored state.
  // Failed backend validation leaves both stacks in place so the operation can be retried.
  async function restore(direction: "undo" | "redo" | "reset") {
    if (blocked || replaying.current) return;
    const reset = direction === "reset";
    const undo = direction === "undo";
    const from = undo ? timeline.previous : timeline.next;
    const target = reset ? undefined : from.at(-1);
    if (!reset && !target) return;
    const needReplay = target?.marks !== marks;
    setError("");
    if (needReplay) {
      if (!sessionId) {
        setError("原会话已结束，请重新打开范文");
        return;
      }
      replaying.current = true;
      setBusy(true);
      try {
        await applyFixedZoneFieldRewrites({
          sessionId, zoneSelection: target?.marks?.zone, ops: [], replay: target?.marks?.batches ?? [],
        });
        if (active.current !== identity) return;
      } catch (err) {
        if (active.current === identity) setError(String(err));
        return;
      } finally {
        replaying.current = false;
        setBusy(false);
      }
      setFieldEdits(target?.marks);
      onReplay();
    }
    if (target) {
      studio.restoreStyleSnapshot(target.style);
      // Selection is local to the inspector. Style-only undo must not clear
      // its exact source run. Restored snapshots reuse immutable segment arrays.
      if (target.zoning.segments !== current.zoning.segments ||
          target.zoning.styleOnly !== current.zoning.styleOnly) {
        zoning.restoreSnapshot(target.zoning);
      }
      setTimeline({
        ...timeline,
        present: target,
        previous: undo ? from.slice(0, -1) : [...timeline.previous, timeline.present],
        next: undo ? [...timeline.next, timeline.present] : from.slice(0, -1),
      });
    } else {
      studio.handleResetToTemplateDefault();
      zoning.resetToUnassigned();
    }
    if (needReplay && target?.zone && JSON.stringify(target.zone) === JSON.stringify(current.zone)) {
      void fields.reloadView();
    }
  }

  const canUndo = !blocked && timeline.previous.length > 0;
  const canRedo = !blocked && timeline.next.length > 0;
  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.altKey || !(event.ctrlKey || event.metaKey) ||
          getModalStackDepth() > 0) return;
      const target = event.target;
      if (target instanceof HTMLElement &&
          (target.isContentEditable || target.closest("input,textarea,select,.cm-editor"))) return;
      const key = event.key.toLowerCase();
      if (key !== "z" && key !== "y") return;
      event.preventDefault();
      if (key === "y" || event.shiftKey) {
        if (canRedo) void restore("redo");
      } else if (canUndo) void restore("undo");
    }
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  });

  return {
    append, busy: busy || rangeBusy, dirty, error, canUndo, canRedo, marks,
    onRebased: (value: SessionMarks | undefined) => {
      setFieldEdits(value);
      onReplay();
    },
    undo: () => void restore("undo"),
    redo: () => void restore("redo"),
    reset: () => void restore("reset"),
  };
}

// Only intercept while there is something to protect. After confirmation,
// remove our listener before asking the window to close through the usual API.
export function useStudioWindowClose(
  dirty: boolean,
  busy: boolean,
  requestSwitch: ReturnType<typeof useStyleStudioDraft>["requestSwitch"],
) {
  const latest = useRef({ requestSwitch, busy });
  latest.current = { requestSwitch, busy };
  const [closeError, setCloseError] = useState("");
  const protect = dirty || busy;
  useEffect(() => {
    if (!protect) return;
    let active = true;
    let released = false;
    const report = (reason: unknown) => {
      if (active) setCloseError(String(reason));
    };
    const release = async () => {
      const unsubscribe = await registered;
      if (released) return;
      released = true;
      await unsubscribe();
    };
    const registered = interceptAppWindowClose(() => {
      if (!active || latest.current.busy) return;
      latest.current.requestSwitch(() => {
        void release().then(closeAppWindow).catch(report);
      }, "window");
    });
    void registered.catch(report);
    return () => {
      active = false;
      void release().catch(report);
    };
  }, [protect]);
  return closeError;
}
