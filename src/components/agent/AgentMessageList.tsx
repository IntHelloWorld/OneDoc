import { memo, useEffect, useRef } from "react";
import {
  ArrowUpRight,
  Briefcase,
  FileText,
  GraduationCap,
  Sparkles,
  Wand2,
} from "lucide-react";
import type { AgentMessage } from "../../types/agent";
import { AgentMessageItem } from "./AgentMessageItem";

const STARTER_PROMPTS = [
  {
    icon: FileText,
    title: "起草国标公文通知",
    subtitle: "GB/T 9704 红头双线 · 目标任务与时间表",
    prompt:
      "请切换至党政机关公文 (GB/T 9704) 样式，帮我起草一份《关于推进智能化无纸办公试点工作的通知》，包含红头双线、工作目标、重点任务和实施时间表。",
  },
  {
    icon: Briefcase,
    title: "撰写技术标书方案",
    subtitle: "招投标书规范 · 架构、响应对比表与里程碑",
    prompt:
      "请切换至招投标书样式，撰写一份《企业文档智能平台项目技术方案》大纲与核心章节，包含系统架构、技术指标响应对比表与交付里程碑。",
  },
  {
    icon: GraduationCap,
    title: "生成学术论文结构",
    subtitle: "高校论文模板 · 摘要、引言、三线表与结论",
    prompt:
      "请切换至高校学术论文模板，生成一篇关于《结构化语义与确定性文档编译方法研究》的完整论文骨架，含摘要、引言、实验三线表与结论。",
  },
  {
    icon: Wand2,
    title: "重构优化当前文档",
    subtitle: "读取大纲与样式契约 · 梳理层次并补充对比表",
    prompt:
      "请先查看当前文档大纲与激活样式，在不改变核心事实的前提下，优化结构层次，补充一份对比总结表格并保持专业表达。",
  },
];

export interface AgentMessageListProps {
  messages: AgentMessage[];
  isAccountReady: boolean;
  onOpenSettings: () => void;
  onSelectStarterPrompt: (prompt: string) => void;
}

function AgentMessageListImpl({
  messages,
  isAccountReady,
  onOpenSettings,
  onSelectStarterPrompt,
}: AgentMessageListProps) {
  const feedRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (feedRef.current) {
      feedRef.current.scrollTop = feedRef.current.scrollHeight;
    }
  }, [messages]);

  return (
    <div
      ref={feedRef}
      className="flex-1 overflow-y-auto px-4 py-4 space-y-5 scroll-smooth"
    >
      {messages.length === 0 ? (
        <div className="pt-4 pb-2 space-y-5">
          {/* Serene Emblem & Subtitle */}
          <div className="space-y-2.5 px-1">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-600 to-violet-600 text-white flex items-center justify-center shadow-[0_8px_20px_-6px_rgba(79,70,229,0.5)]">
              <Sparkles className="w-4.5 h-4.5" />
            </div>
            <div>
              <h3 className="text-[15px] font-semibold tracking-tight text-zinc-900">
                文档智能协作者
              </h3>
              <p className="text-xs text-zinc-500 leading-relaxed mt-1">
                遵循当前样式契约起草、润色与重构文档，支持途中引导与块级 Diff 审核。
              </p>
            </div>

            {!isAccountReady && (
              <div className="mt-3 p-3 rounded-xl bg-[#FAFAFB] border border-zinc-200/80 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-zinc-800">
                    连接模型账号以开始写作
                  </div>
                  <div className="text-[11px] text-zinc-500 truncate mt-0.5">
                    支持 Claude / ChatGPT / Copilot OAuth 订阅直登
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="px-3 py-1.5 rounded-lg text-[11.5px] font-medium bg-zinc-900 hover:bg-zinc-800 text-white transition-colors shrink-0 cursor-pointer"
                >
                  登录配置
                </button>
              </div>
            )}
          </div>

          {/* Starter Prompt Chips */}
          <div className="space-y-2">
            <div className="text-[11px] font-medium text-zinc-400 px-1 tracking-wide">
              推荐起点
            </div>
            <div className="space-y-1.5">
              {STARTER_PROMPTS.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.title}
                    type="button"
                    onClick={() => onSelectStarterPrompt(item.prompt)}
                    className="w-full text-left px-3 py-2.5 rounded-xl bg-[#FAFAFB] hover:bg-white border border-zinc-200/75 hover:border-zinc-300/90 hover:shadow-2xs transition-all cursor-pointer group flex items-start gap-2.5"
                  >
                    <div className="w-6 h-6 rounded-lg bg-white border border-zinc-200/80 text-zinc-500 group-hover:text-indigo-600 group-hover:border-indigo-200/80 group-hover:bg-indigo-50/50 flex items-center justify-center shrink-0 mt-0.5 transition-colors">
                      <Icon className="w-3.5 h-3.5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-zinc-800 group-hover:text-zinc-950 truncate">
                          {item.title}
                        </span>
                        <ArrowUpRight className="w-3.5 h-3.5 text-zinc-300 group-hover:text-indigo-500 transition-colors shrink-0" />
                      </div>
                      <div className="text-[11px] text-zinc-500 truncate mt-0.5">
                        {item.subtitle}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      ) : (
        messages.map((msg) => <AgentMessageItem key={msg.id} message={msg} />)
      )}
    </div>
  );
}

export const AgentMessageList = memo(AgentMessageListImpl);
