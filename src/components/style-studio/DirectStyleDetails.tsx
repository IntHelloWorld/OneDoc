import { resolveHeadingLayout } from "../../lib/style/headingLayouts";
import { paragraphLayoutRef, resolveParagraphLayout } from "../../lib/style/paragraphLayouts";
import type { PictureLayout, TextRun } from "../../types/document";
import type { SourceFormatReport } from "../../types/sourceFormat";
import type { StyleProfile } from "../../types/style";
import type { Scope, StyleBlock, StyleReview } from "./directStyleReview";
import type { TypographyRole } from "./styleStudioHelpers";
import { sourceFormatRows } from "./studioFormatComparison";

interface Props {
  block: StyleBlock;
  report: SourceFormatReport;
  profile: StyleProfile;
  review: StyleReview;
  scope?: Scope;
  role: TypographyRole | "";
  raw: boolean;
}

const table = "w-full table-fixed text-left text-xs leading-5 tabular-nums [overflow-wrap:anywhere]";
const cell = "px-2 py-2 align-top";
const head = "sticky top-0 bg-slate-50 text-slate-600 [&_th]:px-2 [&_th]:py-2 [&_th]:font-medium";

function pictureRows(layout: PictureLayout | undefined, align: string | undefined, profile: StyleProfile, raw: boolean) {
  const mm = (emu: number) => (emu/36000).toLocaleString("zh-CN",{ maximumFractionDigits:3 })+" mm"+
    (raw ? "（"+emu+" EMU）" : "");
  const axis = { page:"页面", margin:"页边距", paragraph:"段落", column:"栏" };
  const paragraph = resolveParagraphLayout(layout?.paragraphLayoutRef,profile.paragraphLayouts);
  const crop = layout?.crop;
  const anchor = layout?.anchor;
  const alignment = paragraph?.align ?? align;
  const cuts = crop && [crop.top,crop.right,crop.bottom,crop.left].map(v => {
    const part = v ?? 0;
    return (part/655.36).toLocaleString("zh-CN",{maximumFractionDigits:2})+"%"+(raw ? " ("+part+"/65536)" : "");
  }).join(" / ");
  return [
    layout ? mm(layout.widthEmu)+" × "+mm(layout.heightEmu) : "未指定精确尺寸",
    anchor ? "浮动 · "+(anchor.wrap === "none" ? "无环绕" : "上下型") : "嵌入式",
    alignment === "left" ? "居左" : alignment === "right" ? "居右" :
      alignment === "justify" ? "两端对齐" : alignment === "center" ? "居中" : "默认",
    paragraph?.name ?? "继承",
    anchor && axis[anchor.horizontal]+" · "+mm(anchor.xEmu),
    anchor && axis[anchor.vertical]+" · "+mm(anchor.yEmu),
    anchor && [String(anchor.zIndex), anchor.allowOverlap && "允许重叠", anchor.behindText && "衬于文字下方"]
      .filter(Boolean).join(" · "),
    cuts, layout?.grayscale ? "灰度" : layout?.bilevel ? "黑白" : undefined,
    layout?.fill, layout?.snapToGrid === undefined ? undefined : layout.snapToGrid ? "是" : "否",
  ];
}

function PictureTable({ block, profile, report, scope, raw }: Props) {
  if (block.type !== "image") return null;
  const current = pictureRows(block.layout,block.align,report.effectiveProfile!,raw);
  const preset = profile.picturePlacement;
  const stored = preset && pictureRows(preset.layout,preset.align,profile,raw);
  const once = scope === "once";
  return <table className={table} data-testid="studio-style-picture">
    <caption className="sr-only">图片位置与尺寸对照</caption>
    <thead className={head}><tr>
      <th className="w-[26%]">图片版式</th>
      <th>{once ? "所选图片" : "模板当前"}</th>
      <th>{once ? "应用模板后" : scope ? "提取后" : "所选图片"}</th>
    </tr></thead>
    <tbody>
      {["宽 × 高","排列方式","对齐方式","段落版式","水平位置","垂直位置","层次","裁剪（上右下左）","效果","填充","对齐网格"]
        .map((label,i) => {
          const before = once ? current[i] : stored?.[i];
          const after = once ? stored?.[i] : current[i];
          if (!before && !after) return null;
          return <tr key={label} className="border-b border-slate-100">
            <th scope="row" className={cell+" font-normal text-slate-600"}>{label}</th>
            <td className={cell}>{before ?? "—"}</td>
            <td className={cell+(before !== after ? " bg-blue-50 font-medium text-blue-800" : "")}>
              {after ?? "—"}
            </td>
          </tr>;
        })}
    </tbody>
  </table>;
}

