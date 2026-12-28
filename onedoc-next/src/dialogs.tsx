import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { TriangleAlert, X } from "lucide-react";

export function Dialog({ title, onCancel, children, busy = false }: {
  title: string;
  onCancel: () => void;
  children: ReactNode;
  busy?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return <dialog ref={dialog} className="dialog" aria-label={title} onCancel={event => {
    event.preventDefault();
    if (!busy) onCancel();
  }}>
    <div className="dialog-title">
      <h2>{title}</h2>
      <button aria-label="关闭对话框" onClick={onCancel} disabled={busy}><X size={18} /></button>
    </div>
    {children}
  </dialog>;
}

type Choice = { title: string; detail: string; accept: string; proceed: () => void };

export function useConfirmation() {
  const [choice, request] = useState<Choice>();
  const dismiss = () => request(undefined);
  const dialog = choice && <Dialog title={choice.title} onCancel={dismiss}>
    <p>{choice.detail}</p>
    <div className="dialog-actions">
      <button className="secondary" autoFocus onClick={dismiss}>取消</button>
      <button className="danger" data-action="confirm" onClick={() => {
        dismiss();
        choice.proceed();
      }}>{choice.accept}</button>
    </div>
  </Dialog>;
  return { request, dialog };
}

export function reasonText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : "操作失败，请重试。";
}

export function CloseGuard({ dirty, busy }: { dirty: string[]; busy: boolean }) {
  const [message, setMessage] = useState("");
  const { request, dialog } = useConfirmation();
  const latest = useRef({ dirty, busy });
  useLayoutEffect(() => { latest.current = { dirty, busy }; }, [dirty, busy]);
  useEffect(() => {
    const desktop = getCurrentWindow();
    const listener = desktop.onCloseRequested(event => {
      const current = latest.current;
      if (current.busy) {
        event.preventDefault();
        setMessage("正在处理本地文件，请完成后再关闭。");
      } else if (current.dirty.length) {
        event.preventDefault();
        request({
          title: "有未保存的修改",
          detail: current.dirty.join("、") + "尚未保存，关闭后将丢失这些改动。",
          accept: "放弃并退出",
          proceed: () => void desktop.destroy().catch(e => setMessage(reasonText(e))),
        });
      }
    });
    listener.catch(e => setMessage("无法监听窗口关闭事件，退出前请先保存。" + reasonText(e)));
    return () => { void listener.then(remove => remove(), e => console.error("Close guard failed", e)); };
  }, [request]);
  return <>
    {message && <Dialog title="暂时无法关闭" onCancel={() => setMessage("")}>
      <p role="alert"><TriangleAlert size={16} /> {message}</p>
      <div className="dialog-actions"><button className="primary" onClick={() => setMessage("")}>知道了</button></div>
    </Dialog>}
    {dialog}
  </>;
}
