import { useCallback, useEffect, useRef, useState } from "react";
import { Cable, CircleCheck, Power, Search, Square, Unplug } from "lucide-react";
import type { PiCode } from "../../agent-sidecar/src/protocol";
import { PiSession, readProfile, safeCode, type Profile } from "./session";
import "./pi.css";

export const problems: Record<PiCode, string> = {
  NO_KEY: "找不到有效的 OPENAI_API_KEY。请用可信的启动程序为该服务提供密钥后重启。",
  PROFILE: "请在启动应用前设置获准的 HTTPS 基础地址（含版本路径）和模型。",
  NODE: "找不到可用的 Node.js。请安装 Node.js 22.19 或更高版本后重启。",
  ENTRY: "未找到 Pi 运行文件。请检查应用随附的 agent-sidecar 文件夹。",
  EXIT: "Pi 进程已退出。请重新测试连接。",
  PROTOCOL: "Pi 返回的数据不符合要求。请检查应用和组件版本。",
  BUSY: "Pi 正在处理其他请求，请稍后重试。",
  STALE: "连接已变更，请重新测试。",
  TIMEOUT: "等待响应超时，请检查网络后重试。",
  NETWORK: "无法访问服务，请检查网络和 HTTPS 配置。",
  DENIED: "服务拒绝了请求，请检查密钥和模型权限。",
  LIMIT: "已达到请求限制，请缩小范围或缩短提问和材料后重试。",
  ECHO: "服务返回了敏感信息，已阻止显示并断开连接。",
  PROVIDER: "未收到完整的有效回复。请检查基础地址、模型和流式响应支持。",
};

type View = {
  phase: "idle" | "reading" | "ready" | "checking" | "canceling" | "online" | "closing" | "canceled";
  profile?: Profile;
  issue?: PiCode;
};

export function usePiConnection() {
  const [view, setView] = useState<View>({ phase: "idle" });
  const session = useRef<PiSession | null>(null);
  const checking = useRef<AbortController | null>(null);

  useEffect(() => () => {
    if (checking.current) checking.current.abort();
    else if (session.current) void session.current.close().catch(() => setView({ phase: "idle", issue: "EXIT" }));
  }, []);

  async function read() {
    if (view.phase !== "idle") return;
    setView({ phase: "reading" });
    try {
      const profile = await readProfile();
      setView({ phase: "ready", profile });
    } catch (error) {
      setView({ phase: "idle", issue: safeCode(error) });
    }
  }

  async function close(next: View) {
    const active = session.current;
    if (!active) return;
    setView({ phase: "closing", profile: view.profile });
    try {
      await active.close();
    } catch (error) {
      next = { phase: "idle", issue: safeCode(error) };
    }
    session.current = null;
    setView(next);
  }

  async function check() {
    const { profile } = view;
    if (!profile || session.current) return;
    const ticket = new AbortController();
    const active = new PiSession(issue => {
      if (session.current === active && !checking.current) void close({ phase: "ready", profile, issue });
    });
    session.current = active;
    checking.current = ticket;
    setView({ phase: "checking", profile });
    let issue: PiCode | undefined;
    try {
      await active.start(profile, ticket.signal);
      await active.check(ticket.signal);
      issue = active.issue;
    } catch (error) {
      issue = safeCode(error);
    }
    checking.current = null;
    if (ticket.signal.aborted) await close({ phase: "canceled", profile });
    else if (issue) await close(issue === "PROFILE" ? { phase: "idle", issue } : { phase: "ready", profile, issue });
    else setView({ phase: "online", profile });
  }

  const cancel = useCallback(() => {
    if (!checking.current || checking.current.signal.aborted) return;
    checking.current.abort();
    setView(previous => ({ ...previous, phase: "canceling" }));
  }, []);

  const client = view.phase === "online" ? session.current : null;
  return { view, client, read, check, cancel, disconnect: () => close({ phase: "idle" }) };
}

const labels = {
  idle: "未连接", reading: "读取中", ready: "待测试", checking: "正在测试",
  canceling: "正在取消", online: "测试通过", closing: "正在断开", canceled: "已取消",
};

export function PiSettings({ connection }: { connection: ReturnType<typeof usePiConnection> }) {
  const { view: { phase, issue, profile }, read, check, cancel, disconnect } = connection;
  const online = phase === "online";
  const busy = phase === "checking" || phase === "canceling";
  useEffect(() => cancel, [cancel]);

  return <section className="details pi-settings" aria-label="Pi Agent 连接">
    <div className="eyebrow"><Cable size={17} />Pi Agent
      <span role="status" className={"tag" + (online ? " connected" : "")}>
        {online && <CircleCheck size={14} />}{labels[phase]}
      </span>
    </div>
    <h1>{profile?.model ?? "检查智能体连接"}</h1>
    {profile ? <>
      <p className="pi-destination">{profile.baseUrl}</p>
      <p>测试只发送一条固定消息，要求模型回复 OK。不会发送文档或调用工具。</p>
    </> : <p>从本机读取已配置的服务地址和模型，确认后再测试。密钥由本机进程管理。</p>}
    {issue && <div className="issue" role="alert">{problems[issue]}</div>}
    {online ? <button className="secondary" data-action="pi-disconnect" onClick={disconnect}>
      <Power size={16} />断开连接
    </button> : busy ? <button className="secondary" data-action="pi-cancel" disabled={phase === "canceling"} onClick={cancel}>
      <Square size={14} />取消测试
    </button> : profile ? <button className="primary" data-action="pi-check" disabled={phase === "closing"} onClick={check}>
      <Unplug size={16} />测试连接
    </button> : <button className="secondary" data-action="pi-profile" disabled={phase !== "idle"} onClick={read}>
      <Search size={16} />读取本机配置
    </button>}
  </section>;
}
