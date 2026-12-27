import { isProjectionMaster } from "../../lib/writingPolicy";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import {
  applyFixedZoneFieldRewrites, closeStudioDraftSession, isTauriRuntime, openStudioDraftSession,
} from "../../lib/tauri";
import type { StudioLibrarySessionInfo } from "../../types/studioCompare";
import type { DotxTemplateEntry, StudioFieldPlan, StudioZoneSelection } from "../../types/style";
import { validateExampleMembers } from "./directExamplePlan";
import type { SessionMarks } from "./studioRangeFields";

export const EMPTY_FIELD_PLAN: StudioFieldPlan = { ops: [], labels: [] };

interface OpenLibrary {
  identity: string;
  session?: StudioLibrarySessionInfo;
  error?: string;
}

// The installed shell and an attached Word reference have different lifetimes.
// A path or tab change must never replace the writable library snapshot.
export function useLibrarySession(identity: string, entry?: DotxTemplateEntry) {
  const [opened, setOpened] = useState<OpenLibrary>();
  const templateId = entry?.id;
  const enabled = Boolean(templateId && isTauriRuntime());
  useLayoutEffect(() => {
    if (!enabled || !templateId || !entry) {
      setOpened(undefined);
      return;
    }
    const { templateRevision: expectedRevision, shellHash: expectedShellHash } = entry;
    if (!expectedRevision || !expectedShellHash) {
      setOpened({ identity, error: "缺少模板版本，请重新打开模板库。" });
      return;
    }
    let closed = false;
    let session: StudioLibrarySessionInfo | undefined;
    setOpened({ identity });
    void openStudioDraftSession({ templateId, expectedRevision, expectedShellHash }).then(result => {
      if (closed) return closeStudioDraftSession(result.sessionId).then(() => undefined);
      session = result;
      if (result.templateId !== templateId || result.templateRevision !== expectedRevision ||
          result.shellHash !== expectedShellHash) {
        throw Error("模板版本已变化，请重新打开模板库。");
      }
      if (isProjectionMaster(entry) !== Array.isArray(result.ordinaryBlocks)) {
        throw Error("模板用途与草稿内容不匹配，请检查模板文件。");
      }
      if (entry.slotMeta?.kind === "bodyTag" && result.ordinaryBlocks) {
        validateExampleMembers(result.ordinaryBlocks,result.exampleIds);
        if (entry.exampleCount !== result.exampleIds?.length) throw Error("模板示例数量与模板库不一致，请重新打开模板。");
      }
      setOpened({ identity, session });
    }).catch((err: unknown) => {
      if (closed) console.error(err);
      else setOpened({ identity, error: String(err) });
    });
    return () => {
      closed = true;
      if (session) void closeStudioDraftSession(session.sessionId).catch(console.error);
    };
    // A library refresh can reveal concurrent changes. Reopen only when the
    // author actually starts a new draft or accepts a reload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, identity, templateId]);
  const session = enabled && opened?.identity === identity ? opened.session : undefined;
  const conflict = session && (entry?.templateRevision !== session.templateRevision ||
    entry.shellHash !== session.shellHash);
  const error = conflict ? "模板已在其他位置修改，请先核对版本再保存。"
    : opened?.identity === identity ? opened.error : undefined;
  return { session, error, waiting: enabled && !session };
}

export function useStudioFieldSessions(identity: string, entry?: DotxTemplateEntry) {
  const library = useLibrarySession(identity, entry);
  const [state, setState] = useState<{ identity: string; marks?: SessionMarks }>({ identity });
  const [revisions, setRevisions] = useState<Record<string, number>>({});
  const live = useRef(identity);
  const versions = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    live.current = identity;
    versions.current.clear();
    setRevisions({});
    setState({ identity });
    return () => { live.current = ""; };
  }, [identity]);
  const revision = (id?: string) => id ? revisions[id] ?? 0 : 0;
  const marks = state.identity === identity ? state.marks : undefined;
  const setMarks = (next?: SessionMarks) => setState({ identity, marks: next });

  // A successful native update increments its own revision exactly once.
  // Undo restores content, never a previous compare-and-swap revision.
  const apply = useCallback(async (
    sessionId: string, zoneSelection: StudioZoneSelection | undefined, plan: StudioFieldPlan,
    expectedFieldRevision = revisions[sessionId] ?? 0,
  ) => {
    if (live.current !== identity) throw Error("模板会话已结束。");
    if ((versions.current.get(sessionId) ?? 0) !== expectedFieldRevision) {
      throw Error("填写项已变化，请重新选择。");
    }
    const { view } = await applyFixedZoneFieldRewrites({
      sessionId, expectedFieldRevision, zoneSelection, ops: plan.ops, labels: plan.labels,
    });
    if (live.current !== identity || view.sessionId !== sessionId ||
        view.fieldRevision !== expectedFieldRevision + 1) {
      throw Error("填写项会话或版本已变化，请重新打开。");
    }
    versions.current.set(sessionId, view.fieldRevision);
    setRevisions(Object.fromEntries(versions.current));
    return view;
  }, [identity, revisions]);

  return { library, marks, setMarks, revision, apply };
}
