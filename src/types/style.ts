import type { DocBlock } from "./document";

export interface PageSetup {
  size: "A4" | "B5" | "Letter" | string;
  widthMm: number;
  heightMm: number;
  marginTopMm: number;
  marginBottomMm: number;
  marginLeftMm: number;
  marginRightMm: number;
  docGridType?: "none" | "lines" | "linesAndChars" | string;
  docGridLinePitchPt?: number;
  docGridCharSpacePt?: number;
  headerDistanceMm?: number;
  footerDistanceMm?: number;
  gutterMm?: number;
}

export interface HeaderFooterConfig {
  showHeader: boolean;
  headerText: string;
  headerBorderBottom: boolean;
  showFooter: boolean;
  footerText: string;
  showPageNumber: boolean;
  pageNumberFormat: "plain" | "dash" | "of_total" | string;
  pageNumberAlign: "left" | "center" | "right" | string;
  differentFirstPage?: boolean;
  differentOddEven?: boolean;
  evenHeaderText?: string;
  firstPageHeaderText?: string;
  firstPageFooterText?: string;
  evenFooterAlign?: "left" | "center" | "right" | string;
  evenPageNumberAlign?: "left" | "center" | "right" | string;
  pageNumberSizePt?: number;
  pageNumberFont?: string;
}

export interface ColorPalette {
  primary: string;
  accent: string;
  text: string;
  muted: string;
  border: string;
  tableHeaderBg: string;
  tableZebraBg: string;
  calloutBg: string;
}

export interface TextStyleSpec {
  fontZh: string;
  fontEn: string;
  sizePt: number;
  bold: boolean;
  italic: boolean;
  color: string;
  align: "left" | "center" | "right" | "justify" | string;
  lineSpacingRule: "multiple" | "exact" | "atLeast" | string;
  lineSpacingValue: number;
  spaceBeforePt: number;
  spaceAfterPt: number;
  firstLineIndentChars: number;
  keepWithNext?: boolean;
  borderBottom?: boolean;
  backgroundColor?: string;
}

export interface TypographySet {
  title: TextStyleSpec;
  subtitle: TextStyleSpec;
  h1: TextStyleSpec;
  h2: TextStyleSpec;
  h3: TextStyleSpec;
  h4: TextStyleSpec;
  body: TextStyleSpec;
  quote: TextStyleSpec;
  caption: TextStyleSpec;
  tableHeader: TextStyleSpec;
  tableCell: TextStyleSpec;
}

export type HeadingNumberingSchemeId =
  | "none"
  | "gov"
  | "academic"
  | "chapter"
  | "custom";

export interface HeadingNumbering {
  /**
   * 自动标题编号开关：
   * - `true`：`.od` 源码仅存纯语义标题，渲染、大纲与导出期由 `computeHeadingNumbers` 实时注入计算编号。
   * - `false`：自由写作模式，标题保持字面文本，不自动注入编号。
   */
  enabled: boolean;
  /** 一级标题编号模板（留空表示该级不参与自动编号） */
  h1Pattern: string;
  /** 二级标题编号模板（留空表示该级不参与自动编号） */
  h2Pattern: string;
  /** 三级标题编号模板（留空表示该级不参与自动编号） */
  h3Pattern: string;
  /** 四级标题编号模板（留空表示该级不参与自动编号） */
  h4Pattern: string;
  /** 编号方案预设标识 */
  schemeId?: HeadingNumberingSchemeId;
  /** 编号前缀与标题正文之间的间隔 */
  suffix?: "none" | "space";
  /** 不参与自动编号的一级标题名称（默认 `["摘要", "目录", "参考文献", "致谢", "附录"]`） */
  unnumberedTitles?: string[];
  /** DOCX 导出编号模式（默认 `"text"`：编译期注入计算编号） */
  exportMode?: "text" | "native";
}

export interface TableStyleSpec {
  style: "three_line" | "zebra" | "grid" | string;
  borderColor: string;
  headerBg: string;
  headerTextColor: string;
  zebraBg: string;
  repeatHeader: boolean;
  cellPaddingPt: number;
}

export interface StyleProfile {
  schemaVersion?: number;
  id: string;
  name: string;
  description: string;
  category: "report" | "gov" | "academic" | "bid" | "custom" | string;
  page: PageSetup;
  headerFooter: HeaderFooterConfig;
  colors: ColorPalette;
  typography: TypographySet;
  numbering: HeadingNumbering;
  table: TableStyleSpec;
}

/** Flat RFC 6901 JSON Pointer map, e.g. { "/headerFooter/headerText": "XX标书" } */
export type DocStyleOverrides = Record<string, unknown>;

