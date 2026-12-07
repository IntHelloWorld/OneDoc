import { useEffect, useState } from "react";
import { AlertTriangle, FileText, Loader2, Save, X } from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import {
  UI_BTN_COBALT_CLS,
  UI_BTN_DANGER_CLS,
  UI_BTN_GHOST_CLS,
} from "./common/FormControls";
import { ModalDialog } from "./common/ModalDialog";

export function UnsavedChangesModal() {
  const pendingSwitchNode = useAppStore((s) => s.pendingSwitchNode);
  const pendingCreateFromTemplate = useAppStore(
    (s) => s.pendingCreateFromTemplate
  );
  const activeFileName = useAppStore((s) => s.activeFileName);
  const odCorruptError = useAppStore((s) => s.odCorruptError);
  const confirmSwitchFile = useAppStore((s) => s.confirmSwitchFile);
  const confirmCreateFromTemplate = useAppStore(
    (s) => s.confirmCreateFromTemplate
  );
  const [busy, setBusy] = useState(false);

  const activeRequest = pendingSwitchNode
    ? ({ kind: "switch", node: pendingSwitchNode } as const)
    : pendingCreateFromTemplate
    ? ({ kind: "create_od", pending: pendingCreateFromTemplate } as const)
    : null;

  useEffect(() => {
    setBusy(false);
  }, [pendingSwitchNode, pendingCreateFromTemplate]);

  if (!activeRequest) return null;

  const targetDisplayName =
    activeRequest.kind === "switch"
      ? activeRequest.node.name
      : `${activeRequest.pending.docBaseName}.od`;

  const handleAction = async (action: "save" | "discard" | "cancel") => {
    if (busy) return;
    setBusy(true);
    try {
      if (activeRequest.kind === "switch") {
        await confirmSwitchFile(action);
      } else {
        await confirmCreateFromTemplate(action);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalDialog
      open={Boolean(activeRequest)}
      onClose={() => void handleAction("cancel")}
      layer="confirm"
      closeDisabled={busy}
      ariaLabelledBy="unsaved-modal-title"
      panelClassName="w-full max-w-md onedoc-modal-shadow"
    >
      <div className="px-5 py-4 border-b border-[rgba(15,23,42,0.06)] flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-9 h-9 rounded-lg bg-[#FEF3C7] border border-[#FDE68A] text-[#B45309] flex items-center justify-center shrink-0 mt-0.5">
            <AlertTriangle className="w-4 h-4" strokeWidth={1.5} />
          </div>
          <div className="min-w-0">
            <h2
              id="unsaved-modal-title"
              className="text-sm font-semibold text-[#0F172A] tracking-tight"
            >
              {odCorruptError ? "当前文档存在异常或未保存修改" : "当前文档有未保存修改"}
            </h2>
            <p className="text-xs text-[#475569] mt-1 leading-relaxed">
              {activeRequest.kind === "switch"
                ? "切换文件前是否保存对当前文档的更改？"
                : "新建并切换到基于该模板的 .od 文档前，是否保存当前文档？"}
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={() => void handleAction("cancel")}
          aria-label="关闭"
          className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] disabled:opacity-40 transition-colors cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" strokeWidth={1.5} />
        </button>
      </div>

      <div className="px-5 py-4 bg-[#FAFBFC] space-y-2.5 text-xs">
        <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-white border border-[rgba(15,23,42,0.06)]">
          <FileText className="w-3.5 h-3.5 text-[#B45309] shrink-0" strokeWidth={1.5} />
          <span className="text-[#64748B] shrink-0">当前文档：</span>
          <span
            className="font-medium text-[#0F172A] truncate"
            title={activeFileName}
          >
            {activeFileName}
          </span>
        </div>
        <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-white border border-[rgba(15,23,42,0.06)]">
          <FileText className="w-3.5 h-3.5 text-[#2563EB] shrink-0" strokeWidth={1.5} />
          <span className="text-[#64748B] shrink-0">
            {activeRequest.kind === "switch" ? "即将打开：" : "即将新建："}
          </span>
          <span
            className="font-medium text-[#0F172A] truncate"
            title={targetDisplayName}
          >
            {targetDisplayName}
          </span>
        </div>
      </div>

      <div className="px-5 py-3.5 border-t border-[rgba(15,23,42,0.06)] bg-white flex items-center justify-end gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleAction("cancel")}
          className={UI_BTN_GHOST_CLS}
        >
          取消
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleAction("discard")}
          className={UI_BTN_DANGER_CLS}
        >
          放弃修改
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleAction("save")}
          className={UI_BTN_COBALT_CLS}
        >
          {busy ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
          ) : (
            <Save className="w-3.5 h-3.5" strokeWidth={1.5} />
          )}
          <span>
            {activeRequest.kind === "switch" ? "保存并切换" : "保存并新建"}
          </span>
        </button>
      </div>
    </ModalDialog>
  );
}
