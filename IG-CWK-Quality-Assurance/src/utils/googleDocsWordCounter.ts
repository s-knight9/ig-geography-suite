export type WordCountBlockDecision = 'INCLUDE' | 'EXCLUDE';

export type ExclusionReason =
  | 'HEADING'
  | 'TABLE'
  | 'CAPTION'
  | 'BIBLIOGRAPHY'
  | 'HEADER_FOOTER'
  | 'DIAGRAM_LABEL'
  | 'COVER_PAGE'
  | 'TOC';

export const ALL_EXCLUSION_REASONS: readonly ExclusionReason[] = [
  'HEADING',
  'TABLE',
  'CAPTION',
  'BIBLIOGRAPHY',
  'HEADER_FOOTER',
  'DIAGRAM_LABEL',
  'COVER_PAGE',
  'TOC',
] as const;

export interface BlockClassificationEntry {
  decision: WordCountBlockDecision;
  reason?: ExclusionReason;
}

export interface StructuredPdfBlock {
  id: string;
  page: number;
  text: string;
  lines: string[];
  x: number;
  y: number;
  width: number;
  height: number;
  xPercent: number;
  yPercent: number;
  fontSize: number;
  fontNames: string[];
  isBold: boolean;
  isItalic: boolean;
  isCentered: boolean;
  isRotated?: boolean;
  charCount: number;
  columnCountHint: number;
  decision: WordCountBlockDecision;
  exclusionReason?: ExclusionReason;
  manualOverride?: WordCountBlockDecision;
  wordCount: number;
}

export interface WordCountCategoryBreakdown {
  includedBodyWords: number;
  headings: number;
  tables: number;
  captions: number;
  bibliography: number;
  headersFootersArtifacts: number;
}

export interface WordToken {
  word: string;
  start: number;
  end: number;
}

export type CountableBlockInput =
  | string
  | {
      text: string;
      decision?: WordCountBlockDecision;
      manualOverride?: WordCountBlockDecision;
      included?: boolean;
    };

const LIGATURE_MAP: Record<string, string> = {
  '\uFB00': 'ff',
  '\uFB01': 'fi',
  '\uFB02': 'fl',
  '\uFB03': 'ffi',
  '\uFB04': 'ffl',
  '\uFB05': 'ft',
  '\uFB06': 'st',
};

