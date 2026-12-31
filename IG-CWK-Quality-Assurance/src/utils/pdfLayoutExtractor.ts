import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  StructuredPdfBlock,
  ExclusionReason,
  WordCountBlockDecision,
  countGoogleDocsWordsInText,
} from './googleDocsWordCounter';

export interface RawPdfTextItem {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  fontName: string;
  fontFamily?: string;
  isBoldHint?: boolean;
  isItalicHint?: boolean;
  isRotated?: boolean;
  page: number;
  pageWidth: number;
  pageHeight: number;
}

export interface ReconstructedPdfLine {
  page: number;
  text: string;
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
  isRotated: boolean;
  charCount: number;
  largeGapCount: number;
  columnStarts: number[];
  pageWidth: number;
  pageHeight: number;
}

export interface StructuredPdfExtraction {
  blocks: StructuredPdfBlock[];
  lines: ReconstructedPdfLine[];
  medianBodyFontSize: number;
  numPages: number;
  pageSegmentedText: string;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

const BIBLIOGRAPHY_HEADING_REGEX =
  /^(?:(?:\d+(?:\.\d+)*|[IVXLCDM]+)[.):-]?\s+)?(?:references?|bibliography|works?\s+cited|reference\s+list|sources?\s+(?:list|cited|of\s+information)|further\s+reading)\s*:?$/i;

const CORE_SECTION_HEADING_REGEX =
  /^(?:section\s+)?(?:\d+(?:\.\d+)*|[IVXLCDM]+)?[.):-]?\s*(?:introduction|aims?(?:\s*(?:&|and)\s*(?:hypothes[ei]s|guiding\s+questions?|objectives?))?|hypothes[ei]s(?:\s*\d+)?|guiding\s+questions?|research\s+questions?|background|geographical\s+context|study\s+area|site\s+location|location(?:\s+of\s+study)?|methodology|methods?(?:\s+of\s+(?:data\s+)?collection|\s*(?:&|and)\s*sampling)?|data\s+collection|sampling(?:\s+strateg(?:y|ies))?|risk\s+assessment|pilot\s+study|data\s+presentation|presentation\s+of\s+(?:data|results)|data\s+analysis(?:\s*(?:&|and)\s*interpretation)?|analysis(?:\s*(?:&|and)\s*interpretation)?|interpretation|findings(?:\s*(?:&|and)\s*analysis)?|results|discussion|conclusions?(?:\s*(?:&|and)\s*(?:evaluation|limitations?))?|evaluation(?:\s*(?:&|and)\s*(?:conclusions?|limitations?|improvements?))?|limitations?|improvements?|further\s+study|appendix|appendices|acknowledgements?|abstract)\s*:?$/i;

const NUMBERED_HEADING_PATTERN =
  /^(?:section\s+|chapter\s+)?(?:\d+(?:\.\d+)*[.):-]?|[IVXLCDM]+[.):])\s+[A-Z]/;

const HYPOTHESIS_HEADING_PATTERN = /^(?:hypothesis|hypotheses|aim|objective|research\s+question)\s*\d*\s*[:\-–—]?$/i;

const CAPTION_START_REGEX =
  /^(?:figure|fig\.?|diagram|table|tab\.?|photo(?:graph)?|image|map|graph|chart|plate|scatter\s*graph|bar\s*chart|pie\s*chart|choropleth\s*map|rose\s*diagram|kite\s*diagram|source\s*:|caption\s*:|key\s*:|legend\s*:)\b/i;

const TABLE_CAPTION_START_REGEX = /^(?:table|tab\.?)\s*\d+(?:\.\d+)*[a-z]?\s*(?:[:.\-–—]|$)/i;

const TOC_HEADING_REGEX = /^(?:table\s+of\s+)?contents\s*:?$/i;

const BULLET_OR_LIST_START_REGEX =
  /^(?:[•◦▪○■‣⁃●\-–—\*]\s+|\d{1,2}[.)]\s+|[a-zA-Z][.)]\s+)/;

const STANDALONE_PAGE_NUMBER_REGEX =
  /^(?:(?:page|p\.?)\s*\d{1,4}(?:\s*(?:of|\/)\s*\d{1,4})?|[-–—]\s*\d{1,4}\s*[-–—]|\d{1,4})$/i;

function detectBoldFromFontMeta(fontName: string, fontFamily?: string): boolean {
  const combined = `${fontName || ''} ${fontFamily || ''}`;
  return /(?:bold|black|heavy|semibold|semi-bold|demibold|demi-bold|extrabold|medi\b|-b\b|wght[=_]?(?:[6-9]\d\d))/i.test(
    combined
  );
}

function detectItalicFromFontMeta(fontName: string, fontFamily?: string): boolean {
  const combined = `${fontName || ''} ${fontFamily || ''}`;
  return /(?:italic|oblique|-i\b|-it\b|slant)/i.test(combined);
}

