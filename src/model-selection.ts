import { GEMINI_TEXT_FALLBACK } from "./gemini-model-filter";
import type { PluginSettingsV2 } from "./pluginsettingsv2";
import type { ModelCategory, ModelData } from "./types";

const categories: ModelCategory[] = ["webModel", "pdfModel", "sttModel", "transcriptSummaryModel", "customModel"];
const publicOpenAiEndpoint = /^https:\/\/api\.openai\.com\/?$/i;

export function isOpenAiModel(model: string): boolean {
  return /^(gpt-|o[134]-)/i.test(model);
}

export function isModelCatalog(data: unknown): data is ModelData {
  if (!data || typeof data !== "object" || !("model_list" in data)) return false;
  const list = (data as Partial<ModelData>).model_list;
  return categories.every((category) => {
    const entry = list?.[category];
    return entry && typeof entry.default === "string" && entry.default.trim() !== ""
      && entry.models && typeof entry.models === "object" && !Array.isArray(entry.models)
      && Object.entries(entry.models).every(([id, value]) => id.trim() !== "" && typeof value === "string")
      && Object.keys(entry.models).includes(entry.default)
      && (category !== "pdfModel" || Object.keys(entry.models).every(isOpenAiModel));
  });
}

function usesPublicEndpoint(common: PluginSettingsV2["common"], gemini: boolean): boolean {
  if (gemini) return !common.geminiApiEndpoint?.trim();
  const endpoint = common.openaiApiEndpoint?.trim();
  return !endpoint || publicOpenAiEndpoint.test(endpoint);
}

export function defaultTextModel(
  catalog: ModelData, category: ModelCategory, common: PluginSettingsV2["common"]
): string {
  const group = catalog.model_list[category];
  if (!common.openaiApiKey?.trim() && common.googleApiKey?.trim()
      && usesPublicEndpoint(common, true) && GEMINI_TEXT_FALLBACK in group.models) {
    return GEMINI_TEXT_FALLBACK;
  }
  return usesPublicEndpoint(common, group.default.startsWith("gemini-")) ? group.default : "";
}

export function migrateTextModels(settings: PluginSettingsV2, catalog: ModelData): boolean {
  const { web, pdf, recording, conversation, custom, common } = settings;
  let changed = false;
  function replacement(current: string, category: ModelCategory): string {
    const group = catalog.model_list[category];
    if (!current || typeof current !== "string" || Object.keys(group.models).includes(current)) return current;
    const gemini = current.startsWith("gemini-");
    if ((!gemini && !isOpenAiModel(current)) || !usesPublicEndpoint(common, gemini)) return current;
    const candidate = gemini ? GEMINI_TEXT_FALLBACK : group.default;
    const key = gemini ? common.googleApiKey : common.openaiApiKey;
    if (!key?.trim() || (!gemini && !isOpenAiModel(candidate)) || !Object.keys(group.models).includes(candidate)) {
      return current;
    }
    changed = changed || candidate !== current;
    return candidate;
  }
  web.webModel = replacement(web.webModel, "webModel");
  pdf.pdfModel = replacement(pdf.pdfModel, "pdfModel");
  recording.transcriptSummaryModel = replacement(recording.transcriptSummaryModel, "transcriptSummaryModel");
  conversation.conversationModel = replacement(conversation.conversationModel, "customModel");
  for (const command of custom.command) command.model = replacement(command.model, "customModel");
  return changed;
}
