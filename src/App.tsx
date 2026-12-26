import { useCallback, useState } from "react";
import { AgentPanel } from "./components/agent/AgentPanel";
import { DocumentCanvas } from "./components/canvas/DocumentCanvas";
import { MultiBodyReader } from "./components/preview/MultiBodyReader";
import { MultiBodyOutput } from "./components/canvas/MultiBodyOutput";
import { isMultiBodyWriting } from "./lib/writingPolicy";
import { PaneResizeHandle } from "./components/common/PaneResizeHandle";
import { ToastViewport } from "./components/common/ToastViewport";
import { StyleRoleMappingModal } from "./components/docx/StyleRoleMappingModal";
import { SettingsModal } from "./components/settings/SettingsModal";
import { FileTreeSidebar } from "./components/sidebar/FileTreeSidebar";
import { SaveAsTemplateModal } from "./components/style-studio/SaveAsTemplateModal";
import { TemplateStudioOverlay } from "./components/style-studio/TemplateStudioOverlay";
import { TemplateUpgradeDiffModal } from "./components/style-studio/TemplateUpgradeDiffModal";
import { TitleBar } from "./components/titlebar/TitleBar";
import { UnsavedChangesModal } from "./components/UnsavedChangesModal";
import { useGlobalShortcuts } from "./hooks/useGlobalShortcuts";
import { useWorkbenchPaneWidths } from "./hooks/useWorkbenchPaneWidths";
import { useWorkspaceSync } from "./hooks/useWorkspaceSync";
import { useAppStore } from "./store/useAppStore";

export default function App() {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const studioOpen = useAppStore((s) => s.styleStudioOpen);
  const multiBody = useAppStore(isMultiBodyWriting);
  const agentPanelOpen = useAppStore((s) => s.agentPanelOpen) && !multiBody;
  const setAgentPanelOpen = useAppStore((s) => s.setAgentPanelOpen);
  const [promptSignal, setPromptSignal] = useState<{
    nonce: number;
    blockId: string;
  } | null>(null);

  const toast = useAppStore((s) => s.toast);
  const clearToast = useAppStore((s) => s.clearToast);

  useWorkspaceSync();
  useGlobalShortcuts();

  const {
    workbenchRef,
    leftWidth,
    rightWidth,
    leftBounds,
    rightBounds,
    setLeftWidth,
    setRightWidth,
    commitPaneWidths,
    resetLeftWidth,
    resetRightWidth,
  } = useWorkbenchPaneWidths({
    sidebarCollapsed,
    agentPanelOpen,
  });

  const handleFocusPromptForBlock = useCallback(
    (blockId: string) => {
      setAgentPanelOpen(true);
      setPromptSignal({ nonce: Date.now(), blockId });
    },
    [setAgentPanelOpen]
  );

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-[var(--surface-canvas)] text-[#0F172A] antialiased">
      <div className="contents" inert={studioOpen}>
        <TitleBar
          agentPanelOpen={agentPanelOpen}
          onToggleAgentPanel={() => setAgentPanelOpen((prev) => !prev)}
        />

        <div
          ref={workbenchRef}
          className="flex-1 min-h-0 flex overflow-hidden"
        >
          <FileTreeSidebar
            width={leftWidth}
            collapsed={sidebarCollapsed}
            onCollapsedChange={setSidebarCollapsed}
          />
          {!sidebarCollapsed && (
            <PaneResizeHandle
              side="left"
              ariaLabel="调整左侧边栏宽度"
              title="拖拽调整左侧边栏宽度（双击恢复默认）"
              value={leftWidth}
              min={leftBounds.min}
              max={leftBounds.max}
              onChange={setLeftWidth}
              onCommit={commitPaneWidths}
              onReset={resetLeftWidth}
            />
          )}
          {multiBody ? <MultiBodyReader /> : <DocumentCanvas onFocusPromptForBlock={handleFocusPromptForBlock} />}
          <MultiBodyOutput />
          {agentPanelOpen && (
            <>
              <PaneResizeHandle
                side="right"
                ariaLabel="调整右侧 AI 面板宽度"
                title="拖拽调整右侧 AI 面板宽度（双击恢复默认）"
                value={rightWidth}
                min={rightBounds.min}
                max={rightBounds.max}
                onChange={setRightWidth}
                onCommit={commitPaneWidths}
                onReset={resetRightWidth}
              />
              <AgentPanel
                width={rightWidth}
                externalPromptSignal={promptSignal}
              />
            </>
          )}
        </div>
      </div>

      <TemplateStudioOverlay />
      <TemplateUpgradeDiffModal />
      <SaveAsTemplateModal />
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
