import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  buildWordCountResultFromBlocks,
  calculateGeographyCWKWords,
  GeographyWordCountResult,
  ParsedWordBlock,
  StructuredPdfBlock,
} from './wordCountParser';
import { extractStructuredPdfFromDoc } from './pdfLayoutExtractor';
import { clampNumber } from './ragStyles';

export interface PdfExtractedLine {
  page: number;
  yPercent: number;
  fontSize: number;
  text: string;
}

export interface PdfOvershootOverlay {
  page: number;
  yPercent: number;
  lineText: string;
}

export interface PdfWordCountAnalysis {
  wordCountResult: GeographyWordCountResult;
  warningOverlay: PdfOvershootOverlay | null;
  overshootOverlay: PdfOvershootOverlay | null;
  pageSegmentedText: string;
  blocks: StructuredPdfBlock[];
  medianBodyFontSize: number;
  classificationSource: 'llm_verified' | 'heuristic';
}

export interface ExtractedPdfLinesPayload {
  lines: PdfExtractedLine[];
  pageSegmentedText: string;
  blocks?: StructuredPdfBlock[];
  medianBodyFontSize?: number;
  numPages?: number;
}

function normalizeForMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function extractPositionedLinesFromPdf(
  pdfDoc: PDFDocumentProxy
): Promise<ExtractedPdfLinesPayload> {
  const extraction = await extractStructuredPdfFromDoc(pdfDoc);
  const lines: PdfExtractedLine[] = extraction.lines.map((line) => ({
    page: line.page,
    yPercent: line.yPercent,
    fontSize: line.fontSize,
    text: line.text,
  }));

  return {
    lines,
    pageSegmentedText: extraction.pageSegmentedText,
    blocks: extraction.blocks,
    medianBodyFontSize: extraction.medianBodyFontSize,
    numPages: extraction.numPages,
  };
}

function findMatchingPdfLine(
  pageLines: PdfExtractedLine[],
  quote: string
): PdfExtractedLine | null {
  const normQuote = normalizeForMatch(quote);
  if (!normQuote) return null;

  const quoteTokens = normQuote.split(' ').filter((w) => w.length >= 2);
  let best: { line: PdfExtractedLine; score: number } | null = null;

  for (let i = 0; i < pageLines.length; i++) {
    const line = pageLines[i];
    const nextLine = pageLines[i + 1];
    const normLine = normalizeForMatch(line.text);
    const normWindow = nextLine ? `${normLine} ${normalizeForMatch(nextLine.text)}` : normLine;

    let score = 0;
    if (normLine.includes(normQuote) && normQuote.length >= 6) {
      score = 120;
    } else if (normWindow.includes(normQuote) && normQuote.length >= 6) {
      score = 100;
    } else if (quoteTokens.length > 0) {
      let hits = 0;
      for (const tok of quoteTokens) {
        if (normWindow.includes(tok)) hits++;
      }
      const coverage = hits / quoteTokens.length;
      if (coverage >= 0.5 && hits >= 2) {
        score = coverage * 80;
      }
    }

    if (score > 0 && (!best || score > best.score)) {
      best = { line, score };
    }
  }

  return best ? best.line : null;
}

function resolveThresholdOverlay(
  extractedLines: PdfExtractedLine[],
  targetPage: number | null,
  firstQuote: string,
  cutoffQuote: string,
  block: ParsedWordBlock | undefined,
  wordIndexInBlock: number | undefined,
  structuredBlock?: StructuredPdfBlock
): PdfOvershootOverlay | null {
  if (targetPage === null) return null;
  const pageLines = extractedLines.filter((l) => l.page === targetPage);

  let matchedLine =
    findMatchingPdfLine(pageLines, firstQuote) ||
    findMatchingPdfLine(pageLines, cutoffQuote);

  if (!matchedLine && structuredBlock) {
    // Interpolate cleanly within the exact structured block bounds when line text has wrapped hyphens
    const ratio =
      block && block.wordCount > 0 && wordIndexInBlock !== undefined
        ? clampNumber(wordIndexInBlock / block.wordCount, 0, 1)
        : 0;
    const estLineIdx = Math.min(
      Math.max(0, structuredBlock.lines.length - 1),
      Math.floor(ratio * structuredBlock.lines.length)
    );
    const approxBlockHeightPercent = clampNumber(
      (structuredBlock.height / 792) * 100,
      1.5,
      35
    );
    return {
      page: targetPage,
      yPercent: clampNumber(
        structuredBlock.yPercent + ratio * approxBlockHeightPercent,
        5,
        94
      ),
      lineText: structuredBlock.lines[estLineIdx] || '',
    };
  }

  if (!matchedLine && pageLines.length > 0) {
    if (block && block.wordCount > 0 && wordIndexInBlock !== undefined) {
      const ratio = clampNumber(wordIndexInBlock / block.wordCount, 0, 1);
      matchedLine = pageLines[Math.min(pageLines.length - 1, Math.floor(ratio * pageLines.length))];
    } else {
      matchedLine = pageLines[pageLines.length - 1];
    }
  }

  return matchedLine
    ? {
        page: targetPage,
        yPercent: clampNumber(matchedLine.yPercent, 5, 94),
        lineText: matchedLine.text,
      }
    : {
        page: targetPage,
        yPercent: 50,
        lineText: '',
      };
}

