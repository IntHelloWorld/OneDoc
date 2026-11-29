import type { RpcEvent } from "./protocol/index.js";

export type RpcEventEmitter = (ev: RpcEvent) => void;

export function emitEvent(ev: RpcEvent): void {
  process.stdout.write(`${JSON.stringify(ev)}\n`);
}
