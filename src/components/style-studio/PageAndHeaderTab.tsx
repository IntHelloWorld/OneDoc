import { ExternalLink, Lock } from "lucide-react";
import {
  UI_INPUT_CLS,
  UI_SELECT_CLS,
  UnitNumberInput,
} from "../common/FormControls";
import type {
  StyleProfile,
  TemplateHeaderFooterLockInfo,
} from "../../types/style";
import { PAGE_SIZES } from "./styleStudioHelpers";

import { StudioOutlineSkeletonSection } from "./StudioOutlineSkeletonSection";
import type { DocBlock } from "../../types/document";

export interface PageAndHeaderTabProps {
  draft: StyleProfile;
  onChangeDraft: (next: StyleProfile) => void;
  headerFooterLock?: TemplateHeaderFooterLockInfo;
  onEditFixedZonesInWord?: () => void;
  showOutlineSkeleton?: boolean;
  skeletonBlocks?: DocBlock[];
  onChangeSkeletonBlocks?: (next: DocBlock[]) => void;
  activeDocumentBlocks?: DocBlock[];
}

export function PageAndHeaderTab({
  draft,
  onChangeDraft,
  headerFooterLock,
  onEditFixedZonesInWord,
  showOutlineSkeleton = false,
  skeletonBlocks = [],
  onChangeSkeletonBlocks,
  activeDocumentBlocks,
}: PageAndHeaderTabProps) {
  const knownPageSize = Object.prototype.hasOwnProperty.call(
    PAGE_SIZES,
    draft.page.size
  );
  const isHfLocked = Boolean(headerFooterLock?.locked);

  return (
    <div className="space-y-4">
      <div className="p-4 rounded-xl border border-[rgba(15,23,42,0.06)] bg-[#FAFBFC] space-y-3.5">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold text-[#0F172A]">
            纸张规格与版心页边距
          </h3>
          <span className="text-[11px] font-mono text-[#64748B] tabular-nums">
            {draft.page.widthMm} × {draft.page.heightMm} mm
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div className="col-span-2">
            <label className="block text-[11px] font-medium text-[#475569] mb-1">
              纸张规格
            </label>
            <select
              value={knownPageSize ? draft.page.size : "Custom"}
              onChange={(e) => {
                const sz = e.target.value;
                const dims = PAGE_SIZES[sz];
                if (dims) {
                  onChangeDraft({
                    ...draft,
                    page: {
                      ...draft.page,
                      size: sz,
                      widthMm: dims.w,
                      heightMm: dims.h,
                    },
                  });
                } else {
                  onChangeDraft({
                    ...draft,
                    page: { ...draft.page, size: "Custom" },
                  });
                }
              }}
              style={{ paddingRight: "2rem" }}
              className={UI_SELECT_CLS}
            >
              <option value="A4">A4</option>
              <option value="B5">B5</option>
              <option value="Letter">Letter</option>
              <option value="A3">A3</option>
              {!knownPageSize && (
                <option value="Custom">
                  自定义 ({draft.page.widthMm}×{draft.page.heightMm})
                </option>
              )}
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-[#475569] mb-1">
              上边距
            </label>
            <UnitNumberInput
              value={draft.page.marginTopMm}
              step={0.5}
              unit="mm"
              onChange={(v) =>
                onChangeDraft({
                  ...draft,
                  page: { ...draft.page, marginTopMm: v },
                })
              }
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-[#475569] mb-1">
              下边距
            </label>
            <UnitNumberInput
              value={draft.page.marginBottomMm}
              step={0.5}
              unit="mm"
              onChange={(v) =>
                onChangeDraft({
                  ...draft,
                  page: { ...draft.page, marginBottomMm: v },
                })
              }
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-[#475569] mb-1">
              左边距
            </label>
            <UnitNumberInput
              value={draft.page.marginLeftMm}
              step={0.5}
              unit="mm"
              onChange={(v) =>
                onChangeDraft({
                  ...draft,
                  page: { ...draft.page, marginLeftMm: v },
                })
              }
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-[#475569] mb-1">
              右边距
            </label>
            <UnitNumberInput
              value={draft.page.marginRightMm}
              step={0.5}
              unit="mm"
              onChange={(v) =>
                onChangeDraft({
                  ...draft,
                  page: { ...draft.page, marginRightMm: v },
                })
              }
            />
          </div>
        </div>
      </div>

      <div className="p-4 rounded-xl border border-[rgba(15,23,42,0.06)] bg-[#FAFBFC] space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold text-[#0F172A]">页眉与页脚设置</h3>
          {isHfLocked && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-[#FEF3C7] text-[#92400E] border border-[#FDE68A]">
              <Lock className="w-3 h-3 text-[#D97706]" strokeWidth={1.5} />
              <span>固定区锁定</span>
            </span>
          )}
        </div>

        {isHfLocked && (
          <div
            data-testid="studio-hf-lock-banner"
            className="rounded-lg border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[11px] text-[#92400E] space-y-1.5"
          >
            <div className="font-medium leading-relaxed">
              当前 Word 原生母版包含复杂页眉/页脚对象（
              {headerFooterLock?.lockedParts.join("、") || "页眉页脚固定区"}
              ），为保留原始版式已锁定表单覆盖编辑。
            </div>
            {headerFooterLock && headerFooterLock.reasons.length > 0 && (
              <div className="text-[10.5px] text-[#B45309] leading-relaxed">
                锁定原因：{headerFooterLock.reasons.join("；")}
              </div>
            )}
            {onEditFixedZonesInWord && (
              <div>
                <button
                  type="button"
                  onClick={onEditFixedZonesInWord}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1D4ED8] hover:underline cursor-pointer"
                >
                  <ExternalLink className="w-3 h-3" strokeWidth={1.5} />
                  <span>在 Word 中编辑</span>
                </button>
              </div>
            )}
          </div>
        )}

        <div className={`space-y-3 ${isHfLocked ? "opacity-75" : ""}`}>
          <div className="flex flex-wrap items-center gap-4">
            <label
              className={`flex items-center gap-2 text-xs text-[#475569] select-none ${
                isHfLocked ? "cursor-not-allowed" : "cursor-pointer"
              }`}
            >
              <input
                type="checkbox"
                disabled={isHfLocked}
                checked={draft.headerFooter.showHeader}
                onChange={(e) =>
                  onChangeDraft({
                    ...draft,
                    headerFooter: {
                      ...draft.headerFooter,
                      showHeader: e.target.checked,
                    },
                  })
                }
                className="rounded accent-[#2563EB] cursor-pointer disabled:cursor-not-allowed"
              />
              <span>显示页眉</span>
            </label>
            <label
              className={`flex items-center gap-2 text-xs text-[#475569] select-none ${
                isHfLocked ? "cursor-not-allowed" : "cursor-pointer"
              }`}
            >
              <input
                type="checkbox"
                disabled={isHfLocked}
                checked={draft.headerFooter.headerBorderBottom}
                onChange={(e) =>
                  onChangeDraft({
                    ...draft,
                    headerFooter: {
                      ...draft.headerFooter,
                      headerBorderBottom: e.target.checked,
                    },
                  })
                }
                className="rounded accent-[#2563EB] cursor-pointer disabled:cursor-not-allowed"
              />
              <span>页眉底部分隔线</span>
            </label>
          </div>

          {draft.headerFooter.showHeader && (
            <div>
              <label className="block text-[11px] font-medium text-[#475569] mb-1">
                {draft.headerFooter.differentOddEven
                  ? "页眉文本（奇数页 / 默认）"
                  : "页眉文本"}
              </label>
              <input
                type="text"
                disabled={isHfLocked}
                value={draft.headerFooter.headerText}
                onChange={(e) =>
                  onChangeDraft({
                    ...draft,
                    headerFooter: {
                      ...draft.headerFooter,
                      headerText: e.target.value,
                    },
                  })
                }
                className={`${UI_INPUT_CLS} disabled:opacity-60 disabled:cursor-not-allowed`}
              />
            </div>
          )}

          <div className="pt-2 border-t border-[rgba(15,23,42,0.06)] space-y-3">
            <div className="flex flex-wrap items-center gap-4">
              <label
                className={`flex items-center gap-2 text-xs text-[#475569] select-none ${
                  isHfLocked ? "cursor-not-allowed" : "cursor-pointer"
                }`}
              >
                <input
                  type="checkbox"
                  disabled={isHfLocked}
                  checked={Boolean(draft.headerFooter.differentFirstPage)}
                  onChange={(e) =>
                    onChangeDraft({
                      ...draft,
                      headerFooter: {
                        ...draft.headerFooter,
                        differentFirstPage: e.target.checked,
                      },
                    })
                  }
                  className="rounded accent-[#2563EB] cursor-pointer disabled:cursor-not-allowed"
                />
                <span>首页不同（封面不显示页眉与页码）</span>
              </label>
              <label
                className={`flex items-center gap-2 text-xs text-[#475569] select-none ${
                  isHfLocked ? "cursor-not-allowed" : "cursor-pointer"
                }`}
              >
                <input
                  type="checkbox"
                  disabled={isHfLocked}
                  checked={Boolean(draft.headerFooter.differentOddEven)}
                  onChange={(e) =>
                    onChangeDraft({
                      ...draft,
                      headerFooter: {
                        ...draft.headerFooter,
                        differentOddEven: e.target.checked,
                      },
                    })
                  }
                  className="rounded accent-[#2563EB] cursor-pointer disabled:cursor-not-allowed"
                />
                <span>奇偶页不同页眉</span>
              </label>
            </div>

            {draft.headerFooter.differentOddEven && (
              <div>
                <label className="block text-[11px] font-medium text-[#475569] mb-1">
                  偶数页眉文本
                </label>
                <input
                  type="text"
                  disabled={isHfLocked}
                  value={draft.headerFooter.evenHeaderText ?? ""}
                  onChange={(e) =>
                    onChangeDraft({
                      ...draft,
                      headerFooter: {
                        ...draft.headerFooter,
                        evenHeaderText: e.target.value || undefined,
                      },
                    })
                  }
                  placeholder="如：章节标题或文档简名（留空则沿用默认页眉）"
                  className={`${UI_INPUT_CLS} disabled:opacity-60 disabled:cursor-not-allowed`}
                />
              </div>
            )}

            {draft.headerFooter.differentFirstPage && (
              <div className="grid grid-cols-1 gap-2.5">
                <div>
                  <label className="block text-[11px] font-medium text-[#475569] mb-1">
                    首页页眉文本（可选）
                  </label>
                  <input
                    type="text"
                    disabled={isHfLocked}
                    value={draft.headerFooter.firstPageHeaderText ?? ""}
                    onChange={(e) =>
                      onChangeDraft({
                        ...draft,
                        headerFooter: {
                          ...draft.headerFooter,
                          firstPageHeaderText: e.target.value || undefined,
                        },
                      })
                    }
                    placeholder="留空则首页/封面不显示页眉"
                    className={`${UI_INPUT_CLS} disabled:opacity-60 disabled:cursor-not-allowed`}
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-[#475569] mb-1">
                    首页页脚文本（可选）
                  </label>
                  <input
                    type="text"
                    disabled={isHfLocked}
                    value={draft.headerFooter.firstPageFooterText ?? ""}
                    onChange={(e) =>
                      onChangeDraft({
                        ...draft,
                        headerFooter: {
                          ...draft.headerFooter,
                          firstPageFooterText: e.target.value || undefined,
                        },
                      })
                    }
                    placeholder="留空则首页/封面不显示页脚"
                    className={`${UI_INPUT_CLS} disabled:opacity-60 disabled:cursor-not-allowed`}
                  />
                </div>
              </div>
            )}
          </div>
        </div>

        <div
          className={`pt-3 border-t border-[rgba(15,23,42,0.06)] space-y-3 ${
            isHfLocked ? "opacity-75" : ""
          }`}
        >
          <div className="flex flex-wrap items-center gap-4">
            <label
              className={`flex items-center gap-2 text-xs text-[#475569] select-none ${
                isHfLocked ? "cursor-not-allowed" : "cursor-pointer"
              }`}
            >
              <input
                type="checkbox"
                disabled={isHfLocked}
                checked={draft.headerFooter.showFooter}
                onChange={(e) =>
                  onChangeDraft({
                    ...draft,
                    headerFooter: {
                      ...draft.headerFooter,
                      showFooter: e.target.checked,
                    },
                  })
                }
                className="rounded accent-[#2563EB] cursor-pointer disabled:cursor-not-allowed"
              />
              <span>启用页脚</span>
            </label>
            <label
              className={`flex items-center gap-2 text-xs text-[#475569] select-none ${
                isHfLocked ? "cursor-not-allowed" : "cursor-pointer"
              }`}
            >
              <input
                type="checkbox"
                disabled={isHfLocked}
                checked={draft.headerFooter.showPageNumber}
                onChange={(e) =>
                  onChangeDraft({
                    ...draft,
                    headerFooter: {
                      ...draft.headerFooter,
                      showPageNumber: e.target.checked,
                    },
                  })
                }
                className="rounded accent-[#2563EB] cursor-pointer disabled:cursor-not-allowed"
              />
              <span>自动页码</span>
            </label>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="col-span-2">
              <label className="block text-[11px] font-medium text-[#475569] mb-1">
                页脚附注文本
              </label>
              <input
                type="text"
                disabled={isHfLocked}
                value={draft.headerFooter.footerText}
                onChange={(e) =>
                  onChangeDraft({
                    ...draft,
                    headerFooter: {
                      ...draft.headerFooter,
                      footerText: e.target.value,
                    },
                  })
                }
                className={`${UI_INPUT_CLS} disabled:opacity-60 disabled:cursor-not-allowed`}
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[#475569] mb-1">
                页码格式
              </label>
              <select
                disabled={isHfLocked}
                value={draft.headerFooter.pageNumberFormat}
                onChange={(e) =>
                  onChangeDraft({
                    ...draft,
                    headerFooter: {
                      ...draft.headerFooter,
                      pageNumberFormat: e.target.value,
                    },
                  })
                }
                style={{ paddingRight: "2rem" }}
                className={`${UI_SELECT_CLS} disabled:opacity-60 disabled:cursor-not-allowed`}
              >
                <option value="plain">纯数字 (1)</option>
                <option value="dash">公文一字线 (— 1 —)</option>
                <option value="of_total">共几页 (1 / N)</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[#475569] mb-1">
                页码对齐
              </label>
              <select
                disabled={isHfLocked}
                value={draft.headerFooter.pageNumberAlign}
                onChange={(e) =>
                  onChangeDraft({
                    ...draft,
                    headerFooter: {
                      ...draft.headerFooter,
                      pageNumberAlign: e.target.value,
                    },
                  })
                }
                style={{ paddingRight: "2rem" }}
                className={`${UI_SELECT_CLS} disabled:opacity-60 disabled:cursor-not-allowed`}
              >
                <option value="left">居左</option>
                <option value="center">居中</option>
                <option value="right">居右</option>
              </select>
            </div>
          </div>
        </div>
      </div>
      {showOutlineSkeleton && onChangeSkeletonBlocks ? (
        <StudioOutlineSkeletonSection
          skeletonBlocks={skeletonBlocks}
          layouts={draft.headingLayouts}
          onChangeSkeletonBlocks={onChangeSkeletonBlocks}
          activeDocumentBlocks={activeDocumentBlocks}
        />
      ) : null}
    </div>
  );
}
