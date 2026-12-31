import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI } from "@google/genai";
import { PDFParse } from "pdf-parse";
import {
  analyzeCourseworkCompleteness,
  formatCompletenessPreScanForPrompt,
  buildCwkEvaluationSystemPrompt,
  postProcessEvaluationResult,
  calculateGeographyCWKWords,
  buildWordCountResultFromBlocks,
  applyBlockClassificationsAndOverrides,
  DEFAULT_IGCSE_WORD_LIMIT,
  type StructuredPdfBlock,
} from "./src/utils/cwkGradingRules";
import { extractStructuredPdfFromDoc } from "./src/utils/pdfLayoutExtractor";
import { classifyBlocksWithGemini } from "./src/utils/wordCountBlockClassifier";

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

async function generateWithStandaloneClient(
  client: GoogleGenAI,
  model: string,
  contents: any,
  config?: any
) {
  return client.models.generateContent({ model, contents, config });
}


async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: "150mb" }));
  app.use(express.urlencoded({ limit: "150mb", extended: true }));

  // Handle Payload Too Large errors explicitly
  app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err && err.type === 'entity.too.large') {
      console.error("Payload too large error hit!");
      return res.status(413).json({ error: "File to large to process on the backend. Please shrink your document." });
    }
    next(err);
  });

  // Proxy for PDFs to avoid Firebase Storage CORS blocks in pdfjs-dist
  app.get("/api/proxy-pdf", async (req, res) => {
    try {
      const pdfUrl = req.query.url as string;
      if (!pdfUrl) {
        return res.status(400).json({ error: "Missing url parameter" });
      }
      const pdfRes = await fetch(pdfUrl);
      if (!pdfRes.ok) {
        return res.status(pdfRes.status).json({ error: "Failed to fetch PDF" });
      }
      const buffer = Buffer.from(await pdfRes.arrayBuffer());
      res.setHeader("Content-Type", pdfRes.headers.get("content-type") || "application/pdf");
      res.setHeader("Cache-Control", "private, max-age=300");
      res.send(buffer);
    } catch (error: any) {
      console.error("Proxy PDF error:", error);
      res.status(500).json({ error: "Failed to proxy PDF: " + error.message });
    }
  });

  app.post("/api/classify-word-count-blocks", async (req, res) => {
    try {
      const blocks = Array.isArray(req.body?.blocks)
        ? (req.body.blocks as StructuredPdfBlock[])
        : [];
      const medianBodyFontSize =
        typeof req.body?.medianBodyFontSize === "number" && req.body.medianBodyFontSize > 0
          ? req.body.medianBodyFontSize
          : 11;
      const numPages =
        typeof req.body?.numPages === "number" && req.body.numPages > 0
          ? Math.round(req.body.numPages)
          : 1;

      if (blocks.length === 0) {
        return res.json({ classifications: {}, source: "heuristic" });
      }

      const result = await classifyBlocksWithGemini(
        ai,
        generateWithStandaloneClient,
        blocks,
        medianBodyFontSize,
        numPages
      );
      return res.json(result);
    } catch (error: any) {
      console.warn("[classify-word-count-blocks] Falling back to heuristics:", error?.message || error);
      return res.json({ classifications: {}, source: "heuristic" });
    }
  });

  app.post("/api/evaluate", async (req, res) => {
    // Send headers immediately to start the response and avoid proxy timeouts
    res.setHeader("Content-Type", "application/json");
    res.status(200); // We must use 200 since we are starting the stream
    
    // Send a space character every 10 seconds to keep the connection alive
    const keepAliveInterval = setInterval(() => {
      res.write(" ");
    }, 10000);

    try {
      let text = req.body.text; // Might be text or data URL
      const requestedWordLimit =
        typeof req.body.wordLimit === "number" && req.body.wordLimit > 0
          ? req.body.wordLimit
          : DEFAULT_IGCSE_WORD_LIMIT;
      const incomingExtraction =
        req.body.wordCountExtraction &&
        Array.isArray(req.body.wordCountExtraction.blocks) &&
        req.body.wordCountExtraction.blocks.length > 0
          ? {
              blocks: req.body.wordCountExtraction.blocks as StructuredPdfBlock[],
              medianBodyFontSize:
                typeof req.body.wordCountExtraction.medianBodyFontSize === "number" &&
                req.body.wordCountExtraction.medianBodyFontSize > 0
                  ? req.body.wordCountExtraction.medianBodyFontSize
                  : 11,
              numPages:
                typeof req.body.wordCountExtraction.numPages === "number" &&
                req.body.wordCountExtraction.numPages > 0
                  ? Math.round(req.body.wordCountExtraction.numPages)
                  : 1,
            }
          : null;

      let preScanSummary = "";
      let structuredExtraction = incomingExtraction;
      let deterministicWordCount: ReturnType<typeof calculateGeographyCWKWords> | null = null;
      let contentsPayload: any[] = [];
      if (text && text.startsWith("data:")) {
        const matches = text.match(/^data:(.+?);base64,(.+)$/);
        if (matches) {
          const mimeType = matches[1];
          const base64Data = matches[2];
          console.log(`Received base64 file with mime type: ${mimeType}`);
          let segmentedPageText = "";
          if (mimeType === "application/pdf") {
            const pdfBuffer = Buffer.from(base64Data, "base64");
            if (!structuredExtraction) {
              try {
                const pdfjsLib: any = await import("pdfjs-dist/legacy/build/pdf.mjs");
                const loadingTask = pdfjsLib.getDocument({
                  data: new Uint8Array(pdfBuffer),
                  useSystemFonts: true,
                  disableFontFace: true,
                  isEvalSupported: false,
                });
                const pdfDoc = await loadingTask.promise;
                try {
                  const extracted = await extractStructuredPdfFromDoc(pdfDoc);
                  structuredExtraction = {
                    blocks: extracted.blocks,
                    medianBodyFontSize: extracted.medianBodyFontSize,
                    numPages: extracted.numPages,
                  };
                  segmentedPageText = extracted.pageSegmentedText;
                } finally {
                  await pdfDoc.destroy().catch(() => {});
                }
              } catch (pdfjsErr) {
                console.warn("pdfjs legacy layout extraction failed, falling back to PDFParse:", pdfjsErr);
              }
            }
            if (!segmentedPageText) {
              try {
                const parser = new PDFParse({ data: pdfBuffer });
                try {
                  const parsed = await parser.getText();
                  if (Array.isArray(parsed.pages) && parsed.pages.length > 0) {
                    segmentedPageText = parsed.pages
                      .map((p: any) => `=== PAGE ${p.num} ===\n${p.text || ""}`)
                      .join("\n\n");
                  }
                } finally {
                  await parser.destroy();
                }
              } catch (pdfErr) {
                console.warn("Could not extract segmented pages from base64 PDF:", pdfErr);
              }
            }
          }
          if (segmentedPageText) {
            preScanSummary = formatCompletenessPreScanForPrompt(
              analyzeCourseworkCompleteness(segmentedPageText)
            );
            if (!structuredExtraction) {
              deterministicWordCount = calculateGeographyCWKWords(segmentedPageText, {
                wordLimit: requestedWordLimit,
              });
            }
          }
          const systemPrompt = buildCwkEvaluationSystemPrompt(preScanSummary);
          contentsPayload = [
            {
              inlineData: {
                data: base64Data,
                mimeType: mimeType
              }
            },
            ...(segmentedPageText ? [segmentedPageText] : []),
            systemPrompt
          ];
        } else {
          const systemPrompt = buildCwkEvaluationSystemPrompt();
          contentsPayload = [text, systemPrompt];
        }
      } else {
        // Prevent exceeding token limits by truncating fallback text
        if (text && text.length > 500000) {
          console.warn("Input text extremely large, truncating to 500k characters.");
          text = text.substring(0, 500000);
        }
        if (text && typeof text === "string" && text.trim()) {
          preScanSummary = formatCompletenessPreScanForPrompt(
            analyzeCourseworkCompleteness(text)
          );
          if (!structuredExtraction) {
            deterministicWordCount = calculateGeographyCWKWords(text, {
              wordLimit: requestedWordLimit,
            });
          }
        }
        const systemPrompt = buildCwkEvaluationSystemPrompt(preScanSummary);
        contentsPayload = [text, systemPrompt];
      }

      console.log("Sending prompt to Gemini API...", new Date().toISOString());
      const [response, blockClassification] = await Promise.all([
        ai.models.generateContent({
          model: "gemini-3.1-pro-preview",
          contents: contentsPayload,
          config: {
              responseMimeType: "application/json",
              maxOutputTokens: 8192
          }
        }),
        structuredExtraction
          ? classifyBlocksWithGemini(
              ai,
              generateWithStandaloneClient,
              structuredExtraction.blocks,
              structuredExtraction.medianBodyFontSize,
              structuredExtraction.numPages
            )
          : Promise.resolve(null),
      ]);
      
      console.log("Received response from Gemini API...", new Date().toISOString());
      if (!response.text) throw new Error("No text in response");
      
      let rawText = response.text.trim();
      // Sometimes models return markdown even with JSON response type
      if (rawText.startsWith('```json')) {
        rawText = rawText.replace(/^```json\n/, '').replace(/\n```$/, '');
      } else if (rawText.startsWith('```')) {
        rawText = rawText.replace(/^```\n/, '').replace(/\n```$/, '');
      }
      
      let result;
      try {
        result = postProcessEvaluationResult(JSON.parse(rawText));
        if (structuredExtraction && blockClassification) {
          const classifiedBlocks = applyBlockClassificationsAndOverrides(
            structuredExtraction.blocks,
            blockClassification.classifications
          );
          deterministicWordCount = buildWordCountResultFromBlocks(classifiedBlocks, {
            wordLimit: requestedWordLimit,
          });
          result.word_counts = {
            evaluated_payload: deterministicWordCount.evaluated_payload,
            excluded_ancillaries: deterministicWordCount.excluded_ancillaries,
            raw_file_extract: deterministicWordCount.raw_file_extract,
            word_limit: deterministicWordCount.wordLimit,
            warning_word_limit: deterministicWordCount.warningWordLimit,
            is_in_warning_zone: deterministicWordCount.warningZone.isInWarningZone,
            is_overshoot: deterministicWordCount.overshoot.isOvershoot,
            overshoot_by: deterministicWordCount.overshoot.overshootBy,
            overshoot_page: deterministicWordCount.overshoot.page ?? undefined,
            cutoff_anchor_quote: deterministicWordCount.overshoot.cutoffAnchorQuote || undefined,
            breakdown: deterministicWordCount.breakdown,
            category_breakdown: deterministicWordCount.categoryBreakdown,
            classification_source: blockClassification.source,
            block_classifications:
              Object.keys(blockClassification.classifications).length > 0
                ? blockClassification.classifications
                : undefined,
            median_body_font_size: structuredExtraction.medianBodyFontSize,
          };
        } else if (deterministicWordCount) {
          result.word_counts = {
            evaluated_payload: deterministicWordCount.evaluated_payload,
            excluded_ancillaries: deterministicWordCount.excluded_ancillaries,
            raw_file_extract: deterministicWordCount.raw_file_extract,
            word_limit: deterministicWordCount.wordLimit,
            warning_word_limit: deterministicWordCount.warningWordLimit,
            is_in_warning_zone: deterministicWordCount.warningZone.isInWarningZone,
            is_overshoot: deterministicWordCount.overshoot.isOvershoot,
            overshoot_by: deterministicWordCount.overshoot.overshootBy,
            overshoot_page: deterministicWordCount.overshoot.page ?? undefined,
            cutoff_anchor_quote: deterministicWordCount.overshoot.cutoffAnchorQuote || undefined,
            breakdown: deterministicWordCount.breakdown,
            category_breakdown: deterministicWordCount.categoryBreakdown,
            classification_source: "heuristic",
          };
        }
      } catch (e) {
        console.error("Failed to parse JSON:", rawText);
        throw new Error("Model returned invalid JSON");
      }
      
      clearInterval(keepAliveInterval);
      res.write(JSON.stringify(result));
      res.end();
      
    } catch (error: any) {
      console.error("Evaluation caught error:", error);
      clearInterval(keepAliveInterval);
      if (!res.headersSent) {
        res.status(500).json({ error: error.message || "Failed to evaluate coursework." });
      } else {
        // Headers already sent, so we must just write the error as JSON and end
        res.write(JSON.stringify({ error: error.message || "Failed to evaluate coursework." }));
        res.end();
      }
    }
  });

  app.post("/api/evaluate-compare", async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.status(200);
    const keepAliveInterval = setInterval(() => {
      res.write(" ");
    }, 10000);

    try {
      const { cwk1, cwk2 } = req.body;
      
      const systemPrompt = `You are an expert Cambridge IGCSE Geography (0460) Coursework Moderator.
You are tasked with comparing TWO pieces of student coursework (CWK 1 and CWK 2).
You have been provided with either the raw extracted text or their existing evaluation JSONs.

Generate a comparative evaluation across the five assessment criteria (A01, AO2, AO2, AO2, AO3), each out of 12.
Focus heavily on identifying which coursework did what better. Use the WWW (What Went Well) and EBI (Even Better If) bullet points to highlight structural, conceptual, and validity differences between the two.

You must output in this EXACT JSON format:
{
  "cwk1_total_score": number, // total score out of 60 for cwk1
  "cwk2_total_score": number, // total score out of 60 for cwk2
  "moderator_executive_summary": "string (a comparative executive summary of CWK 1 vs CWK 2)",
  "academic_integrity_report": "string (Similarities Report: highlight any identical phrasing, shared raw data anomalies, or potential collusion)",
  "criteria": {
    "ao1_knowledge": {
      "cwk1_score": number, "cwk1_www": ["string"], "cwk1_ebi": ["string"],
      "cwk2_score": number, "cwk2_www": ["string"], "cwk2_ebi": ["string"],
      "comparative_feedback": "string"
    },
    "ao2_observation": {
      "cwk1_score": number, "cwk1_www": ["string"], "cwk1_ebi": ["string"],
      "cwk2_score": number, "cwk2_www": ["string"], "cwk2_ebi": ["string"],
      "comparative_feedback": "string"
    },
    "ao2_organisation": {
      "cwk1_score": number, "cwk1_www": ["string"], "cwk1_ebi": ["string"],
      "cwk2_score": number, "cwk2_www": ["string"], "cwk2_ebi": ["string"],
      "comparative_feedback": "string"
    },
    "ao2_analysis": {
      "cwk1_score": number, "cwk1_www": ["string"], "cwk1_ebi": ["string"],
      "cwk2_score": number, "cwk2_www": ["string"], "cwk2_ebi": ["string"],
      "comparative_feedback": "string"
    },
    "ao3_conclusion": {
      "cwk1_score": number, "cwk1_www": ["string"], "cwk1_ebi": ["string"],
      "cwk2_score": number, "cwk2_www": ["string"], "cwk2_ebi": ["string"],
      "comparative_feedback": "string"
    }
  }
}`;

      let contentsPayload: any[] = [
        `CWK 1 Data: ${JSON.stringify(cwk1)}\n\nCWK 2 Data: ${JSON.stringify(cwk2)}`,
        systemPrompt
      ];

      console.log("Sending compare prompt to Gemini API...");
      const response = await ai.models.generateContent({
        model: "gemini-3.1-pro-preview",
        contents: contentsPayload,
        config: {
            responseMimeType: "application/json",
            maxOutputTokens: 8192
        }
      });
      
      if (!response.text) throw new Error("No text in response");
      
      let rawText = response.text.trim();
      if (rawText.startsWith('```json')) {
        rawText = rawText.replace(/^```json\n/, '').replace(/\n```$/, '');
      } else if (rawText.startsWith('```')) {
        rawText = rawText.replace(/^```\n/, '').replace(/\n```$/, '');
      }
      
      let result;
      try {
        result = JSON.parse(rawText);
      } catch (e) {
        throw new Error("Model returned invalid JSON");
      }
      
      clearInterval(keepAliveInterval);
      res.write(JSON.stringify(result));
      res.end();
      
    } catch (error: any) {
      console.error("Compare Evaluation caught error:", error);
      clearInterval(keepAliveInterval);
      if (!res.headersSent) {
        res.status(500).json({ error: error.message || "Failed to compare courseworks." });
      } else {
        res.write(JSON.stringify({ error: error.message || "Failed to compare courseworks." }));
        res.end();
      }
    }
  });

  app.post("/api/generate-class-feedback-content", async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.status(200);
    const keepAliveInterval = setInterval(() => {
      res.write(" ");
    }, 10000);

    try {
      const { evaluations } = req.body;
      
      const systemPrompt = `You are an expert Cambridge IGCSE Geography (0460) Coursework Moderator.
You are tasked with generating content for a comprehensive whole-class feedback presentation based on a batch of student coursework evaluations.

The focus should be on:
1. The validity of data.
2. How students reference their data in relation to the three tiers of sustainability, the tourism lifecycle (Butler model), and sustainable initiatives.
3. CONTEXT: Jeju Island is a World Heritage site, and Songaksan is a recognized World Geopark (assessed on a 4-year cycle). Explicit reference to this status MUST feature heavily in the feedback. This status stimulates tourism, which brings visitor pressure at peak times, necessitating sustainable initiatives.
4. Extract anonymous examples of "good practice" (What Went Well) and "bad practice" / areas for improvement (Even Better If) from the provided student data to make the feedback specific and detailed.

You will receive a JSON string containing the evaluations (scores, WWWs, EBIs, and summaries) of the class.

Respond ONLY with valid JSON having the following structure:
{
  "slides": [
    {
      "title": "String (Slide Title)",
      "bullets": ["String (Bullet point 1)", "String (Bullet point 2)"],
      "speaker_notes": "String (Optional speaker notes)"
    }
  ]
}

Include slides covering:
- Overall Class Performance
- Validity of Data Collection
- Application of Conceptual Theory (Butler Model/Sustainability)
- Songaksan Context (World Geopark & 4-year assessment cycle)
- Visitor Pressure & Sustainable Initiatives
- Specific Anonymous Good Practices
- Specific Areas for Improvement (EBIs)
`;

      console.log("Sending class feedback prompt to Gemini API...", new Date().toISOString());
      
      const response = await ai.models.generateContent({
        model: "gemini-3.1-pro-preview",
        contents: [
          JSON.stringify(evaluations),
          systemPrompt
        ],
        config: {
            responseMimeType: "application/json",
            maxOutputTokens: 8192
        }
      });
      
      console.log("Received class feedback response from Gemini API...", new Date().toISOString());
      if (!response.text) throw new Error("No text in response");
      
      let rawText = response.text.trim();
      if (rawText.startsWith('\`\`\`json')) {
        rawText = rawText.replace(/^\`\`\`json\n/, '').replace(/\n\`\`\`$/, '');
      } else if (rawText.startsWith('\`\`\`')) {
        rawText = rawText.replace(/^\`\`\`\n/, '').replace(/\n\`\`\`$/, '');
      }
      
      let result;
      try {
        result = JSON.parse(rawText);
      } catch (e) {
        console.error("Failed to parse JSON:", rawText);
        throw new Error("Model returned invalid JSON");
      }
      
      clearInterval(keepAliveInterval);
      res.write(JSON.stringify(result));
      res.end();
      
    } catch (error: any) {
      console.error("Feedback generation caught error:", error);
      clearInterval(keepAliveInterval);
      if (!res.headersSent) {
        res.status(500).json({ error: error.message || "Failed to generate class feedback." });
      } else {
        res.write(JSON.stringify({ error: error.message || "Failed to generate class feedback." }));
        res.end();
      }
    }
  });

  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  const server = app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
  
  server.setTimeout(300000); // 5 minutes
}

startServer();
