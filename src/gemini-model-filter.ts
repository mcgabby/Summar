import type { ModelCategory, ModelInfo } from "./types";

export const LEGACY_GEMINI_STT_FALLBACK = "gemini-2.5-flash";
export const GEMINI_TEXT_FALLBACK = "gemini-3.5-flash-lite";
const legacyGatewayModels: readonly string[] = [LEGACY_GEMINI_STT_FALLBACK, "gemini-2.5-pro"];
const geminiGatewayModels: readonly string[] = [
  "gemini-3.1-flash-lite",
  "gemini-3.5-flash",
  GEMINI_TEXT_FALLBACK,
  "gemini-3.6-flash",
  "gemini-3.7-flash",
  "gemini-3.8-flash",
  "gemini-4-argon",
  "gemini-4-carbon",
  "gemini-4-hydrogen"
];

export function isLegacyGeminiGatewayModel(model: string): boolean {
  return legacyGatewayModels.includes(model);
}

export function filterGeminiGatewayModels(category: ModelCategory, models: ModelInfo): ModelInfo {
  const allowed = category === "sttModel" ? legacyGatewayModels : geminiGatewayModels;
  const options = { ...models };
  for (const id of Object.keys(options)) {
    if (id.startsWith("gemini-") && (category === "pdfModel" || !allowed.includes(id))) {
      delete options[id];
    }
  }
  return options;
}
