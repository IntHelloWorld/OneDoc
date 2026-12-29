import { useLayoutEffect, useRef } from "react";
import { ArrowUpRight, Check, ChevronRight, LoaderCircle, Send, Settings, Sparkles, Square, X } from "lucide-react";
import { assertNever, type DocBlock } from "../model";
import { blockName } from "../writer/changes";
import type { Assistant } from "./useAssistant";
import "./assistant.css";

const modes = { draft: "起草", continue: "续写", revise: "改写选区" } as const;
const prompts = {
  draft: "例如，根据监测数据写一段报告，包含两级标题和对比表。",
  continue: "例如，接着写一段下次采样的计划。",
  revise: "例如，保留数据，将选中的段落改得更简洁。",
};

export function AssistantButton({ assistant: a, toggle }: { assistant: Assistant; toggle: () => void }) {
  return <button className="assistant-toggle" data-action="assistant" aria-pressed={a.visible} onClick={toggle}>
    <Sparkles size={15} />{a.job?.state === "review" ? "审阅提案" : "AI 助手"}
  </button>;
}

function Body({ block }: { block: DocBlock }) {
  switch (block.type) {
    case "heading":
    case "title":
    case "paragraph": return <p>{block.text}</p>;
    case "list": {
      const List = block.ordered ? "ol" : "ul";
      return <List>{block.items.map((text, i) => <li key={i}>{text}</li>)}</List>;
    }
    case "table": return <div className="proposal-table">
      <p>{block.caption}</p>
      <table><tbody>{block.rows.map((row, i) => <tr key={i}>{row.map((value, j) =>
        i ? <td key={j}>{value}</td> : <th key={j}>{value}</th>,
      )}</tr>)}</tbody></table>
    </div>;
    case "image": throw new Error("图片不能由助手生成或改写。");
    default: return assertNever(block);
  }
}

export function AssistantPanel({ assistant: a, settings, busy }: {
  assistant: Assistant; settings: () => void; busy: boolean;
}) {
  const { job, provider, scope, notice } = a;
  const scroll = useRef<HTMLDivElement>(null);
  const review = job?.state === "review" ? job : undefined;
  const pending = job?.state === "pending";
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [job?.state, notice]);

  if (!a.visible) return null;

  return <aside className="assistant" aria-label="AI 写作助手" data-phase={job?.state ?? "input"}>
    <div className="assistant-heading">
      <Sparkles size={17} /><h2>{review ? "审阅提案" : "写作助手"}</h2>
      <button title="模型设置" aria-label="模型设置" onClick={settings}><Settings size={16} /></button>
      <button title={pending ? "取消并关闭" : "收起助手"} aria-label="收起助手" onClick={a.toggle}>
        <X size={17} />
      </button>
    </div>
    {!provider ? <div className="assistant-off">
      <h3>尚未启用模型</h3>
      <p>连接模型后，可根据材料起草、续写或改写选中的正文。所有提案都由你审阅后再应用。</p>
      <button className="secondary" data-action="connect-model" onClick={settings}>
        前往设置<ArrowUpRight size={15} />
      </button>
    </div> : <>
      <div className="assistant-scroll" ref={scroll}>
        {notice?.message && <p className={notice.error ? "problem" : "applied"}
          role={notice.error ? "alert" : "status"}>{notice.message}</p>}
        {review ? <>
          <div className="proposal-lead">
            <strong>{review.scope.destination}</strong>
            <span>{review.proposal.changes.length} 个内容块 · 采用当前模板</span>
          </div>
          {review.proposal.changes.map((block, i) =>
            <section className="proposal-part" key={block.id} data-role={block.type}>
              <div><span>{blockName(block)}</span>{review.proposal.labels.get(block.id)}</div>
              {review.scope.mode === "revise" &&
                <div className="proposal-before"><strong>原文</strong><Body block={review.scope.original[i]} /></div>}
              <div className="proposal-after">
                {review.scope.mode === "revise" && <strong>建议</strong>}<Body block={block} />
              </div>
            </section>,
          )}
        </> : <>
          <div className="display-mode assistant-modes">
            {(["draft", "continue", "revise"] as const).map(key =>
              <button key={key} aria-pressed={a.mode === key} data-action={"aim-" + key}
                disabled={pending} onClick={() => a.changeMode(key)}>{modes[key]}</button>,
            )}
          </div>
          <label className="dialog-field">写作要求
            <textarea autoComplete="off" aria-label="写作要求" value={a.instruction} placeholder={prompts[a.mode]}
              rows={4} readOnly={pending} onChange={e => a.setInstruction(e.target.value)} />
          </label>
          <label className="dialog-field">参考材料（可选）
            <textarea autoComplete="off" aria-label="参考材料" value={a.source} placeholder="粘贴可发送给模型的文字"
              rows={6} readOnly={pending} onChange={e => a.setSource(e.target.value)} />
          </label>
          <div className="assistant-scope">
            {typeof scope === "string" ? <p>{scope}</p> : <>
              <strong>{scope.destination}</strong>
              <p>{scope.summary}</p>
              {a.input && <details>
                <summary><ChevronRight size={14} />查看发送内容</summary>
                <pre data-payload>{a.input.user}</pre>
                <details><summary>结构要求</summary><pre>{a.input.system}</pre></details>
              </details>}
              {a.oversize && <p className="issue">内容超出 512 KiB，请缩小选区或减少材料。</p>}
            </>}
          </div>
        </>}
        <div className="assistant-service"><b>{provider.model}</b><span>{provider.endpoint}</span></div>
      </div>
      <div className="assistant-actions">
        {review ? <>
          <button data-action="reject-proposal" className="secondary" onClick={a.reject}>放弃</button>
          <button data-action="accept-proposal" className="primary" disabled={busy} onClick={a.accept}>
            <Check size={16} />{review.scope.mode === "revise" ? "替换选区" : "插入正文"}
          </button>
        </> : pending ? <>
          <span role="status"><LoaderCircle className="waiting" size={16} />正在生成…</span>
          <button data-action="cancel-model" className="secondary" onClick={a.reject}>
            <Square size={13} />取消
          </button>
        </> : <button className="primary" data-action="generate" disabled={!a.allowed} onClick={() => void a.generate()}>
          <Send size={15} />生成提案
        </button>}
      </div>
    </>}
  </aside>;
}
