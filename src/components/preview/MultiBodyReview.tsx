import { useMemo, useState } from "react";
import { indexMultiBodyReview } from "../../lib/docDiff";
import { computeHeadingDisplay } from "../../lib/numbering";
import { useAppStore } from "../../store/useAppStore";
import type { DocDocument, MultiBodyPending } from "../../types/document";
import type { MultiBodyKey, MultiBodyPolicy, StyleProfile } from "../../types/style";
import { BlockContent } from "./BlockContent";
import { WritingValues } from "./WritingFields";

type Review = ReturnType<typeof indexMultiBodyReview>;
type Row = Review["rows"][number];

const ACTIONS = new Map([
  ["replace", "修改"], ["insert", "插入"], ["remove", "删除"],
  ["move", "移动"], ["source", "源码修改"], ["field", "填写项"], ["title", "文档标题"],
]);

function sheet(doc: DocDocument, assets: Record<string, string>, style: StyleProfile) {
  return {
    style, odAssets: assets, allHeadings: doc.blocks.filter(b => b.type === "heading"),
    headingDisplayMap: computeHeadingDisplay(doc.blocks, style.numbering),
  };
}

function Changes({ row, side, index, doc, policy, content }: {
  row: Row;
  side: "before" | "after";
  index: Review;
  doc: DocDocument;
  policy: MultiBodyPolicy;
  content: ReturnType<typeof sheet>;
}) {
  const jump = useAppStore(s => s.requestScrollToBlock);
  const { kind, fieldKey } = row.units[0];
  if (kind === "title") return <p className="whitespace-pre-wrap">{doc.title || "（无标题）"}</p>;
  const members = row.blockIds.flatMap(id => {
    const entry = index[side].get(id);
    return entry ? [entry] : [];
  });
  if (fieldKey) {
    const occurrences = policy.form!.occurrences.filter(o => o.key === fieldKey);
    return <>
      <div className="mb-1 whitespace-pre-wrap">{doc.fields?.[fieldKey] ?? "（未填写）"}</div>
      <div className="text-xs text-slate-600">
        联动 {occurrences.length} 处 · {members.map(({ owner, position, block, ownerId }) =>
          <span key={block.id} data-review-block-id={block.id} data-review-owner-id={ownerId}
            className="mr-2 inline-block">{owner} 第 {position} 块</span>)}
      </div>
    </>;
  }
  if (!members.length) return <span className="text-xs text-slate-500">无对应内容</span>;
  return members.sort((a, b) => a.position - b.position).map(({ block, ownerId, owner, position }) => (
    <div key={block.id} data-review-block-id={block.id} data-review-owner-id={ownerId}>
      <div className="mb-1 text-xs text-slate-600">{owner} · 第 {position} 块</div>
      {block.type === "paragraph" && !block.artwork && !block.runs.some(r => r.text || r.fieldRef)
        ? <span className="text-xs text-slate-500">空段落</span>
        : <BlockContent {...content} block={block} onJumpToHeading={jump} />}
    </div>
  ));
}

function Decisions({ disabled, scope, onDecide }: {
  disabled: boolean;
  scope: "" | "全部" | "所选";
  onDecide: (accept: boolean) => void;
}) {
  return <div className="flex shrink-0 gap-1 text-xs font-medium">
    <button type="button" disabled={disabled} onClick={() => onDecide(false)}
      className="rounded-md border border-slate-200 bg-white px-2 py-1 text-slate-700 hover:bg-slate-100 disabled:opacity-50">
      拒绝{scope}
    </button>
    <button type="button" disabled={disabled} onClick={() => onDecide(true)}
      className="rounded-md bg-blue-600 px-2 py-1 text-white hover:bg-blue-700 disabled:opacity-50">
      接受{scope}
    </button>
  </div>;
}

