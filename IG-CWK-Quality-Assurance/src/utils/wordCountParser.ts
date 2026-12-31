import {
  countGoogleDocsWords,
  countGoogleDocsWordsInText,
  tokenizeGoogleDocsWords,
  normalizeGoogleDocsText,
  getEffectiveBlockDecision,
  computeCategoryBreakdown,
  applyBlockClassificationsAndOverrides,
  type WordCountBlockDecision,
  type ExclusionReason,
  type BlockClassificationEntry,
  type StructuredPdfBlock,
  type WordCountCategoryBreakdown,
  type WordToken,
  type CountableBlockInput,
} from './googleDocsWordCounter';

export {
  countGoogleDocsWords,
  countGoogleDocsWordsInText,
  tokenizeGoogleDocsWords,
  normalizeGoogleDocsText,
  getEffectiveBlockDecision,
  computeCategoryBreakdown,
  applyBlockClassificationsAndOverrides,
  type WordCountBlockDecision,
  type ExclusionReason,
  type BlockClassificationEntry,
  type StructuredPdfBlock,
  type WordCountCategoryBreakdown,
  type WordToken,
  type CountableBlockInput,
};

export const DEFAULT_IGCSE_SOFT_WORD_LIMIT = 2000;
export const DEFAULT_IGCSE_WORD_LIMIT = 2200;
export const DEFAULT_MIN_ANNOTATION_WORDS = 10;

export interface WordCountOptions {
  wordLimit?: number;
  warningWordLimit?: number;
  minAnnotationWords?: number;
}

export type TextBlockCategory =
  | 'body'
  | 'heading'
  | 'figure_title'
  | 'annotation_included'
  | 'annotation_excluded'
  | 'table'
  | 'references'
  | 'toc_or_meta'
  | 'page_marker';

export type WordZone = 'normal' | 'amber' | 'red';

export interface WordBlockSegment {
  zone: WordZone;
  text: string;
}

export interface ParsedWordBlock {
  index: number;
  rawText: string;
  cleanText: string;
  category: TextBlockCategory;
  included: boolean;
  wordCount: number;
  cumulativeIncludedWordsBefore: number;
  cumulativeIncludedWordsAfter: number;
  page?: number;
  warningWordIndexInBlock?: number;
  overshootWordIndexInBlock?: number;
  textBeforeLimit?: string;
  textAfterLimit?: string;
  segments?: WordBlockSegment[];
}

export interface WarningThresholdInfo {
  isInWarningZone: boolean;
  warningWordLimit: number;
  wordsInWarningZone: number;
  blockIndex: number | null;
  page: number | null;
  cutoffAnchorQuote: string;
  firstWarningQuote: string;
}

export interface OvershootThresholdInfo {
  isOvershoot: boolean;
  wordLimit: number;
  totalCountedWords: number;
  overshootBy: number;
  blockIndex: number | null;
  page: number | null;
  cutoffAnchorQuote: string;
  firstDisqualifiedQuote: string;
}

export interface WordCountBreakdown {
  bodyWords: number;
  includedAnnotationWords: number;
  excludedShortAnnotationWords: number;
  excludedHeadingWords: number;
  excludedFigureTitleWords: number;
  excludedTableWords: number;
  excludedReferenceWords: number;
  excludedMetaWords: number;
}

export interface GeographyWordCountResult {
  totalWords: number;
  evaluated_payload: number;
  excluded_ancillaries: number;
  raw_file_extract: number;
  warningWordLimit: number;
  wordLimit: number;
  breakdown: WordCountBreakdown;
  categoryBreakdown: WordCountCategoryBreakdown;
  warningZone: WarningThresholdInfo;
  overshoot: OvershootThresholdInfo;
  blocks: ParsedWordBlock[];
  structuredBlocks?: StructuredPdfBlock[];
}

export type WordCountDocumentInput =
  | string
  | { text?: string; html?: string; markdown?: string }
  | null
  | undefined;

const WORD_TOKEN_REGEX = /[\p{L}\p{N}]+(?:(?:['’\-]|(?<=\p{N})\.(?=\p{N}))[\p{L}\p{N}]+)*%?/gu;

const BLOCK_TOKEN_PREFIX = '__IGQA_BLOCK_';
const BLOCK_TOKEN_END = '__IGQA_END_BLOCK__';

const CORE_STAGE_HEADING_PATTERNS: RegExp[] = [
  /^(?:section\s+)?(?:\d+(?:\.\d+)*|[IVXLCDM]+)?[.):-]?\s*(?:introduction|aims?(?:\s*(?:&|and)\s*(?:hypothes[ei]s|guiding\s+questions?|objectives?))?|hypothes[ei]s|guiding\s+questions?|research\s+questions?|background|site\s+location)\b/i,
  /^(?:section\s+)?(?:\d+(?:\.\d+)*|[IVXLCDM]+)?[.):-]?\s*(?:methodology|methods?(?:\s+of\s+(?:data\s+)?collection|\s*(?:&|and)\s*sampling)?|data\s+collection|sampling\s+strateg(?:y|ies)|fieldwork\s+methods?)\b/i,
  /^(?:section\s+)?(?:\d+(?:\.\d+)*|[IVXLCDM]+)?[.):-]?\s*(?:data\s+presentation|presentation\s+of\s+(?:data|results)|graphs?,?\s*maps?\s*(?:&|and)\s*charts?|data\s+display)\b/i,
  /^(?:section\s+)?(?:\d+(?:\.\d+)*|[IVXLCDM]+)?[.):-]?\s*(?:data\s+analysis(?:\s*(?:&|and)\s*interpretation)?|analysis(?:\s*(?:&|and)\s*interpretation)?|interpretation|findings(?:\s*(?:&|and)\s*analysis)?)\b/i,
  /^(?:section\s+)?(?:\d+(?:\.\d+)*|[IVXLCDM]+)?[.):-]?\s*(?:conclusions?(?:\s*(?:&|and)\s*(?:evaluation|limitations?))?|evaluation(?:\s*(?:&|and)\s*(?:conclusions?|limitations?|improvements?))?)\b/i,
];

