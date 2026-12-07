import type { DocDocument } from "./document";
import type {
  DotxRoleMap,
  DoubleNumberingReport,
  StyleProfile,
  TemplateSlotMeta,
} from "./style";

export type StudioZoneSelection =
  | { mode: "autoCompat" }
  | { mode: "autoStrict" }
  | {
      mode: "userTopLevelRange";
      startChildIdx: number;
      endChildIdxExclusive: number;
    }
  | { mode: "styleOnly" };

export interface StudioPreviewScope {
  startBlockIndex: number;
  endBlockIndexExclusive: number;
  label: string;
}

export interface StudioConversionDiagnostic {
  code: string;
  severity: string;
  category: string;
  message: string;
  blockId?: string;
  sourceBookmark?: string;
  detail?: string;
}

export interface StudioAnchorMapping {
  sourceAnchorId: string;
  draftBlockId: string;
  blockType: string;
  label?: string;
  sourceTopLevelIndex: number;
  isPrefixFixed: boolean;
}

export interface OpenStudioDraftSessionRequest {
  sourceFilePath: string;
  sessionId?: string;
  baseProfile?: StyleProfile;
  roleOverrides?: Record<string, string>;
  zoneSelection?: StudioZoneSelection;
}

export interface StudioDraftSessionInfo {
  sessionId: string;
  sourceFilePath: string;
  sourceRenderPath: string;
  sourceDocKey: string;
  draftDocKey: string;
  sourceKind: string;
  dotxNormalizedInMemory: boolean;
  convertedFromLegacy: boolean;
  profile: StyleProfile;
  roleMap: DotxRoleMap;
  slotMeta: TemplateSlotMeta;
  importedDoc: DocDocument;
  conversionDiagnostics: StudioConversionDiagnostic[];
  anchorMappings: StudioAnchorMapping[];
  warnings: string[];
  doubleNumbering?: DoubleNumberingReport;
}

export interface RenderStudioDraftPdfRequest {
  sessionId: string;
  revision: number;
  effectiveProfile: StyleProfile;
  roleMap?: DotxRoleMap;
  headingNumberingMode?: string;
  doc?: DocDocument;
  zoneSelection?: StudioZoneSelection;
  previewScope?: StudioPreviewScope;
  engine?: string;
  timeoutMs?: number;
}

export interface RenderStudioDraftPdfResult {
  sessionId: string;
  revision: number;
  docKey: string;
  ok: boolean;
  cached: boolean;
  durationMs: number;
  scoped: boolean;
  pdfPath?: string;
  engine?: string;
  engineVersion?: string;
  isTruthGrade?: boolean;
  pages?: number;
  cancelled?: boolean;
  superseded?: boolean;
  degradedToApprox?: boolean;
  needsUserOpenInWord?: boolean;
  scopeLabel?: string;
  warnings: string[];
  error?: string;
}
