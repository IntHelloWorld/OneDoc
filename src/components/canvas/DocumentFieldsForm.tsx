import { useMemo, useState } from "react";
import { AlertCircle, ChevronDown, ChevronRight, FileInput, Pencil, Plus } from "lucide-react";
import {
  type DocumentFieldInput,
  collectFieldLocationBadges,
  collectMissingRequiredFields,
  compareCodePoint,
  normalizeDocumentFields,
} from "../../lib/templateFields";
import { patternFields, patternIssue } from "../../lib/repeatRows";
import { writingRevision } from "../../lib/writingPolicy";
import { useAppStore } from "../../store/useAppStore";
import { validSingleLine, writingFieldRows } from "../../lib/writingFields";
import type { DocDocument, RepeatRowRule } from "../../types/document";
import type { DotxTemplateEntry, TemplateFieldDef, WritingFieldForm } from "../../types/style";
import { UI_INPUT_CLS } from "../common/FormControls";

/** Bind one edit to a verified key even when its occurrences span locked blocks. */
export function MultiBodyFieldsForm({ form, fields, onEdit }: {
  form: WritingFieldForm;
  fields: DocDocument["fields"];
  onEdit: (fieldKey: string, label: string) => void;
}) {
  const rows = writingFieldRows(form);
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2 border-b border-slate-100 pb-4 text-xs">
      <span className="mr-1 text-slate-600">
        {rows.some(row => row.occurrences.length > 1)
          ? "同一填写项的多处内容同步更新，固定文字受保护" : "点击填写项修改内容，固定文字受保护"}
      </span>
      {rows.map(field => (
        <button type="button" key={field.key} data-field-key={field.key}
          className="inline-flex max-w-full items-center gap-1.5 rounded-md bg-sky-50 px-2 py-1.5 text-sky-900 hover:bg-sky-100"
          onClick={() => onEdit(field.key, field.label)}>
          <Pencil size={12} /><span className="truncate">{field.label} · {fields?.[field.key] ?? "待填写"}</span>
          {field.occurrences.length > 1 && <span className="shrink-0">共 {field.occurrences.length} 处</span>}
        </button>
      ))}
    </div>
  );
}

export interface DocumentFieldsFormProps {
  doc: DocDocument;
  nativeTemplate?: DotxTemplateEntry | null;
  compactFluid?: boolean;
  readOnly?: boolean;
  proposedFields?: Record<string, string>;
  onChangeField: (key: string, value: DocumentFieldInput) => void;
}

interface MergedFieldRow {
  key: string;
  label: string;
  required: boolean;
  badges: string[];
  hasFallbackCoverage?: boolean;
  isOrphanValue: boolean;
  bound?: boolean;
  fixedCell?: boolean;
}

function FixedCellInput({ id, value, readOnly, onValue, repeatKey }: {
  id: string;
  repeatKey?: string;
  value: string;
  readOnly: boolean;
  onValue(value: string): void;
}) {
  const [issue,setIssue] = useState("");
  function invalid(text: string) {
    if (validSingleLine(text,4096)) return false;
    setIssue("请一次填写一个段落，最多 4096 个 UTF-16 单元，不能跨格粘贴或插入换行。");
    return true;
  }
  return <>
    <textarea id={id} data-cell-field data-field-key={repeatKey} data-testid={repeatKey && "document-repeat-value"} rows={2} value={value} readOnly={readOnly} disabled={readOnly}
      className={UI_INPUT_CLS + " min-h-14 resize-y break-words"} placeholder="在此填写，长文字自动换行"
      aria-invalid={!!issue} aria-describedby={issue ? id+"-error" : undefined}
      onPaste={event => {
        const html = event.clipboardData.getData("text/html");
        if ((html.match(/<t[dh]\b/gi)?.length ?? 0) > 1) {
          event.preventDefault();
          setIssue("不能跨格粘贴，请一次填写一个单元格。");
        } else if (invalid(event.clipboardData.getData("text/plain"))) event.preventDefault();
      }}
      onChange={event => {
        if (invalid(event.target.value)) return;
        setIssue("");
        onValue(event.target.value);
      }}
    />
    {issue && <p role="alert" id={id+"-error"} className="text-xs text-amber-800">{issue}</p>}
  </>;
}

