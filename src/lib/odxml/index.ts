export {
  decodeXmlEntities,
  escapeCdata,
  escapeXmlAttr,
  escapeXmlText,
  parseXmlTree,
  type XmlElementNode,
  type XmlNode,
  type XmlParseResult,
  type XmlTextNode,
} from "./xmlParser";
export {
  BlockIdAllocator,
  ID_PREFIX_BY_BLOCK_TYPE,
  checkElementAttributes,
  normalizeBlocksAgainstProfile,
  type NormalizeAgainstProfileOptions,
  type NormalizeAgainstProfileResult,
} from "./normalizer";
export { hasAnyRunFormatting, mergeRuns } from "./inlineRuns";
export {
  blocksToOdXml,
  serializeBlocksWithLineMap,
  type SerializeOdXmlOptions,
  type SerializeOdXmlResult,
} from "./serializer";
export {
  odXmlToBlocks,
  parseOdXmlInternal,
  type OdXmlParseOptions,
  type OdXmlParseResult,
  type ParsedBlockWithLines,
} from "./converter";
export {
  diceSimilarity,
  findMonotonicIdAnchors,
  getBlockTextForSimilarity,
  pairSimilarityScore,
  reconcileBlockIds,
  serializeBlockBody,
} from "./reconcile";
export {
  buildVirtualOutline,
  buildVirtualOutlineFromAst,
  computeOdXmlRevision,
  findLineRangeInAst,
  readOdXmlSlice,
  readOdXmlSliceFromAst,
  type AstSliceContext,
  type ReadOdXmlSliceOptions,
  type ReadOdXmlSliceResult,
  type VirtualOutlineSection,
} from "./outlineSlice";
export {
  extractSearchSnippet,
  searchCurrentDocument,
  type DocumentSearchHit,
} from "./search";
export {
  applyAtomicBatchXmlEdits,
  buildChangedReferenceSummary,
  computeLineOffsets,
  countOccurrences,
  formatNumberedXml,
  unwrapOdDocBodyIfPresent,
  type BatchEditValidationError,
  type CanonicalOdXmlState,
  type RawBatchEditInput,
} from "./multiEdit";
