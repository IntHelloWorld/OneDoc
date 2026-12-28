import { useState } from "react";
import { Check, Plug, Power } from "lucide-react";
import type { Provider } from "./request";

export function connectionError(endpoint: string, model: string, apiKey: string) {
  if (endpoint.length > 2048 || !/^https?:\/\/[A-Za-z0-9.:[\]~-]+(?:\/[A-Za-z0-9._~-]+)*\/?$/.test(endpoint)) {
    return "请填写完整的 API 基础地址，不含账号、查询参数或密钥。";
  }
  const [, authority, ...segments] = endpoint.replace("://", "/").split("/");
  const host = authority.replace(/:\d+$/, "");
  if (!host.startsWith("[") && (host.length > 253 ||
    host.split(".").some(part => !/^[A-Za-z0-9-]{1,63}$/.test(part) || part.startsWith("-") || part.endsWith("-")))) {
    return "请检查主机名。";
  }
  try {
    const url = new URL(endpoint);
    if (url.hostname !== host.toLowerCase() || url.port === "0" || segments.some(s => s === "." || s === "..")) {
      return "请检查主机名、端口与路径。";
    }
  } catch {
    return "请检查地址和端口。";
  }
  if (endpoint.startsWith("http:") && !["127.0.0.1", "localhost", "[::1]"].includes(host)) {
    return "远程服务必须使用 HTTPS。本机服务可用 127.0.0.1、localhost 或 [::1]。";
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/.test(model)) return "请输入服务提供的模型 ID，不含空格。";
  if (apiKey && (!/^[A-Za-z0-9._~+/-]+=*$/.test(apiKey) || apiKey.length > 4096)) {
    return "请只填密钥，不要附带空格或 Bearer 前缀。";
  }
  if (apiKey && (endpoint.includes(apiKey) || model.includes(apiKey))) return "请从地址和模型名称中移除密钥。";
}

export function ConnectionSettings({ provider, change }: {
  provider?: Provider; change: (provider?: Provider) => void;
}) {
  const [endpoint, setEndpoint] = useState(provider?.endpoint ?? "");
  const [model, setModel] = useState(provider?.model ?? "");
  const [key, setKey] = useState("");
  const [problem, setProblem] = useState("");

  function enable() {
    const issue = connectionError(endpoint, model, key);
    if (issue) {
      setProblem(issue);
      return;
    }
    change({ endpoint: endpoint.replace(/\/$/, ""), model, ...(key ? { apiKey: key } : {}) });
    setKey("");
    setProblem("");
  }

  return <section className="details connection">
    <div className="eyebrow"><Plug size={16} />AI 写作助手
      <span className="tag">{provider ? "本次已启用" : "未启用"}</span>
    </div>
    {provider ? <>
      <h1>{provider.model}</h1>
      <p>{provider.endpoint}</p>
      <p>仅在点击生成后发送所列内容。停用将清除密钥，并取消待处理的请求和提案。</p>
      <button className="secondary" data-action="disable-model" onClick={() => {
        setProblem("");
        change(undefined);
      }}><Power size={16} />停用模型</button>
    </> : <>
      <h1>连接模型</h1>
      <p>使用支持 JSON 输出的 OpenAI 兼容服务。连接信息仅在本次运行中有效，手动编辑和 Word 预览无需连接。</p>
      <div className="connection-grid">
        <label className="dialog-field">API 基础地址
          <input aria-label="API 基础地址" spellCheck={false} autoComplete="off" placeholder="https://…/v1"
            value={endpoint} onChange={e => setEndpoint(e.target.value)} />
          <small>自动追加 /chat/completions，远程地址须使用 HTTPS。</small>
        </label>
        <label className="dialog-field">模型 ID
          <input aria-label="模型 ID" spellCheck={false} autoComplete="off" value={model}
            placeholder="服务提供的模型名称" onChange={e => setModel(e.target.value)} />
        </label>
        <label className="dialog-field">API 密钥（可选）
          <input aria-label="API 密钥" type="password" spellCheck={false} autoComplete="new-password"
            value={key} placeholder="本机服务可留空" onChange={e => setKey(e.target.value)} />
        </label>
      </div>
      {problem && <div className="issue" role="alert">{problem}</div>}
      <button className="primary" data-action="enable-model" onClick={enable}>
        <Check size={16} />启用并返回文档
      </button>
    </>}
  </section>;
}
