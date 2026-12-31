import test from 'node:test';
import assert from 'node:assert/strict';
import {
  countGoogleDocsWords,
  countGoogleDocsWordsInText,
  normalizeGoogleDocsText,
  tokenizeGoogleDocsWords,
  applyBlockClassificationsAndOverrides,
  computeCategoryBreakdown,
  type StructuredPdfBlock,
} from './googleDocsWordCounter';
import {
  reconstructLinesFromItems,
  computeDocumentBodyFontSize,
  groupLinesIntoStructuredBlocks,
  classifyPdfBlocksHeuristically,
  type RawPdfTextItem,
} from './pdfLayoutExtractor';
import {
  buildWordCountResultFromBlocks,
  calculateGeographyCWKWords,
} from './wordCountParser';
import { parseBlockClassificationResponse } from './wordCountBlockClassifier';

function makeItem(
  str: string,
  x: number,
  y: number,
  opts: Partial<RawPdfTextItem> = {}
): RawPdfTextItem {
  const fontSize = opts.fontSize ?? 11;
  return {
    str,
    x,
    y,
    width: opts.width ?? str.length * fontSize * 0.48,
    height: opts.height ?? fontSize,
    fontSize,
    fontName: opts.fontName ?? 'Arial',
    fontFamily: opts.fontFamily ?? 'sans-serif',
    isBoldHint: opts.isBoldHint,
    isItalicHint: opts.isItalicHint,
    isRotated: opts.isRotated ?? false,
    page: opts.page ?? 1,
    pageWidth: opts.pageWidth ?? 595,
    pageHeight: opts.pageHeight ?? 842,
  };
}

test('repairs hyphenated line wraps while preserving genuine hyphenated compounds', () => {
  const wrapped = 'The environ-\nmental impact on long-term socio-economic well-being was measured.';
  const normalized = normalizeGoogleDocsText(wrapped);
  assert.ok(normalized.includes('environmental'));
  assert.ok(normalized.includes('long-term'));
  assert.ok(normalized.includes('socio-economic'));
  assert.ok(normalized.includes('well-being'));

  const tokens = tokenizeGoogleDocsWords(wrapped).map((t) => t.word);
  assert.deepEqual(tokens, [
    'The',
    'environmental',
    'impact',
    'on',
    'long-term',
    'socio-economic',
    'well-being',
    'was',
    'measured.',
  ]);
  assert.equal(countGoogleDocsWordsInText(wrapped), 9);

  // Must NOT merge across blank lines
  const separateParas = 'end-\n\nstart';
  assert.equal(countGoogleDocsWordsInText(separateParas), 2);
});

test('normalizes PDF ligatures, non-breaking spaces, soft hyphens, and zero-width chars', () => {
  const input = 'The\u00A0ﬁeldwork\u200B measured\uFEFF ﬂow, eﬀect, oﬃcial data, and baﬄed readers.';
  const normalized = normalizeGoogleDocsText(input);
  assert.ok(normalized.includes('fieldwork'));
  assert.ok(normalized.includes('flow'));
  assert.ok(normalized.includes('effect'));
  assert.ok(normalized.includes('official'));
  assert.ok(normalized.includes('baffled'));
  assert.equal(normalized.includes('\u00A0'), false);
  assert.equal(normalized.includes('\u200B'), false);
  assert.equal(normalized.includes('\uFEFF'), false);

  // Soft hyphen across line break
  assert.equal(countGoogleDocsWordsInText('geo\u00AD\ngraphy'), 1);
  assert.equal(countGoogleDocsWordsInText(input), 10);
});

test('splits em-dashes and en-dashes without spaces into separate words', () => {
  assert.equal(countGoogleDocsWordsInText('erosion—deposition'), 2);
  assert.equal(countGoogleDocsWordsInText('erosion–deposition'), 2);
  assert.equal(countGoogleDocsWordsInText('erosion — deposition'), 2);
  assert.equal(countGoogleDocsWordsInText('depth–width–velocity'), 3);

  const tokens = tokenizeGoogleDocsWords('coastal—urban zone').map((t) => t.word);
  assert.deepEqual(tokens, ['coastal', 'urban', 'zone']);
});

