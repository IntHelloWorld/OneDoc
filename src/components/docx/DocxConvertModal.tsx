import { useEffect, useMemo, useState } from "react";
import {
  FileOutput,
  Layers,
  Loader2,
  ShieldCheck,
  Wand2,
  X,
} from "lucide-react";
import { mergeLibraryStyles } from "../../lib/style";
import { BUILTIN_STYLE_PRESETS } from "../../presets/stylePresets";
import { useAppStore } from "../../store/useAppStore";
import { OneDocAiPrismIcon } from "../common/BrandIcons";
import {
  UI_BTN_COBALT_CLS,
  UI_BTN_GHOST_CLS,
  UI_SELECT_CLS,
} from "../common/FormControls";
import { ModalDialog } from "../common/ModalDialog";

interface DocxConvertModalProps {
  open: boolean;
  filePath: string;
  fileName: string;
  onClose: () => void;
}

type StyleSourceMode = "template" | "analyze";

function stripDocxExtension(name: string): string {
  const trimmed = name.trim();
  const stripped = trimmed.replace(/\.(docx|doc)$/i, "");
  return stripped || "转换文档";
}

export function DocxConvertModal({
  open,
  filePath,
  fileName,
  onClose,
}: DocxConvertModalProps) {
  const dotxTemplates = useAppStore((s) => s.dotxTemplates);
  const workspacePath = useAppStore((s) => s.workspacePath);
  const convertDocxToOd = useAppStore((s) => s.convertDocxToOd);
  const startAnalyzeDocxForConvert = useAppStore(
    (s) => s.startAnalyzeDocxForConvert
  );
  const setPendingConvertOutputHint = useAppStore(
    (s) => s.setPendingConvertOutputHint
  );
  const showToast = useAppStore((s) => s.showToast);

  const [outputName, setOutputName] = useState(() =>
    stripDocxExtension(fileName)
  );
  const [sourceMode, setSourceMode] = useState<StyleSourceMode>("template");
  const [selectedStyleId, setSelectedStyleId] = useState<string>(
    () => BUILTIN_STYLE_PRESETS[0].id
  );
  const [busy, setBusy] = useState(false);

  const customLibraryStyles = useMemo(() => {
    const builtinIds = new Set(BUILTIN_STYLE_PRESETS.map((b) => b.id));
    return dotxTemplates
      .filter((d) => !builtinIds.has(d.id) && d.sourceKind !== "multibody_master")
      .map((d) => d.profile);
  }, [dotxTemplates]);

  const allStyles = useMemo(
    () => mergeLibraryStyles(dotxTemplates),
    [dotxTemplates]
  );

  useEffect(() => {
    if (!open) return;
    setOutputName(stripDocxExtension(fileName));
    setSourceMode("template");
    setBusy(false);

    const state = useAppStore.getState();
    const styles = state.getAllStyles();
    const matched = styles.find((s) => s.id === state.activeStyleId);
    setSelectedStyleId(matched?.id ?? styles[0]?.id ?? BUILTIN_STYLE_PRESETS[0].id);
  }, [open, filePath, fileName]);

  const selectedStyle = useMemo(
    () => allStyles.find((s) => s.id === selectedStyleId) ?? allStyles[0],
    [allStyles, selectedStyleId]
  );

  if (!open) return null;

  const cleanOutputStem = outputName.trim().replace(/\.od$/i, "");
  const previewOdName = `${cleanOutputStem || stripDocxExtension(fileName)}.od`;

  const handleConfirmTemplateConvert = async () => {
    const cleanName = outputName.trim();
    if (!cleanName) {
      showToast("info", "请输入目标 .od 文档文件名");
      return;
    }
    if (!selectedStyle) {
      showToast("error", "未找到可用的目标样式模板");
      return;
    }

    setBusy(true);
    try {
      const createdPath = await convertDocxToOd(
        filePath,
        selectedStyle,
        undefined,
        cleanName
      );
      if (createdPath) {
        onClose();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleStartAnalyzeAndMap = async () => {
    setBusy(true);
    setPendingConvertOutputHint(filePath, outputName.trim() || null);
    try {
      const analysis = await startAnalyzeDocxForConvert(filePath);
      if (analysis) {
        onClose();
      } else {
        setPendingConvertOutputHint(filePath, null);
      }
    } catch {
      setPendingConvertOutputHint(filePath, null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      closeDisabled={busy}
      size="lg"
      layer="base"
      ariaLabel="转为 OneDoc (.od) 文档"
      backdropClassName="no-print"
      panelClassName="max-w-xl! flex flex-col onedoc-modal-shadow"
    >
        {/* Header */}
        <div className="px-5 py-4 border-b border-[rgba(15,23,42,0.06)] bg-white flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#EFF6FF] text-[#2563EB] flex items-center justify-center shrink-0">
              <FileOutput className="w-4 h-4" strokeWidth={1.5} />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-[#0F172A] truncate">
                转为 OneDoc (.od) 文档
              </h2>
              <p className="text-[11.5px] text-[#475569] truncate mt-0.5">
                源文件：{fileName}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            title="关闭 (Esc)"
            aria-label="关闭转换弹窗"
            className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#EEF1F5] disabled:opacity-40 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-5 bg-white">
          {/* Output filename */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-semibold text-[#0F172A]">
                新 .od 文档名称
              </label>
              <span className="text-[11px] text-[#94A3B8]">
                {workspacePath ? "保存到当前工作区" : "保存到源文件同目录"}
              </span>
            </div>
            <div className="flex items-center bg-white border border-[rgba(15,23,42,0.10)] rounded-lg focus-within:border-[#2563EB] focus-within:ring-2 focus-within:ring-[#2563EB]/12 overflow-hidden transition-all">
              <input
                type="text"
                disabled={busy}
                value={outputName}
                onChange={(e) => setOutputName(e.target.value)}
                placeholder="输入新文档名称"
                className="flex-1 min-w-0 px-3 py-2 text-xs text-[#0F172A] placeholder:text-[#94A3B8] bg-transparent outline-none select-text"
              />
              <span className="px-2.5 py-2 text-xs font-mono font-medium text-[#64748B] bg-[#FAFBFC] border-l border-[rgba(15,23,42,0.06)] select-none shrink-0">
                .od
              </span>
            </div>
            <p className="text-[11px] text-[#475569]">
              将生成新文件：
              <code className="ml-1 px-1.5 py-0.5 rounded bg-[#EEF1F5] text-[#0F172A] font-mono text-[10.5px]">
                {previewOdName}
              </code>
            </p>
          </div>

          {/* Style source radio cards */}
          <div className="space-y-2.5">
            <div className="text-xs font-semibold text-[#0F172A]">
              选择目标样式来源
            </div>

            {/* Option 1: Apply existing template */}
            <div
              onClick={() => !busy && setSourceMode("template")}
              className={`p-3.5 rounded-xl border transition-all duration-150 cursor-pointer space-y-3 ${
                sourceMode === "template"
                  ? "border-[#2563EB] bg-[#EFF6FF]/40 ring-2 ring-[#2563EB]/12"
                  : "border-[rgba(15,23,42,0.08)] bg-[#FAFBFC] hover:bg-[#F2F4F7] hover:border-[rgba(15,23,42,0.14)]"
              }`}
            >
              <div className="flex items-start gap-2.5">
                <input
                  type="radio"
                  name="docx-convert-style-source"
                  checked={sourceMode === "template"}
                  onChange={() => setSourceMode("template")}
                  disabled={busy}
                  className="mt-0.5 accent-[#2563EB] cursor-pointer"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#0F172A]">
                    <Layers className="w-3.5 h-3.5 text-[#2563EB] shrink-0" strokeWidth={1.5} />
                    <span>方式 1：套用已有模板（内置 / 本机模板库）</span>
                  </div>
                  <p className="text-[11px] text-[#475569] mt-0.5 leading-relaxed">
                    直接提取正文结构并绑定选定模板的版心、字体与编号规范，一步创建可编辑 .od 文档。
                  </p>
                </div>
              </div>

              {sourceMode === "template" && (
                <div
                  className="pl-6 space-y-2"
                  onClick={(e) => e.stopPropagation()}
                >
                  <select
                    disabled={busy}
                    value={selectedStyle?.id ?? ""}
                    onChange={(e) => setSelectedStyleId(e.target.value)}
                    style={{ paddingRight: "2rem" }}
                    className={`${UI_SELECT_CLS} py-2`}
                  >
                    <optgroup label={`内置模板 (${BUILTIN_STYLE_PRESETS.length})`}>
                      {BUILTIN_STYLE_PRESETS.map((st) => (
                        <option key={st.id} value={st.id}>
                          {st.name}
                        </option>
                      ))}
                    </optgroup>
                    {customLibraryStyles.length > 0 && (
                      <optgroup
                        label={`自定义模板 (.odtpl / 本机模板库) (${customLibraryStyles.length})`}
                      >
                        {customLibraryStyles.map((st) => (
                          <option key={st.id} value={st.id}>
                            {st.name}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>

                  {selectedStyle && (
                    <div className="flex items-center flex-wrap gap-2 text-[11px] text-[#475569] bg-white px-2.5 py-1.5 rounded-lg border border-[rgba(15,23,42,0.06)] tabular-nums">
                      <span>
                        正文：{selectedStyle.typography.body.fontZh}{" "}
                        {selectedStyle.typography.body.sizePt}pt
                      </span>
                      <span className="text-[#CBD5E1]">·</span>
                      <span>
                        纸张：{selectedStyle.page.size}
                      </span>
                      <span className="text-[#CBD5E1]">·</span>
                      <span>
                        编号规范：
                        {selectedStyle.numbering.enabled
                          ? "自动编号"
                          : "未启用"}
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Option 2: Smart analyze own style & confirm role mapping */}
            <div
              onClick={() => !busy && setSourceMode("analyze")}
              className={`p-3.5 rounded-xl border transition-all duration-150 cursor-pointer ${
                sourceMode === "analyze"
                  ? "border-[#2563EB] bg-[#EFF6FF]/40 ring-2 ring-[#2563EB]/12"
                  : "border-[rgba(15,23,42,0.08)] bg-[#FAFBFC] hover:bg-[#F2F4F7] hover:border-[rgba(15,23,42,0.14)]"
              }`}
            >
              <div className="flex items-start gap-2.5">
                <input
                  type="radio"
                  name="docx-convert-style-source"
                  checked={sourceMode === "analyze"}
                  onChange={() => setSourceMode("analyze")}
                  disabled={busy}
                  className="mt-0.5 accent-[#2563EB] cursor-pointer"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#0F172A]">
                    <OneDocAiPrismIcon size="xs" variant="plain" />
                    <span>方式 2：智能提取本 .docx 自身样式并确认角色映射</span>
                  </div>
                  <p className="text-[11px] text-[#475569] mt-0.5 leading-relaxed">
                    自动聚类分析原文档各层级标题、正文、引用与题注排版特征，经您人工核对角色映射后直接生成高保真 .od 文档。
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Non-destructive boundary notice */}
          <div className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-[#FAFBFC] border border-[rgba(15,23,42,0.06)] text-[11.5px] text-[#475569]">
            <ShieldCheck className="w-4 h-4 text-[#0E7A5F] shrink-0" strokeWidth={1.5} />
            <span>原 .docx 文件保持不变，将在当前工作区生成全新的 .od 文档</span>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 bg-[#FAFBFC] border-t border-[rgba(15,23,42,0.06)] flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className={UI_BTN_GHOST_CLS}
          >
            取消
          </button>

          {sourceMode === "template" ? (
            <button
              type="button"
              disabled={busy || !outputName.trim()}
              onClick={() => void handleConfirmTemplateConvert()}
              className={`${UI_BTN_COBALT_CLS} px-4`}
            >
              {busy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
              ) : (
                <FileOutput className="w-3.5 h-3.5" strokeWidth={1.5} />
              )}
              <span>{busy ? "正在生成 .od..." : "创建 .od 文档"}</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleStartAnalyzeAndMap()}
              className={`${UI_BTN_COBALT_CLS} px-4`}
            >
              {busy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
              ) : (
                <Wand2 className="w-3.5 h-3.5" strokeWidth={1.5} />
              )}
              <span>{busy ? "正在分析 .docx 结构..." : "分析并确认映射"}</span>
            </button>
          )}
        </div>
    </ModalDialog>
  );
}
