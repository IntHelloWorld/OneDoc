import { AlertTriangle, CheckCircle2, Crosshair, XCircle } from "lucide-react";
import type {
  FixedZoneReloadFieldDiffReport,
  FixedZoneReloadFieldItem,
} from "../../types/style";

export interface ReloadFieldClassificationListProps {
  report: FixedZoneReloadFieldDiffReport;
  locatedKey?: string | null;
  onLocateItem: (item: FixedZoneReloadFieldItem) => void;
}

function formatPartDisplay(zone: string, part: string): string {
  switch (zone) {
    case "prefix":
      return "前置固定区";
    case "suffix":
      return "后置固定区";
    case "header": {
      const name = part.split("/").pop() || part;
      return `页眉 (${name})`;
    }
    case "footer": {
      const name = part.split("/").pop() || part;
      return `页脚 (${name})`;
    }
    default:
      return "固定区";
  }
}

function ContextLine({ item }: { item: FixedZoneReloadFieldItem }) {
  const before = item.beforeContext || item.baseBeforeContext || "";
  const after = item.afterContext || item.baseAfterContext || "";
  if (!before && !after) return null;
  return (
    <div className="mt-1 rounded bg-[#F8FAFC] border border-[rgba(15,23,42,0.06)] px-2 py-1 text-[11px] text-[#475569] leading-snug break-all">
      {before ? <span>{before} </span> : null}
      <span className="inline-block rounded bg-white border border-slate-200 px-1 py-0.2 font-mono text-[10.5px] text-[#0F172A]">
        {`{{${item.key}}}`}
      </span>
      {after ? <span> {after}</span> : null}
    </div>
  );
}

interface ClassificationSectionProps {
  title: string;
  items: FixedZoneReloadFieldItem[];
  emptyText: string;
  tone: "matched" | "relocated" | "invalidated";
  testId: string;
  locatedKey?: string | null;
  allowLocate: boolean;
  onLocateItem: (item: FixedZoneReloadFieldItem) => void;
}