/**
 * Reconstructs visual lines from positioned PDF text items using x-gap kerning
 * thresholds so mid-word splits (common in Google Docs PDF exports) are NEVER
 * turned into artificial spaces.
 */
export function reconstructLinesFromItems(
  items: RawPdfTextItem[],
  pageWidth: number,
  pageHeight: number,
  page: number
): ReconstructedPdfLine[] {
  const validItems = items.filter((item) => item && typeof item.str === 'string' && item.str.length > 0);
  if (validItems.length === 0) return [];

  // Keep whitespace-only items only if they carry positive width; drop empty noise
  const usable = validItems.filter((item) => item.str.trim().length > 0);
  if (usable.length === 0) return [];

  // Sort top-to-bottom (higher PDF Y first), then left-to-right
  const sorted = [...usable].sort((a, b) => {
    const tol = Math.max(2.5, 0.35 * Math.min(a.fontSize || 11, b.fontSize || 11));
    if (Boolean(a.isRotated) !== Boolean(b.isRotated)) {
      return a.isRotated ? 1 : -1;
    }
    if (Math.abs(b.y - a.y) > tol) return b.y - a.y;
    return a.x - b.x;
  });

  const lineGroups: Array<{ y: number; fontSize: number; isRotated: boolean; items: RawPdfTextItem[] }> = [];

  for (const item of sorted) {
    const itemFontSize = item.fontSize > 0 ? item.fontSize : 11;
    const itemRotated = Boolean(item.isRotated);

    let matchedGroup: (typeof lineGroups)[number] | null = null;
    // Check recent groups (usually the last one) for matching baseline
    for (let i = lineGroups.length - 1; i >= Math.max(0, lineGroups.length - 4); i--) {
      const g = lineGroups[i];
      if (g.isRotated !== itemRotated) continue;
      const yTolerance = Math.max(2.5, 0.35 * Math.max(g.fontSize, itemFontSize));
      if (Math.abs(g.y - item.y) <= yTolerance) {
        matchedGroup = g;
        break;
      }
    }

    if (matchedGroup) {
      matchedGroup.items.push(item);
      // Keep running weighted average baseline Y
      const n = matchedGroup.items.length;
      matchedGroup.y = (matchedGroup.y * (n - 1) + item.y) / n;
      matchedGroup.fontSize = Math.max(matchedGroup.fontSize, itemFontSize);
    } else {
      lineGroups.push({
        y: item.y,
        fontSize: itemFontSize,
        isRotated: itemRotated,
        items: [item],
      });
    }
  }

  // Re-sort groups strictly top-to-bottom after baseline averaging
  lineGroups.sort((a, b) => {
    if (a.isRotated !== b.isRotated) return a.isRotated ? 1 : -1;
    return b.y - a.y;
  });

  const lines: ReconstructedPdfLine[] = [];

  for (const group of lineGroups) {
    const rowItems = [...group.items].sort((a, b) => a.x - b.x);
    let text = '';
    let largeGapCount = 0;
    const columnStarts: number[] = [];

    let weightedFontSizeSum = 0;
    let boldChars = 0;
    let italicChars = 0;
    let totalChars = 0;
    const fontNameSet = new Set<string>();

    let minX = Infinity;
    let maxRight = -Infinity;
    let maxHeight = 0;

    for (let i = 0; i < rowItems.length; i++) {
      const curr = rowItems[i];
      const currLen = curr.str.trim().length;
      const currFontSize = curr.fontSize > 0 ? curr.fontSize : 11;
      const currWidth = curr.width > 0 ? curr.width : curr.str.length * currFontSize * 0.45;
      const currHeight = curr.height > 0 ? curr.height : currFontSize;

      if (i === 0) {
        text = curr.str;
        columnStarts.push(Number(curr.x.toFixed(1)));
      } else {
        const prev = rowItems[i - 1];
        const prevFontSize = prev.fontSize > 0 ? prev.fontSize : 11;
        const prevWidth = prev.width > 0 ? prev.width : prev.str.length * prevFontSize * 0.45;
        const gap = curr.x - (prev.x + prevWidth);
        const spaceThreshold = Math.max(1.2, Math.min(prevFontSize, currFontSize) * 0.18);
        const columnGapThreshold = Math.max(14, Math.max(prevFontSize, currFontSize) * 1.6);

        const prevEndsWithSpace = /\s$/.test(text);
        const currStartsWithSpace = /^\s/.test(curr.str);

        if (gap > columnGapThreshold) {
          largeGapCount++;
          columnStarts.push(Number(curr.x.toFixed(1)));
          if (!prevEndsWithSpace && !currStartsWithSpace) {
            text += '  ';
          }
        } else if (!prevEndsWithSpace && !currStartsWithSpace && gap > spaceThreshold) {
          text += ' ';
        }
        text += curr.str;
      }

      if (currLen > 0) {
        weightedFontSizeSum += currFontSize * currLen;
        totalChars += currLen;
        const isBoldItem =
          curr.isBoldHint ?? detectBoldFromFontMeta(curr.fontName, curr.fontFamily);
        const isItalicItem =
          curr.isItalicHint ?? detectItalicFromFontMeta(curr.fontName, curr.fontFamily);
        if (isBoldItem) boldChars += currLen;
        if (isItalicItem) italicChars += currLen;
      }
      if (curr.fontName) fontNameSet.add(curr.fontName);

      minX = Math.min(minX, curr.x);
      maxRight = Math.max(maxRight, curr.x + currWidth);
      maxHeight = Math.max(maxHeight, currHeight);
    }

    const cleanedText = text.replace(/[ \t]+/g, ' ').trim();
    if (!cleanedText) continue;

    const avgFontSize = totalChars > 0 ? weightedFontSizeSum / totalChars : group.fontSize;
    const width = Math.max(0, maxRight - minX);
    const safePageWidth = Math.max(1, pageWidth);
    const safePageHeight = Math.max(1, pageHeight);
    const midpoint = minX + width / 2;
    const isCentered =
      !group.isRotated &&
      width < safePageWidth * 0.78 &&
      Math.abs(midpoint - safePageWidth / 2) <= safePageWidth * 0.06;

    const xPercent = clamp((minX / safePageWidth) * 100, 0, 100);
    const yPercent = clamp(((safePageHeight - group.y) / safePageHeight) * 100, 0, 100);

    lines.push({
      page,
      text: cleanedText,
      x: Number(minX.toFixed(2)),
      y: Number(group.y.toFixed(2)),
      width: Number(width.toFixed(2)),
      height: Number(maxHeight.toFixed(2)),
      xPercent: Number(xPercent.toFixed(2)),
      yPercent: Number(yPercent.toFixed(2)),
      fontSize: Number(avgFontSize.toFixed(2)),
      fontNames: Array.from(fontNameSet),
      isBold: totalChars > 0 && boldChars / totalChars >= 0.6,
      isItalic: totalChars > 0 && italicChars / totalChars >= 0.6,
      isCentered,
      isRotated: group.isRotated,
      charCount: cleanedText.length,
      largeGapCount,
      columnStarts,
      pageWidth: safePageWidth,
      pageHeight: safePageHeight,
    });
  }

  return lines;
}

