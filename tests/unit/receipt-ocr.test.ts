import { describe, expect, it, vi, beforeEach } from "vitest";

const mockRecognize = vi.fn(async () => ({
  data: { text: "Pret A Manger\n23/08/2026\nTOTAL £5.20" },
}));
const mockTerminate = vi.fn();
const mockCreateWorker = vi.fn(async () => ({
  recognize: mockRecognize,
  terminate: mockTerminate,
}));
const mockGenerateText = vi.hoisted(() => vi.fn());
const mockServerEnv = vi.hoisted(() =>
  vi.fn(() => ({ AI_GATEWAY_API_KEY: undefined as string | undefined })),
);
const mockExtractPdfText = vi.hoisted(() => vi.fn());
const mockRenderPdfFirstPagePng = vi.hoisted(() => vi.fn());
const mockIsPdfBytes = vi.hoisted(() => vi.fn());
const mockLogPlatformEvent = vi.hoisted(() => vi.fn());

vi.mock("tesseract.js", () => ({
  createWorker: mockCreateWorker,
}));

vi.mock("@/env", () => ({
  serverEnv: mockServerEnv,
}));

vi.mock("ai", () => ({
  generateText: mockGenerateText,
  Output: { object: (opts: unknown) => opts },
}));

// Gateway failures are logged through a server-only module, loaded lazily.
vi.mock("@/lib/platform-log", () => ({
  logPlatformEvent: mockLogPlatformEvent,
}));

vi.mock("@/lib/expenses/receipt-pdf", () => ({
  extractPdfText: mockExtractPdfText,
  renderPdfFirstPagePng: mockRenderPdfFirstPagePng,
  isPdfBytes: mockIsPdfBytes,
}));

import { createSharedImageOcr, extractReceiptFromBytes } from "@/lib/expenses/receipt-ocr";

const MICROSOFT_INVOICE_TEXT = `Billing Summary

Microsoft Limited
Document Date
 
09/07/2026

Total Amount

GBP 70.07`;