export function DirectStyleDetails(props: Props) {
  const { block, report, profile, review, role, scope, raw } = props;
  const rows = sourceFormatRows(report.properties,profile,role);
  const change = review.reusable;
  const after = change && "role" in change
    ? sourceFormatRows(report.properties,{
      ...profile, typography:{...profile.typography,[change.role]:change.spec},
    },change.role) : undefined;
  const picture = block.type === "image";
  return <div data-testid="studio-style-compare">
    {picture && <PictureTable {...props} />}
    {!picture && <p className="border-b border-slate-100 px-2 py-2 text-xs text-slate-500">
      {scope === "once" ? "目标列为基础样式。局部文字格式与段落版式优先。" :
        after ? "蓝色为将修改的设置，其余保持原样。" : "选择目标样式后可逐项对照。"}
    </p>}
    {!!rows.length && <table className={table}>
      <caption className="sr-only">Word 实际格式与内置样式</caption>
      <thead className={head}>
        <tr><th className="w-[23%]">属性</th><th>{picture ? "图片所在段落" : "所选内容"}</th>
          {!picture && <th>{scope === "once" ? "目标样式" : "模板当前"}</th>}
          {after && <th>提取后</th>}
        </tr>
      </thead>
      <tbody>{rows.map(({ label, property, source, template, raw: value, note, origin, different },i) => {
        const changed = review.changed?.some(key => key === property.key);
        const detail = [origin,raw && value && "原始值 "+value,property.reason,note].filter(Boolean);
        return <tr key={property.key} className="border-b border-slate-100"
          data-status={property.status} data-testid={"studio-style-"+property.key}>
          <th scope="row" className={cell+" font-normal text-slate-600"}>{label}</th>
          <td className={cell+(property.status === "mixed" ? " text-amber-800" : "")}>
            {source}
            {!!detail.length && <p className="mt-0.5 text-[11px] leading-4 text-slate-500">{detail.join(" · ")}</p>}
          </td>
          {!picture && <td className={cell+(scope === "once" && different ? " bg-blue-50 text-blue-800" : "")}>
            {template}
          </td>}
          {after && <td className={cell+(changed ? " bg-blue-50 font-medium text-blue-800" : " text-slate-500")}>
            {after[i].template}
          </td>}
        </tr>;
      })}</tbody>
    </table>}
  </div>;
}

function marks(run: TextRun) {
  const t = run.typography;
  const scripts = { on:"开启", off:"关闭", inherit:"继承 Word 样式" };
  return [
    t?.eastAsia,t?.ascii,t?.hAnsi !== t?.ascii && t?.hAnsi,t?.sizeHalfPt && t.sizeHalfPt/2+" 磅",
    t?.spacingTwips !== undefined && "字距 "+t.spacingTwips/20+" 磅",
    t?.snapToGrid !== undefined && (t.snapToGrid ? "对齐网格" : "不对齐网格"),
    t?.highlight === "none" && "取消高亮",
    t?.boldCs && "复杂文字加粗" + scripts[t.boldCs],
    t?.italicCs && "复杂文字斜体" + scripts[t.italicCs],
    run.bold !== undefined && (run.bold ? "粗体" : "取消加粗"),
    run.italic !== undefined && (run.italic ? "斜体" : "取消斜体"),
    run.underline && "下划线",run.superscript && "上标",run.code && "代码",run.color,
  ].filter(Boolean).join(" · ");
}

export function StyleLocalDetails({ block, profile, mode, role }: {
  block: StyleBlock;
  profile: StyleProfile;
  mode?: string;
  role: TypographyRole | "";
}) {
  const heading = block.type === "heading" ? resolveHeadingLayout(block,profile.headingLayouts) : undefined;
  const paragraph = resolveParagraphLayout(heading?.paragraphLayoutRef ?? paragraphLayoutRef(block),profile.paragraphLayouts);
  const layouts = [heading?.name,paragraph?.name].filter(Boolean);
  const level = role === "h1" || role === "h2" || role === "h3" || role === "h4"
    ? Number(role[1]) : block.type === "heading" ? block.level : undefined;
  const numbering = mode === "native" ? "Word 原生编号" : mode === "suppress" ? "抑制 Word 原生编号" : "沿用模板规则";
  const { enabled,h1Pattern,h2Pattern,h3Pattern,h4Pattern } = profile.numbering;
  const pattern = level && enabled && [h1Pattern,h2Pattern,h3Pattern,h4Pattern][level-1];
  const local = block.type === "image" ? [] : (block.runs ?? []).flatMap(run => {
    const note = marks(run);
    return note ? [{ text:run.text, note }] : [];
  });
  return <div className="space-y-1 text-xs leading-5 text-slate-600" data-testid="studio-style-local">
    {!!layouts.length && <p>版式　{layouts.join(" · ")}</p>}
    {level && <p>编号　{numbering}{pattern && " · H"+level+" "+pattern}
      {block.type === "heading" && block.numbered !== undefined && (block.numbered ? " · 本段指定编号" : " · 本段不编号")}
    </p>}
    {!!local.length && <details>
      <summary className="cursor-pointer font-medium text-slate-700">保留局部格式 · {local.length} 个文字片段</summary>
      <ul className="mt-1 max-h-32 space-y-1 overflow-y-auto">
        {local.map(({text,note},i) => <li key={i}>
          <span className="block truncate text-slate-800">{text}</span>{note}
        </li>)}
      </ul>
    </details>}
  </div>;
}