function ReviewPanel({ pins, pending, policy }: {
  pins: MultiBodyKey;
  pending: MultiBodyPending;
  policy: MultiBodyPolicy;
}) {
  const doc = useAppStore(s => s.document);
  const assets = useAppStore(s => s.odAssets);
  const style = useAppStore(s => s.templateSnapshot);
  const decide = useAppStore(s => s.decideMultiBodyReview);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const index = useMemo(() => indexMultiBodyReview(doc, pending, policy), [doc, pending, policy]);
  const before = useMemo(() => sheet(doc, assets, style), [doc, assets, style]);
  const after = useMemo(() => sheet(pending.document, pending.assets, style), [pending, style]);
  const chosen = new Set(index.rows.filter(row => selected.includes(row.units[0].id))
    .flatMap(row => row.units.map(unit => unit.id)));

  async function resolve(accept: boolean, unitIds: string[]) {
    setBusy(true);
    setError("");
    try {
      await decide(pins, pending.token, unitIds, accept);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="修改审阅" aria-busy={busy} data-testid="multi-body-review"
      className="flex max-h-[47vh] min-h-0 flex-col border-b border-blue-200 bg-white text-sm text-slate-900">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-5 py-2">
        <strong>待审阅 · {index.rows.length} 项</strong>
        <span className="mr-auto min-w-0 flex-1 truncate text-xs text-slate-600" title={pending.summary}>{pending.summary}</span>
        {chosen.size > 0 && <Decisions disabled={busy} scope="所选"
          onDecide={accept => void resolve(accept, pending.units.filter(u => chosen.has(u.id)).map(u => u.id))} />}
        <Decisions disabled={busy} scope="全部"
          onDecide={accept => void resolve(accept, pending.units.map(u => u.id))} />
      </div>
      {error && <div role="alert" className="break-words bg-amber-50 px-5 py-2 text-xs text-amber-900">{error}</div>}
      {/* Value changes are separate units. A text-only decision keeps the currently committed values. */}
      <WritingValues form={policy.form} fields={doc.fields} readOnly>
        <div className="divide-y divide-slate-200 overflow-y-auto px-5">
          {index.rows.map((row, i) => {
            const { id, fieldKey, ownerId } = row.units[0];
            const label = fieldKey && policy.form!.definitions.find(d => d.key === fieldKey)!.label;
            return (
              <article key={id} data-review-unit={id} data-review-owner-id={ownerId}
                data-review-field-key={fieldKey} className="space-y-2 py-3">
                <div className="flex items-center gap-2">
                  <label className="mr-auto flex min-w-0 items-center gap-2 break-all text-xs font-medium">
                    <input type="checkbox" aria-label={"选择第 " + (i + 1) + " 项"} checked={selected.includes(id)}
                      disabled={busy} onChange={event => setSelected(event.currentTarget.checked
                        ? [...selected, id] : selected.filter(item => item !== id))} />
                    {[...new Set(row.units.map(u => ACTIONS.get(u.kind)))].join("、")}{label && " · " + label}
                    {row.units.length > 1 && "（合并处理 " + row.units.length + " 次关联修改）"}
                  </label>
                  <Decisions disabled={busy} scope=""
                    onDecide={accept => void resolve(accept, row.units.map(u => u.id))} />
                </div>
                <div className="grid grid-cols-2 gap-2 break-words">
                  <div data-review-side="before" className="space-y-1 overflow-auto rounded bg-slate-50 p-2">
                    <div className="text-xs font-medium text-slate-600">当前</div>
                    <Changes row={row} index={index} policy={policy} side="before" doc={doc} content={before} />
                  </div>
                  <div data-review-side="after" className="space-y-1 overflow-auto rounded bg-emerald-50 p-2">
                    <div className="text-xs font-medium text-emerald-800">建议</div>
                    <Changes row={row} index={index} policy={policy} side="after" doc={pending.document} content={after} />
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </WritingValues>
    </section>
  );
}

export function MultiBodyReview() {
  const session = useAppStore(s => s.activeNativeTemplate?.multiBody);
  if (!session?.pending) return null;
  // Retire selection and local errors on every new pending version.
  return <ReviewPanel key={session.pending.token} pins={session.key} pending={session.pending} policy={session.policy} />;
}
