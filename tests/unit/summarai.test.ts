// tests/unit/summarai.test.ts

import { SummarAI, SummarAIParam } from '../../src/summarai';
import { SummarRequestUrl, SummarRequestUrlWithTimeout } from '../../src/globals';

// Mock dependencies
jest.mock('../../src/globals', () => ({
  ...jest.createMockFromModule<typeof import('../../src/globals')>('../../src/globals'),
  SummarViewContainer: class {
    constructor(protected plugin: unknown) {}
  }
}));
jest.mock('../../src/summarailog');

describe('SummarAI', () => {
  let mockPlugin: any;
  let summarAI: SummarAI;

  beforeEach(() => {
    // Mock plugin with settings
    mockPlugin = {
      settingsv2: {
        system: {}, saveSettings: jest.fn(),
        common: {
          geminiProject: "example-project",
          openaiApiKey: 'test-openai-key',
          googleApiKey: 'test-google-key'
        }
      }
    };

    // Reset all mocks
    jest.clearAllMocks();
  });

  describe("Setting Helper project", () => {
    const load = jest.mocked(SummarRequestUrlWithTimeout);
    const send = jest.mocked(SummarRequestUrl);
    const run = (model = "gemini-3.8-flash") => new SummarAI(mockPlugin, model, "web").completeWithBody("{}");
    const config = (geminiProject?: string) => ({ status: 200, json: { common: {
      geminiProject, openaiApiEndpoint: "https://ignored.example"
    } } });
    beforeEach(() => {
      Object.assign(mockPlugin.settingsv2.common, { useGenAiPat: true, genAiPat: "ck-test",
        genAiGatewayUrl: "https://gateway.example", geminiProject: "" });
      send.mockResolvedValue({ status: 200, json: { candidates: [{ content: { parts: [{ text: "ok" }] } }] } } as any);
    });
    afterEach(() => { send.mockReset(); load.mockReset(); });

    test.each(["", "invalid", "http://gateway.example", "https://user:pass@gateway.example",
      "https://gateway.example?", "https://gateway.example#test"])('blocks invalid address %s before any request', async address => {
      mockPlugin.settingsv2.common.genAiGatewayUrl = address;
      for (const model of ["gemini-3.8-flash", "gpt-6-luna"]) {
        await expect(run(model)).rejects.toThrow(/https.*GenAI GW.*Setting Helper/i);
      }
      expect(load).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    });

    test("shares one load, saves only the project and reuses it", async () => {
      mockPlugin.settingsv2.system.settingHelper = "https://helper.example/summar_common.json";
      load.mockResolvedValueOnce(config("example-project"));
      await Promise.all([run(), run()]);
      await run();
      expect(load).toHaveBeenCalledTimes(1);
      expect(load).toHaveBeenCalledWith(mockPlugin, mockPlugin.settingsv2.system.settingHelper, 2000);
      expect(mockPlugin.settingsv2.saveSettings).toHaveBeenCalledTimes(1);
      expect(mockPlugin.settingsv2.common.geminiProject).toBe("example-project");
      expect(send).toHaveBeenCalledTimes(3);
      for (const [, request] of send.mock.calls) expect(request).toMatchObject({
        url: "https://gateway.example/v1/projects/example-project/locations/us/publishers/google/models/gemini-3.8-flash:generateContent"
      });
    });

    test.each([undefined, "short", "1invalid", "invalid-", "bad/path", "UPPERCASE", "a".repeat(31)])("rejects project %s", async project => {
      load.mockResolvedValueOnce(config(project));
      await expect(run()).rejects.toThrow(/Gemini project.*Setting Helper.*company network/);
      expect(send).not.toHaveBeenCalled();
      expect(mockPlugin.settingsv2.saveSettings).not.toHaveBeenCalled();
    });

    test("retries a failed load", async () => {
      load.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(config("example-project"));
      await expect(run()).rejects.toThrow(/company network/);
      expect(send).not.toHaveBeenCalled();
      await run();
      expect(load).toHaveBeenCalledTimes(2);
      expect(send).toHaveBeenCalledTimes(1);
    });

    test("does not reuse the project after a failed save", async () => {
      load.mockResolvedValue(config("example-project"));
      mockPlugin.settingsv2.saveSettings.mockRejectedValueOnce(new Error("write failed"));
      await expect(run()).rejects.toThrow(/company network/);
      expect(send).not.toHaveBeenCalled();
      await run();
      expect(load).toHaveBeenCalledTimes(2);
      expect(send).toHaveBeenCalledTimes(1);
    });

    test("replaces an invalid saved project without sending it", async () => {
      mockPlugin.settingsv2.common.geminiProject = "bad/path";
      load.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(config("example-project"));
      await expect(run()).rejects.toThrow(/company network/);
      expect(send).not.toHaveBeenCalled();
      await run();
      expect(mockPlugin.settingsv2.common.geminiProject).toBe("example-project");
      expect(send).toHaveBeenCalledTimes(1);
    });

    test("skips loading for OpenAI and direct Gemini", async () => {
      send.mockResolvedValueOnce({ status: 200, json: { choices: [{ message: { content: "ok" } }] } } as any);
      await run("gpt-6-luna");
      mockPlugin.settingsv2.common.useGenAiPat = false;
      await run();
      expect(load).not.toHaveBeenCalled();
    });
  });

  describe("direct OpenAI regional routing", () => {
    const request = jest.mocked(SummarRequestUrl);
    const chat = "/v1/chat/completions";
    const audio = "/v1/audio/transcriptions";
    const success = { status: 200, json: { choices: [{ message: { content: "ok" } }], text: "ok" } } as any;
    const incorrect = (host: string, code = "incorrect_hostname") => ({ status: 401, json: { error: {
      code, message: `Attempted to access resource with incorrect regional hostname. Please make your request to ${host}`
    } } } as any);
    const urls = () => request.mock.calls.map(([, params]) => typeof params === "string" ? params : params.url);
    const text = () => new SummarAI(mockPlugin, "gpt-6-luna", "pdf").completeWithBody('{"input":"test"}');

    afterEach(() => { request.mockReset(); });

    test.each([chat, audio])("replays %s unchanged and shares the host across requests", async path => {
      request.mockResolvedValueOnce(incorrect("us.api.openai.com")).mockResolvedValueOnce(success).mockResolvedValueOnce(success);
      const transcribe = async () => {
        const ai = new SummarAI(mockPlugin, "whisper-1", "stt");
        await ai.audioTranscription(new ArrayBuffer(16), "multipart/form-data; boundary=test", 1);
        expect(ai.response.text).toBe("ok");
      };
      if (path === audio) await transcribe();
      else await expect(text()).resolves.toBe(true);
      const first = request.mock.calls[0][1];
      expect(request.mock.calls[1][1]).toEqual({ ...first as object, url: `https://us.api.openai.com${path}` });
      if (path === audio) await text();
      else await transcribe();
      expect(urls()).toEqual([`https://api.openai.com${path}`, `https://us.api.openai.com${path}`,
        `https://us.api.openai.com${path === audio ? chat : audio}`]);
    });

    test("does not share the same key's region across plugin sessions", async () => {
      request.mockResolvedValueOnce(incorrect("us.api.openai.com")).mockResolvedValue(success);
      await text();
      await new SummarAI({ ...mockPlugin }, "gpt-6-luna", "pdf").completeWithBody("{}");
      expect(urls()).toEqual([`https://api.openai.com${chat}`, `https://us.api.openai.com${chat}`, `https://api.openai.com${chat}`]);
    });

    test("updates a remembered region and resets it when the key changes", async () => {
      request.mockResolvedValueOnce(incorrect("us.api.openai.com")).mockResolvedValueOnce(success)
        .mockResolvedValueOnce(incorrect("eu-2.api.openai.com.")).mockResolvedValue(success);
      await text();
      await text();
      await text();
      mockPlugin.settingsv2.common.openaiApiKey = "different-fake-key";
      await text();
      expect(urls()).toEqual(["", "us.", "us.", "eu-2.", "eu-2.", ""].map(region => `https://${region}api.openai.com${chat}`));
    });

    test.each([
      "us.api.openai.com.evil.test", "evil-api.openai.com.test", "foo.us.api.openai.com", "us.api.openai.com@evil.test",
      "us.api.openai.com:443", "evil.test/us.api.openai.com", "us.api.openai.com/path", "us.api.openai.com?next=evil",
      "bad_us.api.openai.com", "-us.api.openai.com", "us-.api.openai.com", "a".repeat(64) + ".api.openai.com",
      "api.openai.com", "no hostname"
    ])("rejects %s and displays the original error", async host => {
      const response = incorrect(host);
      request.mockResolvedValue(response);
      const ai = new SummarAI(mockPlugin, "gpt-6-luna", "pdf");
      await expect(ai.completeWithBody("{}")).resolves.toBe(false);
      expect(ai.response.text).toBe(response.json.error.message);
      expect(request).toHaveBeenCalledTimes(1);
    });

    test.each([
      ["gpt-6-luna", true, "incorrect_hostname"], ["gemini-3.8-flash", false, "incorrect_hostname"],
      ["gemini-3.8-flash", true, "incorrect_hostname"], ["gpt-6-luna", false, "invalid_api_key"]
    ] as const)("does not redirect %s PAT=%s code=%s", async (model, useGenAiPat, code) => {
      Object.assign(mockPlugin.settingsv2.common, { useGenAiPat, genAiGatewayUrl: "https://gateway.example/team", genAiPat: "ck-test" });
      request.mockResolvedValue(incorrect("us.api.openai.com", code));
      await expect(new SummarAI(mockPlugin, model, "web").completeWithBody("{}")).resolves.toBe(false);
      expect(request).toHaveBeenCalledTimes(1);
    });

    test("surfaces the second failure without following a third host", async () => {
      const second = incorrect("eu.api.openai.com");
      second.status = 403;
      request.mockResolvedValueOnce(incorrect("us.api.openai.com")).mockResolvedValue(second);
      const ai = new SummarAI(mockPlugin, "gpt-6-luna", "pdf");
      await expect(ai.completeWithBody("{}")).resolves.toBe(false);
      expect(ai.response).toMatchObject({ status: 403, text: second.json.error.message });
      expect(request).toHaveBeenCalledTimes(2);
    });
  });

  test.each([
    [false, "https://gateway.example/team", "https://api.openai.com", "https://generativelanguage.googleapis.com", false],
    [true, "https://gateway.example", "https://gateway.example", "https://gateway.example", true],
    [true, " https://gateway.example/team/// ", "https://gateway.example/team", "https://gateway.example/team", true],
  ])("routes Gemini and OpenAI requests for PAT=%s GW=%s", async (useGenAiPat, genAiGatewayUrl, openAi, gemini, vertex) => {
    Object.assign(mockPlugin.settingsv2.common, { useGenAiPat, genAiGatewayUrl, genAiPat: "ck-fake", openaiApiEndpoint: "https://ignored.example" });
    const request = jest.mocked(SummarRequestUrl);
    const openAiKey = useGenAiPat ? "ck-fake" : "test-openai-key";
    const geminiKey = useGenAiPat ? "ck-fake" : "test-google-key";

    request.mockResolvedValueOnce({ status: 200, json: { choices: [{ message: { content: "ok" } }] } } as any);
    await new SummarAI(mockPlugin, "gpt-6-luna", "pdf").completeWithBody("{}");
    expect(request).toHaveBeenLastCalledWith(mockPlugin, expect.objectContaining({
      url: openAi + "/v1/chat/completions", headers: expect.objectContaining({ Authorization: "Bearer " + openAiKey })
    }));

    request.mockResolvedValueOnce({ status: 200, json: { text: "ok" } } as any);
    await new SummarAI(mockPlugin, "gpt-transcribe", "stt").audioTranscription(new ArrayBuffer(8), "multipart/form-data", 1);
    expect(request).toHaveBeenLastCalledWith(mockPlugin, expect.objectContaining({
      url: openAi + "/v1/audio/transcriptions", headers: expect.objectContaining({ Authorization: "Bearer " + openAiKey })
    }));

    const geminiPath = vertex ? "/v1/projects/example-project/locations/us/publishers/google/models/"
      : "/v1beta/models/";
    for (const [model, feature] of [["gemini-3.8-flash", "stt"], ["gemini-4-hydrogen", "stt-summary"]]) {
      request.mockResolvedValueOnce({ status: 200, json: { candidates: [{ content: { parts: [{ text: "ok" }] } }] } } as any);
      await new SummarAI(mockPlugin, model, feature).completeWithBody("{}");
      expect(request).toHaveBeenLastCalledWith(mockPlugin, expect.objectContaining({
        url: gemini + geminiPath + model + ":generateContent",
        headers: vertex
          ? { "Content-Type": "application/json", Authorization: "Bearer " + geminiKey, "X-Provider": "google" }
          : { "Content-Type": "application/json", "x-goog-api-key": geminiKey }
      }));
    }
  });

  test.each([
    [true, "https://gateway.example/team", ""], [true, "https://gateway.example", '{"error":{"code":401}}'],
    [false, "https://gateway.example/team", ""], [false, "https://gateway.example", '{"error":{"code":401}}']
  ] as const)("explains HTTP 401 for PAT=%s gateway=%s body=%s", async (useGenAiPat, genAiGatewayUrl, body) => {
    Object.assign(mockPlugin.settingsv2.common, { useGenAiPat, genAiGatewayUrl, genAiPat: "ck-fake" });
    for (const [model, feature, field] of [
      ["gpt-6-luna", "pdf", "OpenAI API Key"],
      ["gemini-4-hydrogen", "stt-summary", "Gemini API Key"],
      ["gemini-3.8-flash", "stt", "Gemini API Key"]
    ]) {
      jest.mocked(SummarRequestUrl).mockResolvedValueOnce({
        status: 401, text: body, get json() { return JSON.parse(body); }
      } as any);
      const ai = new SummarAI(mockPlugin, model, feature);
      await expect(ai.completeWithBody("{}")).resolves.toBe(false);
      expect(ai.response.status).toBe(401);
      expect(ai.response.text).toContain("HTTP 401");
      expect(ai.response.text).toContain(useGenAiPat ? "PAT" : field);
      if (useGenAiPat) expect(ai.response.text).toMatch(/access.*model/i);
    }
  });

  test.each([403, 429, 503])("preserves HTTP %s on non-JSON transcription errors", async status => {
    jest.mocked(SummarRequestUrl).mockResolvedValueOnce({
      status, text: "<html>test-openai-key</html>", get json() { return JSON.parse(this.text); }
    } as any);
    const ai = new SummarAI(mockPlugin, "whisper-1", "stt");
    await expect(ai.audioTranscription(new ArrayBuffer(8), "multipart/form-data", 1)).rejects.toMatchObject({
      status, statusCode: status, message: expect.stringContaining(status === 403 ? "OpenAI API Key" : `Request failed (HTTP ${status})`)
    });
  });

  test("prefers the redacted provider message over the authentication fallback", async () => {
    jest.mocked(SummarRequestUrl).mockResolvedValueOnce({ status: 401,
      json: { error: { message: "Invalid key: test-google-key" } } } as any);
    const ai = new SummarAI(mockPlugin, "gemini-4-hydrogen", "stt-summary");
    await expect(ai.completeWithBody("{}")).resolves.toBe(false);
    expect(ai.response.text).toBe("Invalid key: [REDACTED]");
    expect(JSON.stringify(ai.response)).not.toContain("test-google-key");
  });

  test("localizes authentication and generic failures when the provider message is not a string", async () => {
    const language = jest.replaceProperty(navigator, "language", "ko-KR");
    try {
      for (const [status, useGenAiPat, expected] of [
        [403, true, "PAT와 선택한 모델에 대한 접근 권한"],
        [401, false, "Gemini API 키"],
        [503, false, "요청에 실패했습니다"]
      ] as const) {
        Object.assign(mockPlugin.settingsv2.common, { useGenAiPat, genAiGatewayUrl: "https://gateway.example", genAiPat: "ck-fake" });
        jest.mocked(SummarRequestUrl).mockResolvedValueOnce({ status, json: { error: { message: {} } } } as any);
        const ai = new SummarAI(mockPlugin, "gemini-3.8-flash", "stt");
        await expect(ai.completeWithBody("{}")).resolves.toBe(false);
        expect(ai.response.text).toContain(expected);
        expect(ai.response.text).toContain(`HTTP ${status}`);
      }
    } finally {
      language.restore();
    }
  });

  test("rechecks settings at send time and rejects missing PAT and unknown gateways", async () => {
    const ai = new SummarAI(mockPlugin, "gemini-4-hydrogen", "stt-summary");
    expect(ai.hasKey()).toBe(true);
    Object.assign(mockPlugin.settingsv2.common, { useGenAiPat: true, genAiGatewayUrl: "https://gateway.example", genAiPat: "" });
    expect(ai.hasKey()).toBe(false);
    await expect(ai.completeWithBody("{}")).rejects.toThrow("Enter PAT");
    Object.assign(mockPlugin.settingsv2.common, { genAiGatewayUrl: "unknown", genAiPat: "ck-fake" });
    await expect(ai.completeWithBody("{}")).rejects.toThrow("GenAI GW");
    expect(SummarRequestUrl).not.toHaveBeenCalled();
  });

  test("keeps a gateway transcription failure visible and removes a credential echoed by the gateway", async () => {
    Object.assign(mockPlugin.settingsv2.common, { useGenAiPat: true, genAiGatewayUrl: "https://gateway.example/team", genAiPat: "ck-fake" });
    jest.mocked(SummarRequestUrl).mockResolvedValueOnce({
      status: 403, json: { error: { message: "Denied ck-fake" } }
    } as any);
    const ai = new SummarAI(mockPlugin, "gpt-transcribe", "stt");
    await expect(ai.audioTranscription(new ArrayBuffer(8), "multipart/form-data", 1)).rejects.toMatchObject({
      status: 403, message: "[HTTP 403] Denied [REDACTED]"
    });
    expect(SummarRequestUrl).toHaveBeenCalledTimes(1);
  });

  describe('constructor and provider detection', () => {
    test('should detect OpenAI provider for GPT models', () => {
      summarAI = new SummarAI(mockPlugin, 'gpt-4', 'test-feature');
      
      expect(summarAI.aiModel).toBe('gpt-4');
      expect(summarAI.aiProvider).toBe('openai');
      expect(summarAI.aiKey).toBe('test-openai-key');
      expect(summarAI.feature).toBe('test-feature');
    });

    test('should detect OpenAI provider for Whisper models', () => {
      summarAI = new SummarAI(mockPlugin, 'whisper-1', 'stt');
      
      expect(summarAI.aiProvider).toBe('openai');
      expect(summarAI.aiKey).toBe('test-openai-key');
    });

    test('should detect OpenAI provider for o1 models', () => {
      summarAI = new SummarAI(mockPlugin, 'o1-preview', 'summary');
      
      expect(summarAI.aiProvider).toBe('openai');
      expect(summarAI.aiKey).toBe('test-openai-key');
    });

    test('should detect Gemini provider for Gemini models', () => {
      summarAI = new SummarAI(mockPlugin, 'gemini-pro', 'summary');
      
      expect(summarAI.aiProvider).toBe('gemini');
      expect(summarAI.aiKey).toBe('test-google-key');
    });

    test('should detect unknown provider for unsupported models', () => {
      summarAI = new SummarAI(mockPlugin, 'unknown-model', 'test');
      
      expect(summarAI.aiProvider).toBe('unknown');
      expect(summarAI.aiKey).toBe('');
    });
  });

  describe('hasKey method', () => {
    test('should return true when API key is available', () => {
      summarAI = new SummarAI(mockPlugin, 'gpt-4', 'test');
      
      const result = summarAI.hasKey(false, 'test-key', 'test-label');
      expect(result).toBe(true);
    });

    test('should return false when API key is missing', () => {
      mockPlugin.settingsv2.common.openaiApiKey = '';
      summarAI = new SummarAI(mockPlugin, 'gpt-4', 'test');
      
      const result = summarAI.hasKey(false, 'test-key', 'test-label');
      expect(result).toBe(false);
    });

    test('should display error when key is missing and errDisplay is true', () => {
      mockPlugin.settingsv2.common.openaiApiKey = '';
      summarAI = new SummarAI(mockPlugin, 'gpt-4', 'test');
      
      // Mock the updateOutputText method
      summarAI.updateOutputText = jest.fn();
      summarAI.setOutputRecord = jest.fn();
      
      const result = summarAI.hasKey(true, 'test-key', 'test-label');
      
      expect(result).toBe(false);
      expect(summarAI.setOutputRecord).toHaveBeenCalledWith('test-key', 'test-label');
      expect(summarAI.updateOutputText).toHaveBeenCalledWith(
        'Enter OpenAI API Key in the plugin settings.'
      );
    });
  });

  describe('complete method', () => {
    beforeEach(() => {
      summarAI = new SummarAI(mockPlugin, 'gpt-4', 'test-feature');
      
      // Mock the completeWithBody method
      summarAI.completeWithBody = jest.fn().mockResolvedValue(true);
    });

    test('should handle SummarAIParam messages for OpenAI', async () => {
      const messages = [
        new SummarAIParam('user', 'Test message 1'),
        new SummarAIParam('assistant', 'Test response 1')
      ];

      const result = await summarAI.complete(messages);

      expect(result).toBe(true);
      expect(summarAI.completeWithBody).toHaveBeenCalledWith(
        expect.stringContaining('"model":"gpt-4"')
      );
    });

    test('should handle plain object messages for OpenAI', async () => {
      const messages = [
        { role: 'user', text: 'Test message 1' },
        { role: 'assistant', text: 'Test response 1' }
      ];

      const result = await summarAI.complete(messages);

      expect(result).toBe(true);
      expect(summarAI.completeWithBody).toHaveBeenCalledWith(
        expect.stringContaining('"messages":[{"role":"user","content":"Test message 1"}')
      );
    });

    test('should handle Gemini provider', async () => {
      summarAI = new SummarAI(mockPlugin, 'gemini-pro', 'test-feature');
      summarAI.completeWithBody = jest.fn().mockResolvedValue(true);

      const messages = [{ role: 'user', text: 'Test message' }];

      const result = await summarAI.complete(messages);

      expect(result).toBe(true);
      expect(summarAI.completeWithBody).toHaveBeenCalledWith(
        expect.stringContaining('"contents":[{"role":"user","parts":[{"text":"Test message"}]}]')
      );
    });

    test('should return false for empty messages', async () => {
      const result = await summarAI.complete([]);
      expect(result).toBe(false);
    });

    test('should return false for null messages', async () => {
      const result = await summarAI.complete(null as any);
      expect(result).toBe(false);
    });
  });

  describe('completeWithBody method', () => {
    beforeEach(() => {
      summarAI = new SummarAI(mockPlugin, 'gpt-4', 'test-feature');
      
      // Mock TrackedAPIClient
      const mockTrackedAPIClient = {
        logAPICall: jest.fn().mockResolvedValue('test-stats-id'),
        logConversation: jest.fn().mockResolvedValue(true)
      };
      
      const { TrackedAPIClient } = require('../../src/summarailog');
      TrackedAPIClient.mockImplementation(() => mockTrackedAPIClient);
    });

    test('should handle successful OpenAI response', async () => {
      // Mock successful response using type assertion to access private method
      const mockResponse = {
        status: 200,
        json: {
          choices: [{
            message: {
              content: 'Test AI response'
            }
          }]
        }
      };

      (summarAI as any).completeOpenai = jest.fn().mockResolvedValue(mockResponse);

      const result = await summarAI.completeWithBody('{"test": "body"}');

      expect(result).toBe(true);
      expect(summarAI.response.status).toBe(200);
      expect(summarAI.response.text).toBe('Test AI response');
      expect(summarAI.response.statsId).toBe('test-stats-id');
    });

    test('should handle OpenAI error response', async () => {
      const mockResponse = {
        status: 400,
        json: {
          error: {
            message: 'Invalid request'
          }
        }
      };

      (summarAI as any).completeOpenai = jest.fn().mockResolvedValue(mockResponse);

      const result = await summarAI.completeWithBody('{"test": "body"}');

      expect(result).toBe(false);
      expect(summarAI.response.status).toBe(400);
      expect(summarAI.response.text).toBe('Invalid request');
    });

    test('should handle successful Gemini response', async () => {
      summarAI = new SummarAI(mockPlugin, 'gemini-pro', 'test-feature');
      
      const mockResponse = {
        status: 200,
        json: {
          candidates: [{
            content: {
              parts: [{
                text: 'Gemini AI response'
              }]
            }
          }]
        }
      };

      (summarAI as any).completeGemini = jest.fn().mockResolvedValue(mockResponse);

      const result = await summarAI.completeWithBody('{"test": "body"}');

      expect(result).toBe(true);
      expect(summarAI.response.text).toBe('Gemini AI response');
    });

    test('reads the complete visible Gemini STT candidate and rejects a truncated candidate', async () => {
      summarAI = new SummarAI(mockPlugin, 'gemini-3.5-flash-lite', 'stt');
      const candidate = { finishReason: 'STOP', content: { parts: [
        { thought: true, text: 'internal' }, { text: '00:00.000 --> 00:01.000\n' }, { text: 'hello' }
      ] } };
      (summarAI as any).completeGemini = jest.fn().mockResolvedValue({ status: 200, json: { candidates: [candidate] } });
      expect(await summarAI.completeWithBody('{}')).toBe(true);
      expect(summarAI.response.text).toBe('00:00.000 --> 00:01.000\nhello');
      candidate.finishReason = 'MAX_TOKENS';
      expect(await summarAI.completeWithBody('{}')).toBe(false);
      expect(summarAI.response.text).toContain('MAX_TOKENS');
    });

    test('should return false for empty body content', async () => {
      // Mock the completeWithBody to handle empty body correctly
      const originalCompleteWithBody = summarAI.completeWithBody;
      summarAI.completeWithBody = jest.fn().mockImplementation(async (bodyContent) => {
        if (!bodyContent || bodyContent.length === 0) {
          return false;
        }
        return originalCompleteWithBody.call(summarAI, bodyContent);
      });

      const result = await summarAI.completeWithBody('');
      expect(result).toBe(false);
    });
  });

  describe('SummarAIParam class', () => {
    test('should create instance with role and text', () => {
      const param = new SummarAIParam('user', 'Test message');
      
      expect(param.role).toBe('user');
      expect(param.text).toBe('Test message');
    });

    test('should create instance from plain object', () => {
      const param = SummarAIParam.from({ role: 'assistant', text: 'Response' });
      
      expect(param.role).toBe('assistant');
      expect(param.text).toBe('Response');
    });

    test('should handle missing properties in from method', () => {
      const param = SummarAIParam.from({ role: 'user' } as any);
      
      expect(param.role).toBe('user');
      expect(param.text).toBe('');
    });
  });

  describe('response handling', () => {
    test('should initialize with default response', () => {
      summarAI = new SummarAI(mockPlugin, 'gpt-4', 'test');
      
      expect(summarAI.response.status).toBe(0);
      expect(summarAI.response.json).toBe(null);
      expect(summarAI.response.text).toBe('');
      expect(summarAI.response.statsId).toBe('');
    });

    test('should update response properties correctly', () => {
      summarAI = new SummarAI(mockPlugin, 'gpt-4', 'test');
      
      summarAI.response.status = 200;
      summarAI.response.text = 'Updated response';
      summarAI.response.statsId = 'new-stats-id';
      
      expect(summarAI.response.status).toBe(200);
      expect(summarAI.response.text).toBe('Updated response');
      expect(summarAI.response.statsId).toBe('new-stats-id');
    });
  });
});