const LIGATURE_REGEX = /[\uFB00-\uFB06]/g;
const UNICODE_SPACES_REGEX = /[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/g;
const SOFT_HYPHEN_LINE_BREAK_REGEX = /\u00AD[ \t]*\n[ \t]*/g;
const ZERO_WIDTH_AND_SOFT_HYPHEN_REGEX = /[\u00AD\u200B-\u200D\u2060\uFEFF]/g;
const LINE_BREAK_HYPHEN_REGEX =
  /([a-zA-Z\u00C0-\u024F])[-‐‑][ \t]*\n[ \t]*([a-zA-Z\u00C0-\u024F])/g;
const ALPHANUM_REGEX = /[a-zA-Z0-9\u00C0-\u024F\p{L}\p{N}]/u;

/**
 * Normalizes PDF-extracted text to match Google Docs text before tokenization:
 * 1. Replaces PDF ligatures (fi, fl, ff, ffi, ffl, ft, st)
 * 2. Normalizes non-breaking / Unicode spaces and line endings
 * 3. Strips soft hyphens & zero-width characters
 * 4. Repairs single-newline line-break hyphenation while preserving genuine hyphens
 */
export function normalizeGoogleDocsText(text: string): string {
  if (!text) return '';

  let normalized = text
    .replace(/\r\n?/g, '\n')
    .replace(LIGATURE_REGEX, (ch) => LIGATURE_MAP[ch] ?? ch)
    .replace(UNICODE_SPACES_REGEX, ' ')
    .replace(SOFT_HYPHEN_LINE_BREAK_REGEX, '')
    .replace(ZERO_WIDTH_AND_SOFT_HYPHEN_REGEX, '');

  // Repair hyphenated line wraps across a single newline (never across blank lines).
  // Loop handles rare consecutive wrapped hyphens cleanly.
  let prev: string;
  do {
    prev = normalized;
    normalized = normalized.replace(LINE_BREAK_HYPHEN_REGEX, '$1$2');
  } while (normalized !== prev);

  return normalized;
}

/**
 * Tokenizes text using Google Docs-equivalent rules:
 * - Normalizes ligatures, spaces, zero-width chars, and line-wrap hyphenation
 * - Splits on whitespace
 * - Splits em-dashes and en-dashes without spaces so both words count separately
 * - Keeps tokens containing at least one letter or digit (strips lone bullets/symbols)
 * - Keeps hyphenated compounds (socio-economic), apostrophes (don't, coastal's),
 *   forward-slash pairs (and/or), and formatted numbers (2024, 15.5%, £1,000) as 1 word
 *
 * Note: `start` and `end` offsets index into `normalizeGoogleDocsText(text)`.
 */
export function tokenizeGoogleDocsWords(text: string): WordToken[] {
  const normalized = normalizeGoogleDocsText(text);
  if (!normalized) return [];

  const tokens: WordToken[] = [];
  const wsRegex = /\S+/g;
  let wsMatch: RegExpExecArray | null;

  while ((wsMatch = wsRegex.exec(normalized)) !== null) {
    const chunk = wsMatch[0];
    const chunkStart = wsMatch.index;

    // Split chunk on em-dash (—) or en-dash (–) runs
    const dashRegex = /[—–]+/g;
    let cursor = 0;
    let dashMatch: RegExpExecArray | null;

    while ((dashMatch = dashRegex.exec(chunk)) !== null) {
      if (dashMatch.index > cursor) {
        const part = chunk.slice(cursor, dashMatch.index);
        if (ALPHANUM_REGEX.test(part)) {
          tokens.push({
            word: part,
            start: chunkStart + cursor,
            end: chunkStart + dashMatch.index,
          });
        }
      }
      cursor = dashMatch.index + dashMatch[0].length;
    }

    if (cursor < chunk.length) {
      const part = chunk.slice(cursor);
      if (ALPHANUM_REGEX.test(part)) {
        tokens.push({
          word: part,
          start: chunkStart + cursor,
          end: chunkStart + chunk.length,
        });
      }
    }
  }

  return tokens;
}

/**
 * Counts words in a single string using Google Docs-equivalent tokenization.
 */
export function countGoogleDocsWordsInText(text: string): number {
  return tokenizeGoogleDocsWords(text).length;
}

/**
 * Resolves the effective INCLUDE/EXCLUDE decision for a block,
 * respecting teacher manual overrides over automated/LLM classifications.
 */
export function getEffectiveBlockDecision(block: {
  decision?: WordCountBlockDecision;
  manualOverride?: WordCountBlockDecision;
  included?: boolean;
}): WordCountBlockDecision {
  if (block.manualOverride === 'INCLUDE' || block.manualOverride === 'EXCLUDE') {
    return block.manualOverride;
  }
  if (block.decision === 'INCLUDE' || block.decision === 'EXCLUDE') {
    return block.decision;
  }
  return block.included === false ? 'EXCLUDE' : 'INCLUDE';
}

/**
 * Pure, deterministic Google Docs-parity word counter.
 * Counts verbatim text across all included blocks only — never rewrites or estimates.
 */
export function countGoogleDocsWords(blocks: CountableBlockInput[]): number {
  if (!Array.isArray(blocks) || blocks.length === 0) return 0;

  let total = 0;
  for (const block of blocks) {
    if (typeof block === 'string') {
      total += countGoogleDocsWordsInText(block);
      continue;
    }
    if (!block || typeof block.text !== 'string') continue;
    if (getEffectiveBlockDecision(block) === 'INCLUDE') {
      total += countGoogleDocsWordsInText(block.text);
    }
  }
  return total;
}

/**
 * Computes exact included and excluded word counts grouped by the 5 audit categories:
 * - Included Body
 * - Headings (HEADING, COVER_PAGE)
 * - Tables (TABLE)
 * - Captions (CAPTION)
 * - Bibliography (BIBLIOGRAPHY)
 * - Headers/Footers/Artifacts (HEADER_FOOTER, TOC, DIAGRAM_LABEL)
 */
export function computeCategoryBreakdown(
  blocks: StructuredPdfBlock[]
): WordCountCategoryBreakdown {
  const breakdown: WordCountCategoryBreakdown = {
    includedBodyWords: 0,
    headings: 0,
    tables: 0,
    captions: 0,
    bibliography: 0,
    headersFootersArtifacts: 0,
  };

  for (const block of blocks) {
    const wc =
      typeof block.wordCount === 'number' && Number.isFinite(block.wordCount)
        ? block.wordCount
        : countGoogleDocsWordsInText(block.text);
    const effective = getEffectiveBlockDecision(block);

    if (effective === 'INCLUDE') {
      breakdown.includedBodyWords += wc;
      continue;
    }

    switch (block.exclusionReason) {
      case 'HEADING':
      case 'COVER_PAGE':
        breakdown.headings += wc;
        break;
      case 'TABLE':
        breakdown.tables += wc;
        break;
      case 'CAPTION':
        breakdown.captions += wc;
        break;
      case 'BIBLIOGRAPHY':
        breakdown.bibliography += wc;
        break;
      case 'HEADER_FOOTER':
      case 'TOC':
      case 'DIAGRAM_LABEL':
      default:
        breakdown.headersFootersArtifacts += wc;
        break;
    }
  }

  return breakdown;
}

/**
 * Applies LLM block-ID classifications and teacher manual overrides to extracted blocks
 * while keeping every block's original verbatim `text` and `lines` strictly untouched.
 */
export function applyBlockClassificationsAndOverrides(
  blocks: StructuredPdfBlock[],
  classifications?: Record<string, BlockClassificationEntry>,
  overrides?: Record<string, WordCountBlockDecision>
): StructuredPdfBlock[] {
  return blocks.map((block) => {
    const cls = classifications?.[block.id];
    const override = overrides?.[block.id];

    const decision: WordCountBlockDecision =
      cls && (cls.decision === 'INCLUDE' || cls.decision === 'EXCLUDE')
        ? cls.decision
        : block.decision;

    const exclusionReason: ExclusionReason | undefined =
      decision === 'EXCLUDE'
        ? cls?.reason ?? block.exclusionReason ?? 'DIAGRAM_LABEL'
        : override === 'EXCLUDE'
          ? block.exclusionReason ?? 'DIAGRAM_LABEL'
          : undefined;

    const manualOverride: WordCountBlockDecision | undefined =
      override === 'INCLUDE' || override === 'EXCLUDE' ? override : undefined;

    return {
      ...block,
      decision,
      exclusionReason,
      manualOverride,
      wordCount: countGoogleDocsWordsInText(block.text),
    };
  });
}

export function isValidExclusionReason(value: unknown): value is ExclusionReason {
  return (
    typeof value === 'string' &&
    (ALL_EXCLUSION_REASONS as readonly string[]).includes(value)
  );
}
