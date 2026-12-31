import * as pdfjsLib from 'pdfjs-dist';
// @ts-ignore
import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  extractStructuredPdfFromDoc,
  type StructuredPdfExtraction,
} from './pdfLayoutExtractor';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker;

export type { StructuredPdfExtraction };

/**
 * Extracts layout-aware structured blocks, font metrics, and `=== PAGE N ===`
 * segmented text from an uploaded PDF file in a single pdf.js pass.
 */
export async function extractStructuredPdfFromFile(
  file: File
): Promise<StructuredPdfExtraction> {
  const arrayBuffer = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;

  try {
    return await extractStructuredPdfFromDoc(pdf);
  } finally {
    await pdf.destroy().catch(() => {});
  }
}

/**
 * Extracts coursework text segmented with explicit `=== PAGE N ===` headers
 * using kerning-aware line reconstruction (never inserts mid-word spaces).
 */
export async function extractPageSegmentedTextFromPdf(file: File): Promise<string> {
  const extraction = await extractStructuredPdfFromFile(file);
  return extraction.pageSegmentedText;
}
