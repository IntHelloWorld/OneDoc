import type {
  CatalogModelInfo,
  ModelApiProtocol,
  ThinkingLevel,
} from "../../types/agent";
import { UI_INPUT_CLS, UI_SELECT_CLS } from "../common/FormControls";

export const INPUT_CLASS = `${UI_INPUT_CLS} px-3 py-2`;

export const SELECT_CLASS = `${UI_SELECT_CLS} py-2 pr-8`;

const THINKING_STEPS: {
  value: ThinkingLevel;
  label: string;
  title: string;
}[] = [
  { value: "off", label: "关闭", title: "关闭推理思考 (Off)" },
  { value: "low", label: "低", title: "轻量推理思考 (Low)" },
  { value: "medium", label: "中", title: "均衡推理思考 (Medium)" },
  { value: "high", label: "高", title: "深度推理思考 (High)" },
];

export interface InferenceControlsProps {
  models?: CatalogModelInfo[];
  model: string;
  thinkingLevel: ThinkingLevel;
  temperature: number;
  modelPlaceholder?: string;
  onModelChange: (modelId: string, api?: ModelApiProtocol) => void;
  onThinkingChange: (level: ThinkingLevel) => void;
  onTemperatureChange: (temp: number) => void;
}

export function InferenceControls({
  models,
  model,
  thinkingLevel,
  temperature,
  modelPlaceholder,
  onModelChange,
  onThinkingChange,
  onTemperatureChange,
}: InferenceControlsProps) {
  const hasCatalogModels = Boolean(models && models.length > 0);
  const isModelInCatalog = Boolean(
    models && models.some((m) => m.id === model)
  );

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label className="block text-[11px] font-medium text-[#475569] mb-1.5">
            模型选择 (Model ID)
          </label>
          {hasCatalogModels && models ? (
            <select
              value={isModelInCatalog ? model : ""}
              onChange={(e) => {
                const found = models.find((item) => item.id === e.target.value);
                if (found) {
                  onModelChange(found.id, found.api);
                }
              }}
              style={{ paddingRight: "2rem" }}
              className={`${SELECT_CLASS} font-mono`}
            >
              {!isModelInCatalog && (
                <option value="">自定义: {model || "未选择"}</option>
              )}
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} ({m.id})
                </option>
              ))}
            </select>
          ) : (
            <input
              type="text"
              value={model}
              onChange={(e) => onModelChange(e.target.value)}
              placeholder={modelPlaceholder || "claude-sonnet-4-5"}
              className={`${INPUT_CLASS} font-mono`}
            />
          )}
        </div>

        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label className="text-[11px] font-medium text-[#475569]">
              随机度 (Temperature)
            </label>
            <span className="text-[11px] font-mono font-medium text-[#0F172A] bg-white border border-[rgba(15,23,42,0.08)] px-1.5 py-0.5 rounded-md tabular-nums">
              {temperature.toFixed(1)}
            </span>
          </div>
          <div className="h-8 flex items-center">
            <input
              type="range"
              min={0}
              max={1}
              step={0.1}
              value={temperature}
              onChange={(e) => onTemperatureChange(Number(e.target.value))}
              className="w-full accent-[#2563EB] cursor-pointer"
            />
          </div>
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="text-[11px] font-medium text-[#475569]">
          推理思考深度
        </div>
        <div
          role="radiogroup"
          aria-label="推理思考深度"
          className="inline-flex p-1 rounded-lg bg-[#EEF1F5]"
        >
          {THINKING_STEPS.map((step) => {
            const active = thinkingLevel === step.value;
            return (
              <button
                key={step.value}
                type="button"
                role="radio"
                aria-checked={active}
                title={step.title}
                onClick={() => onThinkingChange(step.value)}
                className={`px-4 py-1 rounded-[6px] text-xs transition-all duration-150 cursor-pointer ${
                  active
                    ? "bg-white text-[#0F172A] font-semibold shadow-[0_1px_2px_rgba(15,23,42,0.06)]"
                    : "text-[#475569] hover:text-[#0F172A] font-medium"
                }`}
              >
                {step.label}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
