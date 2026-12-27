import { isFixed } from "./directEditTarget";
import { isAssignableBlock } from "../../lib/studioPageMap/selection";
import { stripAutoNumberingPrefix } from "../../lib/numbering";
import { MAX_HEADING_LAYOUTS, METRIC_KEYS, resolveHeadingLayout } from "../../lib/style/headingLayouts";
import { MAX_PARAGRAPH_LAYOUTS, resolveParagraphLayout } from "../../lib/style/paragraphLayouts";
import { capturePicturePlacement, placePicture } from "../../lib/style/picturePlacement";
import { deepEqual } from "../../lib/style/pointer";
import type { DocBlock } from "../../types/document";
import type { SourceFormatReport } from "../../types/sourceFormat";
import type { StudioDirectContent, StudioDirectOperation } from "../../types/studioPageMap";
import type { StyleProfile, TextStyleSpec } from "../../types/style";
import { captureTextStyle, type DirectStyleContext } from "./directStyleCapture";
import { ROLE_LABELS, type TypographyRole } from "./styleStudioHelpers";

export type Scope = "once" | "reusable";
export type StyleBlock = Extract<DocBlock, { type: "paragraph" | "heading" | "image" }>;
type Assign = Extract<StudioDirectOperation, { type:"assignRole" }>;
type Placement = Extract<StudioDirectOperation, { type:"placePicture" }>;

export interface StyleReview {
  impact?: string;
  issue?: string;
  skipped?: string[];
  changed?: (keyof TextStyleSpec)[];
  single?: Assign | Placement;
  reusable?: Parameters<DirectStyleContext["apply"]>[2];
}

export function labelFor(role: TypographyRole) {
  return ROLE_LABELS.find(item => item.key === role)!.label;
}

export function currentRole(block: Exclude<StyleBlock, { type: "image" }>): Assign["role"] {
  return block.type === "paragraph" ? "body" : `h${block.level}`;
}

function assignmentIssue(
  content: StudioDirectContent, block: Exclude<StyleBlock,{type:"image"}>, role: Assign["role"], profile: StyleProfile,
): string | undefined {
  if (currentRole(block) === role) return "当前段落已使用此样式。请选择另一种样式。";
  if (content.form?.occurrences.some(at => at.blockId === block.id)) {
    return "此段含填写项，不能改成标题。请先在「填写项」中处理关联。";
  }
  const text = block.type === "heading" ? block.text : block.runs.map(r => r.text).join("");
  if (!text.trim() || /[\n\r\t]/.test(text)) return "请选择一段非空文字，且不含手动换行和制表符。";
  if (block.type === "paragraph") {
    if (block.runs.some(r => r.math || !r.text)) return "含公式或空文字片段的段落不能转换为标题。";
    if (block.indent || block.align !== undefined) return "此段单独指定了缩进或对齐方式，改成标题将丢失该设置。";
  } else {
    if (block.numPrefix !== undefined) return "此标题含单独保存的编号，不能直接更改样式。";
    if (role === "body" && block.numbered) return "此标题要求保留编号，不能直接改为正文。";
  }
  const heading = block.type === "heading" ? resolveHeadingLayout(block,profile.headingLayouts) : undefined;
  if (block.type === "heading" && block.layoutRef !== undefined && !heading) return "未找到此标题使用的版式。";
  if (role === "body") {
    if (heading && METRIC_KEYS.some(k => heading[k] !== undefined)) {
      return "标题另有段距或缩进设置，改为正文会丢失该版式。";
    }
    return;
  }
  const level = Number(role[1]) as 1 | 2 | 3 | 4;
  if ((block.type === "paragraph" || block.numbered !== false) &&
      stripAutoNumberingPrefix(text,level,profile.numbering,{ allowGenericSafe:true }).stripped) {
    return "原文开头可能被自动编号替换。请先核对原文或选择其他段落。";
  }
  let ref = block.type === "paragraph" ? block.layoutRef : heading?.paragraphLayoutRef;
  const paragraph = resolveParagraphLayout(ref,profile.paragraphLayouts);
  if (ref !== undefined && !paragraph) return "未找到此段使用的版式。";
  // A paragraph's explicit indent reset needs an equivalent named layout
  // before transferring to a heading. Reuse matches before checking limits.
  const reset = block.type === "paragraph" && block.indent === false &&
    paragraph?.firstLineChars === undefined && paragraph?.firstLineTwips === undefined &&
    paragraph?.hangingChars === undefined && paragraph?.hangingTwips === undefined;
  if (reset) {
    ref = profile.paragraphLayouts?.find(layout => deepEqual(layout,{
      ...paragraph, id:layout.id, name:layout.name, firstLineChars:0, firstLineTwips:0,
    }))?.id;
    if (!ref && (profile.paragraphLayouts?.length ?? 0) >= MAX_PARAGRAPH_LAYOUTS) {
      return `保留此处缩进需要新的段落版式，已达到 ${MAX_PARAGRAPH_LAYOUTS} 个的上限。`;
    }
  }
  const layouts = profile.headingLayouts;
  if ((reset || ref || heading) && layouts && layouts.length >= MAX_HEADING_LAYOUTS &&
      ((reset && !ref) || !layouts.some(l => l.level === level && l.paragraphLayoutRef === ref &&
        METRIC_KEYS.every(k => l[k] === heading?.[k])))) {
    return "保留此处版式需要新的标题版式，已达到 64 个的上限。";
  }
}

