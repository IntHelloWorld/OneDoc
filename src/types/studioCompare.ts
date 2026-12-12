import type { DocDocument } from "./document";
import type {
  BodyChildRange,
  DotxRoleMap,
  DoubleNumberingReport,
  ExemplarStylePool,
  StudioZoneSelection,
  StyleProfile,
  TemplateFieldDef,
  TemplateSlotMeta,
} from "./style";

export type { BodyChildRange, StudioZoneSelection } from "./style";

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
  exemplarStylePool?: ExemplarStylePool;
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
  slotMeta?: TemplateSlotMeta;
  error?: string;
}


export interface DocxCutBoundary {
  cutIdx: number;
  allowed: boolean;
  anchorBlockId?: string;
  disabledReason?: string;
  nearestLegalCutIndex?: number;
  sectionBreakAtBoundary?: boolean;
  sectionIndexAfter?: number;
  pageNumberFormat?: string;
  pageNumberRestart?: number;
  headerFooterChanged?: boolean;
  sectionChangeSummary?: string;
}

export interface DocxBodyGroup {
  groupId: string;
  kind: string;
  title: string;
  previewText: string;
  range: BodyChildRange;
  childCount: number;
  anchorBlockId?: string;
  headingLevel?: number;
  containsToc: boolean;
  hasSectionBreak: boolean;
  hasPageBreak: boolean;
  sectionIndex?: number;
  sectionBreakAfter?: boolean;
  pageNumberFormat?: string;
  pageNumberRestart?: number;
  headerFooterChanged?: boolean;
  sectionChangeSummary?: string;
}

export interface DocxTocNotice {
  code: string;
  message: string;
  range: BodyChildRange;
  anchorBlockId?: string;
  defaultAction?: string;
  staticWarning?: string;
}

export interface DocxFieldSummary {
  totalCount: number;
  placeholderKeys: string[];
  docpropertyKeys: string[];
  corePropertyKeys: string[];
  fields: TemplateFieldDef[];
}

export interface DocxBodyStructureReport {
  totalTopLevelChildren: number;
  existingSlotChildIndices: number[];
  groups: DocxBodyGroup[];
  cutBoundaries: DocxCutBoundary[];
  tocNotices: DocxTocNotice[];
  fieldsSummary: DocxFieldSummary;
  recommendedRange?: BodyChildRange;
  containsToc?: boolean;
  warnings: string[];
}
