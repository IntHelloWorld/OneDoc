import { FileText, Hash, Layers, Loader2, Lock, Trash2, Type } from "lucide-react";
import { BUILTIN_STYLE_PRESETS } from "../../presets/stylePresets";
import type { DotxTemplateEntry, StyleProfile } from "../../types/style";
import type { StudioTab } from "./styleStudioHelpers";

export interface StyleTemplateSidebarProps {
  tab: StudioTab;
  onTabChange: (next: StudioTab) => void;
  overrideCount: number;
  hasEmbeddedSnapshotOnly: boolean;
  templateSnapshot: StyleProfile;
  customStyles: StyleProfile[];
  dotxTemplates: DotxTemplateEntry[];
  baseTemplate: StyleProfile;
  isNewDraft: boolean;
  switchedTemplateId: string | null;
  deletingId: string | null;
  onSelectProfile: (p: StyleProfile, isLibraryTemplate: boolean) => void;
  onDeleteCustomStyle: (styleId: string) => void;
  onDeleteDotxTemplate: (templateId: string) => void;
}

const STUDIO_TABS = [
  { id: "typography", label: "字体与段落规范", icon: Type },
  { id: "page", label: "页面与页眉页脚", icon: FileText },
  { id: "numbering", label: "多级编号与表格", icon: Hash },
  { id: "content", label: "初始内容与常用内容", icon: Layers },
] as const;

