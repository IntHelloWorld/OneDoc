import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { wireText } from "../../agent-sidecar/src/json";
import type { Writer } from "../writer/useWriter";
import { type Activity, ToolHost } from "./host";
import { project, type Scope } from "./projection";
import { safeCode, type PiSession } from "./session";
import { problems } from "./PiSettings";

type Reply = Awaited<ReturnType<PiSession["prompt"]>> & {
  instruction: string;
  elapsed: number;
  summary: string;
};

type Job =
  | { state: "running"; turns: number }
  | { state: "canceling" }
  | { state: "failed"; message: string }
  | { state: "answered"; reply: Reply };

export function useAgent(writer: Writer, client: PiSession | null, editing: boolean) {
  const [visible, setVisible] = useState(false);
  const [scope, setScope] = useState<Scope>("selection");
  const [instruction, setInstruction] = useState("");
  const [material, setMaterial] = useState("");
  const [job, setJob] = useState<Job>();
  const [activity, setActivity] = useState<Activity[]>([]);
  const current = useRef<AbortController | null>(null);
  const { first, last } = writer.selected ?? {};
  const view = useMemo(() => visible && client ? project(writer.doc, scope,
    first !== undefined && last !== undefined ? { first, last } : undefined,
  ) : undefined, [writer.doc, scope, first, last, visible, client]);
  const stamp = [writer.doc.id, writer.history.serial, first, last, scope].join("/");
  const identity = useRef({ stamp, client, documentId: writer.doc.id });
  const pending = job?.state === "running" || job?.state === "canceling";
  const invalidText = !wireText(instruction, 8192) || !wireText(material, 8192);
  const allowed = !!client && editing && !writer.busy && !pending && !!instruction.trim() &&
    !invalidText && typeof view === "object";

  function stop() {
    if (!current.current || current.current.signal.aborted) return;
    current.current.abort();
    setJob({ state: "canceling" });
  }

  function reset() {
    setScope("selection");
    setInstruction("");
    setMaterial("");
    setJob(undefined);
    setActivity([]);
  }

  useLayoutEffect(() => {
    const prior = identity.current;
    identity.current = { stamp, client, documentId: writer.doc.id };
    if (prior.client !== client || prior.documentId !== writer.doc.id) {
      current.current?.abort();
      current.current = null;
      reset();
    } else if (!editing || !visible || prior.stamp !== stamp) {
      stop();
    }
  }, [client, writer.doc.id, stamp, editing, visible]);

  useLayoutEffect(() => () => {
    current.current?.abort();
    current.current = null;
  }, []);

  function toggle() {
    if (visible) stop();
    setVisible(!visible);
  }

  async function run() {
    if (!allowed || !client || typeof view !== "object" || current.current) return;
    const ticket = new AbortController();
    const started = performance.now();
    current.current = ticket;
    setJob({ state: "running", turns: 0 });
    setActivity([]);
    const active = () => current.current === ticket && !ticket.signal.aborted &&
      identity.current.client === client && identity.current.stamp === stamp;
    try {
      const host = new ToolHost(view, item => {
        if (active()) setActivity(history => [...history, item]);
      });
      const result = await client.prompt({
        input: { instruction, material, scope },
        active,
        execute: event => host.execute(event.callId, event.name, event.argumentsJson),
        turn: turns => { if (active()) setJob({ state: "running", turns }); },
      }, ticket.signal);
      if (!active() || host.failed) throw "STALE";
      const reply = { ...result, instruction, summary: view.summary, elapsed: performance.now() - started };
      setJob({ state: "answered", reply });
      setInstruction("");
      setMaterial("");
    } catch (error) {
      if (current.current === ticket) {
        const message = ticket.signal.aborted ? "阅读已停止，未完成回答。已发送的内容无法撤回。" :
          "回答未完成。" + problems[safeCode(error)];
        setJob({ state: "failed", message });
      }
    } finally {
      if (current.current === ticket) current.current = null;
    }
  }

  return {
    visible, toggle, allowed, scope, setScope, instruction, setInstruction, material, setMaterial,
    pending, job, invalidText, activity, view, run, reset, stop,
  };
}

export type AgentState = ReturnType<typeof useAgent>;
