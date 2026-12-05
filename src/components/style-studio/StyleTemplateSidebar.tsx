import { FileText, Hash, Loader2, Trash2, Type } from "lucide-react";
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
        onClick={() => onSelectProfile(st, opts.isLibraryTemplate)}
        className={`group flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs cursor-pointer transition-all border ${
          selected
            ? "bg-white text-zinc-900 border-zinc-200/90 shadow-2xs"
            : "hover:bg-zinc-200/45 text-zinc-600 hover:text-zinc-900 border-transparent"
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="w-2 h-2 rounded-full shrink-0 border border-black/10"
            style={{ backgroundColor: st.colors?.primary || "#18181B" }}
          />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="font-medium truncate text-[12px]">
                {st.name}
              </span>
              {isCurrentDocTemplate && (
                <span className="px-1 py-px rounded text-[9.5px] font-medium bg-indigo-50 text-indigo-700 border border-indigo-200/60 shrink-0">
                  当前
                </span>
              )}
            </div>
            <div className="text-[10.5px] text-zinc-400 truncate mt-0.5 tabular-nums">
              {opts.subtitleOverride ??
                `${st.typography.body.fontZh} · ${st.typography.body.sizePt}pt`}
            </div>
          </div>
        </div>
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
            className="opacity-0 group-hover:opacity-100 p-1 rounded-md text-zinc-400 hover:text-rose-600 hover:bg-rose-50 disabled:opacity-50 transition-all cursor-pointer shrink-0"
          >
            {isDeleting ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <Trash2 className="w-3 h-3" />
            )}
          </button>
        )}
      </div>
    );
  };

  return (
    <aside className="w-62 shrink-0 border-r border-zinc-200/75 bg-[#FAFAFB] flex flex-col overflow-hidden">
      {/* Inspector Category Switcher */}
      <div className="p-3 border-b border-zinc-200/70 space-y-1">
        <div className="px-2 pb-1 text-[10.5px] font-medium text-zinc-400 flex items-center justify-between">
          <span>规范配置分类</span>
          {overrideCount > 0 && (
            <span className="text-[10px] font-medium text-indigo-600 tabular-nums">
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
              className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs font-medium transition-all cursor-pointer border ${
                active
                  ? "bg-white text-zinc-900 border-zinc-200/80 shadow-2xs"
                  : "text-zinc-600 hover:text-zinc-900 hover:bg-zinc-200/45 border-transparent"
              }`}
            >
              <Icon
                className={`w-3.5 h-3.5 shrink-0 ${
                  active ? "text-indigo-600" : "text-zinc-400"
                }`}
              />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* Style Profiles List */}
      <div className="flex-1 overflow-y-auto p-3 space-y-4">
        {hasEmbeddedSnapshotOnly && (
          <div className="space-y-1">
            <div className="px-2 text-[10.5px] font-medium text-zinc-400">
              文档内嵌样式
            </div>
            {renderStyleItem(templateSnapshot, {
              custom: false,
              isLibraryTemplate: false,
              subtitleOverride: "仅随本文档保存 · 未安装至本机库",
            })}
          </div>
        )}

        <div className="space-y-1">
          <div className="px-2 text-[10.5px] font-medium text-zinc-400">
            内置预置 ({BUILTIN_STYLE_PRESETS.length})
          </div>
          {BUILTIN_STYLE_PRESETS.map((st) =>
            renderStyleItem(st, { custom: false, isLibraryTemplate: true })
          )}
        </div>

        <div className="space-y-1">
          <div className="px-2 text-[10.5px] font-medium text-zinc-400">
            已安装模板 (.ods) ({customStyles.length})
          </div>
          {customStyles.length > 0 ? (
            customStyles.map((st) =>
              renderStyleItem(st, {
                custom: true,
                isLibraryTemplate: true,
              })
            )
          ) : (
            <div className="px-2.5 py-2.5 rounded-lg border border-dashed border-zinc-200/90 text-[11px] text-zinc-400 leading-relaxed">
              暂无已安装的 .ods 模板，可点击顶部「导入 .ods」或「从 .docx 范文提取」添加。
            </div>
          )}
        </div>

        <div className="space-y-1">
          <div className="px-2 text-[10.5px] font-medium text-zinc-400">
            Word 原生母版 (.dotx) ({nativeDotxTemplates.length})
          </div>
          {nativeDotxTemplates.length > 0 ? (
            nativeDotxTemplates.map((d) =>
              renderStyleItem(d.profile, {
                custom: true,
                isLibraryTemplate: true,
                subtitleOverride: `Word 原生母版 · ${d.profile.typography.body.fontZh} ${d.profile.typography.body.sizePt}pt`,
                onDeleteOverride: onDeleteDotxTemplate,
              })
            )
          ) : (
            <div className="px-2.5 py-2.5 rounded-lg border border-dashed border-zinc-200/90 text-[11px] text-zinc-400 leading-relaxed">
              暂未导入外部 .dotx 母版；点击顶部「导入 .dotx 母版」可完整保留单位公文红头、Logo 页眉与原生多级编号。
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