export function StyleTemplateSidebar({
  tab,
  onTabChange,
  overrideCount,
  hasEmbeddedSnapshotOnly,
  templateSnapshot,
  customStyles,
  dotxTemplates,
  baseTemplate,
  isNewDraft,
  switchedTemplateId,
  deletingId,
  onSelectProfile,
  onDeleteCustomStyle,
  onDeleteDotxTemplate,
}: StyleTemplateSidebarProps) {
  const nativeDotxTemplates = dotxTemplates.filter(
    (d) => d.sourceKind === "external_dotx"
  );
  const renderStyleItem = (
    st: StyleProfile,
    opts: {
      custom: boolean;
      isLibraryTemplate: boolean;
      isDotxLocked?: boolean;
      subtitleOverride?: string;
      onDeleteOverride?: (id: string) => void;
    }
  ) => {
    const selected =
      !isNewDraft &&
      baseTemplate.id === st.id &&
      (opts.isLibraryTemplate
        ? switchedTemplateId === st.id ||
          (switchedTemplateId === null && templateSnapshot.id === st.id)
        : switchedTemplateId === null && templateSnapshot.id === st.id);
    const isCurrentDocTemplate = templateSnapshot.id === st.id;
    const isDeleting = deletingId === st.id;

    return (
      <div
        key={`${opts.isLibraryTemplate ? "lib" : "snap"}-${st.id}`}
        role="button"
        tabIndex={0}
        onClick={() => onSelectProfile(st, opts.isLibraryTemplate)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelectProfile(st, opts.isLibraryTemplate);
          }
        }}
        className={`group flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs cursor-pointer transition-colors duration-150 ${
          selected
            ? "bg-[#EEF1F5] text-[#0F172A] font-semibold"
            : "text-[#475569] hover:bg-[#EEF1F5]/70 hover:text-[#0F172A]"
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="w-2 h-2 rounded-full shrink-0 border border-black/10"
            style={{ backgroundColor: st.colors?.primary || "#2563EB" }}
          />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="font-medium truncate text-[12px]">
                {st.name}
              </span>
              {isCurrentDocTemplate && (
                <span className="px-1.5 py-px rounded-full text-[9.5px] font-medium bg-[#EFF6FF] text-[#1D4ED8] shrink-0">
                  当前
                </span>
              )}
            </div>
            <div className="text-[10.5px] text-[#94A3B8] truncate mt-0.5 tabular-nums font-normal">
              {opts.subtitleOverride ??
                `${st.typography.body.fontZh} · ${st.typography.body.sizePt}pt`}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {opts.isDotxLocked && (
            <Lock
              className="w-3.5 h-3.5 text-[#64748B] shrink-0"
              strokeWidth={1.5}
              aria-label="Word 原生母版壳体"
            />
          )}
          {selected && (
            <span
              className="w-1.5 h-1.5 rounded-full bg-[#2563EB] shrink-0"
              aria-hidden="true"
            />
          )}
          {opts.custom && (
            <button
              type="button"
              disabled={isDeleting}
              onClick={(e) => {
                e.stopPropagation();
                (opts.onDeleteOverride ?? onDeleteCustomStyle)(st.id);
              }}
              title={
                opts.onDeleteOverride
                  ? "从本机删除该 .dotx 原生母版"
                  : "从本机模板库删除 (.ods)"
              }
              aria-label={`删除 ${st.name}`}
              className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 rounded-md text-[#94A3B8] hover:text-[#C2253A] hover:bg-[#FDECEE] disabled:opacity-50 transition-all duration-150 cursor-pointer shrink-0"
            >
              {isDeleting ? (
                <Loader2 className="w-3 h-3 animate-spin" strokeWidth={1.5} />
              ) : (
                <Trash2 className="w-3 h-3" strokeWidth={1.5} />
              )}
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <aside className="w-62 shrink-0 border-r border-[rgba(15,23,42,0.06)] bg-[#FAFBFC] flex flex-col overflow-hidden">
      {/* Inspector Category Switcher */}
      <div className="p-3 border-b border-[rgba(15,23,42,0.06)] space-y-0.5">
        <div className="px-2 pb-1 text-[11px] font-medium text-[#94A3B8] flex items-center justify-between">
          <span>规范配置分类</span>
          {overrideCount > 0 && (
            <span className="text-[10.5px] font-medium text-[#2563EB] tabular-nums">
              +{overrideCount} 覆写
            </span>
          )}
        </div>
        {STUDIO_TABS.map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onTabChange(item.id)}
              className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs transition-colors duration-150 cursor-pointer ${
                active
                  ? "bg-[#EEF1F5] text-[#0F172A] font-semibold"
                  : "text-[#475569] hover:text-[#0F172A] hover:bg-[#EEF1F5]/70 font-medium"
              }`}
            >
              <Icon
                className={`w-3.5 h-3.5 shrink-0 ${
                  active ? "text-[#2563EB]" : "text-[#64748B]"
                }`}
                strokeWidth={1.5}
              />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* Style Profiles List */}
      <div className="flex-1 overflow-y-auto p-3 space-y-4">
        {hasEmbeddedSnapshotOnly && (
          <div className="space-y-0.5">
            <div className="px-2 pb-1 text-[11px] font-medium text-[#94A3B8]">
              文档内嵌样式
            </div>
            {renderStyleItem(templateSnapshot, {
              custom: false,
              isLibraryTemplate: false,
              subtitleOverride: "仅随本文档保存 · 未安装至本机库",
            })}
          </div>
        )}

        <div className="space-y-0.5">
          <div className="px-2 pb-1 text-[11px] font-medium text-[#94A3B8]">
            内置模板 ({BUILTIN_STYLE_PRESETS.length})
          </div>
          {BUILTIN_STYLE_PRESETS.map((st) =>
            renderStyleItem(st, { custom: false, isLibraryTemplate: true })
          )}
        </div>

        <div className="space-y-0.5">
          <div className="px-2 pb-1 text-[11px] font-medium text-[#94A3B8]">
            自定义模板 (.ods) ({customStyles.length})
          </div>
          {customStyles.length > 0 ? (
            customStyles.map((st) =>
              renderStyleItem(st, {
                custom: true,
                isLibraryTemplate: true,
              })
            )
          ) : (
            <div className="px-2.5 py-2.5 rounded-lg bg-[#F2F4F7]/75 text-[11px] text-[#64748B] leading-relaxed">
              暂无自定义 .ods 模板，可点击顶部「导入 .ods」或「从 .docx 范文提取」添加。
            </div>
          )}
        </div>

        <div className="space-y-0.5">
          <div className="px-2 pb-1 text-[11px] font-medium text-[#94A3B8]">
            Word 原生母版 (.dotx) ({nativeDotxTemplates.length})
          </div>
          {nativeDotxTemplates.length > 0 ? (
            nativeDotxTemplates.map((d) =>
              renderStyleItem(d.profile, {
                custom: true,
                isLibraryTemplate: true,
                isDotxLocked: true,
                subtitleOverride: `Word 原生母版 · ${d.profile.typography.body.fontZh} ${d.profile.typography.body.sizePt}pt`,
                onDeleteOverride: onDeleteDotxTemplate,
              })
            )
          ) : (
            <div className="px-2.5 py-2.5 rounded-lg bg-[#F2F4F7]/75 text-[11px] text-[#64748B] leading-relaxed">
              暂未导入外部 .dotx 母版；点击顶部「导入 .dotx 母版」可完整保留单位公文红头、Logo 页眉与原生多级编号。
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