export function DocumentFieldsForm({
  doc,
  nativeTemplate,
  compactFluid = false,
  readOnly = false,
  proposedFields,
  onChangeField,
}: DocumentFieldsFormProps) {
  const [collapsed, setCollapsed] = useState(false);

  const matchedTemplate =
    nativeTemplate && nativeTemplate.id === doc.styleProfileId
      ? nativeTemplate
      : null;

  const policy = matchedTemplate?.writingPolicy;
  const writableKeys = policy?.editableFieldKeys;
  const templateFields = useMemo(() => {
    const fields = matchedTemplate?.fields ?? [];
    return writableKeys ? fields.filter(field => writableKeys.includes(field.key)) : fields;
  }, [matchedTemplate, writableKeys]);
  const docFields = useMemo(
    () => normalizeDocumentFields(doc.fields) ?? {},
    [doc.fields]
  );

  const rows = useMemo<MergedFieldRow[]>(() => {
    const out: MergedFieldRow[] = [];
    const seenKeys = new Set<string>();
    if (policy?.form) {
      const fixed = new Set([...policy.prefixIds, ...policy.suffixIds]);
      for (const { key, label, occurrences } of writingFieldRows(policy.form)) {
        seenKeys.add(key);
        const badges = new Set<string>(occurrences.map(o => fixed.has(o.blockId) ? "固定区" : "正文"));
        if (occurrences.length > 1) badges.add(occurrences.length + " 处联动");
        else if (occurrences[0].cell) {
          const { row, col } = occurrences[0].cell;
          badges.add("表格第 " + (row + 1) + " 行第 " + (col + 1) + " 列");
        }
        const fixedCell = occurrences.some(o => o.cell && fixed.has(o.blockId));
        if (fixedCell) badges.add("单元格填写");
        out.push({ key, label, badges: [...badges], required: false, isOrphanValue: false, bound: true, fixedCell });
      }
    }
    for (const def of templateFields) {
      const key = def.key.trim();
      if (!key || seenKeys.has(key)) continue;
      seenKeys.add(key);
      out.push({
        key,
        label: def.label || key,
        required: def.required,
        badges: collectFieldLocationBadges(def.locations),
        hasFallbackCoverage: def.hasFallbackCoverage,
        isOrphanValue: false,
      });
    }
    const extraKeys = (writableKeys ?? Object.keys(docFields))
      .map((k) => k.trim())
      .filter((k) => k.length > 0 && !seenKeys.has(k))
      .sort(compareCodePoint);
    for (const key of extraKeys) {
      out.push({
        key,
        label: key,
        required: false,
        badges: [writableKeys ? "可填写" : "文档附加字段"],
        isOrphanValue: !writableKeys,
      });
    }
    return out;
  }, [templateFields, docFields, writableKeys, policy]);

  const missingRequired = useMemo<TemplateFieldDef[]>(
    () => collectMissingRequiredFields(templateFields, docFields),
    [templateFields, docFields]
  );

  if (rows.length === 0) {
    return null;
  }

  const filledCount = rows.filter(
    (r) => (docFields[r.key] ?? "").trim().length > 0
  ).length;
  const diagnostics = matchedTemplate?.diagnostics ?? [];

  return (
    <section
      aria-label="文档字段表单"
      data-testid="document-fields-form"
      className={`no-print w-full ${
        compactFluid ? "" : "max-w-[794px]"
      } rounded-xl border border-[rgba(15,23,42,0.08)] bg-white onedoc-sheet-shadow overflow-hidden mb-3`}
    >
      <button
        type="button"
        onClick={() => setCollapsed((v) => !v)}
        aria-expanded={!collapsed}
        className="w-full px-4 py-2.5 flex items-center justify-between gap-3 bg-[#F8FAFC] hover:bg-[#F1F5F9] transition-colors cursor-pointer text-left"
      >
        <div className="flex items-center gap-2 min-w-0">
          {collapsed ? (
            <ChevronRight className="w-4 h-4 text-[#64748B] shrink-0" strokeWidth={1.5} />
          ) : (
            <ChevronDown className="w-4 h-4 text-[#64748B] shrink-0" strokeWidth={1.5} />
          )}
          <FileInput className="w-4 h-4 text-[#2563EB] shrink-0" strokeWidth={1.5} />
          <span className="text-xs font-semibold text-[#0F172A]">文档字段</span>
          <span className="text-[11px] font-mono text-[#64748B] tabular-nums">
            {filledCount}/{rows.length} 已填
          </span>
          {missingRequired.length > 0 && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#FEF3C7] text-[#B45309] text-[10.5px] font-medium">
              <AlertCircle className="w-3 h-3 shrink-0" strokeWidth={1.75} />
              <span>草稿未填 {missingRequired.length} 项必填</span>
            </span>
          )}
        </div>
        <span className="text-[11px] text-[#64748B] hidden sm:inline shrink-0">
          {writableKeys ? "填写内容随文档保存" : "自动同步至 Word 原生固定区"}
        </span>
      </button>

      {!collapsed && (
        <div className="px-4 py-3 space-y-3 border-t border-[rgba(15,23,42,0.06)]">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {rows.map((row) => {
              const currentValue = docFields[row.key] ?? "";
              const nextValue = proposedFields?.[row.key];
              const blank = docFields[row.key] === "";
              const isEmptyRequired = row.required && currentValue.trim().length === 0;
              const inputId = `od-doc-field-${row.key}`;
              return (
                <div key={row.key} className="space-y-1">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <label
                      htmlFor={inputId}
                      className="text-[11.5px] font-medium text-[#0F172A] flex items-center gap-1"
                    >
                      <span id={inputId + "-label"}>{row.label}</span>
                      {row.required && (
                        <span
                          className="text-[#DC2626] font-semibold"
                          title="必填文档字段（草稿阶段不阻塞保存与导出）"
                        >
                          *
                        </span>
                      )}
                      {!row.bound && row.label !== row.key && (
                        <span className="text-[10px] font-mono text-[#94A3B8]">
                          ({row.key})
                        </span>
                      )}
                    </label>
                    <div className="flex items-center gap-1 flex-wrap">
                      {row.badges.map((badge) => (
                        <span
                          key={badge}
                          className={`px-1.5 py-0.2 rounded text-[10px] font-medium ${
                            row.isOrphanValue
                              ? "bg-[#F1F5F9] text-[#475569]"
                              : "bg-[#EFF6FF] text-[#1D4ED8]"
                          }`}
                        >
                          {badge}
                        </span>
                      ))}
                    </div>
                  </div>
                  {row.fixedCell ? <FixedCellInput id={inputId} value={currentValue} readOnly={readOnly}
                    onValue={value => onChangeField(row.key,value)} /> : <input
                    id={inputId}
                    type="text"
                    readOnly={readOnly}
                    maxLength={writableKeys ? 4096 : undefined}
                    disabled={readOnly}
                    value={currentValue}
                    onChange={(e) => onChangeField(row.key, e.target.value)}
                    placeholder={
                      blank ? "导出时留空，输入文字即可填写" : row.required
                        ? `输入${row.label}（草稿可暂留空）`
                        : `输入${row.label}（选填）`
                    }
                    className={`${UI_INPUT_CLS} ${
                      isEmptyRequired
                        ? "border-[#F59E0B]/70 focus:border-[#D97706]"
                        : ""
                    }`}
                  />}
                  {proposedFields && nextValue !== docFields[row.key] && (
                    <p className="text-xs text-blue-800 break-all">
                      AI 建议{nextValue === undefined ? "清除填写值" : nextValue === "" ? "留空" : `改为「${nextValue}」`}
                    </p>
                  )}
                  {!row.bound && !row.isOrphanValue && currentValue === "" && (
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600">
                      <input
                        type="checkbox"
                        aria-describedby={inputId + "-label"}
                        checked={blank}
                        disabled={readOnly}
                        onChange={e => onChangeField(row.key, e.target.checked ? { leaveBlank: true } : "")}
                      />
                      导出时留空
                    </label>
                  )}
                </div>
              );
            })}
          </div>

          {policy?.form?.repeatRows?.map((rule,index) =>
            <RepeatedFields key={rule.blockId} doc={doc} form={policy.form!} rule={rule} number={index+1} readOnly={readOnly} />)}
          {diagnostics.length > 0 && (
            <div className="rounded-lg bg-[#FFFBEB] border border-[#FDE68A] px-3 py-2 space-y-1">
              <div className="text-[11px] font-medium text-[#92400E]">
                母版字段诊断提示（{diagnostics.length}）
              </div>
              {diagnostics.slice(0, 4).map((diag, idx) => (
                <p
                  key={`${diag.code}-${idx}`}
                  className="text-[11px] text-[#B45309] leading-relaxed"
                >
                  {diag.message}
                </p>
              ))}
            </div>
          )}

          {!writableKeys && <p className="text-[11px] text-[#64748B] leading-relaxed">
            删除文字后默认沿用模板内容。勾选“导出时留空”可将对应位置留白，必填项仍会提示。设置随文档保存。
          </p>}
        </div>
      )}
    </section>
  );
}

