import { describe, expect, it } from "vitest";
import {
  assistantModelOptions,
  FALLBACK_ASSISTANT_MODELS,
  normalizeAssistantModel,
  selectAssistantModels,
} from "@/lib/ai/assistant-models";

describe("selectAssistantModels", () => {
  it("keeps tool-calling chat models and drops the rest", () => {
    const selected = selectAssistantModels([
      { id: "google/gemini-3.8-flash", name: "Gemini 3.8 Flash", type: "language", owned_by: "google", tags: ["tool-use"], released: 2 },
      { id: "anthropic/claude-sonnet-5.5", name: "Claude Sonnet 5.5", type: "language", owned_by: "anthropic", tags: ["tool-use"], released: 1 },
      { id: "anthropic/claude-sonnet-5.5-batch", type: "language", owned_by: "anthropic", tags: ["tool-use"] },
      { id: "google/gemini-3.1-pro-preview", type: "language", owned_by: "google", tags: ["tool-use"] },
      { id: "google/gemini-3.8-flash-tts", type: "language", owned_by: "google" },
      { id: "google/gemini-3-pro-image", type: "language", owned_by: "google", tags: ["image-generation"] },
      { id: "openai/gpt-old", type: "language", owned_by: "openai", tags: ["tool-use"], deprecated_at: "2026-01-01" },
      { id: "mistral/large", type: "language", owned_by: "mistral", tags: ["tool-use"] },
    ]);
    expect(selected.map((m) => m.id)).toEqual([
      "anthropic/claude-sonnet-5.5",
      "google/gemini-3.8-flash",
    ]);
  });
});

describe("assistantModelOptions", () => {
  it("falls back when the catalog is empty and keeps a saved custom model", () => {
    expect(assistantModelOptions([])).toEqual(FALLBACK_ASSISTANT_MODELS);
    expect(assistantModelOptions([], "acme/custom-1")[0]).toEqual({
      id: "acme/custom-1",
      name: "acme/custom-1",
    });
  });
});

describe("normalizeAssistantModel", () => {
  it("falls back to the default for a missing or malformed value", () => {
    expect(normalizeAssistantModel("google/gemini-3.8-flash")).toBe("google/gemini-3.8-flash");
    expect(normalizeAssistantModel("")).toBe("anthropic/claude-sonnet-5.5");
    expect(normalizeAssistantModel("nonsense")).toBe("anthropic/claude-sonnet-5.5");
  });
});