function ClassificationSection({
  title,
  items,
  emptyText,
  tone,
  testId,
  locatedKey,
  allowLocate,
  onLocateItem,
}: ClassificationSectionProps) {
  const palette =
    tone === "matched"
      ? {
          wrap: "border-[#A7F3D0]/80 bg-[#F0FDF9]",
          badge: "bg-[#D1FAE5] text-[#065F46]",
          icon: <CheckCircle2 className="w-3.5 h-3.5 text-[#0E7A5F]" strokeWidth={1.75} />,
        }
      : tone === "relocated"
        ? {
            wrap: "border-[#FDE68A] bg-[#FFFBEB]",
            badge: "bg-[#FEF3C7] text-[#92400E]",
            icon: <AlertTriangle className="w-3.5 h-3.5 text-[#B45309]" strokeWidth={1.75} />,
          }
        : {
            wrap: "border-[#FECDD3] bg-[#FFF1F2]",
            badge: "bg-[#FFE4E6] text-[#9F1239]",
            icon: <XCircle className="w-3.5 h-3.5 text-[#C2253A]" strokeWidth={1.75} />,
          };

  return (
    <section
      data-testid={testId}
      className={`rounded-xl border p-3 space-y-2 ${palette.wrap}`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[#0F172A]">
          {palette.icon}
          <span>{title}</span>
        </div>
        <span className={`px-2 py-0.5 rounded-full text-[10.5px] font-medium tabular-nums ${palette.badge}`}>
          {items.length} 项
        </span>
      </div>

      {items.length === 0 ? (
        <p className="text-[11px] text-[#64748B]">{emptyText}</p>
      ) : (
        <ul className="space-y-2">
          {items.map((item, idx) => {
            const isLocated = locatedKey === item.key;
            return (
              <li
                key={`${item.key}-${item.part}-${item.paraIndex}-${idx}`}
                data-testid={`fixed-zone-diff-item-${item.key}`}
                className={`rounded-lg border bg-white p-2.5 space-y-1 transition-colors ${
                  isLocated
                    ? "border-[#2563EB] ring-1 ring-[#2563EB]/30"
                    : "border-[rgba(15,23,42,0.08)]"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                    <span className="rounded bg-[#F1F5F9] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[#0F172A]">
                      {`{{${item.key}}}`}
                    </span>
                    {item.label && item.label !== item.key ? (
                      <span className="text-[11.5px] font-medium text-[#334155]">
                        {item.label}
                      </span>
                    ) : null}
                    <span className="rounded bg-[#F8FAFC] border border-slate-200 px-1.5 py-0.5 text-[10.5px] text-[#475569]">
                      {`${formatPartDisplay(item.zone, item.part)} 第 ${item.paraIndex + 1} 段`}
                    </span>
                    {item.affectedFilled ? (
                      <span className="rounded bg-[#FEF3C7] px-1.5 py-0.5 text-[10px] font-medium text-[#92400E]">
                        当前文档已填写值受影响
                      </span>
                    ) : null}
                    {isLocated ? (
                      <span
                        data-testid={`fixed-zone-located-badge-${item.key}`}
                        className="rounded bg-[#EFF6FF] border border-[#BFDBFE] px-1.5 py-0.5 text-[10px] font-medium text-[#1D4ED8]"
                      >
                        已定位到核对视图
                      </span>
                    ) : null}
                  </div>

                  {allowLocate ? (
                    <button
                      type="button"
                      data-testid={`fixed-zone-locate-${item.key}`}
                      onClick={() => onLocateItem(item)}
                      className="inline-flex items-center gap-1 rounded-md border border-[#CBD5E1] bg-white px-2 py-1 text-[11px] font-medium text-[#1E293B] hover:border-[#2563EB] hover:text-[#2563EB] transition-colors cursor-pointer shrink-0"
                    >
                      <Crosshair className="w-3 h-3" strokeWidth={1.6} />
                      <span>定位核对</span>
                    </button>
                  ) : null}
                </div>

                <p className="text-[11.5px] text-[#334155] leading-relaxed">
                  {item.clueSummary}
                </p>
                {item.hint ? (
                  <p className="text-[10.5px] text-[#64748B]">{item.hint}</p>
                ) : null}
                <ContextLine item={item} />
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function ReloadFieldClassificationList({
  report,
  locatedKey,
  onLocateItem,
}: ReloadFieldClassificationListProps) {
  return (
    <div className="space-y-3">
      <ClassificationSection
        title="仍匹配字段"
        items={report.matched}
        emptyText="无保持原位不变的固定区字段"
        tone="matched"
        testId="fixed-zone-group-matched"
        locatedKey={locatedKey}
        allowLocate={false}
        onLocateItem={onLocateItem}
      />

      <ClassificationSection
        title="需重定位字段"
        items={report.needsRelocation}
        emptyText="没有发生位置或上下文偏移的字段"
        tone="relocated"
        testId="fixed-zone-group-relocated"
        locatedKey={locatedKey}
        allowLocate={true}
        onLocateItem={onLocateItem}
      />

      <ClassificationSection
        title="已失效字段"
        items={report.invalidated}
        emptyText="没有被删除或损坏标记的字段"
        tone="invalidated"
        testId="fixed-zone-group-invalidated"
        locatedKey={locatedKey}
        allowLocate={true}
        onLocateItem={onLocateItem}
      />

      {report.addedKeys && report.addedKeys.length > 0 ? (
        <div
          data-testid="fixed-zone-added-keys"
          className="rounded-xl border border-[#BFDBFE] bg-[#EFF6FF] p-3 text-[11.5px] text-[#1E40AF]"
        >
          <span className="font-semibold">本次外部编辑新增字段：</span>
          <span>{report.addedKeys.map((k) => `{{${k}}}`).join("、")}</span>
        </div>
      ) : null}
    </div>
  );
}
