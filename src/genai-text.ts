import type { GenAiProvider } from "./genai-connection";

const messages = {
  usePat: ["use GenAI PAT", "GenAI PAT 사용"],
  direct: ["Turn off to connect directly to the public OpenAI and Gemini APIs with their own keys.", "끄면 각 API 키로 OpenAI와 Gemini의 공개 API에 직접 연결합니다."],
  pat: ["Enter PAT", "PAT 입력"],
  gateway: ["GenAI GW", "GenAI GW"],
  openai: ["OpenAI API Key", "OpenAI API 키"],
  gemini: ["Gemini API Key", "Gemini API 키"],
  "google-speech": ["Google API Key", "Google API 키"],
  getPat: ["Get ChatAI PAT", "ChatAI PAT 발급"],
  unavailable: ["Unavailable", "설정 없음"],
  invalidGateway: ["Enter an HTTPS address in GenAI GW or apply Setting Helper.", "GenAI GW에 HTTPS 주소를 입력하거나 Setting Helper를 적용하세요."],
  projectUnavailable: ["Could not read the Gemini project from the Setting Helper file. Check your company network connection.", "Setting Helper 파일에서 Gemini 프로젝트를 읽지 못했습니다. 사내 네트워크 연결을 확인하세요."],
  configure: ["Enter {field} in the plugin settings.", "플러그인 설정에서 {field} 항목을 입력하세요."],
  configurePat: ["Enter your token in the “Enter PAT” field in the plugin settings.", "플러그인 설정의 PAT 입력란에 토큰을 입력하세요."],
  checkPat: ["Check your PAT and its access to the selected model.", "PAT와 선택한 모델에 대한 접근 권한을 확인하세요."],
  checkKey: ["Check your {field}.", "{field}를 확인하세요."],
  requestFailed: ["Request failed (HTTP {status}).", "요청에 실패했습니다(HTTP {status})."],
  recordingMinutes: ["Set the unit of time for recording (in minutes).", "녹음 단위를 분으로 설정합니다."]
};

export function genAiText(key: keyof typeof messages): string {
  return messages[key][typeof navigator !== "undefined" && navigator.language?.startsWith("ko") ? 1 : 0];
}

export function genAiConnectionError(provider: GenAiProvider, usePat: boolean, url: string): string {
  if (!url) return genAiText("invalidGateway");
  return usePat ? genAiText("configurePat") : genAiText("configure").replace("{field}", genAiText(provider));
}

export function genAiRequestError(status: number, provider: GenAiProvider, usePat: boolean): string {
  const failure = genAiText("requestFailed").replace("{status}", String(status));
  if (status !== 401 && status !== 403) return failure;
  const advice = usePat ? genAiText("checkPat") : genAiText("checkKey").replace("{field}", genAiText(provider));
  return `${failure} ${advice}`;
}