const GENERAL_SECTION_HEADING_REGEX =
  /^(?:(?:section|chapter)\s+)?(?:\d+(?:\.\d+)*|[IVXLCDM]+)?[.):-]?\s*(?:introduction|aims?|objectives?|hypothes[ei]s|guiding\s+questions?|research\s+questions?|study\s+area|location(?:\s+of\s+study)?|background|geographical\s+context|methodology|methods?|sampling(?:\s+strateg(?:y|ies))?|risk\s+assessment|pilot\s+study|data\s+collection|data\s+presentation|data\s+analysis|analysis|interpretation|findings|results|discussion|conclusions?|evaluation|limitations?|improvements?|further\s+study|appendix|appendices|acknowledgements?|abstract|title\s+page)\s*:?$/i;

const REFERENCES_HEADING_REGEX =
  /^(?:#{1,6}\s+)?(?:(?:\d+(?:\.\d+)*|[IVXLCDM]+)[.):-]?\s+)?(?:references?|bibliography|works?\s+cited|reference\s+list|sources?\s+(?:list|cited|of\s+information)|further\s+reading)\s*:?$/i;

const FIGURE_TITLE_PREFIX_REGEX =
  /^(?:figure|fig\.?|graph|chart|map|diagram|photo(?:graph)?|image|plate|scatter\s*graph|bar\s*chart|pie\s*chart|choropleth\s*map|rose\s*diagram|kite\s*diagram|source\s*:|caption\s*:|key\s*:|legend\s*:)\s*(?:\d+(?:\.\d+)*[a-z]?)?\s*(?:[:.\-–—]\s+.*|$)/i;

const TABLE_TITLE_PREFIX_REGEX =
  /^(?:table|tab\.?)\s*\d+(?:\.\d+)*[a-z]?\s*(?:[:\-–—]\s+.*)?$/i;

const EXPLICIT_ANNOTATION_PREFIX_REGEX =
  /^(?:\[(?:image\s+caption|photo\s+caption|caption|map\s+label|graph\s+annotation|chart\s+annotation|annotation|label)\s*:\s*([^\]]+)\]|(?:image\s+caption|photo\s+caption|caption|map\s+label|graph\s+annotation|chart\s+annotation|annotation|label|key|legend|source|note)\s*:\s*(.+))$/i;

const MARKDOWN_IMAGE_REGEX = /^!\[([^\]]*)\]\([^)]*\)\s*$/;

const ANNOTATION_TAG_STRIP_REGEX =
  /^(?:image\s+caption|photo\s+caption|caption|map\s+label|graph\s+annotation|chart\s+annotation|annotation|label|key|legend|source|note)\s*:\s*/i;

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, code) => {
      const n = Number(code);
      return Number.isFinite(n) ? String.fromCharCode(n) : ' ';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const n = parseInt(hex, 16);
      return Number.isFinite(n) ? String.fromCharCode(n) : ' ';
    });
}

function stripInlineMarkdown(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/~~(.*?)~~/g, '$1')
    .replace(/^>\s+/gm, '')
    .trim();
}

export function tokenizeWords(text: string): Array<{ word: string; start: number; end: number }> {
  return tokenizeGoogleDocsWords(text);
}

function countWordsInCleanText(text: string): number {
  const cleaned = stripInlineMarkdown(text);
  return countGoogleDocsWordsInText(cleaned);
}

function stripHtmlTagsToText(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|div|li|tr|h[1-6]|figcaption|blockquote|section|article)>/gi, '\n')
      .replace(/<(?:td|th)\b[^>]*>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function encodeTokenBlock(kind: 'HEADING' | 'TABLE' | 'ANNOTATION' | 'FIGURE_TITLE', content: string): string {
  const collapsed = content.replace(/\r?\n+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!collapsed) return '\n\n';
  return `\n\n${BLOCK_TOKEN_PREFIX}${kind}__${collapsed}${BLOCK_TOKEN_END}\n\n`;
}

function preprocessHtmlToStructuredText(rawInput: string): string {
  const hasHtml =
    /<(?:h[1-6]|p|table|figure|figcaption|div|section|article|blockquote|li|ul|ol|thead|tbody|tr|td|th|br)\b/i.test(
      rawInput
    );
  if (!hasHtml) return rawInput;

  let working = rawInput
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ');

  // 1. Data tables -> EXCLUDE
  working = working.replace(/<table\b[^>]*>[\s\S]*?<\/table>/gi, (tableHtml) => {
    const text = stripHtmlTagsToText(tableHtml);
    return encodeTokenBlock('TABLE', text);
  });

  // 2. Headings h1-h6 -> EXCLUDE
  working = working.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, _lvl, inner) => {
    const text = stripHtmlTagsToText(inner);
    return encodeTokenBlock('HEADING', text);
  });

  // 3. Figcaption -> independent annotation evaluation (with Figure title split if prefixed)
  working = working.replace(/<figcaption\b[^>]*>([\s\S]*?)<\/figcaption>/gi, (_, inner) => {
    const text = stripHtmlTagsToText(inner);
    return encodeTokenBlock('ANNOTATION', text);
  });

  // 4. Semantic classes / data-role / data-type for figure titles & annotations
  working = working.replace(
    /<([a-z0-9]+)\b([^>]*(?:class|data-role|data-type)\s*=\s*["'][^"']*(?:figure-title|graph-title|chart-title|map-title|image-caption|caption|map-label|graph-annotation|chart-annotation|annotation)[^"']*["'][^>]*)>([\s\S]*?)<\/\1>/gi,
    (_, _tag, attrs, inner) => {
      const text = stripHtmlTagsToText(inner);
      if (/(?:figure-title|graph-title|chart-title|map-title)/i.test(attrs)) {
        return encodeTokenBlock('FIGURE_TITLE', text);
      }
      return encodeTokenBlock('ANNOTATION', text);
    }
  );

  // 5. Convert remaining block elements to paragraph boundaries
  working = working
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|blockquote|section|article|figure|ul|ol|header|footer|aside)>/gi, '\n\n')
    .replace(/<(?:p|div|li|blockquote|section|article|figure|ul|ol|header|footer|aside)\b[^>]*>/gi, '\n\n')
    .replace(/<[^>]+>/g, ' ');

  return decodeHtmlEntities(working);
}

