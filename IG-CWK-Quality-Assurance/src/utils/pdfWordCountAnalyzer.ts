import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  calculateGeographyCWKWords,
  GeographyWordCountResult,
  ParsedWordBlock,
} from './wordCountParser';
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
}

export interface ExtractedPdfLinesPayload {
  lines: PdfExtractedLine[];
  pageSegmentedText: string;
}

function normalizeForMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function computeMedian(values: number[]): number {
  if (values.length === 0) return 11;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

export async function extractPositionedLinesFromPdf(
  pdfDoc: PDFDocumentProxy
): Promise<ExtractedPdfLinesPayload> {
  const allLines: PdfExtractedLine[] = [];
  const allFontSizes: number[] = [];

  for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
    const page = await pdfDoc.getPage(pageNum);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();

    interface Token {
      x: number;
      y: number;
      fontSize: number;
      str: string;
    }

    const tokens: Token[] = [];
    for (const rawItem of content.items as any[]) {
      if (!rawItem || typeof rawItem.str !== 'string') continue;
      if (!rawItem.str.trim()) continue;
      const tr = Array.isArray(rawItem.transform) ? rawItem.transform : [1, 0, 0, 1, 0, 0];
      const fontSize = Math.max(
        Math.abs(Number(rawItem.height) || 0),
        Math.hypot(Number(tr[0]) || 0, Number(tr[1]) || 0),
        Math.hypot(Number(tr[2]) || 0, Number(tr[3]) || 0)
      );
      tokens.push({
        x: Number(tr[4]) || 0,
        y: Number(tr[5]) || 0,
        fontSize: fontSize || 11,
        str: rawItem.str,
      });
    }

    tokens.sort((a, b) => {
      if (Math.abs(b.y - a.y) > 3.5) return b.y - a.y;
      return a.x - b.x;
    });

    const grouped: { y: number; items: Token[] }[] = [];
    for (const tok of tokens) {
      const prev = grouped[grouped.length - 1];
      if (prev && Math.abs(prev.y - tok.y) <= 4) {
        prev.items.push(tok);
      } else {
        grouped.push({ y: tok.y, items: [tok] });
      }
    }

    for (const g of grouped) {
      const sortedItems = g.items.sort((a, b) => a.x - b.x);
      const text = sortedItems
        .map((t) => t.str)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (!text) continue;

      const avgFontSize =
        sortedItems.reduce((sum, t) => sum + t.fontSize, 0) / Math.max(1, sortedItems.length);
      allFontSizes.push(avgFontSize);

      const yPercent = clampNumber(
        ((viewport.height - g.y) / Math.max(1, viewport.height)) * 100,
        2,
        97
      );

      allLines.push({
        page: pageNum,
        yPercent: Number(yPercent.toFixed(2)),
        fontSize: Number(avgFontSize.toFixed(2)),
        text,
      });
    }
  }

  const medianFontSize = computeMedian(allFontSizes);
  const linesByPage = new Map<number, string[]>();

  for (let p = 1; p <= pdfDoc.numPages; p++) {
    linesByPage.set(p, []);
  }

  for (const line of allLines) {
    const trimmed = line.text.trim();
    const looksLikeVisualHeading =
      line.fontSize >= medianFontSize * 1.18 &&
      trimmed.length <= 100 &&
      !/[.!?]$/.test(trimmed) &&
      !/^(?:#|figure|fig\.?|table|graph|chart|map|caption|annotation|map\s+label|graph\s+annotation)/i.test(
        trimmed
      );

    const formatted = looksLikeVisualHeading ? `## ${trimmed}` : trimmed;
    linesByPage.get(line.page)?.push(formatted);
  }

  const pageBlocks: string[] = [];
  for (let p = 1; p <= pdfDoc.numPages; p++) {
    const pageLines = linesByPage.get(p) || [];
    pageBlocks.push(`=== PAGE ${p} ===\n${pageLines.join('\n')}`);
  }

  return {
    lines: allLines,
    pageSegmentedText: pageBlocks.join('\n\n'),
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
  extracted: ExtractedPdfLinesPayload,
  targetPage: number | null,
  firstQuote: string,
  cutoffQuote: string,
  block: ParsedWordBlock | undefined,
  wordIndexInBlock: number | undefined
): PdfOvershootOverlay | null {
  if (targetPage === null) return null;
  const pageLines = extracted.lines.filter((l) => l.page === targetPage);

  let matchedLine =
    findMatchingPdfLine(pageLines, firstQuote) ||
    findMatchingPdfLine(pageLines, cutoffQuote);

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

export function computePdfWordCountAnalysis(
  extracted: ExtractedPdfLinesPayload,
  wordLimit: number
): PdfWordCountAnalysis {
  const wordCountResult = calculateGeographyCWKWords(extracted.pageSegmentedText, { wordLimit });

  const warningBlock =
    wordCountResult.warningZone.blockIndex !== null
      ? wordCountResult.blocks[wordCountResult.warningZone.blockIndex]
      : undefined;
  const warningOverlay = wordCountResult.warningZone.isInWarningZone
    ? resolveThresholdOverlay(
        extracted,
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
        extracted,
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
  };
}
