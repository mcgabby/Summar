import { geminiSttModel } from "./stt-models";
import type { PluginSettingsV2 } from "./pluginsettingsv2";
import type { ModelData } from "./types";

// Compare against the exact shipped value even if current defaults change later.
const legacyGeminiPrompt = "You are an expert in audio-to-text transcription.\n\n1. Accurately transcribe the provided audio content into text.\n2. You MUST output the transcription in SRT (SubRip Text) format only.\n3. Split each subtitle entry into segments of 2-3 seconds.\n4. Follow this strict SRT format for every output:\n   - ommit Sequential number\n   - Start time --> End time (in 00:00:00.000 --> 00:00:00.000 format)\n   - Text content\n   - Blank line (to separate from next entry)\n\n5. Include appropriate punctuation and paragraphing according to the language's grammar and context.\n6. Indicate non-verbal sounds, music, or sound effects in brackets, such as [noise], [music], [applause], etc.\n7. If multiple speakers are present, clearly indicate speaker changes (e.g., 'Speaker 1: Hello').\n\nYour response must contain ONLY the SRT format transcript with no additional explanation or text. ";

export function isCustomGeminiPrompt(prompt: string | undefined): prompt is string {
  return !!prompt?.trim() && prompt !== legacyGeminiPrompt;
}

export function migrateSttPrompts(recording: PluginSettingsV2["recording"], catalog: ModelData, defaults: Record<string, string>): boolean {
  const active = Object.keys(catalog.model_list.sttModel.models);
  const prompts = recording.sttPrompt;
  let changed = false;
  for (const id of Object.keys(prompts)) {
    if (id === "whisper-1" || id.startsWith("gpt-")) {
      delete prompts[id];
      changed = true;
    }
  }
  if (!active.every(id => typeof defaults[id] === "string")) return changed;
  const retired = Object.keys(prompts).filter(id => id.startsWith("gemini-") && !active.includes(id));
  const custom = new Set(retired.map(id => prompts[id]).filter(isCustomGeminiPrompt));
  if (!(geminiSttModel in prompts) && custom.size === 1) {
    prompts[geminiSttModel] = [...custom][0];
    changed = true;
  }
  for (const id of retired) {
    if (!isCustomGeminiPrompt(prompts[id])) {
      delete prompts[id];
      changed = true;
    }
  }
  for (const id of active) {
    if (!(id in prompts) || prompts[id] === legacyGeminiPrompt) {
      prompts[id] = defaults[id];
      changed = true;
    }
  }
  return changed;
}
