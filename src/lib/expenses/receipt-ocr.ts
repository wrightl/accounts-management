import { generateText, Output } from "ai";
import type { Worker as TesseractWorker } from "tesseract.js";
import { z } from "zod";
import { aiGatewayConfigured } from "@/lib/ai/models";
import { EXPENSE_CATEGORIES } from "@/lib/expenses/categories";
import { findCategory } from "@/lib/categories/catalogue";
import { normalizeReceiptOcrModel } from "@/lib/expenses/receipt-ocr-models";
import {
  extractPdfText,
  isPdfBytes,
  renderPdfFirstPagePng,
} from "@/lib/expenses/receipt-pdf";
import {
  normalizeAiExtraction,
  parseReceiptText,
  type ReceiptExtraction,
} from "@/lib/expenses/receipt-parse";

/** Each category with what belongs in it, for the model. Mileage needs miles, not a receipt. */
const RECEIPT_CATEGORY_LIST = EXPENSE_CATEGORIES.filter((c) => c !== "Mileage")
  .map((c) => `${c}: ${findCategory(c)?.hint ?? ""}`)
  .join("; ");

export type ReceiptOcrProvider = "local" | "ai_gateway";

/** Turns an image into text; lets a batch share one Tesseract worker. */
export type ImageOcr = (imageBytes: Buffer) => Promise<string>;

export type ReceiptOcrOptions = {
  ocrImage?: ImageOcr;
  /** Cancels an AI Gateway request (e.g. when a job's time budget runs out). */
  abortSignal?: AbortSignal;
};

function isPdfContent(bytes: Buffer, contentType: string): boolean {
  return contentType === "application/pdf" || isPdfBytes(bytes);
}

export async function runTesseractOnImage(imageBytes: Buffer): Promise<string> {
  const { createWorker } = await import("tesseract.js");
  const worker = await createWorker("eng");
  try {
    const result = await worker.recognize(imageBytes);
    return result.data.text;
  } finally {
    await worker.terminate();
  }
}

/**
 * Tesseract workers shared across many images. Starting a worker loads the
 * language data, which costs more than recognising a typical receipt, so a
 * batch (an email's attachments) reuses up to `size` of them, started as
 * needed. Call `close` when done.
 */
export function createSharedImageOcr(size = 1): {
  ocrImage: ImageOcr;
  close: () => Promise<void>;
} {
  type Slot = { worker: Promise<TesseractWorker>; busy: number };
  const slots: Slot[] = [];
  let tesseract: Promise<typeof import("tesseract.js")> | null = null;
  const pickSlot = (): Slot => {
    const idle = slots.find((slot) => slot.busy === 0);
    if (idle) return idle;
    if (slots.length < size) {
      const slot: Slot = {
        worker: (tesseract ??= import("tesseract.js")).then(({ createWorker }) =>
          createWorker("eng"),
        ),
        busy: 0,
      };
      slots.push(slot);
      return slot;
    }
    // All busy: queue on the least loaded worker.
    return slots.reduce((a, b) => (b.busy < a.busy ? b : a));
  };
  return {
    ocrImage: async (imageBytes) => {
      const slot = pickSlot();
      slot.busy++;
      try {
        const result = await (await slot.worker).recognize(imageBytes);
        return result.data.text;
      } finally {
        slot.busy--;
      }
    },
    close: async () => {
      const closing = slots.splice(0);
      await Promise.all(
        closing.map(async (slot) => {
          try {
            await (await slot.worker).terminate();
          } catch {
            // Worker failed to start; nothing to stop.
          }
        }),
      );
    },
  };
}

