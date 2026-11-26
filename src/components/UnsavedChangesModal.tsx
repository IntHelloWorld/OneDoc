import { useEffect, useState } from "react";
import { AlertTriangle, FileText, Loader2, Save, X } from "lucide-react";
import { useAppStore } from "../store/useAppStore";

export function UnsavedChangesModal() {
  const pendingSwitchNode = useAppStore((s) => s.pendingSwitchNode);
  const activeFileName = useAppStore((s) => s.activeFileName);
  const confirmSwitchFile = useAppStore((s) => s.confirmSwitchFile);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setBusy(false);
  }, [pendingSwitchNode]);

  useEffect(() => {
    if (!pendingSwitchNode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        e.preventDefault();
        void confirmSwitchFile("cancel");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pendingSwitchNode, busy, confirmSwitchFile]);

  if (!pendingSwitchNode) return null;

  const handleAction = async (action: "save" | "discard" | "cancel") => {
    if (busy) return;
    setBusy(true);
    try {
      await confirmSwitchFile(action);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      onClick={() => void handleAction("cancel")}
      className="fixed inset-0 z-50 bg-zinc-950/35 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="unsaved-modal-title"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md bg-white rounded-2xl border border-zinc-200/85 shadow-[0_24px_64px_-16px_rgba(15,23,42,0.2)] overflow-hidden animate-float-in"
      >
        <div className="px-5 py-4 border-b border-zinc-200/75 flex items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-amber-50 border border-amber-200/80 text-amber-600 flex items-center justify-center shrink-0 mt-0.5">
              <AlertTriangle className="w-4.5 h-4.5" />
            </div>
            <div className="min-w-0">
              <h2
                id="unsaved-modal-title"
                className="text-sm font-semibold text-zinc-900 tracking-tight"
              >
                当前文档有未保存修改
              </h2>
              <p className="text-xs text-zinc-500 mt-1 leading-relaxed">
                切换文件前是否保存对当前文档的更改？
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleAction("cancel")}
            aria-label="关闭"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-900 hover:bg-zinc-100 disabled:opacity-40 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 py-4 bg-[#FAFAFB] space-y-2.5 text-xs">
          <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-white border border-zinc-200/80">
            <FileText className="w-3.5 h-3.5 text-amber-500 shrink-0" />
            <span className="text-zinc-500 shrink-0">当前文档：</span>
            <span
              className="font-medium text-zinc-900 truncate"
              title={activeFileName}
            >
              {activeFileName}
            </span>
          </div>
          <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-white border border-zinc-200/80">
            <FileText className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
            <span className="text-zinc-500 shrink-0">即将打开：</span>
            <span
              className="font-medium text-zinc-900 truncate"
              title={pendingSwitchNode.name}
            >
              {pendingSwitchNode.name}
            </span>
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-zinc-200/75 bg-white flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleAction("cancel")}
            className="px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 disabled:opacity-40 transition-colors cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleAction("discard")}
            className="px-3 py-1.5 rounded-lg text-xs font-medium text-rose-600 bg-rose-50/80 hover:bg-rose-100 border border-rose-200/75 disabled:opacity-40 transition-colors cursor-pointer"
          >
            放弃修改
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleAction("save")}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 text-white disabled:opacity-50 transition-colors shadow-2xs cursor-pointer"
          >
            {busy ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Save className="w-3.5 h-3.5" />
            )}
            <span>保存并切换</span>
          </button>
        </div>
      </div>
    </div>
  );
}
