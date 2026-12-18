import { Fragment, useEffect, useState } from "react";
import { LockKeyhole } from "lucide-react";
import { inspectStudioSourceFormat } from "../../lib/tauri";
import type {
  SourceFormatReport,
  SourceFormatRequest,
  SourceFormatTarget,
  SourceParagraphRef,
} from "../../types/sourceFormat";
import type { StyleProfile } from "../../types/style";
import { ROLE_LABELS, type TypographyRole } from "./styleStudioHelpers";
import { sourceFormatRows } from "./studioFormatComparison";

export type EditComparedRole = (role: TypographyRole, report: SourceFormatReport) => void;

interface Props {
  onEditRole?: EditComparedRole;
  sessionId: string;
  target: SourceFormatTarget;
  draft: StyleProfile;
  contextLabel: string;
}

type ComparisonRole = TypographyRole | "";
interface DisplaySettings {
  role: ComparisonRole;
  onRoleChange: (role: ComparisonRole) => void;
  showRaw: boolean;
  setShowRaw: (show: boolean) => void;
}

type Observation = {
  request: SourceFormatRequest;
  report: SourceFormatReport;
};

const selectClass = "min-w-0 w-full h-8 px-2 text-xs truncate rounded-lg border border-slate-200 bg-white text-slate-800 disabled:text-slate-600 disabled:bg-slate-50 focus-visible:outline-blue-600";

function cellLabel(paragraph: SourceParagraphRef) {
  return paragraph.cellPath.map(({ row, column }) =>
    `第 ${row + 1} 行第 ${column + 1} 列`
  ).join(" › ");
}

function Location({ report, paragraphIndex, locked }: {
  report: SourceFormatReport;
  paragraphIndex?: number;
  locked?: boolean;
}) {
  const paragraph = report.paragraphs.find(p => p.index === paragraphIndex);
  return (
    <div data-testid="studio-source-format-location" className="text-slate-600 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center gap-x-2">
        <span>第 {report.sectionIndex} 节</span>
        {report.childIdx !== undefined && <span>第 {report.childIdx + 1} 块</span>}
        <span>{report.part}</span>
        {locked && (
          <span className="inline-flex gap-1 items-center text-amber-800">
            <LockKeyhole size={12} />已锁定
          </span>
        )}
      </div>
      {report.sharedSections.length > 1 && <p>第 {report.sharedSections.join("、")} 节共用</p>}
      {paragraph && paragraph.cellPath.length > 0 && <p>表格 {cellLabel(paragraph)}</p>}
    </div>
  );
}

