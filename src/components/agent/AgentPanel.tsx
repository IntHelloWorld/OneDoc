import { useEffect, useMemo, useRef, useState } from "react";
import {
  compactAgentSession,
  deleteAgentSession,
  followUpAgentPrompt,
  loadAgentSession,
  refreshAgentSessions,
  resetAgentSession,
  sendAgentPrompt,
  steerAgentPrompt,
  stopAgentExecution,
} from "../../lib/agentEngine";
import { describeActiveProvider } from "../../lib/providerUtils";
import { isTauriRuntime } from "../../lib/tauri/runtime";
import { useAppStore } from "../../store/useAppStore";
import { AgentComposer } from "./AgentComposer";
import { AgentHeader } from "./AgentHeader";
import { AgentMessageList } from "./AgentMessageList";
import { PendingDiffStrip } from "./PendingDiffStrip";
import { SessionHistoryPopover } from "./SessionHistoryPopover";

interface AgentPanelProps {
  externalPromptSignal?: { nonce: number; blockId: string } | null;
}

export function AgentPanel({ externalPromptSignal }: AgentPanelProps) {
  const [input, setInput] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [docOnlySessions, setDocOnlySessions] = useState(true);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const workspacePath = useAppStore((s) => s.workspacePath);
  const activeFilePath = useAppStore((s) => s.activeFilePath);
  const docId = useAppStore((s) => s.document.id);
  const activeFileName = useAppStore((s) => s.activeFileName);
  const activeStyleId = useAppStore((s) => s.activeStyleId);
  const customStyles = useAppStore((s) => s.customStyles);
  const getActiveStyle = useAppStore((s) => s.getActiveStyle);
  const selectedBlockIds = useAppStore((s) => s.selectedBlockIds);
  const attachedFiles = useAppStore((s) => s.attachedFiles);
  const messages = useAppStore((s) => s.messages);
  const sessions = useAppStore((s) => s.sessions);
  const activeSessionId = useAppStore((s) => s.activeSessionId);
  const isAgentRunning = useAppStore((s) => s.isAgentRunning);
  const providerConfig = useAppStore((s) => s.providerConfig);
  const piSidecarStatus = useAppStore((s) => s.piSidecarStatus);
  const providerCatalog = useAppStore((s) => s.providerCatalog);
  const pendingDiff = useAppStore((s) => s.pendingDiff);

  const detachContextFile = useAppStore((s) => s.detachContextFile);
  const clearSelection = useAppStore((s) => s.clearSelection);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const setStyleStudioOpen = useAppStore((s) => s.setStyleStudioOpen);
  const acceptAllDiffs = useAppStore((s) => s.acceptAllDiffs);
  const rejectAllDiffs = useAppStore((s) => s.rejectAllDiffs);

  void activeStyleId;
  void customStyles;
  const activeStyle = getActiveStyle();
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
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    const nextHeight = Math.min(Math.max(el.scrollHeight, 52), 164);
    el.style.height = `${nextHeight}px`;
  }, [input]);

  useEffect(() => {
    if (externalPromptSignal) {
      if (!input.trim()) {
        setInput("请将我选中的区块改写得更加严谨、专业、条理清晰：");
      }
      inputRef.current?.focus();
    }
  }, [externalPromptSignal]);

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

  const handleSend = () => {
    const trimmed = input.trim();
    if (!trimmed) return;
    setInput("");
    if (isAgentRunning) {
      if (desktopMode) void steerAgentPrompt(trimmed);
      return;
    }
    void sendAgentPrompt(trimmed);
  };

  const handleSteer = () => {
    const trimmed = input.trim();
    if (!trimmed || !isAgentRunning || !desktopMode) return;
    setInput("");
    void steerAgentPrompt(trimmed);
  };

  const handleFollowUp = () => {
    const trimmed = input.trim();
    if (!trimmed || !isAgentRunning || !desktopMode) return;
    setInput("");
    void followUpAgentPrompt(trimmed);
  };

  const providerLabel =
    providerConfig.mode === "oauth"
      ? `${activeSummary.providerTitle} · OAuth`
      : providerConfig.mode === "apikey"
      ? `${activeSummary.providerTitle} · API`
      : activeSummary.providerTitle || "私有端点";

  return (
    <aside className="relative w-[360px] lg:w-[380px] xl:w-[400px] shrink-0 bg-white border-l border-zinc-200/75 flex flex-col h-full">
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
        onOpenSettings={() => setSettingsOpen(true)}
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
        onOpenSettings={() => setSettingsOpen(true)}
        onSelectStarterPrompt={(prompt) => void sendAgentPrompt(prompt)}
      />

      {pendingDiff && (
        <PendingDiffStrip
          pendingDiff={pendingDiff}
          onRejectAll={rejectAllDiffs}
          onAcceptAll={acceptAllDiffs}
        />
      )}

      <AgentComposer
        input={input}
        inputRef={inputRef}
        activeFileName={activeFileName}
        activeStyleName={activeStyle.name}
        selectedBlockIds={selectedBlockIds}
        attachedFiles={attachedFiles}
        isAgentRunning={isAgentRunning}
        desktopMode={desktopMode}
        onChangeInput={setInput}
        onOpenStyleStudio={() => setStyleStudioOpen(true)}
        onClearSelection={clearSelection}
        onDetachFile={detachContextFile}
        onSend={handleSend}
        onSteer={handleSteer}
        onFollowUp={handleFollowUp}
        onStop={() => void stopAgentExecution()}
      />
    </aside>
  );
}
