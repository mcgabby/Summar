export const openAiSttModel = "gpt-transcribe";
export const geminiSttModel = "gemini-3.8-flash";

export function supportsSttPrompt(model: string): boolean {
  return model.startsWith("gemini-");
}