const groupSize = 6;

function RepeatedFields({ doc,form,rule,number,readOnly }: {
  doc: DocDocument;
  form: WritingFieldForm;
  rule: RepeatRowRule;
  number: number;
  readOnly: boolean;
}) {
  const revision = useAppStore(writingRevision);
  const edit = useAppStore(s => s.editRepeatRow);
  const live = useAppStore(s => s.document === doc && s.activeNativeTemplate?.writingPolicy?.form === form);
  const [group,setGroup] = useState<number>();
  const { blockId,patternRow,beforeRow } = rule;
  const table = doc.blocks.find(b => b.id === blockId);
  if (table?.type !== "table" || !table.grid) throw Error("无法确认重复行所属表格。");
  const rows = table.grid.repeatRows ?? [];
  const fields = patternFields(form.occurrences,blockId,patternRow);
  const labels = new Map(writingFieldRows(form).map(f => [f.key,f.label]));
  const keys = [...new Set(fields.map(f => f.key))];
  const last = Math.max(0,Math.ceil(rows.length/groupSize) - 1);
  const current = Math.min(group ?? last,last);
  const start = current * groupSize;
  const issue = patternIssue(table,patternRow,beforeRow,rows.length+1);
  const disabled = readOnly || !revision || !live;
  function append() {
    if (revision && !disabled && edit(revision,{ type:"append", blockId })) setGroup(undefined);
  }
  return <section className="space-y-3 border-t border-slate-100 pt-3 text-xs" data-testid="document-repeat-table">
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="font-medium text-slate-800">可增加行的表格 {number}</h3>
      <span className="mr-auto text-slate-500">沿用第 {patternRow+1} 行 · 已增加 {rows.length} 行</span>
      <button type="button" className="inline-flex items-center gap-1 rounded-md bg-blue-50 px-2 py-1.5 text-blue-700 hover:bg-blue-100 disabled:opacity-40"
        data-testid="document-repeat-add" disabled={disabled || !!issue} onClick={append}>
        <Plus size={14} />添加一行
      </button>
    </div>
    {issue && <p className="text-amber-800">{issue}</p>}
    {rows.slice(start,start+groupSize).map((row,i) =>
      <fieldset key={row.id} className="rounded-lg border border-slate-200 px-3 pb-3 pt-1.5"
        data-testid="document-repeat-row" data-row-id={row.id}>
        <legend className="px-1 font-medium text-slate-700">第 {beforeRow+start+i+1} 行</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          {keys.map(key => {
            const count = fields.filter(f => f.key === key).length;
            const id = row.id+"-"+key;
            return <div key={key}>
              <label className="mb-1 flex items-center gap-1 font-medium text-slate-800" htmlFor={id}>
                {labels.get(key)}{count > 1 && <span className="text-blue-700">本行 {count} 处联动</span>}
              </label>
              <FixedCellInput id={id} repeatKey={key} value={row.values[key] ?? ""} readOnly={disabled}
                onValue={value => {
                  if (revision && !disabled) edit(revision,{ type:"value",blockId,rowId:row.id,key,value });
                }} />
            </div>;
          })}
        </div>
      </fieldset>)}
    {last > 0 && <div className="flex justify-center gap-3">
      <button type="button" disabled={!current} onClick={() => setGroup(current-1)}>上一组</button>
      <span>{current+1} / {last+1}</span>
      <button type="button" disabled={current === last} onClick={() => setGroup(current+1)}>下一组</button>
    </div>}
  </section>;
}