export interface StyleOverrideConflict {
  pointer: string;
  label: string;
  oldTemplateValue: unknown;
  newTemplateValue: unknown;
  overrideValue: unknown;
}

export type InferredRole =
  | "title"
  | "subtitle"
  | "h1"
  | "h2"
  | "h3"
  | "h4"
  | "body"
  | "quote"
  | "caption"
  | "ignore";

export interface InferredRoleCluster {
  clusterId: string;
  suggestedRole: InferredRole | string;
  confidence: number;
  paragraphCount: number;
  sampleTexts: string[];
  spec: TextStyleSpec;
  detectedNumberingPattern?: string;
}

export interface DocxStyleAnalysis {
  profile: StyleProfile;
  summary: string[];
  clusters: InferredRoleCluster[];
  warnings: string[];
  stylePool?: ExemplarStylePool;
  doubleNumbering?: DoubleNumberingReport;
}

export interface ExtractedStyleResult {
  profile: StyleProfile;
  summary: string[];
}

export interface DotxRoleMap {
  title?: string;
  subtitle?: string;
  h1?: string;
  h2?: string;
  h3?: string;
  h4?: string;
  body?: string;
  quote?: string;
  caption?: string;
  table?: string;
  tableHeader?: string;
  tableBody?: string;
  headerFooter?: string;
  roleAliases?: Record<string, string[]>;
  primaryContentOwners?: Record<string, string>;
}

export type DoubleNumberingSeverity = "suspected" | "confirmed";

export interface DoubleNumberingStyleHit {
  role: string;
  styleId: string;
  styleName: string;
  numId?: string;
  ilvl?: number;
  viaBasedOn?: string;
  sampleFormat?: string;
  expectedHeading?: string;
  actualCombinedPreview?: string;
  severity?: DoubleNumberingSeverity | string;
}

export interface DoubleNumberingReport {
  hasNativeHeadingNumbering: boolean;
  affectedRoles: DoubleNumberingStyleHit[];
  recommendedChoice: string;
  summary: string;
  severity?: DoubleNumberingSeverity | string;
  sampleExpectedHeading?: string;
  sampleActualCombinedPreview?: string;
}

export type TemplateSlotFlowMode = "independentPage" | "inlineFlow";

export type TemplateSlotKind =
  | "bodyTag"
  | "bodyPlaceholder"
  | "userSelectedRange"
  | "styleOnly";

export interface TemplateSlotMeta {
  kind: TemplateSlotKind;
  prefixFlow?: TemplateSlotFlowMode;
  suffixFlow?: TemplateSlotFlowMode;
  hasPrefix: boolean;
  hasSuffix: boolean;
  slotSectionIndex: number;
}

export type TemplateFieldLocation =
  | "prefixBody"
  | "prefixTable"
  | "suffixBody"
  | "suffixTable"
  | "header"
  | "footer"
  | "textboxChoice"
  | "textboxFallback";

export interface TemplateFieldDef {
  key: string;
  label: string;
  sourceKind: string;
  locations: TemplateFieldLocation[];
  required: boolean;
  hasFallbackCoverage?: boolean;
}

export interface TemplateFieldDiagnostic {
  severity: string;
  code: string;
  message: string;
  part?: string;
  rawToken?: string;
}

export interface TemplateSkeleton {
  version: number;
  blocks: DocBlock[];
}

export interface TemplateSnippet {
  id: string;
  title: string;
  description?: string;
  blocks: DocBlock[];
}

export interface DotxTemplateEntry {
  id: string;
  name: string;
  description: string;
  category: string;
  shellHash: string;
  templateRevision?: string;
  sourceKind: string;
  profile: StyleProfile;
  roleMap: DotxRoleMap;
  fonts: string[];
  warnings: string[];
  doubleNumbering?: DoubleNumberingReport;
  shellRefreshed?: boolean;
  slotMeta?: TemplateSlotMeta;
  fields?: TemplateFieldDef[];
  diagnostics?: TemplateFieldDiagnostic[];
  skeleton?: TemplateSkeleton;
  snippets?: TemplateSnippet[];
}

export interface TemplateEditCopySessionInfo {
  sessionId: string;
  templateId: string;
  templateName: string;
  baseShellHash: string;
  baseTemplateRevision?: string;
  editCopyPath: string;
  initialFileSha256: string;
  initialMtimeMs: number;
}

export interface TemplateFieldModification {
  key: string;
  before: TemplateFieldDef;
  after: TemplateFieldDef;
}

