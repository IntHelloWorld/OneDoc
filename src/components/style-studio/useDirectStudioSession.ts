import { isProjectionMaster } from "../../lib/writingPolicy";
import { useLayoutEffect, useState } from "react";
import { closeStudioDraftSession, isTauriRuntime, openStudioDraftSession } from "../../lib/tauri";
import type { StudioDraftSessionInfo, StudioLibrarySessionInfo, StudioSourceSessionInfo } from "../../types/studioCompare";
import type { DotxTemplateEntry, StyleProfile } from "../../types/style";
import { useLibrarySession } from "./useStudioFieldSessions";

export function isImportedDraft(session: DirectSession | undefined): session is StudioDraftSessionInfo {
  return !!session && "importedDoc" in session;
}

export type DirectSession = StudioSourceSessionInfo | StudioDraftSessionInfo | StudioLibrarySessionInfo;

interface Inputs {
  sourceFilePath?: string;
  sourceFirst?: boolean;
  libraryEntry?: DotxTemplateEntry;
  baseProfile: StyleProfile;
  resetKey: string;
}

interface OpenedSource {
  identity: string;
  session?: StudioDraftSessionInfo | StudioSourceSessionInfo;
  error?: string;
}

/** A template switch invalidates the previous snapshot before the first paint.
 * A name, zoom or view change must never reopen the user's source file. */
export function useDirectStudioSession({
  sourceFilePath, sourceFirst, libraryEntry, baseProfile, resetKey,
}: Inputs) {
  const [attempt, setAttempt] = useState(0);
  const retry = () => setAttempt(n => n + 1);
  const [opened, setOpened] = useState<OpenedSource>();
  const path = sourceFilePath?.trim();
  const identity = JSON.stringify([resetKey, path, libraryEntry?.id, attempt, sourceFirst]);
  const invalid = !isTauriRuntime() ? "请在桌面版 OneDoc 中打开模板。"
    : Boolean(path) === Boolean(libraryEntry) ? "请选择一份 Word 文档或一个已保存的模板。"
    : libraryEntry && !isProjectionMaster(libraryEntry) ? "当前模板不支持直接编辑。"
    : undefined;
  const library = useLibrarySession(identity, invalid ? undefined : libraryEntry);

  useLayoutEffect(() => {
    setOpened(undefined);
    if (!path || invalid) return;
    let retired = false;
    let active: StudioSourceSessionInfo | undefined;
    // StrictMode can discard a mount without ever opening its native session.
    const timer = window.setTimeout(() => {
      const opening = sourceFirst
        ? openStudioDraftSession({ sourceFirst: true, sourceFilePath: path, baseProfile })
        : openStudioDraftSession({ sourceFilePath: path, baseProfile });
      void opening.then(session => {
        if (retired) return closeStudioDraftSession(session.sessionId);
        active = session;
        if (!session.sourceDocKey || !session.draftDocKey || session.sourceDocKey === session.draftDocKey) {
          throw Error("无法区分原稿和模板，请重新打开文档。");
        }
        setOpened({ identity, session });
      }).catch((error: unknown) => {
        if (retired) console.error(error);
        else setOpened({ identity, error: String(error) });
      });
    }, 0);
    return () => {
      window.clearTimeout(timer);
      retired = true;
      if (active) void closeStudioDraftSession(active.sessionId).catch(console.error);
    };
    // Pin the base at selection time. Only a new identity may replace it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identity, path, invalid]);

  const source = opened?.identity === identity ? opened : undefined;
  const selected = libraryEntry ? library : source;
  const error = invalid ?? selected?.error;
  const session: DirectSession | undefined = error ? undefined : selected?.session;
  return { session, error, retry, waiting: !session && !error };
}
