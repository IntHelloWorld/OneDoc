import type { StudioDirectChanges, StudioDirectContent, StudioWordLayout } from "./studioPageMap";
import type { DocBlock, DocDocument } from "./document";
import type {
  BodyChildRange,
  DotxRoleMap,
  DoubleNumberingReport,
  HfSectionScope,
  StudioZoneSelection,
  StyleProfile,
  TextStyleSpec,
  TemplateFieldDef,
  TemplateSlotMeta,
} from "./style";

export type { BodyChildRange, StudioZoneSelection } from "./style";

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
  baseProfile: StyleProfile;
  roleMap?: DotxRoleMap;
  zoneSelection?: StudioZoneSelection;
}

export interface OpenStudioSourceRequest {
  sourceFirst: true;
  sourceFilePath: string;
  baseProfile: StyleProfile;
}

export type StudioSourceSessionInfo = Pick<StudioDraftSessionInfo,
  "sessionId" | "sourceDocKey" | "draftDocKey" | "fieldRevision" | "sourceBody">;

export interface OpenStudioLibrarySessionRequest {
  templateId: string;
  expectedRevision: string;
  expectedShellHash: string;
}

export interface StudioLibrarySessionInfo {
  ordinaryBlocks?: DocBlock[];
  exampleIds?: string[];
  sessionId: string;
  draftDocKey: string;
  fieldRevision: number;
  templateId: string;
  templateRevision: string;
  shellHash: string;
}

export interface StudioDraftSessionInfo {
  sourceBody?: TextStyleSpec;
  fieldRevision: number;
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
  slotMeta?: TemplateSlotMeta;
  importedDoc: DocDocument;
  conversionDiagnostics: StudioConversionDiagnostic[];
  anchorMappings: StudioAnchorMapping[];
  warnings: string[];
  doubleNumbering?: DoubleNumberingReport;
}

export interface RenderStudioDraftPdfRequest {
  expectedFieldRevision: number;
  sessionId: string;
  revision: number;
  effectiveProfile: StyleProfile;
  roleMap?: DotxRoleMap;
  headingNumberingMode?: string;
  doc: DocDocument;
  zoneSelection?: StudioZoneSelection;
  engine?: string;
  timeoutMs?: number;
}

export type StudioPageMode = "reference" | "authoring" | "complete" | "starting";

export interface StudioDirectDraft {
  changes?: StudioDirectChanges;
  effectiveProfile: StyleProfile;
  headingNumberingMode?: string;
}

export interface StudioRangeImpact {
  revision: { masterRevision:string; generation:number };
  moves: {
    blockId:string;
    fromOwner:string;
    toOwner:string;
    wasFixed:boolean;
    nowFixed:boolean;
  }[];
  retiredOwnerIds:string[];
  tableIds:string[];
  anchorIds:string[];
  sectionIds:string[];
  occurrenceIds:string[];
  singleWritableSpan:boolean;
}

export type StudioRangeEdit =
  | { type:"fix"; ids:string[] }
  | { type:"resize" | "release"; ownerId:string; ids:string[] };

/** All physical children in document order, from one mapped reference. */
export interface StudioSourceRangeRequest {
  sessionId: string;
  revision: number;
  fieldRevision: number;
  generation: string;
  inputSha256: string;
  pdfSha256: string;
  children: number[];
  /** Keep the current, verified selection for a later review in this session. */
  retain?: true;
  /** Native receipts for selections in this or previous print windows. */
  retained?: string[];
}

export interface ConfirmStudioSourceRangeRequest {
  source: StudioSourceRangeRequest;
  review: StudioSourceRangeReview;
  effectiveProfile: StyleProfile;
  headingNumberingMode?: string;
}

export interface StudioSourceRegion {
  startChildIdx: number;
  endChildIdxExclusive: number;
  tables: number;
}

export interface StudioSourceRangeReview extends StudioSourceRegion {
  reviewId: string;
  totalChildren: number;
  /** In document order when the review contains multiple regions. */
  regions?: StudioSourceRegion[];
}

export interface StudioRangeRequest {
  sessionId:string;
  revision:number;
  generation:string;
  inputSha256:string;
  directDraft:StudioDirectDraft;
  action:StudioRangeEdit
    | { type:"confirm"; reviewId:string; impact:StudioRangeImpact }
    | { type:"cancel"; reviewId:string };
}

export type StudioRangeReply =
  | { type:"review"; reviewId:string; impact:StudioRangeImpact }
  | { type:"confirmed"; receipt:string }
  | { type:"cancelled" };

