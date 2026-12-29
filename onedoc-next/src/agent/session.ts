import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  approvedBase, isInstanceId, isPiCode, isRecord, MODEL, parsePiEvent, type PiCode, type PiCommand, type PiEvent,
} from "../../agent-sidecar/src/protocol";

export type Profile = { baseUrl: string; model: string };
type Terminal = Extract<PiEvent, { type: "agent_end" }>;
type Pending = { command: PiCommand; accept: () => void; reject: (code: PiCode) => void };
type Flight = {
  runId: string;
  acknowledged: boolean;
  ended: boolean;
  resolve: (end: Terminal) => void;
  reject: (code: PiCode) => void;
};

export function safeCode(reason: unknown): PiCode {
  return isPiCode(reason) ? reason : "PROTOCOL";
}

// Native requests cannot be withdrawn once submitted. Return control promptly,
// but let the operation reap any listener or process delivered after cancellation.
async function bounded<T>(work: (signal: AbortSignal) => Promise<T>, cancel?: AbortSignal): Promise<T> {
  if (cancel?.aborted) throw "EXIT";
  const lifetime = new AbortController();
  const stop = () => lifetime.abort("EXIT");
  cancel?.addEventListener("abort", stop, { once: true });
  const timer = setTimeout(() => lifetime.abort("TIMEOUT"), 10_000);
  try {
    const expired = new Promise<never>((_, reject) => {
      lifetime.signal.addEventListener("abort", () => reject(lifetime.signal.reason), { once: true });
    });
    return await Promise.race([expired, work(lifetime.signal)]);
  } finally {
    clearTimeout(timer);
    cancel?.removeEventListener("abort", stop);
  }
}

export async function readProfile(): Promise<Profile> {
  const value = await bounded(() => invoke<unknown>("pi_profile", {}));
  if (!isRecord(value) || Object.keys(value).length !== 2 ||
    typeof value.baseUrl !== "string" || !approvedBase(value.baseUrl) || value.model !== MODEL) throw "PROFILE";
  return { model: value.model, baseUrl: value.baseUrl };
}

// One subscription pair per native process. A delivered command still needs its
// own acknowledgement, and an acknowledged check still needs a terminal event.
export class PiSession {
  private instanceId?: string;
  private readonly revision = Date.now();
  private readonly listeners: UnlistenFn[] = [];
  private readonly pending = new Map<string, Pending>();
  private flight?: Flight;
  private failure?: PiCode;
  private readonly earlyExits = new Set<string>();
  private closed = false;
  private static starting = false;

  get issue() { return this.failure; }

  constructor(private readonly lost: (code: PiCode) => void) {}

  private fail(code: PiCode) {
    if (this.failure || this.closed) return;
    this.failure = code;
    for (const entry of this.pending.values()) entry.reject(code);
    this.flight?.reject(code);
    this.lost(code);
  }

  private receive(value: unknown) {
    if (this.closed || this.failure || !this.instanceId) return;
    if (isRecord(value) && isInstanceId(value.instanceId) && value.instanceId !== this.instanceId) return;
    let event: PiEvent;
    try {
      event = parsePiEvent(value);
    } catch {
      return this.fail("PROTOCOL");
    }
    if (event.type === "agent_end") {
      const flight = this.flight;
      if (!flight || flight.runId !== event.runId) return;
      if (!flight.acknowledged || flight.ended || event.revision !== this.revision) return this.fail("PROTOCOL");
      flight.ended = true;
      flight.resolve(event);
      return;
    }
    const request = this.pending.get(event.requestId);
    if (!request) return;
    if (event.type === "error") return request.reject(event.code);
    const command = request.command;
    if (event.command !== command.type || event.revision !== command.revision ||
      (command.type !== "configure" && (event.command === "configure" || command.runId !== event.runId))) {
      return this.fail("PROTOCOL");
    }
    if (command.type === "check" && this.flight) this.flight.acknowledged = true;
    request.accept();
  }