/** PDF text layer, or Tesseract on page 1 when there isn't one. Empty if both fail. */
export async function extractPdfTextWithFallback(bytes: Buffer, ocrImage: ImageOcr): Promise<string> {
  let text = "";
  try {
    text = await extractPdfText(bytes);
  } catch (error) {
    console.error(
      "[receipt-ocr] PDF text extraction failed:",
      error instanceof Error ? error.message : error,
    );
    void import("@/lib/platform-log").then(({ logPlatformEvent }) =>
      logPlatformEvent({
        level: "error",
        source: "receipt-ocr.pdf_text",
        message: error instanceof Error ? error.message : String(error),
      }),
    );
  }

  if (text.trim()) {
    return text;
  }

  try {
    const png = await renderPdfFirstPagePng(bytes);
    return await ocrImage(png);
  } catch (error) {
    console.error(
      "[receipt-ocr] PDF OCR fallback failed:",
      error instanceof Error ? error.message : error,
    );
    return "";
  }
}

async function runLocalOcr(
  bytes: Buffer,
  contentType: string,
  ocrImage: ImageOcr,
  /** PDF text layer already read by the caller, so it isn't read twice. */
  pdfText?: string,
): Promise<ReceiptExtraction> {
  let text = "";

  if (isPdfContent(bytes, contentType)) {
    text = pdfText?.trim() ? pdfText : await extractPdfTextWithFallback(bytes, ocrImage);
  } else {
    try {
      text = await ocrImage(bytes);
    } catch (error) {
      console.error(
        "[receipt-ocr] Image OCR failed:",
        error instanceof Error ? error.message : error,
      );
      return { confidence: "none" };
    }
  }

  if (!text.trim()) {
    return { confidence: "none" };
  }

  return parseReceiptText(text);
}

/** Text layers longer than this are cut before going in the prompt. */
const PDF_TEXT_PROMPT_MAX = 12_000;

/** The PDF's text layer, or "" when it has none or can't be read. */
async function readPdfTextLayer(bytes: Buffer): Promise<string> {
  try {
    return (await extractPdfText(bytes)).trim();
  } catch {
    return "";
  }
}

async function runAiGatewayOcr(
  bytes: Buffer,
  contentType: string,
  model: string,
  abortSignal?: AbortSignal,
  pdfText?: string,
): Promise<ReceiptExtraction> {
  const schema = z.object({
    merchant: z.string().nullable(),
    description: z.string().nullable(),
    amountPounds: z.string().nullable(),
    spentAt: z.string().nullable(),
    category: z.enum(EXPENSE_CATEGORIES).nullable(),
    currency: z.string().nullable(),
    cardLast4: z.string().nullable(),
    vatPounds: z.string().nullable(),
  });

  const mediaType = isPdfContent(bytes, contentType) ? "application/pdf" : contentType;
  const filePart =
    mediaType === "application/pdf"
      ? { type: "file" as const, data: bytes, mediaType }
      : { type: "image" as const, image: bytes, mediaType };

  // Some models read PDFs poorly (or only as page images); the text layer
  // gives them the exact characters, as Local OCR would see them.
  const textLayer = pdfText?.trim()
    ? `\n\nText extracted from the PDF's text layer (may be out of order or incomplete; trust the document where they disagree):\n"""\n${pdfText.slice(0, PDF_TEXT_PROMPT_MAX)}\n"""`
    : "";

  const { output } = await generateText({
    model,
    abortSignal,
    output: Output.object({ schema }),
    messages: [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: `Extract expense details from this receipt. Return JSON fields:
- merchant: store or vendor name
- description: short expense description (merchant + brief context)
- amountPounds: total paid as a decimal string e.g. "12.50" (numeric amount only)
- spentAt: transaction date as YYYY-MM-DD if visible. Read numeric dates in the receipt's own convention: US receipts are month first (MM/DD/YYYY), UK and most others day first.
- category: best match from this list, using the name before the colon exactly: ${RECEIPT_CATEGORY_LIST}
- currency: ISO 4217 currency code of the total (e.g. GBP, USD, EUR). Use null if unclear.
- cardLast4: the last 4 digits of the payment card if the receipt shows a masked card number (e.g. "**** 1234" gives "1234"). Use null if no card number is shown.
- vatPounds: the total VAT shown on the receipt as a decimal string e.g. "2.00", in the same currency as the total. Not the VAT rate, not a VAT registration number, not a total including VAT. Use null if the receipt shows no VAT amount.
Use null for any field you cannot determine confidently.${textLayer}`,
          },
          filePart,
        ],
      },
    ],
  });

  return normalizeAiExtraction(output);
}