export type RenderStudioPagesRequest = {
  mapPages?: number[];
  sessionId: string;
  documentId: string;
  revision: number;
  expectedFieldRevision: number;
  engine: "word";
  timeoutMs?: number;
} & (
  | { mode: "reference"; draft?: never; directDraft?: never }
  | {
      mode: "authoring";
      draft?: never;
      directDraft: StudioDirectDraft;
    }
  | {
      mode: "complete" | "starting";
      draft?: never;
      mapPages?: never;
      directDraft: StudioDirectDraft;
    }
  | {
      mode: Exclude<StudioPageMode, "reference">;
      directDraft?: never;
      draft: Pick<RenderStudioDraftPdfRequest,
        "effectiveProfile" | "roleMap" | "headingNumberingMode" | "doc" | "zoneSelection">;
    }
);

export interface StudioPagination {
  directContent?: StudioDirectContent;
  layout?: StudioWordLayout;
  sessionId: string;
  documentId: string;
  revision: number;
  fieldRevision: number;
  mode: StudioPageMode;
  engine: "word";
  engineVersion?: string;
  generation: string;
  inputSha256: string;
  environmentSha256: string;
  pdfSha256: string;
  pdfBase64: string;
}

export interface RenderStudioDraftPdfResult {
  fieldRevision: number;
  sessionId: string;
  revision: number;
  docKey: string;
  ok: boolean;
  cached: boolean;
  durationMs: number;
  pdfPath?: string;
  engine?: string;
  engineVersion?: string;
  isTruthGrade?: boolean;
  pages?: number;
  cancelled?: boolean;
  superseded?: boolean;
  degradedToApprox?: boolean;
  needsUserOpenInWord?: boolean;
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
  changes?: string[];
}

export interface DocxFieldSummary {
  totalCount: number;
  placeholderKeys: string[];
  docpropertyKeys: string[];
  corePropertyKeys: string[];
  fields: TemplateFieldDef[];
}

export interface DocxBodyChild {
  /** Zero-based position among the direct body children, excluding final sectPr. */
  childIdx: number;
  kind: "paragraph" | "table" | "other";
  previewText: string;
  anchorBlockId?: string;
  sectionIndex: number;
  containsToc: boolean;
  hasSectionBreak: boolean;
  fieldKeys?: string[];
}

export interface DocxBookmarkLink {
  name: string;
  /** Omitted for a reference in a header or footer. */
  sourceChildIdx?: number;
  /** ZIP part path for references originating in a header or footer. */
  sourcePart?: string;
  targetChildIdx: number;
}

export interface DocxHeaderFooterPart {
  part: string;
  fieldKeys: string[];
}

export interface DocxBodyStructureReport {
  totalTopLevelChildren: number;
  children: DocxBodyChild[];
  bookmarkLinks?: DocxBookmarkLink[];
  headerFooterParts?: DocxHeaderFooterPart[];
  headerFooterScopes?: HfSectionScope[];
  existingSlotChildIndices: number[];
  groups: DocxBodyGroup[];
  cutBoundaries: DocxCutBoundary[];
  tocNotices: DocxTocNotice[];
  fieldsSummary: DocxFieldSummary;
  containsToc?: boolean;
  warnings: string[];
}

export type AttachAlignStatus = "aligned" | "partial" | "divergent";

export interface AttachExemplarAlignRequest {
  sourceFilePath: string;
  templateId?: string;
  expectedShellHash?: string;
  currentDraft?: StyleProfile;
  zoneSelection?: StudioZoneSelection;
  manualOverridePointers?: string[];
  existingFieldKeys?: string[];
}

export interface AttachAlignFieldItem {
  key: string;
  label: string;
  status: "matched" | "unmatched_in_source" | "added_in_source" | string;
  savedPart?: string;
  sourceAnchorId?: string;
  detail: string;
}

export interface AttachAlignReviewItem {
  kind: "fixed_zone" | "field" | "header_footer" | "slot_mode" | string;
  label: string;
  detail: string;
  anchorBlockId?: string;
}

export interface AttachExemplarAlignmentReport {
  status: AttachAlignStatus;
  summary: string;
  shellHashMatched: boolean;
  savedShellHash?: string;
  alignedShellHash?: string;
  preservedOverrideCount: number;
  preservedOverridePointers?: string[];
  preservedFieldKeys?: string[];
  unmatchedFieldKeys?: string[];
  fieldItems?: AttachAlignFieldItem[];
  reviewItems?: AttachAlignReviewItem[];
  reconciledProfile?: StyleProfile;
  structureReport?: DocxBodyStructureReport;
}