export interface TemplateFieldSchemaDiff {
  added: TemplateFieldDef[];
  removed: TemplateFieldDef[];
  modified: TemplateFieldModification[];
  affectedFilledKeys: string[];
}

export type FixedZoneReloadFieldStatus =
  | "matched"
  | "needsRelocation"
  | "invalidated";

export interface FixedZoneReloadFieldItem {
  key: string;
  label: string;
  status: FixedZoneReloadFieldStatus;
  part: string;
  zone: string;
  paraIndex: number;
  beforeContext: string;
  afterContext: string;
  basePart?: string;
  baseParaIndex?: number;
  baseBeforeContext?: string;
  baseAfterContext?: string;
  clueSummary: string;
  hint?: string;
  affectedFilled: boolean;
}

export interface FixedZoneReloadFieldDiffReport {
  matched: FixedZoneReloadFieldItem[];
  needsRelocation: FixedZoneReloadFieldItem[];
  invalidated: FixedZoneReloadFieldItem[];
  addedKeys?: string[];
  summary: string;
}

export interface TemplateReloadDiff {
  sessionId: string;
  candidateToken: string;
  templateId: string;
  baseShellHash: string;
  candidateShellHash: string;
  baseTemplateRevision?: string;
  candidateTemplateRevision?: string;
  prefixChanged: boolean;
  suffixChanged: boolean;
  slotKindBefore?: TemplateSlotKind;
  slotKindAfter?: TemplateSlotKind;
  prefixFlowBefore?: TemplateSlotFlowMode;
  prefixFlowAfter?: TemplateSlotFlowMode;
  suffixFlowBefore?: TemplateSlotFlowMode;
  suffixFlowAfter?: TemplateSlotFlowMode;
  styleChanged: boolean;
  styleDiffSummary: string[];
  fieldDiff: TemplateFieldSchemaDiff;
  fixedZoneFieldDiff?: FixedZoneReloadFieldDiffReport;
  skeletonChanged: boolean;
  snippetsChanged: boolean;
  warnings: string[];
  candidateEntry: DotxTemplateEntry;
}

export interface SaveAsTemplateRequest {
  name: string;
  description?: string;
  category: string;
  styleProfile: StyleProfile;
  sourceOdPath?: string;
  sourceNativeTemplateId?: string;
  sourceNativeShellHash?: string;
  includeSkeletonBlocks?: DocBlock[];
  includeSnippets?: TemplateSnippet[];
}

export interface TemplateLeakTextItem {
  part: string;
  zone: "prefix" | "suffix" | "header" | "footer";
  text: string;
}

export interface TemplateLeakImageItem {
  path: string;
  format: string;
  widthPx: number;
  heightPx: number;
  sizeBytes: number;
  referencedParts: string[];
}

export interface TemplateLeakHeadingItem {
  blockId: string;
  level: number;
  text: string;
}

export interface TemplateLeakCustomPropItem {
  name: string;
  referencedByField: boolean;
  willStripOnSave: boolean;
  valuePreview?: string;
}

export interface TemplateSanitizationNotice {
  code: string;
  severity: string;
  message: string;
  part?: string;
}

export interface TemplateHeaderFooterLockInfo {
  locked: boolean;
  lockedParts: string[];
  reasons: string[];
}

export interface BodyChildRange {
  startChildIdx: number;
  endChildIdxExclusive: number;
}

export type StudioZoneSelection =
  | { mode: "autoCompat" }
  | { mode: "autoStrict" }
  | {
      mode: "userTopLevelRange";
      startChildIdx: number;
      endChildIdxExclusive: number;
      excludedRanges?: BodyChildRange[];
    }
  | { mode: "styleOnly" };

export interface TemplateLeakDocPropItem {
  part: string;
  key: string;
  value: string;
}

export interface TemplateLeakAuditRequest {
  sessionId?: string;
  templateId?: string;
  sourceOdPath?: string;
  sourceFilePath?: string;
  expectedShellHash?: string;
  expectedRevision?: string;
  draftSkeleton?: TemplateSkeleton;
  zoneSelection?: StudioZoneSelection;
  profileOverride?: StyleProfile;
  stripMetadata?: boolean;
  netPackage?: boolean;
}

export interface TemplateLeakAuditReport {
  templateId?: string;
  shellHash?: string;
  templateRevision?: string;
  fixedZoneTexts: TemplateLeakTextItem[];
  embeddedImages: TemplateLeakImageItem[];
  outlineHeadings: TemplateLeakHeadingItem[];
  customProperties: TemplateLeakCustomPropItem[];
  sanitizationNotices: TemplateSanitizationNotice[];
  headerFooterLock: TemplateHeaderFooterLockInfo;
  docPropsItems?: TemplateLeakDocPropItem[];
}

