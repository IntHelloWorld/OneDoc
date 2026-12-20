import { useLayoutEffect, useRef, type RefObject } from "react";
import { AlertTriangle, X } from "lucide-react";
import {
  UI_BTN_DANGER_CLS,
  UI_BTN_SECONDARY_CLS,
} from "../common/FormControls";
import { ModalDialog } from "../common/ModalDialog";

/** Keep the non-destructive action first for keyboard users, then return to the
 * invoking control if it is still present after the dialog closes. */
export function useStudioConfirmationFocus(open: boolean, alternative?: RefObject<HTMLButtonElement | null>) {
  const cancel = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const trigger = document.activeElement;
    cancel.current?.focus();
    return () => {
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
      else alternative?.current?.focus();
    };
  }, [open, alternative]);
  return cancel;
}

export interface StudioUnsavedExitDialogProps {
  open: boolean;
  switching?: "template" | "reference" | "window";
  onContinueEditing: () => void;
  onDiscardAndExit: () => void;
}

export function StudioUnsavedExitDialog({
  open,
  switching,
  onContinueEditing,
  onDiscardAndExit,
}: StudioUnsavedExitDialogProps) {
  const cancelRef = useStudioConfirmationFocus(open);
  if (!open) return null;

  return (
    <ModalDialog
      open
      onClose={onContinueEditing}
      layer="confirm"
      size="md"
      ariaLabelledBy="studio-unsaved-exit-title"
      panelClassName="w-full max-w-md onedoc-modal-shadow"
    >
      <div className="px-5 py-4 border-b border-[rgba(15,23,42,0.06)] flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-9 h-9 rounded-lg bg-[#FEF3C7] border border-[#FDE68A] text-[#B45309] flex items-center justify-center shrink-0 mt-0.5">
            <AlertTriangle className="w-4 h-4" strokeWidth={1.5} />
          </div>
          <div className="min-w-0">
            <h2
              id="studio-unsaved-exit-title"
              className="text-sm font-semibold text-[#0F172A] tracking-tight"
            >
              模板草稿有未保存修改
            </h2>
            <p className="text-xs text-[#475569] mt-1 leading-relaxed">
              {switching === "window" ? "关闭 OneDoc 将丢弃本次模板草稿的未保存修改。"
                : switching === "reference"
                ? "更改参考范文会清除当前范文的正文范围、排除项和填写项调整。手动设置的样式会保留。"
                : switching === "template"
                  ? "切换后将放弃当前草稿的修改。工作区文档会保持原样。"
                  : "现在返回工作区将丢弃模板工作室中的未提交调整，不会改动工作区现有文档。"}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onContinueEditing}
          aria-label="关闭未保存退出确认"
          className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] transition-colors cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" strokeWidth={1.5} />
        </button>
      </div>

      <div className="px-5 py-3.5 bg-[#FAFBFC] flex items-center justify-end gap-2">
        <button
          type="button"
          ref={cancelRef}
          onClick={onContinueEditing}
          className={UI_BTN_SECONDARY_CLS}
        >
          继续编辑
        </button>
        <button
          type="button"
          onClick={onDiscardAndExit}
          className={UI_BTN_DANGER_CLS}
        >
          {switching === "window" ? "放弃修改并关闭窗口"
            : switching === "reference" ? "继续更改参考范文"
            : switching === "template" ? "放弃修改并切换" : "放弃修改并返回工作区"}
        </button>
      </div>
    </ModalDialog>
  );
}
