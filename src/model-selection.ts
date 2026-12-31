import { isCustomGeminiPrompt } from "./stt-prompt-migration";
import { geminiSttModel } from "./stt-models";
import { genAiKey } from "./genai-connection";
import type { PluginSettingsV2 } from "./pluginsettingsv2";
import type { ModelCategory, ModelData } from "./types";

const categories: ModelCategory[] = ["webModel", "pdfModel", "sttModel", "transcriptSummaryModel", "customModel"];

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
      && (category !== "sttModel" || (entry.default === geminiSttModel && Object.keys(entry.models).every(id => id.startsWith("gemini-"))))
      && (category !== "pdfModel" || Object.keys(entry.models).every(isOpenAiModel));
  });
}

export function migrateTextModels(settings: PluginSettingsV2, catalog: ModelData): boolean {
  const { web, pdf, recording, conversation, custom, common } = settings;
  let changed = false;
  function replacement(current: string, category: ModelCategory): string {
    const group = catalog.model_list[category];
    if (!current || typeof current !== "string" || Object.keys(group.models).includes(current)) return current;
    const gemini = current.startsWith("gemini-");
    if (!gemini && !isOpenAiModel(current)) return current;
    const key = genAiKey(common, gemini ? "gemini" : "openai");
    const candidate = gemini
      ? category === "transcriptSummaryModel" ? "gemini-4-hydrogen" : "gemini-3.5-flash"
      : "gpt-6-luna";
    if (!key || !Object.prototype.hasOwnProperty.call(group.models, candidate)) return current;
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

export function migrateSttModel(settings: PluginSettingsV2, catalog: ModelData): boolean {
  const { recording } = settings;
  const current = recording.sttModel;
  const { models, default: defaultModel } = catalog.model_list.sttModel;
  if (!current) {
    recording.sttModel = defaultModel;
    return true;
  }

  const gemini = current.startsWith("gemini-");
  if (gemini && Object.prototype.hasOwnProperty.call(models, current)) return false;
  if (!gemini && current !== "whisper-1" && !isOpenAiModel(current)) return false;
  if (gemini && !(geminiSttModel in recording.sttPrompt)) {
    const prompt = recording.sttPrompt[current];
    if (isCustomGeminiPrompt(prompt)) recording.sttPrompt[geminiSttModel] = prompt;
  }
  recording.sttModel = geminiSttModel;
  return true;
}