export interface SharedStyleSplitInfo {
  role: string;
  originalStyleId: string;
  derivedStyleId: string;
}

export interface StudioTemplateSaveRequest {
  templateId?: string;
  expectedRevision?: string;
  name: string;
  description?: string;
  category: string;
  effectiveProfile: StyleProfile;
  roleMap?: DotxRoleMap;
  headingNumberingMode?: "native" | "suppress" | "none";
  skeleton?: TemplateSkeleton;
  clearSkeleton?: boolean;
  snippets?: TemplateSnippet[];
  clearSnippets?: boolean;
  sharedStyleConflictStrategy?: "reject" | "split_derived";
  applyToLibrary: boolean;
  upgradeCurrentDocument: boolean;
  activeOdPath?: string;
  sourceNativeTemplateId?: string;
  sourceNativeShellHash?: string;
  sourceFilePath?: string;
  sessionId?: string;
  zoneSelection?: StudioZoneSelection;
  nextDocOverrides?: DocStyleOverrides;
}

export interface StudioTemplateSaveResult {
  entry: DotxTemplateEntry;
  appliedToLibrary: boolean;
  upgradedCurrentDocument: boolean;
  headerFooterLocked: boolean;
  splitRoles: SharedStyleSplitInfo[];
  warnings: string[];
}

export type FixedZoneAltBranch = "choice" | "fallback";
export type FixedZoneAltPairingStatus = "paired" | "unpaired";
export type FixedZoneAnchorConfidence = "paragraph" | "cell" | "table_fallback";
export type HfKind = "default" | "first" | "even";

export interface HfSectionScope {
  sectionIndex: number;
  part: string;
  zone: "header" | "footer" | string;
  headerFooterKind: HfKind;
  scopeLabel: string;
  linkToPrevious: boolean;
  syncSectionIndices: number[];
  locked: boolean;
  lockReasons?: string[];
  anchorBlockId?: string;
}

export interface FixedZoneLockedSpan {
  charStart: number;
  charEnd: number;
  kind: string;
  label: string;
  text: string;
}

export interface FixedZoneExistingToken {
  charStart: number;
  charEnd: number;
  rawToken: string;
  fieldKey: string;
}

export interface FixedZoneParaItem {
  part: string;
  zone: "prefix" | "suffix" | "header" | "footer";
  paraIndex: number;
  text: string;
  inTableCell: boolean;
  anchorBlockId?: string;
  anchorConfidence?: FixedZoneAnchorConfidence;
  tableId?: string;
  rowIndex?: number;
  colIndex?: number;
  altContentScopeId?: string;
  altBranch?: FixedZoneAltBranch;
  altPairingStatus?: FixedZoneAltPairingStatus;
  pairedParaIndex?: number;
  altBlockedReason?: string;
  lockedSpans: FixedZoneLockedSpan[];
  existingTokens: FixedZoneExistingToken[];
}

export interface FixedZoneFieldCandidate {
  candidateId: string;
  part: string;
  zone: "prefix" | "suffix" | "header" | "footer";
  paraIndex: number;
  charStart: number;
  charEnd: number;
  occurrenceIndex: number;
  matchedText: string;
  patternKind: string;
  suggestedKey: string;
  defaultSelected: boolean;
  canAutoRewrite: boolean;
  blockedReason?: string;
  altBranch?: FixedZoneAltBranch;
  altPairingStatus?: FixedZoneAltPairingStatus;
  pairedParaIndex?: number;
}

export interface FixedZoneTextView {
  targetKind: string;
  sessionId?: string;
  templateId?: string;
  shellHash?: string;
  templateRevision?: string;
  canEdit: boolean;
  readOnlyReason?: string;
  paragraphs: FixedZoneParaItem[];
  candidates: FixedZoneFieldCandidate[];
  fields: TemplateFieldDef[];
  diagnostics: TemplateFieldDiagnostic[];
  hfScopes?: HfSectionScope[];
  headerFooterLock?: TemplateHeaderFooterLockInfo;
}

export interface FixedZoneTextViewRequest {
  sessionId?: string;
  sourceFilePath?: string;
  zoneSelection?: StudioZoneSelection;
  templateId?: string;
  sourceOdPath?: string;
  expectedShellHash?: string;
  expectedRevision?: string;
}

export interface FixedZoneFieldRewriteOp {
  part: string;
  paraIndex: number;
  charStart: number;
  charEnd: number;
  occurrenceIndex: number;
  expectedSelectedText: string;
  fieldKey: string;
}