function normalizeDocumentInput(documentText: WordCountDocumentInput): string {
  if (!documentText) return '';
  if (typeof documentText === 'string') return documentText;
  if (typeof documentText === 'object') {
    if (typeof documentText.html === 'string' && documentText.html.trim()) {
      return documentText.html;
    }
    if (typeof documentText.markdown === 'string' && documentText.markdown.trim()) {
      return documentText.markdown;
    }
    if (typeof documentText.text === 'string') {
      return documentText.text;
    }
  }
  return '';
}

function isTocLine(line: string): boolean {
  if (/\.{3,}\s*\d{1,3}\s*$/.test(line)) return true;
  if (/^(?:table\s+of\s+)?contents\s*:?$/i.test(line)) return true;
  if (
    line.length <= 85 &&
    /\s+\d{1,3}\s*$/.test(line) &&
    !/[.!?]$/.test(line) &&
    countWordsInCleanText(line) <= 10
  ) {
    return true;
  }
  return false;
}

function isStandalonePageMetaLine(line: string): boolean {
  if (/^(?:page|p\.?)\s*\d{1,3}(?:\s*(?:of|\/)\s*\d{1,3})?\s*$/i.test(line)) return true;
  if (/^[-–—]\s*\d{1,3}\s*[-–—]$/.test(line)) return true;
  if (/^\d{1,3}$/.test(line)) return true;
  return false;
}

function isAllCapsHeading(line: string): boolean {
  const letters = line.replace(/[^a-zA-Z]/g, '');
  if (letters.length < 4) return false;
  if (letters !== letters.toUpperCase()) return false;
  if (/[.!?]$/.test(line)) return false;
  const words = countWordsInCleanText(line);
  return words >= 1 && words <= 12;
}

function isMarkdownPipeTableLine(line: string): boolean {
  const pipeCount = (line.match(/\|/g) || []).length;
  if (pipeCount >= 2) return true;
  if (/^\|?[\s:]*-{3,}[\s:]*\|/.test(line)) return true;
  return false;
}

function isNumericDataRowLine(line: string): boolean {
  if (/\t/.test(line) && line.split(/\t+/).filter(Boolean).length >= 3) {
    return true;
  }
  const multiSpaceCols = line.split(/\s{2,}/).filter(Boolean);
  if (multiSpaceCols.length >= 3) {
    const numericCols = multiSpaceCols.filter((col) =>
      /(?:\d+(?:\.\d+)?%?|^site\s*[a-z0-9]+$)/i.test(col.trim())
    ).length;
    if (numericCols >= 2) return true;
  }
  const tokens = line.split(/\s+/).filter(Boolean);
  if (tokens.length >= 4 && tokens.length <= 16 && !/[.!?]$/.test(line)) {
    const numTokens = tokens.filter((t) =>
      /^(?:\d+(?:\.\d+)?%?|\d+\/\d+|[a-z]\d)$/i.test(t.replace(/[,()]/g, ''))
    ).length;
    if (numTokens >= 3 && numTokens / tokens.length >= 0.45) {
      return true;
    }
  }
  return false;
}

function isHeadingLine(line: string, nextLine?: string): boolean {
  if (/^#{1,6}\s+\S/.test(line)) return true;
  if (
    nextLine &&
    /^(?:={3,}|-{3,})\s*$/.test(nextLine.trim()) &&
    line.length <= 100 &&
    countWordsInCleanText(line) >= 1
  ) {
    return true;
  }
  if (FIGURE_TITLE_PREFIX_REGEX.test(line) || TABLE_TITLE_PREFIX_REGEX.test(line)) {
    return false;
  }
  if (EXPLICIT_ANNOTATION_PREFIX_REGEX.test(line)) {
    return false;
  }
  if (GENERAL_SECTION_HEADING_REGEX.test(line)) {
    return true;
  }
  if (
    /^(?:section\s+)?(?:\d+(?:\.\d+)+[.):-]?|\d+[.):]|[IVXLCDM]+[.):])\s+[A-Z]/.test(line) &&
    !/[.!?]$/.test(line) &&
    countWordsInCleanText(line) <= 12
  ) {
    return true;
  }
  if (isAllCapsHeading(line)) {
    return true;
  }
  return false;
}

function extractAnnotationCandidateText(line: string, prevWasFigureOrImage: boolean): string | null {
  const mdImg = line.match(MARKDOWN_IMAGE_REGEX);
  if (mdImg) {
    return (mdImg[1] || '').trim();
  }

  const explicitMatch = line.match(EXPLICIT_ANNOTATION_PREFIX_REGEX);
  if (explicitMatch) {
    return (explicitMatch[1] || explicitMatch[2] || '').trim();
  }

  if (/^(?:->|=>|→)\s+\S/.test(line)) {
    return line.replace(/^(?:->|=>|→)\s+/, '').trim();
  }

  if (prevWasFigureOrImage && /^\*[^*]+\*$/.test(line)) {
    return line.slice(1, -1).trim();
  }

  return null;
}

function splitFigureTitleAndCaption(text: string): { figureTitle: string; captionRemainder: string | null } {
  if (!FIGURE_TITLE_PREFIX_REGEX.test(text)) {
    return { figureTitle: text, captionRemainder: null };
  }
  const sentenceBreak = text.match(/^((?:figure|fig\.?|graph|chart|map|diagram|photo(?:graph)?|plate)\s*\d*[^.?!]*[.?!])\s+(.+)$/i);
  if (sentenceBreak) {
    return {
      figureTitle: sentenceBreak[1].trim(),
      captionRemainder: sentenceBreak[2].trim(),
    };
  }
  return { figureTitle: text, captionRemainder: null };
}