function Comparison({
  draft, report, role, onRoleChange, showRaw, setShowRaw, onEditRole,
}: DisplaySettings & Pick<Props, "onEditRole" | "draft"> & { report: SourceFormatReport }) {
  const rows = sourceFormatRows(report.properties, draft, role);
  if (!rows.length) return <p role="status">这段原文没有可读取的格式属性。</p>;

  return (
    <div className="mt-3">
      <div className="sticky top-0 z-[1] pt-1 pb-2 bg-white">
        <label className="flex gap-2 items-center font-medium text-slate-700">
          <span className="shrink-0">对照样式</span>
          <select
            data-testid="studio-source-format-role"
            className={selectClass}
            value={role}
            onChange={event => onRoleChange(event.target.value as ComparisonRole)}
          >
            <option value="">选择模板样式</option>
            {ROLE_LABELS.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        {role && onEditRole && (
          <button
            type="button"
            data-testid="studio-edit-comparison-role"
            onClick={() => onEditRole(role, report)}
            className="mt-2 w-full h-8 rounded-lg bg-blue-50 text-blue-700 font-medium hover:bg-blue-100 cursor-pointer"
          >
            在全局样式中编辑「{ROLE_LABELS.find(item => item.key === role)?.label}」
          </button>
        )}
        <div className="mt-2 flex flex-wrap gap-x-2 items-center justify-between">
          <span>{role ? "蓝色标出不同的设置" : "仅供对照，不修改模板"}</span>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              data-testid="studio-source-format-raw"
              className="accent-blue-600"
              checked={showRaw}
              onChange={event => setShowRaw(event.target.checked)}
            />
            原始值
          </label>
        </div>
      </div>
      <table className="w-full table-fixed text-left tabular-nums [overflow-wrap:anywhere]">
        <caption className="sr-only">原文实际格式与模板设置</caption>
        <colgroup><col className="w-[26%]" /><col className="w-[38%]" /><col /></colgroup>
        <thead className="text-slate-600">
          <tr>
            <th scope="col" className="font-medium py-1">属性</th>
            <th scope="col" className="font-medium py-1">原文</th>
            <th scope="col" className="font-medium py-1">模板</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ group, label, source, template, property, origin, raw, different, note }, index) => {
            const native = raw !== undefined && (showRaw || property.status !== "known");
            const details = [origin, native && `原始值 ${raw}`, property.reason, note].filter(Boolean);
            return (
              <Fragment key={property.key}>
                {rows[index - 1]?.group !== group && (
                  <tr>
                    <th colSpan={3} className="px-2 py-1 bg-slate-50 font-semibold text-slate-700">{group}</th>
                  </tr>
                )}
                <tr
                  data-testid={`studio-source-format-${property.key}`}
                  data-status={property.status}
                  data-origin={property.origin}
                  data-different={different}
                  className="align-top border-t border-slate-100"
                >
                  <th scope="row" rowSpan={details.length ? 2 : 1} className="py-1.5 pr-1 font-normal">
                    {label}
                  </th>
                  <td className="pt-1.5 pr-2 text-slate-900">
                    <span data-value="source" className={property.status === "known" ? "" : "text-amber-800"}>
                      {source}
                    </span>
                  </td>
                  <td className={`pt-1.5 ${different ? "font-medium text-blue-700" : "text-slate-600"}`}>
                    <span data-value="template">{template}</span>
                    {different && <span className="sr-only">与原文不同</span>}
                  </td>
                </tr>
                {details.length > 0 && (
                  <tr>
                    <td data-testid={`studio-source-format-${property.key}-detail`} colSpan={2} className="pb-1.5 text-slate-500 leading-[18px]">
                      {details.join("　")}
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function SelectedSource({
  sessionId, target, draft, ...display
}: Omit<Props, "contextLabel"> & DisplaySettings) {
  const [request, setRequest] = useState<SourceFormatRequest>(() => ({ sessionId, target }));
  const [observation, setObservation] = useState<Observation>();
  const [failure, setFailure] = useState<{ request: SourceFormatRequest; message: string }>();

  useEffect(() => {
    let active = true;
    async function inspect() {
      try {
        const report = await inspectStudioSourceFormat(request);
        if (active) setObservation({ request, report });
      } catch (err) {
        if (active) setFailure({ request, message: String(err) });
      }
    }
    void inspect();
    return () => { active = false; };
  }, [request]);

  // Keep the pickers operable while fetching a different run. Never show a
  // previous run's values as if they belonged to the new selection.
  const previous = observation?.report;
  const current = observation?.request === request ? observation.report : undefined;
  const paragraphIndex = request.paragraphIndex ?? previous?.paragraphIndex;
  const sameParagraph = previous && previous.paragraphIndex === paragraphIndex;
  const failed = failure?.request === request;

  return (
    <>
      {previous && <Location report={previous} paragraphIndex={paragraphIndex} locked={current?.locked} />}
      {previous && previous.paragraphs.length > 0 && (
        <div className="space-y-1.5 mt-2">
          <label className="grid grid-cols-[3em_minmax(0,1fr)] items-center gap-2">
            段落
            <select
              data-testid="studio-source-format-paragraph"
              className={selectClass}
              value={paragraphIndex}
              disabled={previous.paragraphs.length === 1}
              onChange={event => setRequest({ sessionId, target, paragraphIndex: Number(event.target.value) })}
            >
              {previous.paragraphs.map(p => (
                <option key={p.index} value={p.index}>
                  第 {p.index + 1} 段 {cellLabel(p)} {p.excerpt || "（空段落）"}
                </option>
              ))}
            </select>
          </label>
          {sameParagraph && previous.runs.length > 0 && (
            <label className="grid grid-cols-[3em_minmax(0,1fr)] items-center gap-2">
              文字
              <select
                data-testid="studio-source-format-run"
                className={selectClass}
                value={request.runIndex ?? ""}
                onChange={event => {
                  const value = event.target.value;
                  setRequest({
                    sessionId, target, paragraphIndex: previous.paragraphIndex,
                    ...(value === "" ? {} : { runIndex: Number(value) }),
                  });
                }}
              >
                <option value="">整段（共 {previous.runs.length} 个文字片段）</option>
                {previous.runs.map(run => (
                  <option key={run.index} value={run.index}>
                    第 {run.index + 1} 个片段 {run.excerpt || "（无文字）"}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      {failed ? (
        <div role="alert" data-testid="studio-source-format-error" className="mt-2 text-amber-800 [overflow-wrap:anywhere]">
          <p>无法读取原文格式。{failure.message}</p>
          <button type="button" className="mt-1 text-blue-700" onClick={() => setRequest({ ...request })}>
            重新读取
          </button>
        </div>
      ) : current ? (
        <>
          {current.warnings.length > 0 && (
            <ul data-testid="studio-source-format-warnings" className="mt-2 space-y-1 text-amber-800 [overflow-wrap:anywhere]">
              {current.warnings.map((warning, i) => <li key={i}>{warning}</li>)}
            </ul>
          )}
          <Comparison report={current} draft={draft} {...display} />
        </>
      ) : (
        <p className="mt-2" role="status" data-testid="studio-source-format-loading">正在读取原文格式…</p>
      )}
    </>
  );
}

export function StudioSourceFormatCard({ sessionId, target, draft, contextLabel, onEditRole }: Props) {
  // The comparison role is independent of the specimen and the authored draft.
  const [role, setRole] = useState<ComparisonRole>("");
  const [showRaw, setShowRaw] = useState(false);
  const identity = target.kind === "body"
    ? [sessionId, target.kind, target.childIdx]
    : [sessionId, target.kind, target.zone, target.variant, target.sectionIndex];
  return (
    <section
      data-testid="studio-source-format"
      aria-label="原文格式"
      className="min-w-0 px-[18px] py-4 text-xs leading-5 text-slate-600"
    >
      <div className="flex items-center gap-2 justify-between mb-1">
        <h3 className="shrink-0 text-sm font-semibold text-slate-900">原文格式</h3>
        <span className="rounded bg-blue-50 px-1.5 py-0.5 text-blue-700 [overflow-wrap:anywhere]">{contextLabel}</span>
      </div>
      <SelectedSource
        key={JSON.stringify(identity)}
        sessionId={sessionId}
        target={target}
        draft={draft}
        role={role}
        onEditRole={onEditRole}
        onRoleChange={setRole}
        showRaw={showRaw}
        setShowRaw={setShowRaw}
      />
    </section>
  );
}