/**
 * Computes the document's body font size as the character-weighted mode
 * (bucketed to 0.5pt) across body pages (pages 2..N when numPages >= 3).
 */
export function computeDocumentBodyFontSize(lines: ReconstructedPdfLine[]): number {
  if (lines.length === 0) return 11;

  const nonRotated = lines.filter((l) => !l.isRotated && l.fontSize > 0 && l.charCount > 0);
  if (nonRotated.length === 0) return 11;

  const maxPage = nonRotated.reduce((m, l) => Math.max(m, l.page), 1);
  const bodyPageLines = maxPage >= 3 ? nonRotated.filter((l) => l.page >= 2) : nonRotated;
  const totalBodyChars = bodyPageLines.reduce((s, l) => s + l.charCount, 0);

  const candidatePool = totalBodyChars >= 120 ? bodyPageLines : nonRotated;
  // Prefer prose-length lines (>= 15 chars) so headings/page numbers never skew the mode
  const prosePool = candidatePool.filter((l) => l.charCount >= 15);
  const finalPool = prosePool.length > 0 ? prosePool : candidatePool;

  const charCountByBucket = new Map<number, number>();
  for (const line of finalPool) {
    const bucket = Math.round(line.fontSize * 2) / 2;
    charCountByBucket.set(bucket, (charCountByBucket.get(bucket) ?? 0) + line.charCount);
  }

  let bestBucket = 11;
  let bestChars = -1;
  for (const [bucket, chars] of charCountByBucket.entries()) {
    if (chars > bestChars || (chars === bestChars && bucket < bestBucket)) {
      bestChars = chars;
      bestBucket = bucket;
    }
  }

  return bestBucket;
}

function normalizeHeaderFooterSignature(text: string): string {
  return text
    .toLowerCase()
    .replace(/\b\d+\b/g, '#')
    .replace(/\s+/g, ' ')
    .trim();
}

function isRunningHeaderOrFooterLine(
  line: ReconstructedPdfLine,
  repeatingTopSignatures: Set<string>,
  repeatingBottomSignatures: Set<string>
): boolean {
  if (line.isRotated) return false;
  const inTopMargin = line.yPercent <= 9;
  const inBottomMargin = line.yPercent >= 91;
  if (!inTopMargin && !inBottomMargin) return false;

  const trimmed = line.text.trim();
  if (STANDALONE_PAGE_NUMBER_REGEX.test(trimmed)) return true;

  const sig = normalizeHeaderFooterSignature(trimmed);
  if (!sig) return true;

  if (inTopMargin && repeatingTopSignatures.has(sig)) return true;
  if (inBottomMargin && repeatingBottomSignatures.has(sig)) return true;
  return false;
}

