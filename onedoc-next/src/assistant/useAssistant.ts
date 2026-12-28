import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Writer } from "../writer/useWriter";
import type { Aim } from "./proposals";
import { ask, cancel, messages, prepareReview, scopeFor, type Provider, type Scope } from "./request";

type Ticket = { id: string; stamp: string; scope: Scope };
type Job = Ticket & (
  | { state: "pending" }
  | { state: "review"; proposal: ReturnType<typeof prepareReview> }
);
type Notice = { message: string; error: boolean };

export function useAssistant(writer: Writer) {
  const [provider, configure] = useState<Provider>();
  const [visible, setVisible] = useState(false);
  const [mode, setMode] = useState<Aim>("draft");
  const [instruction, setInstruction] = useState("");
  const [source, setSource] = useState("");
  const [notice, setNotice] = useState<Notice>();
  const [job, setJob] = useState<Job>();
  const current = useRef<Job | undefined>(undefined);
  const previousDocument = useRef(writer.doc.id);
  const previousProvider = useRef(provider);
  const { first, last } = writer.selected ?? {};
  // Undo increments serial even when it restores the original object.
  const stamp = [writer.doc.id, writer.history.serial, first, last].join("/");
  const scope = useMemo(() => scopeFor(mode, writer.doc.blocks,
    first !== undefined && last !== undefined ? { first, last } : undefined,
  ), [mode, writer.doc.blocks, first, last]);
  const input = useMemo(() => typeof scope === "string" ? undefined : messages(scope, instruction, source),
    [scope, instruction, source]);

  function release() {
    const prior = current.current;
    current.current = undefined;
    setJob(undefined);
    return prior;
  }

  function discard(message: string, error = false) {
    const prior = release();
    const update = { message, error };
    setNotice(update);
    if (prior?.state === "pending") {
      // The native ticket may already be complete even while its reply is still in transit.
      const report = (message: string, error: boolean) => setNotice(n => n === update ? { message, error } : n);
      void cancel(prior.id).then(ack => {
        if (!ack && message && !error) report("请求已经结束，已忽略结果，正文未变。", false);
      }, () => report("已忽略结果，未能确认模型请求已停止。", true));
    }
  }

  useLayoutEffect(() => {
    const switched = previousDocument.current !== writer.doc.id;
    const reconnected = previousProvider.current !== provider;
    previousDocument.current = writer.doc.id;
    previousProvider.current = provider;
    if (switched || reconnected) {
      discard("");
      if (switched || !provider) {
        setInstruction("");
        setSource("");
        setMode("draft");
      }
    } else if (current.current && current.current.stamp !== stamp) {
      discard("文档或选区已变化，原提案已失效。请重新生成。", true);
    }
  }, [stamp, writer.doc.id, provider]);

  useLayoutEffect(() => () => {
    const active = current.current;
    current.current = undefined;
    if (active?.state === "pending") void cancel(active.id).catch(() => {
      console.warn("无法在关闭前确认模型请求已停止。");
    });
  }, []);

  const oversize = input && new TextEncoder().encode(input.user).byteLength > 512 * 1024;
  const allowed = !!provider && !job && !writer.busy && !!instruction.trim() && !!input && !oversize;
  function fail(ticket: Ticket, message: string) {
    if (current.current !== ticket) return;
    release();
    setNotice({ message, error: true });
  }

  async function generate() {
    if (!allowed || !provider || typeof scope === "string" || !input || current.current) return;
    const key = provider.apiKey;
    if (key && [input.user, input.system].some(s => s.includes(key))) {
      setNotice({ message: "写作内容中包含模型密钥，请先移除。", error: true });
      return;
    }
    const request: Job = { id: crypto.randomUUID(), stamp, scope, state: "pending" };
    current.current = request;
    setJob(request);
    setNotice(undefined);
    let raw: string;
    try {
      raw = await ask(request.id, provider, input);
    } catch (error) {
      // ask maps provider and IPC errors to local troubleshooting messages.
      fail(request, error instanceof Error ? error.message : "请求失败，请检查模型。");
      return;
    }
    if (current.current !== request) return;
    try {
      const proposal = prepareReview(raw, scope, writer.doc, provider.apiKey);
      const review: Job = { ...request, state: "review", proposal };
      current.current = review;
      setJob(review);
    } catch {
      fail(request, "提案结构、编号或修改范围不符合要求，正文未变。请调整要求后重试。");
    }
  }

  function accept() {
    if (writer.busy || job?.state !== "review" || current.current !== job) return;
    if (job.stamp !== stamp) {
      discard("提案已过期，请重新生成。", true);
      return;
    }
    if (writer.applyReviewed(job.scope.at, job.scope.remove, job.proposal.changes)) {
      release();
      setInstruction("");
      setSource("");
      setMode("continue");
      setNotice({ message: "已应用提案，可撤销本次修改。", error: false });
    }
  }

  function toggle() {
    if (visible && current.current?.state === "pending") discard("请求已取消。");
    setVisible(!visible);
  }

  return {
    provider, configure, visible, toggle,
    instruction, setInstruction, source, setSource,
    mode, changeMode: (aim: Aim) => { setMode(aim); setNotice(undefined); },
    scope, input, oversize, job, notice, allowed, generate, accept,
    reject: () => discard(job?.state === "pending" ? "已取消请求，正文未变。" : "已放弃提案，正文未变。"),
  };
}

export type Assistant = ReturnType<typeof useAssistant>;