  async start(profile: Profile, signal: AbortSignal) {
    await bounded(async lifetime => {
      await this.subscribe(lifetime);
      if (lifetime.aborted || this.closed) return;
      // An idempotent pi_start may otherwise hand a retry the very instance
      // that a previous, canceled launch is still responsible for stopping.
      if (PiSession.starting) throw "BUSY";
      PiSession.starting = true;
      try {
        const started = await invoke<unknown>("pi_start", {});
        if (!isRecord(started) || !isInstanceId(started.instanceId)) throw "PROTOCOL";
        if (lifetime.aborted || this.closed) {
          await invoke("pi_stop", { instanceId: started.instanceId });
          return;
        }
        this.instanceId = started.instanceId;
        if (this.earlyExits.has(started.instanceId)) throw "EXIT";
        this.earlyExits.clear();
        if (Object.keys(started).length !== 3 || started.baseUrl !== profile.baseUrl ||
          started.model !== profile.model) throw "PROFILE";
      } finally {
        PiSession.starting = false;
      }
      await this.send({ type: "configure" });
    }, signal);
  }

  private async subscribe(lifetime: AbortSignal) {
    const offExit = await listen("next-pi-exit", ({ payload }) => {
      if (!isRecord(payload) || !isInstanceId(payload.instanceId)) return this.fail("PROTOCOL");
      if (!this.instanceId) this.earlyExits.add(payload.instanceId);
      else if (payload.instanceId === this.instanceId) this.fail(safeCode(payload.code));
    });
    if (lifetime.aborted || this.closed) return offExit();
    this.listeners.push(offExit);
    const offEvent = await listen("next-pi-event", ({ payload }) => this.receive(payload));
    if (lifetime.aborted || this.closed) return offEvent();
    this.listeners.push(offEvent);
  }

  private send(body: { type: "configure" } | { type: "check" | "abort"; runId: string }): Promise<void> {
    if (this.failure || this.closed || !this.instanceId) return Promise.reject(this.failure ?? "EXIT");
    const instanceId = this.instanceId;
    const requestId = crypto.randomUUID();
    const command: PiCommand = { ...body, instanceId, requestId, revision: this.revision };
    return new Promise((resolve, reject) => {
      let received = false;
      let delivered = false;
      const finish = (code?: PiCode) => {
        if (!this.pending.delete(requestId)) return;
        clearTimeout(timer);
        if (code) reject(code);
        else resolve();
      };
      const timer = setTimeout(() => finish("TIMEOUT"), 10_000);
      this.pending.set(requestId, {
        command, reject: finish,
        accept: () => {
          if (received) return this.fail("PROTOCOL");
          received = true;
          if (delivered) finish();
        },
      });
      invoke("pi_send", { instanceId, command: JSON.stringify(command) }).then(() => {
        delivered = true;
        if (received) finish();
      }, reason => finish(safeCode(reason)));
    });
  }

  async check(signal: AbortSignal) {
    if (signal.aborted) return;
    if (this.flight) throw "BUSY";
    const runId = crypto.randomUUID();
    const terminal = new Promise<Terminal>((resolve, reject) => {
      this.flight = { runId, acknowledged: false, ended: false, resolve, reject };
    });
    const timeout = setTimeout(() => this.fail("TIMEOUT"), 50_000);
    let abortTimer: ReturnType<typeof setTimeout> | undefined;
    let abort: Promise<void> | undefined;
    const accepted = this.send({ type: "check", runId });
    const cancel = () => {
      abortTimer = setTimeout(() => this.fail("TIMEOUT"), 3_000);
      abort = accepted.then(async () => {
        if (!this.flight?.ended) await this.send({ type: "abort", runId });
      }).catch(reason => this.fail(safeCode(reason)));
    };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const [, end] = await Promise.all([accepted, terminal]);
      if (abort) await abort;
      if (this.failure) throw this.failure;
      if (end.stopReason !== "stop" || end.hadToolError) throw end.code ?? "PROVIDER";
    } finally {
      signal.removeEventListener("abort", cancel);
      clearTimeout(timeout);
      clearTimeout(abortTimer);
      this.flight = undefined;
    }
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    for (const entry of this.pending.values()) entry.reject("EXIT");
    this.flight?.reject("EXIT");
    await bounded(async () => {
      const cleanup = this.listeners.splice(0).map(async unlisten => unlisten());
      if (this.instanceId) cleanup.push(invoke<void>("pi_stop", { instanceId: this.instanceId }));
      await Promise.all(cleanup);
    });
  }
}
