import { useCallback, useEffect, useMemo, useState } from "react";
import {
  compactAgentSession,
  deleteAgentSession,
  loadAgentSession,
  refreshAgentSessions,
  resetAgentSession,
  sendAgentPrompt,
} from "../../lib/agent";
import { DEFAULT_RIGHT_PANE_WIDTH } from "../../lib/paneLayout";
import { describeActiveProvider } from "../../lib/providerUtils";
import { isTauriRuntime } from "../../lib/tauri/runtime";
import { useActiveStyle, useAppStore } from "../../store/useAppStore";
import { AgentComposer } from "./AgentComposer";
import { AgentHeader } from "./AgentHeader";
import { AgentMessageList } from "./AgentMessageList";
import { PendingDiffStrip } from "./PendingDiffStrip";
import { SessionHistoryPopover } from "./SessionHistoryPopover";

interface AgentPanelProps {
  width?: number;
  externalPromptSignal?: { nonce: number; blockId: string } | null;
}

export function AgentPanel({ width, externalPromptSignal }: AgentPanelProps) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const [docOnlySessions, setDocOnlySessions] = useState(true);

  const workspacePath = useAppStore((s) => s.workspacePath);
  const activeFilePath = useAppStore((s) => s.activeFilePath);
  const docId = useAppStore((s) => s.document.id);
  const activeFileName = useAppStore((s) => s.activeFileName);
  const messages = useAppStore((s) => s.messages);
  const sessions = useAppStore((s) => s.sessions);
  const activeSessionId = useAppStore((s) => s.activeSessionId);
  const isAgentRunning = useAppStore((s) => s.isAgentRunning);
  const providerConfig = useAppStore((s) => s.providerConfig);
  const piSidecarStatus = useAppStore((s) => s.piSidecarStatus);
  const providerCatalog = useAppStore((s) => s.providerCatalog);
  const pendingDiff = useAppStore((s) => s.pendingDiff);
  const activeStyle = useActiveStyle();

  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const acceptAllDiffs = useAppStore((s) => s.acceptAllDiffs);
  const rejectAllDiffs = useAppStore((s) => s.rejectAllDiffs);
  const requestScrollToBlock = useAppStore((s) => s.requestScrollToBlock);

  const desktopMode = isTauriRuntime();
  const activeSummary = describeActiveProvider(
    providerConfig,
    providerCatalog,
    desktopMode
  );
  const isAccountReady = activeSummary.ready;
  const currentDocKey = activeFilePath ?? docId;

  const displayedSessions = useMemo(() => {
    if (!docOnlySessions) return sessions;
    const norm = (k: string | null | undefined) =>
      k ? k.replace(/\\/g, "/") : null;
    const expected = norm(currentDocKey);
    return sessions.filter((s) => norm(s.docKey) === expected);
  }, [sessions, docOnlySessions, currentDocKey]);

  useEffect(() => {
    if (historyOpen && desktopMode && !isAgentRunning) {
      void refreshAgentSessions(docOnlySessions);
    }
  }, [historyOpen, docOnlySessions, currentDocKey, desktopMode, isAgentRunning]);

  useEffect(() => {
    if (!historyOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setHistoryOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [historyOpen]);

  const handleOpenSettings = useCallback(() => {
    setSettingsOpen(true);
  }, [setSettingsOpen]);

  const handleSelectStarterPrompt = useCallback((prompt: string) => {
    void sendAgentPrompt(prompt);
  }, []);

  const providerLabel =
    providerConfig.mode === "oauth"
      ? `${activeSummary.providerTitle} · OAuth`
      : providerConfig.mode === "apikey"
      ? `${activeSummary.providerTitle} · API`
      : activeSummary.providerTitle || "私有端点";

  return (
    <aside
      style={{ width: width ?? DEFAULT_RIGHT_PANE_WIDTH }}
      className="relative shrink-0 bg-[var(--surface-shell)] border-l border-[var(--border-hairline)] flex flex-col h-full"
    >
      <AgentHeader
        desktopMode={desktopMode}
        isAgentRunning={isAgentRunning}
        piSidecarStatus={piSidecarStatus}
        isAccountReady={isAccountReady}
        providerLabel={providerLabel}
        model={providerConfig.model}
        historyOpen={historyOpen}
        messageCount={messages.length}
        onToggleHistory={() => setHistoryOpen((v) => !v)}
        onCompactSession={() => void compactAgentSession()}
        onResetSession={() => void resetAgentSession()}
        onOpenSettings={handleOpenSettings}
      />

      {historyOpen && desktopMode && (
        <SessionHistoryPopover
          workspacePath={workspacePath}
          activeFileName={activeFileName}
          activeSessionId={activeSessionId}
          docOnlySessions={docOnlySessions}
          displayedSessions={displayedSessions}
          onSetDocOnlySessions={setDocOnlySessions}
          onNewSession={() => {
            void resetAgentSession().then((ok) => {
              if (ok) {
                setHistoryOpen(false);
              }
            });
          }}
          onClose={() => setHistoryOpen(false)}
          onLoadSession={(sessionId) => {
            void loadAgentSession(sessionId);
            setHistoryOpen(false);
          }}
          onDeleteSession={(sessionId) => {
            void deleteAgentSession(sessionId, docOnlySessions).then(
              (deleted) => {
                if (deleted && historyOpen) {
                  void refreshAgentSessions(docOnlySessions);
                }
              }
            );
          }}
        />
      )}

      <AgentMessageList
        messages={messages}
        isAccountReady={isAccountReady}
        onOpenSettings={handleOpenSettings}
        onSelectStarterPrompt={handleSelectStarterPrompt}
      />

      {pendingDiff && (
        <PendingDiffStrip
          pendingDiff={pendingDiff}
          numbering={activeStyle.numbering}
          onJumpToBlock={requestScrollToBlock}
          onRejectAll={rejectAllDiffs}
          onAcceptAll={acceptAllDiffs}
        />
      )}

      <AgentComposer
        desktopMode={desktopMode}
        externalPromptSignal={externalPromptSignal}
      />
    </aside>
  );
}
