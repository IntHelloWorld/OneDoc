import { useCallback, useState } from "react";
import { AgentPanel } from "./components/agent/AgentPanel";
import { DocumentCanvas } from "./components/canvas/DocumentCanvas";
import { ToastViewport } from "./components/common/ToastViewport";
import { StyleRoleMappingModal } from "./components/docx/StyleRoleMappingModal";
import { SettingsModal } from "./components/settings/SettingsModal";
import { FileTreeSidebar } from "./components/sidebar/FileTreeSidebar";
import { StyleStudioModal } from "./components/style-studio/StyleStudioModal";
import { TitleBar } from "./components/titlebar/TitleBar";
import { UnsavedChangesModal } from "./components/UnsavedChangesModal";
import { useGlobalShortcuts } from "./hooks/useGlobalShortcuts";
import { useWorkspaceSync } from "./hooks/useWorkspaceSync";
import { useAppStore } from "./store/useAppStore";

export default function App() {
  const [agentPanelOpen, setAgentPanelOpen] = useState(true);
  const [promptSignal, setPromptSignal] = useState<{
    nonce: number;
    blockId: string;
  } | null>(null);

  const toast = useAppStore((s) => s.toast);
  const clearToast = useAppStore((s) => s.clearToast);

  useWorkspaceSync();
  useGlobalShortcuts();

  const handleFocusPromptForBlock = useCallback((blockId: string) => {
    setAgentPanelOpen(true);
    setPromptSignal({ nonce: Date.now(), blockId });
  }, []);

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-[var(--surface-canvas)] text-[#0F172A] antialiased">
      <TitleBar
        agentPanelOpen={agentPanelOpen}
        onToggleAgentPanel={() => setAgentPanelOpen((prev) => !prev)}
      />

      <div className="flex-1 min-h-0 flex overflow-hidden">
        <FileTreeSidebar />
        <DocumentCanvas onFocusPromptForBlock={handleFocusPromptForBlock} />
        {agentPanelOpen && <AgentPanel externalPromptSignal={promptSignal} />}
      </div>

      <StyleStudioModal />
      <StyleRoleMappingModal />
      <SettingsModal />
      <UnsavedChangesModal />

      <ToastViewport
        toast={
          toast
            ? { id: String(toast.id), type: toast.type, text: toast.text }
            : null
        }
        onDismiss={clearToast}
      />
    </div>
  );
}
