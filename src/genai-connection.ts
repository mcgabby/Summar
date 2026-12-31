export type GenAiProvider = "openai" | "gemini" | "google-speech";
export type GenAiOperation = "text" | "transcription";

const publicEndpoints = {
  openai: "https://api.openai.com",
  gemini: "https://generativelanguage.googleapis.com",
  "google-speech": "https://speech.googleapis.com"
};

export interface GenAiSettings {
  useGenAiPat: boolean;
  genAiPat: string;
  genAiGatewayUrl: string;
  geminiProject: string;
  openaiApiKey: string;
  googleApiKey: string;
  openaiApiEndpoint?: string;
  geminiApiEndpoint?: string;
}

export const genAiDefaults = {
  useGenAiPat: false,
  genAiPat: "",
  genAiGatewayUrl: "",
  geminiProject: ""
};

export function normalizedGateway(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const address = value.trim();
  if (!/^https:\/\/[^/]/i.test(address) || /[?#\\]/.test(address)) return;
  try {
    const url = new URL(address);
    if (url.protocol === "https:" && !url.username && !url.password) return url.href.replace(/\/+$/, "");
  } catch {
    return undefined;
  }
}

export function isGeminiProject(value: unknown): value is string {
  return typeof value === "string" && /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(value);
}

function isPublicOpenAiEndpoint(endpoint: string, requireHttps: boolean): boolean {
  if (!endpoint) return true;
  try {
    const { protocol, hostname } = new URL(endpoint);
    const host = hostname.replace(/\.$/, "");
    return (!requireHttps || protocol === "https:") && (host === "api.openai.com" || host.endsWith(".api.openai.com"));
  } catch {
    return false;
  }
}

export function migrateGenAiSettings(common: GenAiSettings): void {
  const endpoint = common.openaiApiEndpoint?.trim() || "";
  const openai = common.openaiApiKey?.trim() || "";
  const google = common.googleApiKey?.trim() || "";
  const openaiPat = openai.startsWith("ck-");
  const googlePat = google.startsWith("ck-");
  common.useGenAiPat = openaiPat || googlePat;
  common.genAiPat = openaiPat ? openai : googlePat ? google : "";
  common.genAiGatewayUrl = openaiPat ? (isPublicOpenAiEndpoint(endpoint, false) ? "" : endpoint)
    : googlePat ? common.geminiApiEndpoint?.trim() || "" : "";
  if (openaiPat || !isPublicOpenAiEndpoint(endpoint, true)) common.openaiApiKey = "";
  if (googlePat) common.googleApiKey = "";
  for (const field of Object.keys(common)) {
    if (field.endsWith("ApiEndpoint")) Reflect.deleteProperty(common, field);
  }
}

export function genAiKey(common: GenAiSettings, provider: GenAiProvider): string {
  if (provider !== "google-speech" && common.useGenAiPat === true) return common.genAiPat?.trim() || "";
  return (provider === "openai" ? common.openaiApiKey : common.googleApiKey)?.trim() || "";
}

export function resolveGenAiConnection(
  common: GenAiSettings, provider: GenAiProvider, operation: GenAiOperation, model = ""
) {
  const speech = provider === "google-speech";
  const openai = provider === "openai";
  const usePat = !speech && common.useGenAiPat === true;
  const base = usePat ? normalizedGateway(common.genAiGatewayUrl) : publicEndpoints[provider];
  const key = base ? genAiKey(common, provider) : "";
  let path: string;
  if (speech) path = "/v1/speech:recognize";
  else if (openai) path = operation === "transcription" ? "/v1/audio/transcriptions" : "/v1/chat/completions";
  else if (usePat) {
    path = `/v1/projects/${common.geminiProject}/locations/us/publishers/google/models/${model}:generateContent`;
  } else path = `/v1beta/models/${model}:generateContent`;

  const headers: Record<string, string> = {};
  if (openai || usePat) headers.Authorization = `Bearer ${key}`;
  else headers["x-goog-api-key"] = key;
  if (usePat && provider === "gemini") headers["X-Provider"] = "google";

  return {
    url: base ? base + path : "",
    key,
    headers,
    usePat,
    cacheId: usePat ? `pat:${base ?? ""}` : ""
  };
}