function scopeText(content: StudioDirectContent, role: TypographyRole) {
  const fixedIds = new Set(content.owners?.flatMap(o => o.fixed ? o.blockIds : []) ??
    [...content.protection?.prefixIds ?? [],...content.protection?.suffixIds ?? []]);
  let count = 0;
  let fixed = 0;
  const matches = (b: DocBlock) => {
    if (role === "body") return b.type === "paragraph" || b.type === "image" || b.type === "list";
    if (role === "caption") return (b.type === "image" || b.type === "table") && b.caption !== undefined;
    if (role === "tableHeader") return b.type === "table" && b.headers.length > 0;
    if (role === "tableCell") return b.type === "table" && b.rows.length > 0;
    return b.type === "heading" ? role === "h"+b.level : role === b.type;
  };
  content.blocks.forEach(block => {
    if (!matches(block)) return;
    count++;
    if (fixedIds.has(block.id)) fixed++;
  });
  const existing = count ? "可能影响模板中的 "+count+" 项"+(fixed ? "（其中 "+fixed+" 项固定）" : "")+"。"
    : "模板中还没有使用该样式的内容。";
  return existing+"新建文档可复用「"+labelFor(role)+"」。";
}

export function reviewStyle(
  style: DirectStyleContext, content: StudioDirectContent, index: number, block: StyleBlock,
  report: SourceFormatReport, scope: Scope | undefined, role: TypographyRole | "",
): StyleReview {
  const profile = report.effectiveProfile;
  if (!profile || content.blocks[index] !== block) return { issue:"页面内容已改变，请重新选择。" };
  if (!scope) return {};
  const id = block.id;
  if (block.type === "image") {
    const placement = style.profile.picturePlacement;
    if (scope === "once") {
      if (!placement) return { issue:"尚未提取图片版式。请先从示例图片更新模板版式。" };
      const next = placePicture(block,placement,profile);
      const fixed = isFixed(content,id);
      if (fixed && !isAssignableBlock(next)) return { issue:"此版式无法在页边定位，不能用于固定图片。" };
      return {
        single:{ type:"placePicture", index, id, placement },
        impact:"仅将模板版式应用到这张图片。图片内容、替代文字及其他图片保持不变。",
      };
    }
    const captured = capturePicturePlacement(block,profile);
    if (deepEqual(captured,placement)) return { issue:"图片与模板的版式相同。" };
    return {
      reusable:{ placement:captured },
      impact:"保存图片的尺寸、位置和显示设置，供其他图片选用。已有图片不变，版式中不含图片文件或文字。",
    };
  }
  if (!role) return {};
  if (scope === "once") {
    if (role !== "body" && role !== "h1" && role !== "h2" && role !== "h3" && role !== "h4") {
      return { issue:"单处更改仅支持正文和一至四级标题。要提取此样式，请选择「更新模板样式」。" };
    }
    const issue = assignmentIssue(content,block,role,profile);
    if (issue) return { issue };
    return {
      single:{ type:"assignRole", index, id, role },
      impact:"本段由「"+labelFor(currentRole(block))+"」改为「"+labelFor(role)+"」。保留原文和局部格式，后续编号或目录可能随之变化。",
    };
  }
  const captured = captureTextStyle(report,style.profile,role);
  const { spec, changed, skipped, error } = captured;
  return {
    skipped, changed,
    impact:scopeText(content,role),
    ...(error || !changed.length ? { issue:error ?? "可提取的设置与目标样式相同。" } : { reusable:{ role,spec } }),
  };
}