function makeQuoteFromWords(words: string[], takeFromEnd: boolean, count = 8): string {
  if (words.length === 0) return '';
  if (words.length <= count) return words.join(' ');
  return takeFromEnd ? words.slice(-count).join(' ') : words.slice(0, count).join(' ');
}

function getCutoffCharIndex(
  rawText: string,
  rawTokens: Array<{ word: string; start: number; end: number }>,
  wordsAllowed: number
): number {
  if (wordsAllowed <= 0) return 0;
  if (rawTokens.length <= wordsAllowed) return rawText.length;

  let adjustedEnd = rawTokens[wordsAllowed - 1].end;
  while (adjustedEnd < rawText.length && /[.,;:!?"'’)\]]/.test(rawText[adjustedEnd])) {
    adjustedEnd++;
  }
  return adjustedEnd;
}

function splitBlockAtWordLimit(rawText: string, wordsAllowed: number): { before: string; after: string } {
  const normalized = normalizeGoogleDocsText(rawText);
  if (wordsAllowed <= 0) {
    return { before: '', after: normalized.trimStart() };
  }

  const rawTokens = tokenizeGoogleDocsWords(normalized);
  if (rawTokens.length <= wordsAllowed) {
    return { before: normalized, after: '' };
  }

  const adjustedEnd = getCutoffCharIndex(normalized, rawTokens, wordsAllowed);
  return {
    before: normalized.slice(0, adjustedEnd).trimEnd(),
    after: normalized.slice(adjustedEnd).trimStart(),
  };
}

function splitBlockIntoZoneSegments(
  rawText: string,
  cumulativeBefore: number,
  warningWordLimit: number,
  wordLimit: number
): WordBlockSegment[] {
  const normalized = normalizeGoogleDocsText(rawText);
  const rawTokens = tokenizeGoogleDocsWords(normalized);
  const amberWordsAllowed = Math.max(0, warningWordLimit - cumulativeBefore);
  const redWordsAllowed = Math.max(0, wordLimit - cumulativeBefore);

  const amberSplitIndex = getCutoffCharIndex(normalized, rawTokens, amberWordsAllowed);
  const redSplitIndex = Math.max(
    amberSplitIndex,
    getCutoffCharIndex(normalized, rawTokens, redWordsAllowed)
  );

  const segments: WordBlockSegment[] = [];
  const normalText = normalized.slice(0, amberSplitIndex).trimEnd();
  const amberText = normalized.slice(amberSplitIndex, redSplitIndex).trim();
  const redText = normalized.slice(redSplitIndex).trimStart();

  if (normalText) segments.push({ zone: 'normal', text: normalText });
  if (amberText) segments.push({ zone: 'amber', text: amberText });
  if (redText) segments.push({ zone: 'red', text: redText });
  return segments;
}

export function resolveWarningWordLimit(wordLimit: number, explicitWarningLimit?: number): number {
  if (
    typeof explicitWarningLimit === 'number' &&
    Number.isFinite(explicitWarningLimit) &&
    explicitWarningLimit >= 0 &&
    explicitWarningLimit < wordLimit
  ) {
    return Math.round(explicitWarningLimit);
  }
  if (wordLimit > 200) {
    return wordLimit - 200;
  }
  return Math.floor(wordLimit * (DEFAULT_IGCSE_SOFT_WORD_LIMIT / DEFAULT_IGCSE_WORD_LIMIT));
}

export function calculateGeographyCWKWords(
  documentText: WordCountDocumentInput,
  options?: WordCountOptions
): GeographyWordCountResult {
  const wordLimit =
    typeof options?.wordLimit === 'number' && Number.isFinite(options.wordLimit) && options.wordLimit > 0
      ? Math.round(options.wordLimit)
      : DEFAULT_IGCSE_WORD_LIMIT;
  const warningWordLimit = resolveWarningWordLimit(wordLimit, options?.warningWordLimit);
  const minAnnotationWords =
    typeof options?.minAnnotationWords === 'number' &&
    Number.isFinite(options.minAnnotationWords) &&
    options.minAnnotationWords >= 1
      ? Math.round(options.minAnnotationWords)
      : DEFAULT_MIN_ANNOTATION_WORDS;

  const rawNormalized = normalizeDocumentInput(documentText);
  const preprocessed = preprocessHtmlToStructuredText(rawNormalized);
  const rawLines = preprocessed.split(/\r?\n/);

  interface DraftBlock {
    rawText: string;
    cleanText: string;
    category: TextBlockCategory;
    included: boolean;
    wordCount: number;
    page?: number;
  }

  const draftBlocks: DraftBlock[] = [];
  let currentPage = 1;
  let hasExplicitPages = false;
  let inToc = false;
  let tocPage = 1;
  let inReferences = false;
  let prevWasFigureOrImage = false;
  let bodyBuffer: string[] = [];

  const flushBodyBuffer = () => {
    if (bodyBuffer.length === 0) return;
    const rawText = bodyBuffer.join(' ').replace(/\s+/g, ' ').trim();
    bodyBuffer = [];
    if (!rawText) return;
    const cleanText = stripInlineMarkdown(rawText);
    const wordCount = countWordsInCleanText(cleanText);
    if (wordCount === 0) return;
    draftBlocks.push({
      rawText,
      cleanText,
      category: 'body',
      included: true,
      wordCount,
      page: currentPage,
    });
  };

  const pushNonBodyBlock = (
    rawText: string,
    cleanText: string,
    category: TextBlockCategory,
    included: boolean,
    explicitWordCount?: number
  ) => {
    flushBodyBuffer();
    const wordCount = explicitWordCount !== undefined ? explicitWordCount : countWordsInCleanText(cleanText);
    draftBlocks.push({
      rawText,
      cleanText,
      category,
      included,
      wordCount,
      page: currentPage,
    });
  };

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i].trim();
    const nextLine = i + 1 < rawLines.length ? rawLines[i + 1].trim() : undefined;

    if (!line) {
      flushBodyBuffer();
      continue;
    }

    // 1. Page boundary marker
    const pageMatch = line.match(/^===\s*PAGE\s+(\d+)\s*===$/i);
    if (pageMatch) {
      flushBodyBuffer();
      hasExplicitPages = true;
      currentPage = Number(pageMatch[1]) || currentPage;
      if (inToc && currentPage > tocPage) {
        const upcoming = rawLines
          .slice(i + 1, i + 6)
          .map((l) => l.trim())
          .filter(Boolean);
        const tocLikeCount = upcoming.filter((l) => isTocLine(l)).length;
        if (tocLikeCount < 2) {
          inToc = false;
        }
      }
      draftBlocks.push({
        rawText: line,
        cleanText: line,
        category: 'page_marker',
        included: false,
        wordCount: 0,
        page: currentPage,
      });
      prevWasFigureOrImage = false;
      continue;
    }

    // 2. HTML-preprocessed semantic block tokens
    if (line.startsWith(BLOCK_TOKEN_PREFIX) && line.endsWith(BLOCK_TOKEN_END)) {
      const tokenBody = line.slice(BLOCK_TOKEN_PREFIX.length, -BLOCK_TOKEN_END.length);
      const sepIdx = tokenBody.indexOf('__');
      const kind = sepIdx >= 0 ? tokenBody.slice(0, sepIdx) : 'HEADING';
      const content = sepIdx >= 0 ? tokenBody.slice(sepIdx + 2).trim() : tokenBody.trim();

      if (kind === 'HEADING') {
        if (REFERENCES_HEADING_REGEX.test(content)) {
          inReferences = true;
        } else if (CORE_STAGE_HEADING_PATTERNS.some((pat) => pat.test(content))) {
          inReferences = false;
        }
        pushNonBodyBlock(content, content, 'heading', false);
        prevWasFigureOrImage = false;
        continue;
      }

      if (inReferences) {
        pushNonBodyBlock(content, content, 'references', false);
        prevWasFigureOrImage = false;
        continue;
      }

      if (kind === 'TABLE') {
        pushNonBodyBlock(content, content, 'table', false);
        prevWasFigureOrImage = false;
        continue;
      }

      if (kind === 'FIGURE_TITLE') {
        pushNonBodyBlock(content, content, 'figure_title', false);
        prevWasFigureOrImage = true;
        continue;
      }

      if (kind === 'ANNOTATION') {
        pushNonBodyBlock(content, content, 'figure_title', false);
        prevWasFigureOrImage = true;
        continue;
      }
    }

    // 3. Setext underline line (already consumed by heading check on previous line)
    if (/^(?:={3,}|-{3,})\s*$/.test(line)) {
      flushBodyBuffer();
      continue;
    }

    // 4. Table of Contents & page metadata
    if (/^(?:table\s+of\s+)?contents\s*:?$/i.test(line)) {
      inToc = true;
      tocPage = currentPage;
      pushNonBodyBlock(line, line, 'toc_or_meta', false);
      prevWasFigureOrImage = false;
      continue;
    }

    if (isStandalonePageMetaLine(line)) {
      pushNonBodyBlock(line, line, 'toc_or_meta', false);
      continue;
    }

    if (inToc) {
      if (isTocLine(line)) {
        pushNonBodyBlock(line, line, 'toc_or_meta', false);
        continue;
      }
      const isCleanBodyHeading =
        isHeadingLine(line, nextLine) && (!nextLine || !isTocLine(nextLine));
      const isProseExit = countWordsInCleanText(line) >= 10 && /[.!?]$/.test(line);
      if (!isCleanBodyHeading && !isProseExit) {
        pushNonBodyBlock(line, line, 'toc_or_meta', false);
        continue;
      }
      inToc = false;
    }

    if (/\.{3,}\s*\d{1,3}\s*$/.test(line)) {
      pushNonBodyBlock(line, line, 'toc_or_meta', false);
      continue;
    }

    // 5. References / Bibliography heading & body (exclude everything to end of document)
    if (REFERENCES_HEADING_REGEX.test(line)) {
      inReferences = true;
      const cleanHeading = stripInlineMarkdown(line.replace(/^#{1,6}\s+/, ''));
      pushNonBodyBlock(line, cleanHeading, 'references', false);
      prevWasFigureOrImage = false;
      continue;
    }

    if (inReferences) {
      pushNonBodyBlock(line, stripInlineMarkdown(line), 'references', false);
      prevWasFigureOrImage = false;
      continue;
    }

    // 6. Headings (Markdown #..######, stage headings, numbered headings, ALL-CAPS titles)
    if (isHeadingLine(line, nextLine)) {
      const cleanHeading = stripInlineMarkdown(line.replace(/^#{1,6}\s+/, ''));
      pushNonBodyBlock(line, cleanHeading, 'heading', false);
      prevWasFigureOrImage = false;
      continue;
    }

    // 7. Data Tables (Markdown pipe tables, Table N titles, tab/column numeric tables)
    if (TABLE_TITLE_PREFIX_REGEX.test(line)) {
      pushNonBodyBlock(line, stripInlineMarkdown(line), 'table', false);
      prevWasFigureOrImage = true;
      continue;
    }

    if (isMarkdownPipeTableLine(line)) {
      const tableLines: string[] = [line];
      while (i + 1 < rawLines.length && isMarkdownPipeTableLine(rawLines[i + 1].trim())) {
        i++;
        tableLines.push(rawLines[i].trim());
      }
      const joined = tableLines.join(' ');
      const cleanTable = tableLines
        .filter((l) => !/^\|?[\s:]*-{3,}[\s:]*\|/.test(l))
        .map((l) => l.replace(/\|/g, ' ').replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .join(' ');
      pushNonBodyBlock(joined, cleanTable, 'table', false);
      prevWasFigureOrImage = false;
      continue;
    }

    if (isNumericDataRowLine(line)) {
      const prevBlockWasTable = draftBlocks[draftBlocks.length - 1]?.category === 'table';
      const nextIsNumeric = Boolean(nextLine && isNumericDataRowLine(nextLine));
      if (prevBlockWasTable || nextIsNumeric) {
        const tableLines: string[] = [line];
        while (i + 1 < rawLines.length && isNumericDataRowLine(rawLines[i + 1].trim())) {
          i++;
          tableLines.push(rawLines[i].trim());
        }
        const joined = tableLines.join(' ');
        pushNonBodyBlock(joined, joined, 'table', false);
        prevWasFigureOrImage = false;
        continue;
      }
    }

    // 8. Explicit Annotations / Image Captions / Map Labels / Graph Annotations
    const annotationText = extractAnnotationCandidateText(line, prevWasFigureOrImage);
    if (annotationText !== null) {
      if (annotationText.length > 0) {
        const cleanAnn = stripInlineMarkdown(annotationText.replace(ANNOTATION_TAG_STRIP_REGEX, '').trim());
        const wc = countWordsInCleanText(cleanAnn);
        if (wc > 0) {
          pushNonBodyBlock(line, cleanAnn, 'figure_title', false, wc);
        }
      }
      prevWasFigureOrImage = true;
      continue;
    }

    // 9. Figure / Graph / Map / Diagram / Photo / Source Captions (strictly excluded)
    if (FIGURE_TITLE_PREFIX_REGEX.test(line)) {
      pushNonBodyBlock(line, stripInlineMarkdown(line), 'figure_title', false);
      prevWasFigureOrImage = true;
      continue;
    }

    // 10. Standard body prose
    prevWasFigureOrImage = false;
    bodyBuffer.push(line);
  }

  flushBodyBuffer();

  // Compute cumulative totals, breakdown, and exact word-limit overshoot split
  let cumulativeIncluded = 0;
  let totalWords = 0;
  let rawExtractWords = 0;

  const breakdown: WordCountBreakdown = {
    bodyWords: 0,
    includedAnnotationWords: 0,
    excludedShortAnnotationWords: 0,
    excludedHeadingWords: 0,
    excludedFigureTitleWords: 0,
    excludedTableWords: 0,
    excludedReferenceWords: 0,
    excludedMetaWords: 0,
  };

  let warningBlockIndex: number | null = null;
  let warningPage: number | null = null;
  let warningCutoffAnchorQuote = '';
  let firstWarningQuote = '';

  let overshootBlockIndex: number | null = null;
  let overshootPage: number | null = null;
  let cutoffAnchorQuote = '';
  let firstDisqualifiedQuote = '';

  const blocks: ParsedWordBlock[] = draftBlocks.map((draft, index) => {
    if (draft.category !== 'page_marker') {
      rawExtractWords += draft.wordCount;
    }

    switch (draft.category) {
      case 'body':
        breakdown.bodyWords += draft.wordCount;
        break;
      case 'annotation_included':
        breakdown.includedAnnotationWords += draft.wordCount;
        break;
      case 'annotation_excluded':
        breakdown.excludedShortAnnotationWords += draft.wordCount;
        break;
      case 'heading':
        breakdown.excludedHeadingWords += draft.wordCount;
        break;
      case 'figure_title':
        breakdown.excludedFigureTitleWords += draft.wordCount;
        break;
      case 'table':
        breakdown.excludedTableWords += draft.wordCount;
        break;
      case 'references':
        breakdown.excludedReferenceWords += draft.wordCount;
        break;
      case 'toc_or_meta':
        breakdown.excludedMetaWords += draft.wordCount;
        break;
      case 'page_marker':
        break;
    }

    const before = cumulativeIncluded;
    if (draft.included) {
      cumulativeIncluded += draft.wordCount;
      totalWords += draft.wordCount;
    }
    const after = cumulativeIncluded;

    const block: ParsedWordBlock = {
      index,
      rawText: draft.rawText,
      cleanText: draft.cleanText,
      category: draft.category,
      included: draft.included,
      wordCount: draft.wordCount,
      cumulativeIncludedWordsBefore: before,
      cumulativeIncludedWordsAfter: after,
      page: hasExplicitPages ? draft.page : undefined,
    };

    if (draft.included) {
      block.segments = splitBlockIntoZoneSegments(
        draft.rawText,
        before,
        warningWordLimit,
        wordLimit
      );
    }

    if (draft.included && warningBlockIndex === null && after > warningWordLimit) {
      const warningRemaining = Math.max(0, warningWordLimit - before);
      const warningSplit = splitBlockAtWordLimit(draft.rawText, warningRemaining);
      block.warningWordIndexInBlock = warningRemaining;

      warningBlockIndex = index;
      warningPage = draft.page ?? null;

      const beforeTokens = tokenizeWords(warningSplit.before).map((t) => t.word);
      const afterTokens = tokenizeWords(warningSplit.after).map((t) => t.word);
      warningCutoffAnchorQuote = makeQuoteFromWords(beforeTokens, true, 8);
      firstWarningQuote = makeQuoteFromWords(afterTokens, false, 8);
    }

    if (draft.included && overshootBlockIndex === null && after > wordLimit) {
      const remaining = Math.max(0, wordLimit - before);
      const split = splitBlockAtWordLimit(draft.rawText, remaining);
      block.overshootWordIndexInBlock = remaining;
      block.textBeforeLimit = split.before;
      block.textAfterLimit = split.after;

      overshootBlockIndex = index;
      overshootPage = draft.page ?? null;

      const beforeTokens = tokenizeWords(split.before).map((t) => t.word);
      const afterTokens = tokenizeWords(split.after).map((t) => t.word);
      cutoffAnchorQuote = makeQuoteFromWords(beforeTokens, true, 8);
      firstDisqualifiedQuote = makeQuoteFromWords(afterTokens, false, 8);
    }

    return block;
  });

  // Fallback anchor quotes if a boundary landed cleanly between blocks
  if (warningBlockIndex !== null && !warningCutoffAnchorQuote) {
    for (let j = warningBlockIndex - 1; j >= 0; j--) {
      if (blocks[j].included && blocks[j].wordCount > 0) {
        const toks = tokenizeWords(blocks[j].cleanText).map((t) => t.word);
        warningCutoffAnchorQuote = makeQuoteFromWords(toks, true, 8);
        break;
      }
    }
  }

  if (overshootBlockIndex !== null && !cutoffAnchorQuote) {
    for (let j = overshootBlockIndex - 1; j >= 0; j--) {
      if (blocks[j].included && blocks[j].wordCount > 0) {
        const toks = tokenizeWords(blocks[j].cleanText).map((t) => t.word);
        cutoffAnchorQuote = makeQuoteFromWords(toks, true, 8);
        break;
      }
    }
  }

  const isInWarningZone = totalWords > warningWordLimit;
  const isOvershoot = totalWords > wordLimit;
  const wordsInWarningZone = isInWarningZone
    ? Math.min(totalWords, wordLimit) - warningWordLimit
    : 0;

  const structuredBlocks: StructuredPdfBlock[] = blocks
    .filter((b) => b.category !== 'page_marker' && b.wordCount > 0)
    .map((b, idx) => {
      let exclusionReason: ExclusionReason | undefined;
      if (!b.included) {
        switch (b.category) {
          case 'heading':
            exclusionReason = 'HEADING';
            break;
          case 'table':
            exclusionReason = 'TABLE';
            break;
          case 'figure_title':
            exclusionReason = 'CAPTION';
            break;
          case 'references':
            exclusionReason = 'BIBLIOGRAPHY';
            break;
          case 'annotation_excluded':
            exclusionReason = 'DIAGRAM_LABEL';
            break;
          case 'toc_or_meta':
          default:
            exclusionReason = 'HEADER_FOOTER';
            break;
        }
      }
      return {
        id: `txt-${idx}`,
        page: b.page ?? 1,
        text: b.cleanText,
        lines: b.cleanText.split('\n'),
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        xPercent: 0,
        yPercent: 0,
        fontSize: 11,
        fontNames: [],
        isBold: b.category === 'heading',
        isItalic: false,
        isCentered: false,
        charCount: b.cleanText.length,
        columnCountHint: b.category === 'table' ? 2 : 1,
        decision: b.included ? 'INCLUDE' : 'EXCLUDE',
        exclusionReason,
        wordCount: b.wordCount,
      };
    });

  const categoryBreakdown = computeCategoryBreakdown(structuredBlocks);

  return {
    totalWords,
    evaluated_payload: totalWords,
    excluded_ancillaries: Math.max(0, rawExtractWords - totalWords),
    raw_file_extract: rawExtractWords,
    warningWordLimit,
    wordLimit,
    breakdown,
    categoryBreakdown,
    warningZone: {
      isInWarningZone,
      warningWordLimit,
      wordsInWarningZone,
      blockIndex: isInWarningZone ? warningBlockIndex : null,
      page: isInWarningZone ? warningPage : null,
      cutoffAnchorQuote: isInWarningZone ? warningCutoffAnchorQuote : '',
      firstWarningQuote: isInWarningZone ? firstWarningQuote : '',
    },
    overshoot: {
      isOvershoot,
      wordLimit,
      totalCountedWords: totalWords,
      overshootBy: Math.max(0, totalWords - wordLimit),
      blockIndex: isOvershoot ? overshootBlockIndex : null,
      page: isOvershoot ? overshootPage : null,
      cutoffAnchorQuote: isOvershoot ? cutoffAnchorQuote : '',
      firstDisqualifiedQuote: isOvershoot ? firstDisqualifiedQuote : '',
    },
    blocks,
    structuredBlocks,
  };
}

function mapExclusionReasonToCategory(reason?: ExclusionReason): TextBlockCategory {
  switch (reason) {
    case 'HEADING':
    case 'COVER_PAGE':
      return 'heading';
    case 'TABLE':
      return 'table';
    case 'CAPTION':
      return 'figure_title';
    case 'BIBLIOGRAPHY':
      return 'references';
    case 'DIAGRAM_LABEL':
      return 'annotation_excluded';
    case 'HEADER_FOOTER':
    case 'TOC':
    default:
      return 'toc_or_meta';
  }
}

/**
 * Stage 2 Deterministic Word Count Builder.
 * Takes classified `StructuredPdfBlock[]` (respecting any teacher `manualOverride`)
 * and computes the exact Google Docs-parity word count, category breakdown,
 * warning zone, and overshoot threshold strictly from verbatim included block text.
 */
export function buildWordCountResultFromBlocks(
  rawBlocks: StructuredPdfBlock[],
  options?: WordCountOptions
): GeographyWordCountResult {
  const wordLimit =
    typeof options?.wordLimit === 'number' && Number.isFinite(options.wordLimit) && options.wordLimit > 0
      ? Math.round(options.wordLimit)
      : DEFAULT_IGCSE_WORD_LIMIT;
  const warningWordLimit = resolveWarningWordLimit(wordLimit, options?.warningWordLimit);

  const normalizedBlocks: StructuredPdfBlock[] = rawBlocks.map((b) => ({
    ...b,
    wordCount: countGoogleDocsWordsInText(b.text),
  }));

  const totalWords = countGoogleDocsWords(normalizedBlocks);
  const categoryBreakdown = computeCategoryBreakdown(normalizedBlocks);

  const breakdown: WordCountBreakdown = {
    bodyWords: categoryBreakdown.includedBodyWords,
    includedAnnotationWords: 0,
    excludedShortAnnotationWords: 0,
    excludedHeadingWords: categoryBreakdown.headings,
    excludedFigureTitleWords: categoryBreakdown.captions,
    excludedTableWords: categoryBreakdown.tables,
    excludedReferenceWords: categoryBreakdown.bibliography,
    excludedMetaWords: categoryBreakdown.headersFootersArtifacts,
  };

  let rawExtractWords = 0;
  let cumulativeIncluded = 0;

  let warningBlockIndex: number | null = null;
  let warningPage: number | null = null;
  let warningCutoffAnchorQuote = '';
  let firstWarningQuote = '';

  let overshootBlockIndex: number | null = null;
  let overshootPage: number | null = null;
  let cutoffAnchorQuote = '';
  let firstDisqualifiedQuote = '';

  const parsedBlocks: ParsedWordBlock[] = normalizedBlocks.map((b, index) => {
    const included = getEffectiveBlockDecision(b) === 'INCLUDE';
    const category: TextBlockCategory = included
      ? 'body'
      : mapExclusionReasonToCategory(b.exclusionReason);

    if (!included && b.exclusionReason === 'DIAGRAM_LABEL') {
      breakdown.excludedShortAnnotationWords += b.wordCount;
      breakdown.excludedMetaWords = Math.max(0, breakdown.excludedMetaWords - b.wordCount);
    }

    rawExtractWords += b.wordCount;
    const before = cumulativeIncluded;
    if (included) {
      cumulativeIncluded += b.wordCount;
    }
    const after = cumulativeIncluded;

    const parsed: ParsedWordBlock = {
      index,
      rawText: b.text,
      cleanText: b.text,
      category,
      included,
      wordCount: b.wordCount,
      cumulativeIncludedWordsBefore: before,
      cumulativeIncludedWordsAfter: after,
      page: b.page,
    };

    if (included) {
      parsed.segments = splitBlockIntoZoneSegments(b.text, before, warningWordLimit, wordLimit);
    }

    if (included && warningBlockIndex === null && after > warningWordLimit) {
      const warningRemaining = Math.max(0, warningWordLimit - before);
      const warningSplit = splitBlockAtWordLimit(b.text, warningRemaining);
      parsed.warningWordIndexInBlock = warningRemaining;

      warningBlockIndex = index;
      warningPage = b.page;

      const beforeTokens = tokenizeGoogleDocsWords(warningSplit.before).map((t) => t.word);
      const afterTokens = tokenizeGoogleDocsWords(warningSplit.after).map((t) => t.word);
      warningCutoffAnchorQuote = makeQuoteFromWords(beforeTokens, true, 8);
      firstWarningQuote = makeQuoteFromWords(afterTokens, false, 8);
    }

    if (included && overshootBlockIndex === null && after > wordLimit) {
      const remaining = Math.max(0, wordLimit - before);
      const split = splitBlockAtWordLimit(b.text, remaining);
      parsed.overshootWordIndexInBlock = remaining;
      parsed.textBeforeLimit = split.before;
      parsed.textAfterLimit = split.after;

      overshootBlockIndex = index;
      overshootPage = b.page;

      const beforeTokens = tokenizeGoogleDocsWords(split.before).map((t) => t.word);
      const afterTokens = tokenizeGoogleDocsWords(split.after).map((t) => t.word);
      cutoffAnchorQuote = makeQuoteFromWords(beforeTokens, true, 8);
      firstDisqualifiedQuote = makeQuoteFromWords(afterTokens, false, 8);
    }

    return parsed;
  });

  if (warningBlockIndex !== null && !warningCutoffAnchorQuote) {
    for (let j = warningBlockIndex - 1; j >= 0; j--) {
      if (parsedBlocks[j].included && parsedBlocks[j].wordCount > 0) {
        const toks = tokenizeGoogleDocsWords(parsedBlocks[j].cleanText).map((t) => t.word);
        warningCutoffAnchorQuote = makeQuoteFromWords(toks, true, 8);
        break;
      }
    }
  }

  if (overshootBlockIndex !== null && !cutoffAnchorQuote) {
    for (let j = overshootBlockIndex - 1; j >= 0; j--) {
      if (parsedBlocks[j].included && parsedBlocks[j].wordCount > 0) {
        const toks = tokenizeGoogleDocsWords(parsedBlocks[j].cleanText).map((t) => t.word);
        cutoffAnchorQuote = makeQuoteFromWords(toks, true, 8);
        break;
      }
    }
  }

  const isInWarningZone = totalWords > warningWordLimit;
  const isOvershoot = totalWords > wordLimit;
  const wordsInWarningZone = isInWarningZone
    ? Math.min(totalWords, wordLimit) - warningWordLimit
    : 0;

  return {
    totalWords,
    evaluated_payload: totalWords,
    excluded_ancillaries: Math.max(0, rawExtractWords - totalWords),
    raw_file_extract: rawExtractWords,
    warningWordLimit,
    wordLimit,
    breakdown,
    categoryBreakdown,
    warningZone: {
      isInWarningZone,
      warningWordLimit,
      wordsInWarningZone,
      blockIndex: isInWarningZone ? warningBlockIndex : null,
      page: isInWarningZone ? warningPage : null,
      cutoffAnchorQuote: isInWarningZone ? warningCutoffAnchorQuote : '',
      firstWarningQuote: isInWarningZone ? firstWarningQuote : '',
    },
    overshoot: {
      isOvershoot,
      wordLimit,
      totalCountedWords: totalWords,
      overshootBy: Math.max(0, totalWords - wordLimit),
      blockIndex: isOvershoot ? overshootBlockIndex : null,
      page: isOvershoot ? overshootPage : null,
      cutoffAnchorQuote: isOvershoot ? cutoffAnchorQuote : '',
      firstDisqualifiedQuote: isOvershoot ? firstDisqualifiedQuote : '',
    },
    blocks: parsedBlocks,
    structuredBlocks: normalizedBlocks,
  };
}