test('handles smart quotes, apostrophes, and forward slashes with Google Docs parity', () => {
  assert.equal(countGoogleDocsWordsInText("don't coastal's river’s"), 3);
  assert.equal(countGoogleDocsWordsInText('“primary data” and ‘secondary data’'), 5);
  assert.equal(countGoogleDocsWordsInText('and/or'), 1);
  assert.equal(countGoogleDocsWordsInText('and / or'), 2);
  assert.equal(countGoogleDocsWordsInText('Students didn’t observe erosion and/or deposition.'), 6);
});

test('counts numbers, percentages, and currency symbols as 1 word each', () => {
  const sample = 'In 2024, tourism rose by 15.5% generating £1,000 and $45.50 per visitor.';
  const tokens = tokenizeGoogleDocsWords(sample).map((t) => t.word);
  assert.deepEqual(tokens, [
    'In',
    '2024,',
    'tourism',
    'rose',
    'by',
    '15.5%',
    'generating',
    '£1,000',
    'and',
    '$45.50',
    'per',
    'visitor.',
  ]);
  assert.equal(countGoogleDocsWordsInText(sample), 12);
});

test('strips bullet glyphs and standalone punctuation while counting list prose', () => {
  const bullets = [
    '• Measure river width across three transects.',
    '◦ Record velocity — using a hydroprop.',
    '▪ Repeat readings £ % / ...',
  ].join('\n');

  const tokens = tokenizeGoogleDocsWords(bullets).map((t) => t.word);
  assert.deepEqual(tokens, [
    'Measure',
    'river',
    'width',
    'across',
    'three',
    'transects.',
    'Record',
    'velocity',
    'using',
    'a',
    'hydroprop.',
    'Repeat',
    'readings',
  ]);
  assert.equal(countGoogleDocsWordsInText(bullets), 13);
});

test('includes inline citations in prose and excludes entire bibliography section to end of doc', () => {
  const doc = [
    '# 1. Introduction',
    'The Bradshaw Model predicts downstream velocity increases (Bradshaw, 1978; Smith et al., 2021).',
    'Figure 1: Map showing the three river fieldwork sites sampled during October 2024.',
    'Source: Google Earth Pro satellite imagery exported for fieldwork planning.',
    'References',
    'Bradshaw, M. (1978). Earth: The Living Planet. London: Hodder.',
    'Smith, J. (2021). River Processes. Oxford: University Press.',
    'Appendix Footnote: Extra reference list entry after heading.',
  ].join('\n\n');

  const result = calculateGeographyCWKWords(doc);
  // Only the prose paragraph including inline citation (Bradshaw, 1978; Smith et al., 2021) counts!
  assert.equal(
    result.evaluated_payload,
    countGoogleDocsWordsInText(
      'The Bradshaw Model predicts downstream velocity increases (Bradshaw, 1978; Smith et al., 2021).'
    )
  );
  assert.equal(result.categoryBreakdown.includedBodyWords, result.evaluated_payload);
  assert.ok(result.categoryBreakdown.headings > 0);
  assert.ok(result.categoryBreakdown.captions > 0);
  assert.ok(result.categoryBreakdown.bibliography > 0);
});

test('reconstructLinesFromItems avoids artificial mid-word spaces and computes mode body font size', () => {
  const items: RawPdfTextItem[] = [
    // Split mid-word kerning fragments ("en" + "viron" + "ment" with tiny gap)
    makeItem('en', 72, 700, { width: 12, fontSize: 11 }),
    makeItem('viron', 84.3, 700, { width: 25, fontSize: 11 }),
    makeItem('ment', 109.6, 700, { width: 22, fontSize: 11 }),
    // Genuine space gap before next word
    makeItem('changed', 136, 700, { width: 42, fontSize: 11 }),
    // Larger heading
    makeItem('Introduction', 72, 750, { width: 100, fontSize: 18, isBoldHint: true }),
  ];

  const lines = reconstructLinesFromItems(items, 595, 842, 1);
  assert.equal(lines.length, 2);
  assert.equal(lines[0].text, 'Introduction');
  assert.equal(lines[0].isBold, true);
  assert.equal(lines[1].text, 'environment changed');

  // Character-weighted mode across body lines
  const fontLines = [
    ...reconstructLinesFromItems([makeItem('Big Document Heading', 72, 760, { fontSize: 20, page: 1 })], 595, 842, 1),
    ...reconstructLinesFromItems([makeItem('This is a long body paragraph line with standard typography across the page.', 72, 700, { fontSize: 11.5, page: 2 })], 595, 842, 2),
    ...reconstructLinesFromItems([makeItem('Another body prose line matching the exact same font size on page three.', 72, 680, { fontSize: 11.5, page: 3 })], 595, 842, 3),
  ];
  assert.equal(computeDocumentBodyFontSize(fontLines), 11.5);
});

