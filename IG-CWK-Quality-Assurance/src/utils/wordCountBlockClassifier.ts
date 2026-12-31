import {
  ALL_EXCLUSION_REASONS,
  BlockClassificationEntry,
  StructuredPdfBlock,
  isValidExclusionReason,
} from './googleDocsWordCounter';
import type { StructuredPdfExtraction } from './pdfLayoutExtractor';

export interface BlockClassificationResult {
  classifications: Record<string, BlockClassificationEntry>;
  source: 'llm_verified' | 'heuristic';
}

const PREVIEW_MAX_CHARS = 260;
const clientClassificationCache = new Map<string, BlockClassificationResult>();

function truncatePreview(text: string, maxChars = PREVIEW_MAX_CHARS): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxChars) return collapsed;
  return `${collapsed.slice(0, maxChars)}…`;
}

/**
 * Builds the strict block-ID classification prompt for Gemini.
 * Sends block layout metadata + short text previews ONLY.
 * Instructs the model to return ONLY INCLUDE/EXCLUDE decisions per block ID —
 * NEVER rewriting text and NEVER counting words.
 */
export function buildBlockClassificationPrompt(
  blocks: StructuredPdfBlock[],
  medianBodyFontSize: number,
  numPages: number
): string {
  const compactBlocks = blocks.map((b) => ({
    id: b.id,
    page: b.page,
    yPct: b.yPercent,
    xPct: b.xPercent,
    pt: b.fontSize,
    ratio: Number((b.fontSize / Math.max(1, medianBodyFontSize)).toFixed(2)),
    bold: b.isBold,
    italic: b.isItalic,
    centered: b.isCentered,
    cols: b.columnCountHint,
    rotated: Boolean(b.isRotated),
    wc: b.wordCount,
    heuristic: b.decision,
    reason: b.exclusionReason ?? null,
    text: truncatePreview(b.text),
  }));

  return `You are a layout classifier for IGCSE Geography student coursework PDFs exported from Google Docs.
Your ONLY job is to classify each extracted text block ID as "INCLUDE" (counted body prose) or "EXCLUDE" (with an exact reason).

CRITICAL CONSTRAINTS:
- NEVER count total words.
- NEVER rewrite, summarize, edit, or return the text of any block.
- Return a classification entry for EVERY block ID listed below.

Document context:
- Total pages: ${numPages}
- Median body font size (character-weighted mode): ${medianBodyFontSize}pt

STRICT EXCLUSION RULES (mark as "EXCLUDE" with the matching reason):
1. "COVER_PAGE": Cover/title page text (title, candidate name, centre number, date, cover metadata on page 1).
2. "HEADING": Section headings, subheadings, document titles, numbered heading lines (e.g., "1. Introduction", "Hypothesis 1", "Methodology", bold standalone lines, or font size significantly larger than ${medianBodyFontSize}pt).
3. "TABLE": All cell contents, column headers, row labels, and embedded data inside tables.
4. "CAPTION": All figure, diagram, chart, map, photo, image, graph, and table captions (e.g., starting with Figure, Fig., Diagram, Table, Photo, Image, Map, Graph, Source:, or small italic/centered captions adjacent to visuals).
5. "BIBLIOGRAPHY": The ENTIRE Bibliography, References, or Works Cited section from its heading to the end of the document, including all entries and footnotes inside that section.
6. "HEADER_FOOTER": Running page headers, running footers, and standalone page numbers.
7. "TOC": Table of Contents headings and entries.
8. "DIAGRAM_LABEL": Annotations, axis ticks, legend labels, compass/map labels, or text labels inside diagrams/charts that are fewer than 10 words and disconnected from body paragraphs.

STRICT INCLUSION RULES (mark as "INCLUDE", reason: null):
- Every main body paragraph (introductions, hypotheses stated as prose sentences, methodologies, data analysis, evaluations, conclusions).
- Inline citations inside body prose (e.g., "(Smith, 2023)", "(Bradshaw, 1978)").
- Bullet points and numbered list items that form part of the main body prose.

Allowed reason values (only when decision is "EXCLUDE"): ${JSON.stringify(ALL_EXCLUSION_REASONS)}

Output STRICT JSON in this exact format:
{
  "classifications": [
    { "id": "b-0", "decision": "EXCLUDE", "reason": "COVER_PAGE" },
    { "id": "b-1", "decision": "INCLUDE", "reason": null }
  ]
}

Extracted blocks (${compactBlocks.length}):
${JSON.stringify(compactBlocks)}`;
}

/**
 * Safely parses and validates Gemini's block-ID classification JSON response.
 */
