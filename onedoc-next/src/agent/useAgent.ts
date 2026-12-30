import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { wireText } from "../../agent-sidecar/src/json";
import type { Writer } from "../writer/useWriter";
import { type Activity, ToolHost } from "./host";
import { project, writing, type Scope } from "./projection";
import type { Review } from "./review";
import { safeCode, type PiSession } from "./session";
import { problems } from "./PiSettings";

type Reply = Awaited<ReturnType<PiSession["prompt"]>> & {
  instruction: string;
  elapsed: number;
  summary: string;
};

type Proposed = { state: "review"; reply: Reply; review: Review; valid: () => boolean };

type Job =
  | { state: "running"; turns: number }
  | { state: "canceling" }
  | { state: "failed"; message: string }
  | { state: "applied"; serial: number; message: string }
  | { state: "answered"; reply: Reply }
  | Proposed;

export function useAgent(writer: Writer, client: PiSession | null, editing: boolean) {
  const [visible, setVisible] = useState(false);
  const [scope, setScope] = useState<Scope>("selection");
  const [instruction, setInstruction] = useState("");
  const [material, setMaterial] = useState("");
  const [job, setJob] = useState<Job>();
  const [activity, setActivity] = useState<Activity[]>([]);
  const [accepting, setAccepting] = useState<Proposed>();
  const applying = useRef<{ serial: number; review: Review } | null>(null);
  const current = useRef<AbortController | null>(null);
  const proposal = useRef<Proposed | null>(null);
  const { first, last } = writer.selected ?? {};
  const view = useMemo(() => visible && client ? project(writer.doc, scope,
    first !== undefined && last !== undefined ? { first, last } : undefined,
  ) : undefined, [writer.doc, scope, first, last, visible, client]);
  const stamp = [writer.doc.id, writer.history.serial, writer.selectionVersion, first, last, scope, visible, editing].join("/");
  const identity = useRef({ stamp, client, documentId: writer.doc.id });
  const pending = job?.state === "running" || job?.state === "canceling";
  const invalidText = !wireText(instruction, 8192) || !wireText(material, 8192);
  const allowed = !!client && editing && !writer.busy && !pending && !proposal.current &&
    !!instruction.trim() && !invalidText && typeof view === "object";

  function stop() {
    if (!current.current || current.current.signal.aborted) return;
    current.current.abort();
    setJob({ state: "canceling" });
  }

  function reset() {
    proposal.current = null;
    setAccepting(undefined);
    setScope("selection");
    setInstruction("");
    setMaterial("");
    setJob(undefined);
    setActivity([]);
  }

  function expired() {
    reset();
    setJob({ state: "failed", message: "文档、选区或授权已变更，提案已失效。请重新发起请求。" });
  }

  function accept() {
    if (!proposal.current || proposal.current !== job || writer.busy) return;
    // A click can share a React batch with selection, undo or navigation.
    // Wait until those changes are visible before attempting publication.
    setAccepting(proposal.current);
  }

  function chooseScope(next: Scope) {
    if (next !== scope) {
      stop();
      if (proposal.current) expired();
      setScope(next);
    }
  }

  useLayoutEffect(() => {
    const prior = identity.current;
    identity.current = { stamp, client, documentId: writer.doc.id };
    if (applying.current) {
      const { serial, review } = applying.current;
      applying.current = null;
      if (writer.doc !== review.after || writer.history.serial !== serial + 1) return expired();
      reset();
      setJob({ state: "applied", serial: writer.history.serial, message: "已应用全部更改。可一次撤销。" });
      return;
    }
    if (prior.client !== client || prior.documentId !== writer.doc.id) {
      current.current?.abort();
      current.current = null;
      reset();
    } else if (!editing || !visible || prior.stamp !== stamp) {
      stop();
      if (proposal.current) expired();
      else if (job?.state === "applied" && writer.history.serial !== job.serial) setJob(undefined);
    }
  }, [client, writer.doc, stamp, editing, visible, writer.history.serial]);

  useLayoutEffect(() => {
    if (!accepting || accepting !== proposal.current || accepting !== job || applying.current) return;
    const { review, valid } = accepting;
    setAccepting(undefined);
    if (writer.busy) return;
    if (!writer.applyCandidate(review, valid)) return expired();
    applying.current = { serial: writer.history.serial, review };
  }, [accepting, job, writer]);

  useLayoutEffect(() => () => {
    current.current?.abort();
    current.current = null;
    proposal.current = null;
  }, []);

  function toggle() {
    if (visible) stop();
    setVisible(!visible);
  }

  async function run() {
    if (!allowed || !client || typeof view !== "object" || current.current || proposal.current) return;
    const binding = client.binding();
    const ticket = new AbortController();
    const started = performance.now();
    current.current = ticket;
    setJob({ state: "running", turns: 0 });
    setActivity([]);
    const valid = () => !ticket.signal.aborted && !!binding && client.binding() === binding &&
      identity.current.client === client && identity.current.stamp === stamp;
    const active = () => current.current === ticket && valid();
    try {
      if (!active()) throw "STALE";
      const disclosures: Activity[] = [];
      const host = new ToolHost(view, item => {
        if (!active()) return;
        disclosures.push(item);
        // The provider guard has not checked the assembled result for an
        // echoed credential yet. Show locations only until a clean terminal.
        setActivity(history => [...history, { ...item, resultJson: "" }]);
      }, { doc: writer.doc, selected: writer.selected });
      const result = await client.prompt({
        input: { instruction, material, scope },
        active,
        execute: event => host.execute(event.callId, event.name, event.argumentsJson),
        turn: turns => {
          if (!active()) return;
          host.turnEnd();
          setJob({ state: "running", turns });
        },
      }, ticket.signal);
      if (!active() || host.failed) throw "STALE";
      const review = host.finish();
      setActivity(disclosures);
      const reply = { ...result, instruction, summary: view.summary, elapsed: performance.now() - started };
      if (review) {
        proposal.current = { state: "review", reply, review, valid };
        setJob(proposal.current);
      } else setJob({ state: "answered", reply });
      setInstruction("");
      setMaterial("");
    } catch (error) {
      if (current.current === ticket) {
        const message = ticket.signal.aborted ? "请求已停止，未应用更改。已发送的内容无法撤回。" :
          (writing(scope) ? "请求未完成，未应用更改。" : "回答未完成。") + problems[safeCode(error)];
        setJob({ state: "failed", message });
        setScope("selection");
      }
    } finally {
      if (current.current === ticket) current.current = null;
    }
  }

  return {
    visible, toggle, allowed, scope, setScope: chooseScope, instruction, setInstruction, material, setMaterial,
    pending, job, invalidText, activity, view, run, reset, stop, accept, busy: writer.busy,
  };
}

export type AgentState = ReturnType<typeof useAgent>;