test('layout heuristic classifier excludes cover, headers/footers, headings, tables, captions, diagram labels, and bibliography', () => {
  const mkLines = (entries: Array<{ text: string; page: number; y: number; x?: number; fontSize?: number; bold?: boolean; italic?: boolean; rotated?: boolean; items?: RawPdfTextItem[] }>) => {
    const out = [];
    for (const e of entries) {
      const rawItems = e.items ?? [
        makeItem(e.text, e.x ?? 72, e.y, {
          page: e.page,
          fontSize: e.fontSize ?? 11,
          isBoldHint: e.bold,
          isItalicHint: e.italic,
          isRotated: e.rotated,
        }),
      ];
      out.push(...reconstructLinesFromItems(rawItems, 595, 842, e.page));
    }
    return out;
  };

  const lines = mkLines([
    // Page 1: Cover page
    { text: 'IGCSE Geography Coursework Investigation', page: 1, y: 550, x: 140, fontSize: 20, bold: true },
    { text: 'Candidate Name: Jane Doe', page: 1, y: 490, x: 200, fontSize: 12 },

    // Page 2: Running header, heading, body prose, caption, table, diagram label
    { text: 'IGCSE Geography Investigation', page: 2, y: 810, x: 72, fontSize: 9 },
    { text: '1. Introduction', page: 2, y: 740, fontSize: 15, bold: true },
    { text: 'Our river fieldwork investigated how discharge and velocity change downstream from source to mouth (Bradshaw, 1978).', page: 2, y: 710, fontSize: 11 },
    { text: 'Figure 1: Cross-sectional profile recorded at Site A during field measurements.', page: 2, y: 660, fontSize: 9.5, italic: true },
    {
      text: 'Table',
      page: 2,
      y: 620,
      items: [
        makeItem('Site A', 72, 620, { width: 35, page: 2 }),
        makeItem('2.4 m', 200, 620, { width: 35, page: 2 }),
        makeItem('0.85 m/s', 340, 620, { width: 45, page: 2 }),
      ],
    },
    { text: 'Discharge (m3/s)', page: 2, y: 560, x: 40, fontSize: 8.5, rotated: true },
    { text: '2', page: 2, y: 30, x: 295, fontSize: 9 },

    // Page 3: Running header, conclusion prose, bibliography, footer
    { text: 'IGCSE Geography Investigation', page: 3, y: 810, x: 72, fontSize: 9 },
    { text: '• Velocity increased steadily across all five measured transects.', page: 3, y: 730, fontSize: 11 },
    { text: 'References', page: 3, y: 670, fontSize: 14, bold: true },
    { text: 'Bradshaw, M. (1978). Earth: The Living Planet. Hodder Education.', page: 3, y: 645, fontSize: 11 },
    { text: '3', page: 3, y: 30, x: 295, fontSize: 9 },
  ]);

  const bodyFont = computeDocumentBodyFontSize(lines);
  const rawBlocks = groupLinesIntoStructuredBlocks(lines, 3, bodyFont);
  const classified = classifyPdfBlocksHeuristically(rawBlocks, bodyFont, 3);

  const byText = (fragment: string) =>
    classified.find((b) => b.text.includes(fragment));

  assert.equal(byText('Candidate Name')?.decision, 'EXCLUDE');
  assert.equal(byText('Candidate Name')?.exclusionReason, 'COVER_PAGE');

  assert.equal(byText('1. Introduction')?.decision, 'EXCLUDE');
  assert.equal(byText('1. Introduction')?.exclusionReason, 'HEADING');

  assert.equal(byText('Bradshaw, 1978')?.decision, 'INCLUDE');
  assert.equal(byText('Velocity increased steadily')?.decision, 'INCLUDE');

  assert.equal(byText('Figure 1:')?.decision, 'EXCLUDE');
  assert.equal(byText('Figure 1:')?.exclusionReason, 'CAPTION');

  assert.equal(byText('0.85 m/s')?.decision, 'EXCLUDE');
  assert.equal(byText('0.85 m/s')?.exclusionReason, 'TABLE');

  assert.equal(byText('Discharge')?.decision, 'EXCLUDE');
  assert.equal(byText('Discharge')?.exclusionReason, 'DIAGRAM_LABEL');

  assert.equal(byText('References')?.decision, 'EXCLUDE');
  assert.equal(byText('References')?.exclusionReason, 'BIBLIOGRAPHY');

  assert.equal(byText('Hodder Education')?.decision, 'EXCLUDE');
  assert.equal(byText('Hodder Education')?.exclusionReason, 'BIBLIOGRAPHY');

  const headerBlocks = classified.filter((b) => b.text === 'IGCSE Geography Investigation');
  assert.ok(headerBlocks.length >= 2);
  headerBlocks.forEach((b) => {
    assert.equal(b.decision, 'EXCLUDE');
    assert.equal(b.exclusionReason, 'HEADER_FOOTER');
  });
});

