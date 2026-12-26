import { useState } from "react";
import { FileCheck2 } from "lucide-react";
import { reviewUpgrade } from "../../store/services/multiBodyUpgrade";
import { useAppStore } from "../../store/useAppStore";
import { ModalDialog } from "../common/ModalDialog";

type Plan = Awaited<ReturnType<typeof reviewUpgrade>>;

export function MultiBodyUpgrade({ disabled }: { disabled: boolean }) {
  const [plan, setPlan] = useState<Plan>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const review = plan?.review;

  async function run(action: "review" | "apply" | "cancel") {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      if (action === "review") {
        setPlan(await reviewUpgrade(useAppStore.getState));
      } else if (plan) {
        if (action === "cancel") await plan.cancel();
        else if (!await plan.apply()) return;
        setPlan(undefined);
      }
    } catch (e) {
      setPlan(undefined);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const close = () => {
    if (plan) void run("cancel");
    else setError("");
  };
  return <>
    <button type="button" disabled={busy || disabled} aria-label="检查模板更新"
      title={disabled ? "请先结束编辑并保存文档" : "检查模板更新"}
      onClick={() => void run("review")}
      className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs text-slate-700 hover:bg-slate-100 disabled:text-slate-400">
      <FileCheck2 size={15} />{busy ? "处理中…" : "模板更新"}
    </button>
    {(review || error) && <ModalDialog open onClose={close} closeDisabled={busy}
      closeOnBackdropClick={false} ariaLabel="核对模板版本" size="lg">
      <div className="space-y-4 p-6 text-sm text-slate-800">
        <h2 className="text-base font-semibold">核对模板版本</h2>
        {error && <p role="alert" className="break-words text-amber-800">{error}</p>}
        {review && <>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-3 rounded-lg bg-slate-50 p-4">
            <dt>当前快照</dt>
            <dd>{review.previousName}<code className="block break-all text-xs text-slate-500">{review.key.writingRevision}</code></dd>
            <dt>模板库版本</dt>
            <dd>{review.nextName}<code className="block break-all text-xs text-slate-500">{review.masterRevision}</code></dd>
          </dl>
          <p>{review.previousName === review.nextName ? "重新关联此版本，名称不变。" : "仅更新模板名称。"}
            已核对 {review.writableCount} 处正文、{review.fixedCount} 处固定内容和 {review.fieldCount} 个填写项。</p>
          <p>副本保留已写内容和填写值。原文档会保持打开，随时可继续使用。</p>
        </>}
        <div className="flex justify-end gap-2">
          <button type="button" disabled={busy} onClick={close}
            className="rounded-md px-3 py-2 hover:bg-slate-100">{review ? "取消" : "关闭"}</button>
          {review && <button type="button" disabled={busy || disabled}
            className="rounded-md bg-blue-600 px-3 py-2 font-medium text-white disabled:opacity-50"
            onClick={() => void run("apply")}>另存升级副本</button>}
        </div>
      </div>
    </ModalDialog>}
  </>;
}