describe("extractReceiptFromBytes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsPdfBytes.mockImplementation(
      (bytes: Buffer) => bytes.subarray(0, 5).toString("latin1") === "%PDF-",
    );
  });

  it("uses local tesseract path for images", async () => {
    const png = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0,
    ]);
    const result = await extractReceiptFromBytes(png, "image/png", "local");
    expect(mockCreateWorker).toHaveBeenCalled();
    expect(mockExtractPdfText).not.toHaveBeenCalled();
    expect(result.amountPounds).toBe("5.20");
    expect(result.description).toBe("Pret A Manger");
  });

  it("uses pdf text extraction for PDFs", async () => {
    mockExtractPdfText.mockResolvedValueOnce(MICROSOFT_INVOICE_TEXT);
    const pdf = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0, 0, 0, 0]);
    const result = await extractReceiptFromBytes(pdf, "application/pdf", "local");
    expect(mockExtractPdfText).toHaveBeenCalled();
    expect(mockCreateWorker).not.toHaveBeenCalled();
    expect(result.description).toBe("Microsoft Limited");
    expect(result.amountPounds).toBe("70.07");
    expect(result.spentAt).toBe("2026-07-09");
  });

  it("falls back to tesseract when pdf text is empty", async () => {
    mockExtractPdfText.mockResolvedValueOnce("");
    mockRenderPdfFirstPagePng.mockResolvedValueOnce(Buffer.from("png-bytes"));
    const pdf = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0, 0, 0, 0]);
    const result = await extractReceiptFromBytes(pdf, "application/pdf", "local");
    expect(mockRenderPdfFirstPagePng).toHaveBeenCalled();
    expect(mockCreateWorker).toHaveBeenCalled();
    expect(result.amountPounds).toBe("5.20");
  });

  it("sniffs PDF bytes even when MIME type is wrong", async () => {
    mockExtractPdfText.mockResolvedValueOnce(MICROSOFT_INVOICE_TEXT);
    const pdf = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0, 0, 0, 0]);
    const result = await extractReceiptFromBytes(pdf, "application/octet-stream", "local");
    expect(mockExtractPdfText).toHaveBeenCalled();
    expect(result.amountPounds).toBe("70.07");
  });

  it("throws when AI Gateway key is missing", async () => {
    mockServerEnv.mockReturnValueOnce({ AI_GATEWAY_API_KEY: undefined });
    const png = Buffer.from([0xff, 0xd8, 0xff, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    await expect(
      extractReceiptFromBytes(png, "image/png", "ai_gateway"),
    ).rejects.toThrow(/AI Gateway is not configured/);
  });

  it("sends the configured gateway model to generateText", async () => {
    mockServerEnv.mockReturnValueOnce({ AI_GATEWAY_API_KEY: "test-key" });
    mockGenerateText.mockResolvedValueOnce({
      output: {
        merchant: "Pret A Manger",
        description: "Coffee",
        amountPounds: "5.20",
        spentAt: "2026-08-23",
        category: "Subsistence",
      },
    });
    const png = Buffer.from([0xff, 0xd8, 0xff, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const result = await extractReceiptFromBytes(
      png,
      "image/jpeg",
      "ai_gateway",
      "openai/gpt-5.4",
    );
    expect(mockGenerateText).toHaveBeenCalledWith(
      expect.objectContaining({ model: "openai/gpt-5.4" }),
    );
    expect(result.amountPounds).toBe("5.20");
    expect(result.category).toBe("Subsistence");
  });

  const PDF = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0, 0, 0, 0]);

  it("gives the model the PDF's text layer alongside the file", async () => {
    mockServerEnv.mockReturnValue({ AI_GATEWAY_API_KEY: "test-key" });
    mockExtractPdfText.mockResolvedValueOnce(MICROSOFT_INVOICE_TEXT);
    mockGenerateText.mockResolvedValueOnce({
      output: {
        merchant: "Microsoft Limited",
        description: "Microsoft subscription",
        amountPounds: "70.07",
        spentAt: "2026-07-09",
        category: "Software",
      },
    });
    const result = await extractReceiptFromBytes(PDF, "application/pdf", "ai_gateway");
    const prompt = mockGenerateText.mock.calls[0][0].messages[0].content[0].text;
    expect(prompt).toContain("GBP 70.07");
    expect(result.amountPounds).toBe("70.07");
    expect(mockExtractPdfText).toHaveBeenCalledTimes(1);
  });

  it("falls back to local OCR when the gateway call fails", async () => {
    mockServerEnv.mockReturnValue({ AI_GATEWAY_API_KEY: "test-key" });
    mockExtractPdfText.mockResolvedValueOnce(MICROSOFT_INVOICE_TEXT);
    mockGenerateText.mockRejectedValueOnce(new Error("model does not support PDF input"));
    const result = await extractReceiptFromBytes(PDF, "application/pdf", "ai_gateway");
    expect(result.description).toBe("Microsoft Limited");
    expect(result.amountPounds).toBe("70.07");
    expect(result.spentAt).toBe("2026-07-09");
    await vi.waitFor(() =>
      expect(mockLogPlatformEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          level: "error",
          source: "receipt-ocr.ai_gateway",
          message: expect.stringContaining("model does not support PDF input"),
        }),
      ),
    );
  });

  it("fills gaps in the model's answer from local OCR", async () => {
    mockServerEnv.mockReturnValue({ AI_GATEWAY_API_KEY: "test-key" });
    mockExtractPdfText.mockResolvedValueOnce(MICROSOFT_INVOICE_TEXT);
    mockGenerateText.mockResolvedValueOnce({
      output: { merchant: "Microsoft", category: "Software" },
    });
    const result = await extractReceiptFromBytes(PDF, "application/pdf", "ai_gateway");
    expect(result.merchant).toBe("Microsoft");
    expect(result.category).toBe("Software");
    expect(result.amountPounds).toBe("70.07");
    expect(result.spentAt).toBe("2026-07-09");
    expect(result.confidence).toBe("high");
  });

  it("surfaces the gateway error when local OCR reads nothing either", async () => {
    mockServerEnv.mockReturnValue({ AI_GATEWAY_API_KEY: "test-key" });
    mockExtractPdfText.mockResolvedValue("");
    mockRenderPdfFirstPagePng.mockRejectedValueOnce(new Error("render failed"));
    mockGenerateText.mockRejectedValueOnce(new Error("gateway down"));
    await expect(
      extractReceiptFromBytes(PDF, "application/pdf", "ai_gateway"),
    ).rejects.toThrow("gateway down");
  });

  it("does not fall back once the caller has aborted", async () => {
    mockServerEnv.mockReturnValue({ AI_GATEWAY_API_KEY: "test-key" });
    const controller = new AbortController();
    mockGenerateText.mockImplementationOnce(async () => {
      controller.abort();
      throw new Error("aborted");
    });
    const png = Buffer.from([0xff, 0xd8, 0xff, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    await expect(
      extractReceiptFromBytes(png, "image/jpeg", "ai_gateway", undefined, {
        abortSignal: controller.signal,
      }),
    ).rejects.toThrow("aborted");
    expect(mockCreateWorker).not.toHaveBeenCalled();
  });
});

describe("createSharedImageOcr", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsPdfBytes.mockReturnValue(false);
  });

  it("starts one worker for a batch of images and stops it on close", async () => {
    const shared = createSharedImageOcr();
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const results = await Promise.all(
      [png, png, png].map((bytes) =>
        extractReceiptFromBytes(bytes, "image/png", "local", undefined, {
          ocrImage: shared.ocrImage,
        }),
      ),
    );
    await shared.close();

    expect(results.every((r) => r.amountPounds === "5.20")).toBe(true);
    expect(mockCreateWorker).toHaveBeenCalledTimes(1);
    expect(mockRecognize).toHaveBeenCalledTimes(3);
    expect(mockTerminate).toHaveBeenCalledTimes(1);
  });

  it("starts no more workers than its size, reusing idle ones", async () => {
    const shared = createSharedImageOcr(2);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    await Promise.all([1, 2, 3, 4].map(() => shared.ocrImage(png)));
    await shared.ocrImage(png);
    await shared.close();

    expect(mockCreateWorker).toHaveBeenCalledTimes(2);
    expect(mockRecognize).toHaveBeenCalledTimes(5);
    expect(mockTerminate).toHaveBeenCalledTimes(2);
  });

  it("closes cleanly when no image was read", async () => {
    await createSharedImageOcr().close();
    expect(mockCreateWorker).not.toHaveBeenCalled();
  });
});
