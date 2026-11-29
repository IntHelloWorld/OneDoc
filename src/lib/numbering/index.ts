export {
  NON_NUMBERED_HEADING_RE,
  formatHeadingNumberByPattern,
  isHeadingLevelManaged,
  parseChineseNumeral,
  splitHeadingNumPrefix,
  stripAutoNumberingPrefix,
  toChineseNumeral,
  type SplitHeadingPrefixResult,
  type StripAutoNumberingPrefixResult,
} from "./patterns";
export {
  computeHeadingDisplay,
  computeHeadingNumberingPlan,
  computeHeadingNumbers,
  diffHeadingNumbers,
  isUnnumberedHeadingTitle,
  matchesConfiguredUnnumberedTitle,
  renumberDocumentHeadings,
  type ComputedHeadingDisplay,
  type HeadingPlanEntry,
} from "./planner";
export {
  checkHeadingNumberingCompliance,
  findReferencesToChangedNumbers,
  type ChangedNumberReferenceHit,
  type HeadingComplianceIssue,
  type HeadingComplianceResult,
} from "./crossReferences";
