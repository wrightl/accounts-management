import {
  isGatewayModelId,
  type GatewayCatalogModel,
  type ReceiptOcrModelOption,
} from "@/lib/expenses/receipt-ocr-models";

/** The bookkeeper's model until a platform admin picks another. */
export const DEFAULT_ASSISTANT_MODEL = "anthropic/claude-sonnet-5.5";

export type AssistantModelOption = ReceiptOcrModelOption;

const PREFERRED_OWNERS = ["anthropic", "google", "openai"] as const;

/** Used when the live catalog cannot be loaded. */
export const FALLBACK_ASSISTANT_MODELS: AssistantModelOption[] = [
  { id: "anthropic/claude-sonnet-5.5", name: "Claude Sonnet 5.5" },
  { id: "anthropic/claude-haiku-5.5", name: "Claude Haiku 5.5" },
  { id: "google/gemini-3.8-flash", name: "Gemini 3.8 Flash" },
  { id: "google/gemini-3.5-flash", name: "Gemini 3.5 Flash" },
  { id: "openai/gpt-5.4", name: "GPT 5.4" },
  { id: "openai/gpt-5.4-mini", name: "GPT 5.4 Mini" },
];

export function normalizeAssistantModel(value: string | null | undefined): string {
  const trimmed = value?.trim() ?? "";
  return isGatewayModelId(trimmed) ? trimmed : DEFAULT_ASSISTANT_MODEL;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * Keep chat models that can call tools, since the bookkeeper only answers
 * through them. Drops batch, preview and image SKUs.
 */
export function selectAssistantModels(models: GatewayCatalogModel[]): AssistantModelOption[] {
  const picked: { option: AssistantModelOption; owner: number; released: number }[] = [];
  for (const model of models) {
    const id = asString(model.id);
    if (!isGatewayModelId(id)) continue;
    if (asString(model.type) && asString(model.type) !== "language") continue;
    if (model.deprecated_at) continue;
    const owner = PREFERRED_OWNERS.indexOf(
      asString(model.owned_by) as (typeof PREFERRED_OWNERS)[number],
    );
    if (owner === -1) continue;
    const tags = Array.isArray(model.tags) ? model.tags : [];
    if (!tags.includes("tool-use") || tags.includes("image-generation")) continue;
    if (/(-batch|-fast|preview|codex|deep-research|-image|-tts|-live)/.test(id)) continue;
    picked.push({
      option: { id, name: asString(model.name) || id },
      owner,
      released: typeof model.released === "number" ? model.released : 0,
    });
  }
  picked.sort(
    (a, b) =>
      a.owner - b.owner ||
      b.released - a.released ||
      a.option.id.localeCompare(b.option.id),
  );
  return picked.map((row) => row.option);
}

/** The list to show, with the saved model first if the catalog lacks it. */
export function assistantModelOptions(
  catalog: AssistantModelOption[],
  selected?: string | null,
): AssistantModelOption[] {
  const list = catalog.length > 0 ? [...catalog] : [...FALLBACK_ASSISTANT_MODELS];
  const current = selected?.trim() ?? "";
  if (isGatewayModelId(current) && !list.some((item) => item.id === current)) {
    list.unshift({ id: current, name: current });
  }
  return list;
}
