import { useLayoutEffect, useRef, useState } from "react";
import { ArrowUpRight, Bot, ChevronRight, CircleCheck, LoaderCircle, Send, Settings, Square, X } from "lucide-react";
import type { ToolName } from "../../agent-sidecar/src/tools";
import { blockName } from "../writer/changes";
import type { PiCode } from "../../agent-sidecar/src/protocol";
import { problems } from "./PiSettings";
import type { Activity } from "./host";
import { authored, type Projection } from "./projection";
import type { Profile } from "./session";
import type { AgentState } from "./useAgent";

const operations: Record<ToolName, string> = { get_outline: "查看大纲", read_blocks: "阅读正文", search: "搜索文字" };

function Access({ view }: { view: Projection }) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(0);
  const from = page * 8;
  return <div className="assistant-scope">
    <strong>{view.summary}</strong>
    <p>按需读取，排除图片、图注和样式。仅回答问题，不会修改文档。</p>
    <details onToggle={e => setOpen(e.currentTarget.open)}>
      <summary><ChevronRight size={14} />查看可读内容</summary>
      {open && <div className="pi-projection">
        {view.entries.slice(from, from + 8).map(({ block, index, handle }) => <section key={handle}>
          <b>第 {index + 1} 块 · {blockName(block)} · {handle}</b>
          <pre>{JSON.stringify(authored(block))}</pre>
        </section>)}
        {view.entries.length > 8 && <div className="pi-pager">
          <button disabled={!page} onClick={() => setPage(page - 1)}>上一页</button>
          <span>{page + 1} / {Math.ceil(view.entries.length / 8)}</span>
          <button disabled={from + 8 >= view.entries.length} onClick={() => setPage(page + 1)}>下一页</button>
        </div>}
      </div>}
    </details>
  </div>;
}

function ActivityList({ items }: { items: Activity[] }) {
  if (!items.length) return null;
  return <div className="pi-activity" aria-label="工具记录">
    <strong>工具记录</strong><span>{items.length} 次</span>
    {items.map(({ name, locations, resultJson, isError }, index) =>
      <details key={index} data-tool={name}>
        <summary>
          <ChevronRight size={14} />{operations[name]}
          <span className={isError ? "issue" : ""}>{isError ? "已拒绝" :
            locations.length ? "第 " + locations.join("、") + " 块" : "无结果"}</span>
        </summary>
        <pre>{resultJson}</pre>
      </details>,
    )}
  </div>;
}

function ScopeChoice({ state: a }: { state: AgentState }) {
  return <div className="display-mode assistant-modes" aria-label="阅读范围">
      <button data-action="scope-selection" aria-pressed={a.scope === "selection"}
        onClick={() => a.setScope("selection")}>仅选区</button>
      <button data-action="scope-document" aria-pressed={a.scope === "document"}
        onClick={() => a.setScope("document")}>当前文档</button>
  </div>;
}

function Request({ state: a }: { state: AgentState }) {
  return <>
    <ScopeChoice state={a} />
    {typeof a.view === "string" ? <p className="assistant-scope">{a.view}</p> :
      a.view && <Access view={a.view} key={a.view.summary} />}
    <label className="dialog-field">向 Agent 提问
      <textarea rows={3} autoComplete="off" aria-label="向 Agent 提问" value={a.instruction}
        onChange={e => a.setInstruction(e.target.value)} placeholder="例如，支付模块的通过率与结论一致吗？" />
    </label>
    <label className="dialog-field">参考材料（可选）
      <textarea rows={3} autoComplete="off" aria-label="Agent 参考材料" value={a.material}
        onChange={e => a.setMaterial(e.target.value)} placeholder="输入可发送给模型的补充文字" />
    </label>
    {a.invalidText && <p className="issue">每个输入框最多 8 KiB，请缩短内容并移除无效字符。</p>}
    <p className="pi-note">每次提问都会开启新会话。停止后，已发出的内容无法撤回。</p>
  </>;
}

export function AgentButton({ state, toggle }: { state: AgentState; toggle: () => void }) {
  return <button data-action="agent" className="assistant-toggle pi-trigger" onClick={toggle} aria-pressed={state.visible}>
    <Bot size={16} />Agent
  </button>;
}

export function AgentPanel({ state: a, profile, issue, settings }: {
  state: AgentState; profile?: Profile; issue?: PiCode; settings: () => void;
}) {
  const job = a.job;
  const scroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [job?.state]);
  if (!a.visible) return null;
  return <aside className="assistant pi-panel" aria-label="Pi Agent" data-phase={job?.state ?? "input"}>
    <div className="assistant-heading">
      <Bot size={18} /><h2>Pi Agent <span className="tag">只读</span></h2>
      <button aria-label="Agent 设置" onClick={settings}><Settings size={16} /></button>
      <button aria-label="收起 Agent" onClick={a.toggle}><X size={17} /></button>
    </div>
    {!profile ? <div className="assistant-off">
      <h3>连接 Pi Agent</h3>
      {issue && <p className="problem" role="alert">连接已中断，未完成的请求已取消。{problems[issue]}</p>}
      <p>先在设置中核对服务地址并测试连接。之后可以指定阅读范围，查找文字或核对表格。</p>
      <button className="secondary" data-action="agent-connect" onClick={settings}>
        前往设置<ArrowUpRight size={15} />
      </button>
    </div> : <>
      <div className="assistant-scroll" ref={scroll}>
        {job?.state === "failed" && <p className="problem" role="alert">{job.message}</p>}
        {job?.state === "answered" ? <>
          <div className="pi-question">{job.reply.instruction}</div>
          <div className="pi-answer" role="status">
            <strong><CircleCheck size={15} />阅读完成</strong>
            <p>{job.reply.answer}</p>
            <small>{job.reply.summary} · {job.reply.turns} 轮 · {(job.reply.elapsed / 1000).toFixed(1)} 秒</small>
            {job.reply.inputTokens !== undefined && job.reply.outputTokens !== undefined &&
              <small>输入 {job.reply.inputTokens} · 输出 {job.reply.outputTokens} tokens</small>}
          </div>
        </> : a.pending ? <>
          <ScopeChoice state={a} />
          <div className="pi-question">{a.instruction}</div>
          <p className="pi-note">{typeof a.view === "object" && a.view.summary}</p>
        </> : <Request state={a} />}
        <ActivityList items={a.activity} />
        <div className="assistant-service"><b>{profile.model}</b><span className="pi-destination">{profile.baseUrl}</span></div>
      </div>
      <div className="assistant-actions">
        {job?.state === "answered" ? <button className="secondary" data-action="agent-new" onClick={a.reset}>
          新提问
        </button> : a.pending ? <>
          <span role="status"><LoaderCircle size={16} className="waiting" />
            {job?.state === "running" ? "已完成 " + job.turns + " 轮" : "正在停止"}</span>
          <button className="secondary" data-action="agent-stop" onClick={a.stop} disabled={job?.state === "canceling"}>
            <Square size={13} />停止
          </button>
        </> : <button className="primary" data-action="agent-run" onClick={a.run} disabled={!a.allowed}>
          <Send size={15} />发送提问
        </button>}
      </div>
    </>}
  </aside>;
}
