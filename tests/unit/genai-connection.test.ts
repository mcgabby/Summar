import { requestUrl } from "obsidian";
import { genAiDefaults, resolveGenAiConnection } from "../../src/genai-connection";
import { genAiConnectionError } from "../../src/genai-text";
import { SummarDebug, SummarRequestUrl } from "../../src/globals";

it("names the required transcription field in Korean", () => {
  const language = jest.replaceProperty(navigator, "language", "ko-KR");
  try {
    expect(genAiConnectionError("gemini", true, "https://example.org")).toContain("PAT 입력");
    expect(genAiConnectionError("gemini", false, "https://example.org")).toContain("Gemini API 키");
  } finally {
    language.restore();
  }
});

it("keeps Cloud Speech on the provider key in PAT mode", () => {
  const common = { ...genAiDefaults, useGenAiPat: true, genAiPat: "ck-test", openaiApiKey: "", googleApiKey: "speech-key" };
  const connection = resolveGenAiConnection(common, "google-speech", "transcription");
  expect(connection).toMatchObject({ url: "https://speech.googleapis.com/v1/speech:recognize",
    headers: { "x-goog-api-key": "speech-key" }, cacheId: "" });
});

it("makes the transcription cache depend on the connection mode and gateway without the key", () => {
  const common = { ...genAiDefaults, genAiPat: "ck-test", openaiApiKey: "provider-key", googleApiKey: "" };
  const id = () => resolveGenAiConnection(common, "openai", "transcription").cacheId;
  const direct = id();
  common.useGenAiPat = true;
  common.genAiGatewayUrl = " https://gateway.example/// ";
  const first = id();
  common.genAiGatewayUrl = "https://gateway.example";
  common.genAiPat = "ck-replacement";
  expect(id()).toBe(first);
  common.genAiGatewayUrl = "https://gateway.example/team";
  const second = id();
  expect(new Set([direct, first, second]).size).toBe(3);
  common.useGenAiPat = false;
  expect(id()).toBe(direct);
});

it("redacts curl diagnostics without changing the outgoing request", () => {
  const log = jest.spyOn(SummarDebug, "log").mockImplementation(() => {});
  const req = { url: "https://api.example/?KEY=query-secret&x=kept", method: "POST",
    headers: { aUtHoRiZaTiOn: "Bearer ck-test", "X-Goog-Api-Key": "header-secret" } };
  try {
    SummarRequestUrl({ manifest: { version: "test" } } as any, req);
    expect(requestUrl).toHaveBeenCalledWith(req);
    expect(req.headers).toMatchObject({ aUtHoRiZaTiOn: "Bearer ck-test", "X-Goog-Api-Key": "header-secret" });
    const curl = log.mock.calls.at(-1)?.[1];
    expect(curl).toContain("KEY=[REDACTED]&x=kept");
    expect(curl).not.toMatch(/ck-test|query-secret|header-secret/);
  } finally {
    log.mockRestore();
  }
});
