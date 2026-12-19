import { useMemo, useState } from "react";
import { ArrowUpRight, ChevronLeft, Layers, Search } from "lucide-react";
import { UI_INPUT_CLS } from "../common/FormControls";
import type {
  FieldOccurrenceLocation,
  GlobalFieldInventoryGroup,
} from "./fixedZoneSelectorModel";

export interface GlobalFieldsInventoryViewProps {
  groups: readonly GlobalFieldInventoryGroup[];
  highlightedFieldKey?: string | null;
  onJumpToOccurrence: (location: FieldOccurrenceLocation) => void;
  onBackToInspector?: () => void;
}

export function GlobalFieldsInventoryView({
  groups,
  highlightedFieldKey = null,
  onJumpToOccurrence,
  onBackToInspector,
}: GlobalFieldsInventoryViewProps) {
  const [query, setQuery] = useState("");

  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const ordered = highlightedFieldKey ? [...groups].sort((a, b) =>
      Number(b.fieldKey === highlightedFieldKey) - Number(a.fieldKey === highlightedFieldKey)) : groups;
    if (!q) return ordered;
    return ordered.filter(
      (g) =>
        g.fieldKey.toLowerCase().includes(q) ||
        g.label?.toLowerCase().includes(q) ||
        g.locations.some(
          (loc) =>
            loc.locationLabel.toLowerCase().includes(q) ||
            loc.snippet.toLowerCase().includes(q)
        )
    );
  }, [groups, highlightedFieldKey, query]);

  const totalOccurrences = useMemo(
    () => groups.reduce((acc, g) => acc + g.occurrenceCount, 0),
    [groups]
  );

  return (
    <div
      data-testid="studio-global-fields-inventory"
      className="rounded-xl border border-[#CBD5E1] bg-white p-3 space-y-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 flex items-center gap-1.5">
          <Layers className="w-3.5 h-3.5 text-[#2563EB] shrink-0" strokeWidth={1.75} />
          <div className="text-xs font-semibold text-[#0F172A] truncate">
            填写项 ({groups.length})
          </div>
          <span className="rounded-full bg-[#EFF6FF] border border-[#BFDBFE] px-1.5 py-0 text-[10px] font-medium text-[#1D4ED8] tabular-nums shrink-0">
            共 {totalOccurrences} 处引用
          </span>
        </div>
        {onBackToInspector && (
          <button
            type="button"
            data-testid="studio-global-fields-back-btn"
            onClick={onBackToInspector}
            className="inline-flex items-center gap-0.5 text-[11px] font-medium text-[#2563EB] hover:underline shrink-0 cursor-pointer"
          >
            <ChevronLeft className="w-3 h-3" strokeWidth={1.75} />
            <span>返回段落</span>
          </button>
        )}
      </div>

      {groups.length > 4 && (
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索名称、键名或位置"
            className={`${UI_INPUT_CLS} !pl-7 !py-1 text-xs`}
          />
        </div>
      )}

      {filteredGroups.length === 0 ? (
        <div className="rounded-lg border border-dashed border-[#CBD5E1] bg-[#F8FAFC] px-3 py-4 text-center text-[11px] text-[#64748B]">
          {groups.length === 0
            ? "当前模板还没有填写项"
            : "未匹配到符合条件的字段"}
        </div>
      ) : (
        <div className="max-h-72 overflow-y-auto space-y-2 pr-0.5">
          {filteredGroups.map((group) => {
            const isHighlighted = highlightedFieldKey === group.fieldKey;
            return (
              <div
                key={group.fieldKey}
                data-testid={`studio-global-field-group-${group.fieldKey}`}
                className={`rounded-lg border p-2 space-y-1.5 transition-colors ${
                  isHighlighted
                    ? "border-[#2563EB] bg-[#EFF6FF]/60"
                    : "border-[#E2E8F0] bg-[#F8FAFC]"
                }`}
              >
                {group.label && group.label !== group.fieldKey && (
                  <h4 className="text-xs font-semibold text-slate-900 [overflow-wrap:anywhere]">{group.label}</h4>
                )}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="max-w-full [overflow-wrap:anywhere] rounded-md bg-[#2563EB] px-2 py-0.5 font-mono text-[11px] font-semibold text-white">
                    {`{{${group.fieldKey}}}`}
                  </span>
                  <span className="text-[10.5px] text-[#475569] tabular-nums">
                    出现在 {group.occurrenceCount} 处
                    {group.occurrenceCount > 1 ? "（同名同步）" : ""}
                  </span>
                </div>

                {group.locations.length === 0 ? (
                  <div className="text-[10.5px] text-[#64748B] px-1">
                    仅声明于元数据，当前片段暂无直接引用
                  </div>
                ) : (
                  <div className="space-y-1">
                    {group.locations.map((loc, idx) => (
                      <button
                        key={loc.id}
                        type="button"
                        data-testid={`studio-global-field-jump-${group.fieldKey}-${idx}`}
                        onClick={() => onJumpToOccurrence(loc)}
                        className="w-full rounded border border-[#E2E8F0] bg-white px-2 py-1 text-left hover:border-[#93C5FD] hover:bg-[#EFF6FF]/60 transition-colors flex items-center justify-between gap-2 cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="text-[11px] font-medium text-[#0F172A] [overflow-wrap:anywhere]">
                            {idx + 1}. {loc.locationLabel}，第 {loc.charStart + 1} 字符
                          </div>
                          {loc.snippet && (
                            <div className="text-[11px] text-[#64748B] [overflow-wrap:anywhere]">
                              {loc.snippet}
                            </div>
                          )}
                        </div>
                        <span className="inline-flex items-center gap-0.5 text-[10.5px] font-medium text-[#2563EB] shrink-0">
                          <span>定位</span>
                          <ArrowUpRight className="w-3 h-3" strokeWidth={1.75} />
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