function extractionConfidence(extraction: Omit<ReceiptExtraction, "confidence">) {
  const fields = [
    extraction.description,
    extraction.amountPounds,
    extraction.spentAt,
    extraction.category,
  ].filter(Boolean).length;
  return fields >= 3 ? "high" : fields >= 1 ? "partial" : "none";
}

/**
 * The AI's reading, with gaps filled from Local OCR. The amount, its currency
 * and its VAT come from one source together so they can't disagree.
 */
export function mergeExtractions(
  ai: ReceiptExtraction,
  local: ReceiptExtraction,
): ReceiptExtraction {
  const money = ai.amountPounds ? ai : local;
  const merged = {
    description: ai.description ?? local.description,
    merchant: ai.merchant ?? local.merchant,
    spentAt: ai.spentAt ?? local.spentAt,
    category: ai.category ?? local.category,
    cardLast4: ai.cardLast4 ?? local.cardLast4,
    amountPounds: money.amountPounds,
    currency: money.currency,
    vatPounds: money.vatPounds,
  };
  return { ...merged, confidence: extractionConfidence(merged) };
}

function logGatewayOcrFailure(model: string, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[receipt-ocr] AI Gateway (${model}) failed, using Local OCR:`, message);
  void import("@/lib/platform-log").then(({ logPlatformEvent }) =>
    logPlatformEvent({
      level: "error",
      source: "receipt-ocr.ai_gateway",
      message: `${model}: ${message}`,
    }),
  );
}

/**
 * AI Gateway first. When it fails or misses the total, Local OCR (PDF text
 * layer, then Tesseract) fills the gaps, so the gateway never does worse
 * than Local OCR would have.
 */
async function runAiGatewayWithFallback(
  bytes: Buffer,
  contentType: string,
  model: string,
  options: ReceiptOcrOptions,
): Promise<ReceiptExtraction> {
  if (!aiGatewayConfigured()) {
    throw new Error(
      "AI Gateway is not configured. Add AI_GATEWAY_API_KEY or switch to Local OCR in Platform settings.",
    );
  }

  const pdfText = isPdfContent(bytes, contentType) ? await readPdfTextLayer(bytes) : undefined;

  let ai: ReceiptExtraction | null = null;
  let aiError: unknown = null;
  try {
    ai = await runAiGatewayOcr(bytes, contentType, model, options.abortSignal, pdfText);
  } catch (error) {
    if (options.abortSignal?.aborted) throw error;
    aiError = error;
    logGatewayOcrFailure(model, error);
  }

  if (ai && ai.confidence === "high" && ai.amountPounds) return ai;
  if (options.abortSignal?.aborted) return ai ?? { confidence: "none" };

  const local = await runLocalOcr(
    bytes,
    contentType,
    options.ocrImage ?? runTesseractOnImage,
    pdfText,
  );
  if (ai) return mergeExtractions(ai, local);
  // Neither read anything: surface the gateway's error rather than a blank form.
  if (local.confidence === "none" && aiError) throw aiError;
  return local;
}

export async function extractReceiptFromBytes(
  bytes: Buffer,
  contentType: string,
  provider: ReceiptOcrProvider,
  model?: string,
  options: ReceiptOcrOptions = {},
): Promise<ReceiptExtraction> {
  if (provider === "ai_gateway") {
    return runAiGatewayWithFallback(
      bytes,
      contentType,
      normalizeReceiptOcrModel(model),
      options,
    );
  }
  return runLocalOcr(bytes, contentType, options.ocrImage ?? runTesseractOnImage);
}