test('buildWordCountResultFromBlocks and manual overrides recalculate totals and overshoot accurately', () => {
  const blocks: StructuredPdfBlock[] = [
    {
      id: 'b-0',
      page: 1,
      text: 'Introduction',
      lines: ['Introduction'],
      x: 72,
      y: 750,
      width: 90,
      height: 16,
      xPercent: 12,
      yPercent: 10,
      fontSize: 16,
      fontNames: ['Arial-Bold'],
      isBold: true,
      isItalic: false,
      isCentered: false,
      charCount: 12,
      columnCountHint: 1,
      decision: 'EXCLUDE',
      exclusionReason: 'HEADING',
      wordCount: 1,
    },
    {
      id: 'b-1',
      page: 1,
      text: 'One two three four five six seven eight nine ten.',
      lines: ['One two three four five six seven eight nine ten.'],
      x: 72,
      y: 710,
      width: 300,
      height: 12,
      xPercent: 12,
      yPercent: 16,
      fontSize: 11,
      fontNames: ['Arial'],
      isBold: false,
      isItalic: false,
      isCentered: false,
      charCount: 49,
      columnCountHint: 1,
      decision: 'INCLUDE',
      wordCount: 10,
    },
    {
      id: 'b-2',
      page: 2,
      text: 'Figure 1: Five word caption',
      lines: ['Figure 1: Five word caption'],
      x: 72,
      y: 650,
      width: 200,
      height: 10,
      xPercent: 12,
      yPercent: 22,
      fontSize: 9.5,
      fontNames: ['Arial-Italic'],
      isBold: false,
      isItalic: true,
      isCentered: true,
      charCount: 27,
      columnCountHint: 1,
      decision: 'EXCLUDE',
      exclusionReason: 'CAPTION',
      wordCount: 5,
    },
  ];

  // Baseline: 10 included, 1 heading, 5 caption
  const baseRes = buildWordCountResultFromBlocks(blocks, { wordLimit: 12 });
  assert.equal(baseRes.evaluated_payload, 10);
  assert.equal(baseRes.overshoot.isOvershoot, false);
  assert.equal(baseRes.categoryBreakdown.headings, 1);
  assert.equal(baseRes.categoryBreakdown.captions, 5);
  assert.equal(countGoogleDocsWords(blocks), 10);

  // Teacher overrides caption block b-2 to INCLUDE -> total jumps to 15 (> 12 overshoot!)
  const overridden = applyBlockClassificationsAndOverrides(blocks, undefined, {
    'b-2': 'INCLUDE',
  });
  const overriddenRes = buildWordCountResultFromBlocks(overridden, { wordLimit: 12 });
  assert.equal(overriddenRes.evaluated_payload, 15);
  assert.equal(overriddenRes.overshoot.isOvershoot, true);
  assert.equal(overriddenRes.overshoot.overshootBy, 3);
  assert.equal(overriddenRes.overshoot.page, 2);
  assert.equal(computeCategoryBreakdown(overridden).captions, 0);

  // Verify JSON block-ID response parser ignores unknown IDs and invalid reasons cleanly
  const parsed = parseBlockClassificationResponse(
    '```json\n{"classifications":[{"id":"b-0","decision":"EXCLUDE","reason":"HEADING"},{"id":"b-1","decision":"INCLUDE","reason":null},{"id":"unknown","decision":"EXCLUDE","reason":"TABLE"}]}\n```',
    new Set(['b-0', 'b-1', 'b-2'])
  );
  assert.deepEqual(parsed, {
    'b-0': { decision: 'EXCLUDE', reason: 'HEADING' },
    'b-1': { decision: 'INCLUDE' },
  });
});