function isMarkdownPipeRow(text: string): boolean {
  const pipes = (text.match(/\|/g) || []).length;
  return pipes >= 2 || /^\|?[\s:]*-{3,}[\s:]*\|/.test(text);
}

function isNumericDataRow(text: string): boolean {
  const tokens = text.split(/\s+/).filter(Boolean);
  if (tokens.length < 3 || tokens.length > 18) return false;
  if (/[.!?]$/.test(text) && tokens.length >= 6) return false;
  const numericCount = tokens.filter((t) =>
    /^(?:[-+]?\d+(?:[.,]\d+)?%?|£\d+(?:[.,]\d+)?|\$\d+(?:[.,]\d+)?|\d+\/\d+|[a-z]\d)$/i.test(
      t.replace(/[()]/g, '')
    )
  ).length;
  return numericCount >= 3 && numericCount / tokens.length >= 0.45;
}

function isLikelyHeadingText(
  text: string,
  fontSize: number,
  bodyFontSize: number,
  isBold: boolean,
  wc: number
): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (CAPTION_START_REGEX.test(trimmed)) return false;

  if (fontSize >= bodyFontSize * 1.15 && wc <= 24 && !/[.!?]$/.test(trimmed)) {
    return true;
  }
  if (fontSize >= bodyFontSize * 1.25 && wc <= 30) {
    return true;
  }
  if (isBold && wc <= 18 && !/[.!?]$/.test(trimmed)) {
    return true;
  }
  if (HYPOTHESIS_HEADING_PATTERN.test(trimmed)) {
    return true;
  }
  if (CORE_SECTION_HEADING_REGEX.test(trimmed) && wc <= 14) {
    return true;
  }
  if (NUMBERED_HEADING_PATTERN.test(trimmed) && wc <= 14 && !/[.!?]$/.test(trimmed)) {
    return true;
  }
  // Short ALL-CAPS standalone heading
  const letters = trimmed.replace(/[^a-zA-Z]/g, '');
  if (
    letters.length >= 4 &&
    letters === letters.toUpperCase() &&
    wc <= 12 &&
    !/[.!?]$/.test(trimmed)
  ) {
    return true;
  }
  return false;
}

function isTocEntryLine(text: string): boolean {
  const trimmed = text.trim();
  if (TOC_HEADING_REGEX.test(trimmed)) return true;
  if (/\.{3,}\s*\d{1,3}\s*$/.test(trimmed)) return true;
  if (
    trimmed.length <= 95 &&
    /\s+\d{1,3}\s*$/.test(trimmed) &&
    !/[.!?]$/.test(trimmed) &&
    countGoogleDocsWordsInText(trimmed) <= 12
  ) {
    return true;
  }
  return false;
}

function isAxisOrCompassLabel(text: string): boolean {
  const trimmed = text.trim();
  if (/^[NESW](?:\s+[NESW]){0,3}$/.test(trimmed)) return true;
  if (/^(?:\d+(?:\.\d+)?\s*){2,}(?:m|km|cm|mm|%|°c|s)?$/i.test(trimmed)) return true;
  if (/^0\s+\d+(?:\.\d+)?\s*(?:m|km|cm|miles?)$/i.test(trimmed)) return true;
  return false;
}

function buildBlockFromLines(
  id: string,
  group: ReconstructedPdfLine[],
  isHeaderFooterHint: boolean
): StructuredPdfBlock {
  const first = group[0];
  const lines = group.map((l) => l.text);
  const text = lines.join('\n');

  let minX = Infinity;
  let maxRight = -Infinity;
  let maxY = -Infinity;
  let minY = Infinity;
  let totalChars = 0;
  let weightedFontSum = 0;
  let boldChars = 0;
  let italicChars = 0;
  let centeredCount = 0;
  let maxLargeGaps = 0;
  const fontSet = new Set<string>();

  for (const line of group) {
    minX = Math.min(minX, line.x);
    maxRight = Math.max(maxRight, line.x + line.width);
    maxY = Math.max(maxY, line.y + line.height);
    minY = Math.min(minY, line.y);
    const len = Math.max(1, line.charCount);
    totalChars += len;
    weightedFontSum += line.fontSize * len;
    if (line.isBold) boldChars += len;
    if (line.isItalic) italicChars += len;
    if (line.isCentered) centeredCount++;
    maxLargeGaps = Math.max(maxLargeGaps, line.largeGapCount);
    line.fontNames.forEach((f) => fontSet.add(f));
  }

  const avgFontSize = totalChars > 0 ? weightedFontSum / totalChars : first.fontSize;
  const width = Math.max(0, maxRight - minX);
  const height = Math.max(first.height, maxY - minY);
  const wordCount = countGoogleDocsWordsInText(text);

  return {
    id,
    page: first.page,
    text,
    lines,
    x: Number(minX.toFixed(2)),
    y: Number(first.y.toFixed(2)),
    width: Number(width.toFixed(2)),
    height: Number(height.toFixed(2)),
    xPercent: first.xPercent,
    yPercent: first.yPercent,
    fontSize: Number(avgFontSize.toFixed(2)),
    fontNames: Array.from(fontSet),
    isBold: totalChars > 0 && boldChars / totalChars >= 0.6,
    isItalic: totalChars > 0 && italicChars / totalChars >= 0.6,
    isCentered: centeredCount / group.length >= 0.6,
    isRotated: group.some((l) => l.isRotated),
    charCount: text.length,
    columnCountHint: maxLargeGaps + 1,
    decision: isHeaderFooterHint ? 'EXCLUDE' : 'INCLUDE',
    exclusionReason: isHeaderFooterHint ? 'HEADER_FOOTER' : undefined,
    wordCount,
  };
}