/**
 * Computes the complete word count analysis and PDF cutoff overlays directly from
 * classified `StructuredPdfBlock[]` (Stage 2 deterministic engine).
 */
export function computePdfWordCountAnalysisFromBlocks(
  extracted: ExtractedPdfLinesPayload,
  blocks: StructuredPdfBlock[],
  wordLimit: number,
  classificationSource: 'llm_verified' | 'heuristic' = 'heuristic'
): PdfWordCountAnalysis {
  const wordCountResult = buildWordCountResultFromBlocks(blocks, { wordLimit });
  const medianBodyFontSize = extracted.medianBodyFontSize ?? 11;

  const warningBlock =
    wordCountResult.warningZone.blockIndex !== null
      ? wordCountResult.blocks[wordCountResult.warningZone.blockIndex]
      : undefined;
  const warningStructured =
    wordCountResult.warningZone.blockIndex !== null
      ? blocks[wordCountResult.warningZone.blockIndex]
      : undefined;

  const warningOverlay = wordCountResult.warningZone.isInWarningZone
    ? resolveThresholdOverlay(
        extracted.lines,
        wordCountResult.warningZone.page,
        wordCountResult.warningZone.firstWarningQuote,
        wordCountResult.warningZone.cutoffAnchorQuote,
        warningBlock,
        warningBlock?.warningWordIndexInBlock,
        warningStructured
      )
    : null;

  const overshootBlock =
    wordCountResult.overshoot.blockIndex !== null
      ? wordCountResult.blocks[wordCountResult.overshoot.blockIndex]
      : undefined;
  const overshootStructured =
    wordCountResult.overshoot.blockIndex !== null
      ? blocks[wordCountResult.overshoot.blockIndex]
      : undefined;

  let overshootOverlay = wordCountResult.overshoot.isOvershoot
    ? resolveThresholdOverlay(
        extracted.lines,
        wordCountResult.overshoot.page,
        wordCountResult.overshoot.firstDisqualifiedQuote,
        wordCountResult.overshoot.cutoffAnchorQuote,
        overshootBlock,
        overshootBlock?.overshootWordIndexInBlock,
        overshootStructured
      )
    : null;

  if (
    warningOverlay &&
    overshootOverlay &&
    warningOverlay.page === overshootOverlay.page &&
    overshootOverlay.yPercent < warningOverlay.yPercent
  ) {
    overshootOverlay = {
      ...overshootOverlay,
      yPercent: clampNumber(warningOverlay.yPercent + 2, 5, 94),
    };
  }

  return {
    wordCountResult,
    warningOverlay,
    overshootOverlay,
    pageSegmentedText: extracted.pageSegmentedText,
    blocks: wordCountResult.structuredBlocks ?? blocks,
    medianBodyFontSize,
    classificationSource,
  };
}

export function computePdfWordCountAnalysis(
  extracted: ExtractedPdfLinesPayload,
  wordLimit: number
): PdfWordCountAnalysis {
  if (extracted.blocks && extracted.blocks.length > 0) {
    return computePdfWordCountAnalysisFromBlocks(
      extracted,
      extracted.blocks,
      wordLimit,
      'heuristic'
    );
  }

  const wordCountResult = calculateGeographyCWKWords(extracted.pageSegmentedText, { wordLimit });

  const warningBlock =
    wordCountResult.warningZone.blockIndex !== null
      ? wordCountResult.blocks[wordCountResult.warningZone.blockIndex]
      : undefined;
  const warningOverlay = wordCountResult.warningZone.isInWarningZone
    ? resolveThresholdOverlay(
        extracted.lines,
        wordCountResult.warningZone.page,
        wordCountResult.warningZone.firstWarningQuote,
        wordCountResult.warningZone.cutoffAnchorQuote,
        warningBlock,
        warningBlock?.warningWordIndexInBlock
      )
    : null;

  const overshootBlock =
    wordCountResult.overshoot.blockIndex !== null
      ? wordCountResult.blocks[wordCountResult.overshoot.blockIndex]
      : undefined;
  let overshootOverlay = wordCountResult.overshoot.isOvershoot
    ? resolveThresholdOverlay(
        extracted.lines,
        wordCountResult.overshoot.page,
        wordCountResult.overshoot.firstDisqualifiedQuote,
        wordCountResult.overshoot.cutoffAnchorQuote,
        overshootBlock,
        overshootBlock?.overshootWordIndexInBlock
      )
    : null;

  if (
    warningOverlay &&
    overshootOverlay &&
    warningOverlay.page === overshootOverlay.page &&
    overshootOverlay.yPercent < warningOverlay.yPercent
  ) {
    overshootOverlay = {
      ...overshootOverlay,
      yPercent: clampNumber(warningOverlay.yPercent + 2, 5, 94),
    };
  }

  return {
    wordCountResult,
    warningOverlay,
    overshootOverlay,
    pageSegmentedText: extracted.pageSegmentedText,
    blocks: wordCountResult.structuredBlocks ?? [],
    medianBodyFontSize: extracted.medianBodyFontSize ?? 11,
    classificationSource: 'heuristic',
  };
}