export interface ApplyFixedZoneFieldRewritesRequest {
  sessionId?: string;
  sourceFilePath?: string;
  zoneSelection?: StudioZoneSelection;
  templateId?: string;
  expectedRevision?: string;
  ops: FixedZoneFieldRewriteOp[];
}

export interface FixedZoneAppliedRewriteItem {
  part: string;
  paraIndex: number;
  fieldKey: string;
  replacedText: string;
  pairedAltBranchSynced: boolean;
  pairedParaIndex?: number;
}

export interface FixedZoneFieldRewriteReport {
  targetKind: string;
  sessionId?: string;
  templateId?: string;
  rewrittenCount: number;
  appliedItems: FixedZoneAppliedRewriteItem[];
  shellHash: string;
  templateRevision?: string;
  fields: TemplateFieldDef[];
  diagnostics: TemplateFieldDiagnostic[];
  view: FixedZoneTextView;
  updatedEntry?: DotxTemplateEntry;
}

export type ExemplarSourceKind =
  | "paragraph"
  | "tableHeader"
  | "tableBody"
  | "headerFooter"
  | "directCluster";

export interface ExemplarSourceStyleCard {
  sourceStyleId: string;
  displayName: string;
  sourceKind: ExemplarSourceKind | string;
  previewSpec: TextStyleSpec;
  sampleExcerpt: string;
  occurrenceCount: number;
  autoAssignedRoles: string[];
  wordStyleId?: string;
  detectedNumberingPattern?: string;
  headerBg?: string;
}

export interface ExemplarRoleSlotSummary {
  role: string;
  assignedSourceStyleIds: string[];
  primarySourceStyleId?: string;
  presetFallback: boolean;
  needsConfirmation: boolean;
}

export interface ExemplarStylePool {
  cards: ExemplarSourceStyleCard[];
  roleSlots: ExemplarRoleSlotSummary[];
  matchedRoleCount: number;
  pendingConfirmCount: number;
}

export type StyleClaimApplyMode = "preserveManual" | "overwriteAll";

export interface RoleStyleClaimAssignment {
  role: string;
  sourceStyleIds: string[];
  primarySourceStyleId?: string;
}

export interface StyleClaimSubmission {
  assignments: RoleStyleClaimAssignment[];
  primaryContentOwnerBySource?: Record<string, string>;
  mode: StyleClaimApplyMode;
}

export type StyleClaimRoleAction =
  | "update"
  | "partial_preserve_manual"
  | "preserve_manual_all"
  | "preset_fallback"
  | "unchanged";

export interface StyleClaimRolePlanItem {
  role: string;
  action: StyleClaimRoleAction | string;
  primarySourceStyleId?: string;
  mergedSourceStyleIds: string[];
  isOneToManyDerived: boolean;
  presetFallback: boolean;
  updatedPointers: string[];
  preservedManualPointers: string[];
}

export interface StyleClaimPlan {
  mode: StyleClaimApplyMode;
  willUpdateCount: number;
  willPreserveManualCount: number;
  updatedRoles: string[];
  preservedManualRoles: string[];
  roleItems: StyleClaimRolePlanItem[];
  primaryContentOwnerBySource: Record<string, string>;
}

export interface StyleClaimPlanRequest {
  currentDraft: StyleProfile;
  pool: ExemplarStylePool;
  submission: StyleClaimSubmission;
  manualOverridePointers: string[];
}

export interface StyleClaimApplyRequest {
  currentDraft: StyleProfile;
  pool: ExemplarStylePool;
  submission: StyleClaimSubmission;
  manualOverridePointers: string[];
  existingRoleMap?: DotxRoleMap;
}

export interface StyleClaimApplyResult {
  profile: StyleProfile;
  roleMap: DotxRoleMap;
  plan: StyleClaimPlan;
}

export type OdtplNetBudgetStatus = "ok" | "warning" | "exceeded";

export interface OdtplNetBudgetRequest {
  sessionId?: string;
  sourceFilePath?: string;
  templateId?: string;
  zoneSelection?: StudioZoneSelection;
  skeleton?: TemplateSkeleton;
}

export interface OdtplNetBudgetReport {
  status: OdtplNetBudgetStatus;
  estimatedArchiveBytes: number;
  maxArchiveBytes: number;
  bytesRatioPercent: number;
  estimatedEntryCount: number;
  maxEntryCount: number;
  entriesRatioPercent: number;
  mediaCount: number;
  mediaBytes: number;
  warnings: string[];
  largestMediaPaths?: string[];
}

export interface BuiltinExemplarInfo {
  presetId: string;
  exemplarPath: string;
  version: string;
  title: string;
  archiveBytes: number;
}