/**
 * Groups consecutive lines on the same page into logical text blocks
 * (headings, paragraphs, table rows, captions, headers/footers, list items).
 */
export function groupLinesIntoStructuredBlocks(
  lines: ReconstructedPdfLine[],
  numPages: number,
  bodyFontSize: number
): StructuredPdfBlock[] {
  if (lines.length === 0) return [];

  // Identify running headers/footers repeating across >= 2 pages
  const topPageCounts = new Map<string, Set<number>>();
  const bottomPageCounts = new Map<string, Set<number>>();

  if (numPages >= 2) {
    for (const line of lines) {
      if (line.isRotated) continue;
      const sig = normalizeHeaderFooterSignature(line.text);
      if (!sig) continue;
      if (line.yPercent <= 9) {
        if (!topPageCounts.has(sig)) topPageCounts.set(sig, new Set());
        topPageCounts.get(sig)!.add(line.page);
      } else if (line.yPercent >= 91) {
        if (!bottomPageCounts.has(sig)) bottomPageCounts.set(sig, new Set());
        bottomPageCounts.get(sig)!.add(line.page);
      }
    }
  }

  const repeatingTop = new Set<string>();
  const repeatingBottom = new Set<string>();
  for (const [sig, pages] of topPageCounts.entries()) {
    if (pages.size >= 2) repeatingTop.add(sig);
  }
  for (const [sig, pages] of bottomPageCounts.entries()) {
    if (pages.size >= 2) repeatingBottom.add(sig);
  }

  const blocks: StructuredPdfBlock[] = [];
  let blockIndex = 0;
  let currentGroup: ReconstructedPdfLine[] = [];
  let currentIsHF = false;

  const flush = () => {
    if (currentGroup.length === 0) return;
    blocks.push(buildBlockFromLines(`b-${blockIndex++}`, currentGroup, currentIsHF));
    currentGroup = [];
    currentIsHF = false;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineIsHF = isRunningHeaderOrFooterLine(line, repeatingTop, repeatingBottom);

    if (lineIsHF) {
      flush();
      blocks.push(buildBlockFromLines(`b-${blockIndex++}`, [line], true));
      continue;
    }

    if (currentGroup.length === 0) {
      currentGroup.push(line);
      currentIsHF = false;
      continue;
    }

    const prev = currentGroup[currentGroup.length - 1];
    const samePage = line.page === prev.page;
    const verticalGap = prev.y - line.y;
    const maxFont = Math.max(prev.fontSize, line.fontSize);
    const largeVerticalGap = verticalGap > maxFont * 1.85 || verticalGap < -maxFont * 0.5;
    const fontSizeChanged = Math.abs(line.fontSize - prev.fontSize) > 0.8;
    const rotationChanged = line.isRotated !== prev.isRotated;
    const prevIsHeadingLike = isLikelyHeadingText(
      prev.text,
      prev.fontSize,
      bodyFontSize,
      prev.isBold,
      countGoogleDocsWordsInText(prev.text)
    );
    const currIsHeadingLike = isLikelyHeadingText(
      line.text,
      line.fontSize,
      bodyFontSize,
      line.isBold,
      countGoogleDocsWordsInText(line.text)
    );
    const boldTransition = line.isBold !== prev.isBold && (prevIsHeadingLike || currIsHeadingLike);
    const italicTransition =
      line.isItalic !== prev.isItalic &&
      (line.fontSize <= bodyFontSize * 0.94 || prev.fontSize <= bodyFontSize * 0.94);
    const captionBreak = CAPTION_START_REGEX.test(line.text.trim());
    const bulletBreak = BULLET_OR_LIST_START_REGEX.test(line.text.trim());
    const tableBreak =
      (line.largeGapCount > 0) !== (prev.largeGapCount > 0) ||
      isMarkdownPipeRow(line.text) !== isMarkdownPipeRow(prev.text) ||
      (line.largeGapCount > 0 && prev.largeGapCount > 0);
    const marginShift = Math.abs(line.x - prev.x) > Math.max(36, prev.pageWidth * 0.08);
    const centeredChanged = line.isCentered !== prev.isCentered && (line.isCentered || prev.isCentered);
    const prevEndsSentence = /[.!?]["'”’)\]]?$/.test(prev.text.trim());
    const prevLooksShortStandalone =
      prev.width < prev.pageWidth * 0.55 &&
      countGoogleDocsWordsInText(prev.text) <= 8 &&
      !prevEndsSentence;
    const currLooksShortStandalone =
      line.width < line.pageWidth * 0.55 &&
      countGoogleDocsWordsInText(line.text) <= 8 &&
      !/[.!?]["'”’)\]]?$/.test(line.text.trim());

    const shouldSplit =
      !samePage ||
      largeVerticalGap ||
      fontSizeChanged ||
      rotationChanged ||
      boldTransition ||
      italicTransition ||
      captionBreak ||
      bulletBreak ||
      tableBreak ||
      marginShift ||
      centeredChanged ||
      (prevIsHeadingLike !== currIsHeadingLike) ||
      (prevIsHeadingLike && currIsHeadingLike && verticalGap > maxFont * 1.45) ||
      (prev.text.trim().length > 0 && BIBLIOGRAPHY_HEADING_REGEX.test(prev.text.trim())) ||
      BIBLIOGRAPHY_HEADING_REGEX.test(line.text.trim()) ||
      TOC_HEADING_REGEX.test(line.text.trim()) ||
      (CAPTION_START_REGEX.test(prev.text.trim()) && !CAPTION_START_REGEX.test(line.text.trim()) && (verticalGap > maxFont * 1.2 || prev.width < prev.pageWidth * 0.7)) ||
      (prevLooksShortStandalone && !currLooksShortStandalone && verticalGap > maxFont * 1.35) ||
      (prevEndsSentence && verticalGap > maxFont * 1.45 && prev.width < prev.pageWidth * 0.65);

    if (shouldSplit) {
      flush();
    }
    currentGroup.push(line);
  }

  flush();
  return blocks;
}

/**
 * Classifies extracted PDF blocks strictly following the 5 exclusion rules
 * and 3 inclusion rules using layout geometry, font metrics, and text patterns.
 */
export function classifyPdfBlocksHeuristically(
  rawBlocks: StructuredPdfBlock[],
  bodyFontSize: number,
  numPages: number
): StructuredPdfBlock[] {
  // Check whether page 1 is a cover page (only for multi-page reports >= 3 pages)
  const page1Blocks = rawBlocks.filter(
    (b) => b.page === 1 && b.exclusionReason !== 'HEADER_FOOTER'
  );
  const page1HasLongProse = page1Blocks.some(
    (b) =>
      b.wordCount >= 40 &&
      Math.abs(b.fontSize - bodyFontSize) <= 1.2 &&
      !b.isCentered
  );
  const isPage1Cover = numPages >= 3 && page1Blocks.length > 0 && !page1HasLongProse;

  let inToc = false;
  let tocPage = 0;
  let inBibliography = false;
  let afterTableCaption = false;
  let tableCaptionPage = 0;

  return rawBlocks.map((block, idx) => {
    const trimmed = block.text.trim();
    const firstLine = (block.lines[0] || trimmed).trim();
    const wc = countGoogleDocsWordsInText(trimmed);

    const setDecision = (
      decision: WordCountBlockDecision,
      exclusionReason?: ExclusionReason
    ): StructuredPdfBlock => ({
      ...block,
      decision,
      exclusionReason: decision === 'EXCLUDE' ? exclusionReason : undefined,
      wordCount: wc,
    });

    // 1. Running headers/footers detected during grouping
    if (block.exclusionReason === 'HEADER_FOOTER') {
      return setDecision('EXCLUDE', 'HEADER_FOOTER');
    }

    // 2. Standalone page numbers anywhere
    if (STANDALONE_PAGE_NUMBER_REGEX.test(trimmed)) {
      return setDecision('EXCLUDE', 'HEADER_FOOTER');
    }

    // 3. Cover page (Page 1 of multi-page document without body prose)
    if (isPage1Cover && block.page === 1) {
      return setDecision('EXCLUDE', 'COVER_PAGE');
    }

    // 4. Everything from Bibliography/References/Works Cited heading to document end
    if (inBibliography) {
      return setDecision('EXCLUDE', 'BIBLIOGRAPHY');
    }

    // 5. Table of Contents detection
    if (TOC_HEADING_REGEX.test(firstLine) || TOC_HEADING_REGEX.test(trimmed)) {
      inToc = true;
      tocPage = block.page;
      return setDecision('EXCLUDE', 'TOC');
    }

    if (inToc) {
      const tocLike = block.lines.every((l) => isTocEntryLine(l));
      const stillOnTocPage = block.page === tocPage;
      const isProseStart = wc >= 25 && /[.!?]["'”’)\]]?$/.test(trimmed);
      if (tocLike || (stillOnTocPage && !isProseStart && wc <= 20)) {
        return setDecision('EXCLUDE', 'TOC');
      }
      inToc = false;
    }

    if (block.lines.length >= 1 && block.lines.every((l) => /\.{3,}\s*\d{1,3}\s*$/.test(l.trim()))) {
      return setDecision('EXCLUDE', 'TOC');
    }

    // 6. Bibliography / References heading (not inside TOC) -> start permanent exclusion
    if (BIBLIOGRAPHY_HEADING_REGEX.test(firstLine) && block.lines.length <= 2) {
      inBibliography = true;
      afterTableCaption = false;
      return setDecision('EXCLUDE', 'BIBLIOGRAPHY');
    }
    if (
      BIBLIOGRAPHY_HEADING_REGEX.test(firstLine) &&
      block.lines.length > 2 &&
      !inToc
    ) {
      inBibliography = true;
      afterTableCaption = false;
      return setDecision('EXCLUDE', 'BIBLIOGRAPHY');
    }

    // 7. Table captions and following table cells
    if (TABLE_CAPTION_START_REGEX.test(firstLine)) {
      afterTableCaption = true;
      tableCaptionPage = block.page;
      return setDecision('EXCLUDE', 'CAPTION');
    }

    // Reset afterTableCaption once full-width body prose or a new heading resumes
    if (afterTableCaption) {
      const sameOrNextPage = block.page === tableCaptionPage || block.page === tableCaptionPage + 1;
      const isFullBodyProse =
        wc >= 22 &&
        /[.!?]["'”’)\]]?$/.test(trimmed) &&
        block.columnCountHint === 1 &&
        !isNumericDataRow(firstLine);
      const isNewHeading = isLikelyHeadingText(
        firstLine,
        block.fontSize,
        bodyFontSize,
        block.isBold,
        wc
      );
      if (!sameOrNextPage || isFullBodyProse || isNewHeading) {
        afterTableCaption = false;
      } else {
        return setDecision('EXCLUDE', 'TABLE');
      }
    }

    // 8. Multi-column / numeric / pipe tables
    if (
      block.columnCountHint >= 2 ||
      block.lines.every((l) => isMarkdownPipeRow(l.trim())) ||
      (block.lines.length >= 1 && isNumericDataRow(firstLine) && wc <= 40)
    ) {
      return setDecision('EXCLUDE', 'TABLE');
    }

    // 9. Explicit figure/diagram/chart/map/photo/table/source captions
    if (CAPTION_START_REGEX.test(firstLine)) {
      return setDecision('EXCLUDE', 'CAPTION');
    }

    // 10. Small italicized or small centered captions adjacent to visuals
    if (
      block.fontSize <= bodyFontSize * 0.92 &&
      (block.isItalic || block.isCentered) &&
      wc <= 35
    ) {
      return setDecision('EXCLUDE', 'CAPTION');
    }

    // 11. Headings & titles
    if (isLikelyHeadingText(trimmed, block.fontSize, bodyFontSize, block.isBold, wc)) {
      return setDecision('EXCLUDE', 'HEADING');
    }
    if (
      block.lines.length === 1 &&
      block.fontSize >= bodyFontSize * 1.15 &&
      wc <= 24
    ) {
      return setDecision('EXCLUDE', 'HEADING');
    }

    // 12. Rotated diagram/axis labels & axis/compass fragments
    if (block.isRotated || isAxisOrCompassLabel(trimmed)) {
      return setDecision('EXCLUDE', 'DIAGRAM_LABEL');
    }

    // 13. Disconnected short diagram labels (< 10 words, non-sentence, not a body list item)
    const isListItem = BULLET_OR_LIST_START_REGEX.test(firstLine);
    const endsSentence = /[.!?]["'”’)\]]?$/.test(trimmed);
    if (wc > 0 && wc < 10 && !isListItem && !endsSentence) {
      const prev = idx > 0 ? rawBlocks[idx - 1] : null;
      const next = idx < rawBlocks.length - 1 ? rawBlocks[idx + 1] : null;
      const prevIsBody = Boolean(
        prev &&
          prev.page === block.page &&
          Math.abs(prev.fontSize - bodyFontSize) <= 0.9 &&
          countGoogleDocsWordsInText(prev.text) >= 15
      );
      const nextIsBody = Boolean(
        next &&
          next.page === block.page &&
          Math.abs(next.fontSize - bodyFontSize) <= 0.9 &&
          countGoogleDocsWordsInText(next.text) >= 15
      );
      const smallerFont = block.fontSize <= bodyFontSize * 0.94;
      const disconnectedFromProse = !prevIsBody && !nextIsBody;

      if (smallerFont || disconnectedFromProse || block.isCentered) {
        return setDecision('EXCLUDE', 'DIAGRAM_LABEL');
      }
    }

    // Default: INCLUDE verbatim body prose, inline citations, and body bullet/list items
    return setDecision('INCLUDE');
  });
}

/**
 * Formats reconstructed lines into `=== PAGE N ===` segmented text for Gemini
 * close-reading grading and completeness pre-scanning.
 */
export function formatPageSegmentedTextFromLines(
  lines: ReconstructedPdfLine[],
  numPages: number,
  bodyFontSize: number
): string {
  const byPage = new Map<number, string[]>();
  for (let p = 1; p <= numPages; p++) {
    byPage.set(p, []);
  }

  for (const line of lines) {
    const trimmed = line.text.trim();
    if (!trimmed) continue;
    const looksLikeHeading =
      line.fontSize >= bodyFontSize * 1.18 &&
      trimmed.length <= 100 &&
      !/[.!?]$/.test(trimmed) &&
      !CAPTION_START_REGEX.test(trimmed);
    byPage.get(line.page)?.push(looksLikeHeading ? `## ${trimmed}` : trimmed);
  }

  const sections: string[] = [];
  for (let p = 1; p <= numPages; p++) {
    sections.push(`=== PAGE ${p} ===\n${(byPage.get(p) || []).join('\n')}`);
  }
  return sections.join('\n\n');
}

/**
 * Extracts layout-aware text items, reconstructed lines, character-weighted
 * body font size, logical blocks, and heuristic classifications from a PDF.js document.
 */
export async function extractStructuredPdfFromDoc(
  pdfDoc: PDFDocumentProxy
): Promise<StructuredPdfExtraction> {
  const allLines: ReconstructedPdfLine[] = [];
  const numPages = pdfDoc.numPages;

  for (let pageNum = 1; pageNum <= numPages; pageNum++) {
    const page = await pdfDoc.getPage(pageNum);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const styles = (content as any)?.styles || {};

    const items: RawPdfTextItem[] = [];
    for (const rawItem of content.items as any[]) {
      if (!rawItem || typeof rawItem.str !== 'string') continue;
      if (!rawItem.str.trim()) continue;

      const tr = Array.isArray(rawItem.transform) ? rawItem.transform : [1, 0, 0, 1, 0, 0];
      const a = Number(tr[0]) || 0;
      const b = Number(tr[1]) || 0;
      const c = Number(tr[2]) || 0;
      const d = Number(tr[3]) || 0;
      const x = Number(tr[4]) || 0;
      const y = Number(tr[5]) || 0;

      const scaleX = Math.hypot(a, b);
      const scaleY = Math.hypot(c, d);
      const fontSize = Math.max(Math.abs(Number(rawItem.height) || 0), scaleX, scaleY) || 11;
      const isRotated = Math.abs(b) > Math.max(0.2, Math.abs(a) * 0.25);
      const fontName = typeof rawItem.fontName === 'string' ? rawItem.fontName : '';
      const fontFamily =
        fontName && styles[fontName] && typeof styles[fontName].fontFamily === 'string'
          ? styles[fontName].fontFamily
          : undefined;
      const isItalicSkew = !isRotated && Math.abs(c) > fontSize * 0.08;

      const itemWidth = Number(rawItem.width) || 0;
      const itemHeight = Math.abs(Number(rawItem.height) || 0) || fontSize;

      items.push({
        str: rawItem.str,
        x,
        y,
        width: itemWidth,
        height: itemHeight,
        fontSize,
        fontName,
        fontFamily,
        isBoldHint: detectBoldFromFontMeta(fontName, fontFamily),
        isItalicHint: detectItalicFromFontMeta(fontName, fontFamily) || isItalicSkew,
        isRotated,
        page: pageNum,
        pageWidth: viewport.width,
        pageHeight: viewport.height,
      });
    }

    const pageLines = reconstructLinesFromItems(items, viewport.width, viewport.height, pageNum);
    allLines.push(...pageLines);
  }

  const medianBodyFontSize = computeDocumentBodyFontSize(allLines);
  const rawBlocks = groupLinesIntoStructuredBlocks(allLines, numPages, medianBodyFontSize);
  const blocks = classifyPdfBlocksHeuristically(rawBlocks, medianBodyFontSize, numPages);
  const pageSegmentedText = formatPageSegmentedTextFromLines(
    allLines,
    numPages,
    medianBodyFontSize
  );

  return {
    blocks,
    lines: allLines,
    medianBodyFontSize,
    numPages,
    pageSegmentedText,
  };
}