export function parseBlockClassificationResponse(
  rawJsonText: string,
  validIds: Set<string>
): Record<string, BlockClassificationEntry> {
  const result: Record<string, BlockClassificationEntry> = {};
  if (!rawJsonText || typeof rawJsonText !== 'string') return result;

  let cleaned = rawJsonText.trim();
  if (cleaned.startsWith('```json')) {
    cleaned = cleaned.replace(/^```json\s*/i, '').replace(/\s*```$/, '');
  } else if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```\s*/, '').replace(/\s*```$/, '');
  }

  let parsed: any;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    return result;
  }

  const list = Array.isArray(parsed?.classifications)
    ? parsed.classifications
    : Array.isArray(parsed)
      ? parsed
      : [];

  for (const entry of list) {
    if (!entry || typeof entry.id !== 'string' || !validIds.has(entry.id)) continue;
    const rawDecision = typeof entry.decision === 'string' ? entry.decision.toUpperCase() : '';
    if (rawDecision !== 'INCLUDE' && rawDecision !== 'EXCLUDE') continue;

    if (rawDecision === 'INCLUDE') {
      result[entry.id] = { decision: 'INCLUDE' };
    } else {
      result[entry.id] = {
        decision: 'EXCLUDE',
        reason: isValidExclusionReason(entry.reason) ? entry.reason : 'DIAGRAM_LABEL',
      };
    }
  }

  return result;
}

export type GenerateContentFn = (
  ai: any,
  model: string,
  contents: any,
  config?: any
) => Promise<{ text?: string }>;

/**
 * Runs Stage 1 block-ID classification using Gemini 2.5 Flash.
 * Falls back cleanly to heuristic-only classifications on any error.
 */
export async function classifyBlocksWithGemini(
  ai: any,
  generateFn: GenerateContentFn,
  blocks: StructuredPdfBlock[],
  medianBodyFontSize: number,
  numPages: number
): Promise<BlockClassificationResult> {
  if (!Array.isArray(blocks) || blocks.length === 0) {
    return { classifications: {}, source: 'heuristic' };
  }

  try {
    const validIds = new Set(blocks.map((b) => b.id));
    const prompt = buildBlockClassificationPrompt(blocks, medianBodyFontSize, numPages);
    const response = await generateFn(ai, 'gemini-2.5-flash', prompt, {
      responseMimeType: 'application/json',
      maxOutputTokens: 8192,
      temperature: 0,
    });

    const parsed = parseBlockClassificationResponse(response?.text || '', validIds);
    if (Object.keys(parsed).length === 0) {
      return { classifications: {}, source: 'heuristic' };
    }

    return {
      classifications: parsed,
      source: 'llm_verified',
    };
  } catch (err) {
    console.warn('[WordCount Block Classifier] Falling back to layout heuristics:', err);
    return { classifications: {}, source: 'heuristic' };
  }
}

/**
 * Generates a compact deterministic cache key for a block extraction payload.
 */
export function computeBlocksCacheKey(blocks: StructuredPdfBlock[]): string {
  let hash = 2166136261;
  for (const b of blocks) {
    const sig = `${b.id}:${b.page}:${b.wordCount}:${b.text.slice(0, 32)}`;
    for (let i = 0; i < sig.length; i++) {
      hash ^= sig.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
  }
  return `wc-${blocks.length}-${(hash >>> 0).toString(36)}`;
}

/**
 * Client-side helper to request LLM block-ID classifications from `/api/classify-word-count-blocks`
 * with in-memory caching and graceful fallback to local layout heuristics.
 */
export async function requestBlockClassifications(
  extraction: Pick<StructuredPdfExtraction, 'blocks' | 'medianBodyFontSize' | 'numPages'>,
  explicitCacheKey?: string
): Promise<BlockClassificationResult> {
  if (!extraction.blocks || extraction.blocks.length === 0) {
    return { classifications: {}, source: 'heuristic' };
  }

  const key = explicitCacheKey
    ? `${explicitCacheKey}::${computeBlocksCacheKey(extraction.blocks)}`
    : computeBlocksCacheKey(extraction.blocks);

  const cached = clientClassificationCache.get(key);
  if (cached) return cached;

  try {
    const res = await fetch('/api/classify-word-count-blocks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        blocks: extraction.blocks.map((b) => ({
          id: b.id,
          page: b.page,
          text: truncatePreview(b.text),
          xPercent: b.xPercent,
          yPercent: b.yPercent,
          fontSize: b.fontSize,
          isBold: b.isBold,
          isItalic: b.isItalic,
          isCentered: b.isCentered,
          isRotated: b.isRotated,
          columnCountHint: b.columnCountHint,
          wordCount: b.wordCount,
          decision: b.decision,
          exclusionReason: b.exclusionReason,
        })),
        medianBodyFontSize: extraction.medianBodyFontSize,
        numPages: extraction.numPages,
      }),
    });

    if (!res.ok) {
      return { classifications: {}, source: 'heuristic' };
    }

    const data = await res.json();
    const classifications =
      data && typeof data.classifications === 'object' && data.classifications
        ? (data.classifications as Record<string, BlockClassificationEntry>)
        : {};
    const source: 'llm_verified' | 'heuristic' =
      data?.source === 'llm_verified' && Object.keys(classifications).length > 0
        ? 'llm_verified'
        : 'heuristic';

    const result: BlockClassificationResult = { classifications, source };
    if (source === 'llm_verified') {
      clientClassificationCache.set(key, result);
    }
    return result;
  } catch (err) {
    console.warn('[WordCount] Classification API unavailable; using layout heuristics:', err);
    return { classifications: {}, source: 'heuristic' };
  }
}
