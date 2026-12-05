import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { App } from "obsidian";
import { filterGeminiGatewayModels } from "../../src/gemini-model-filter";
import { PluginSettingsV2 } from "../../src/pluginsettingsv2";
import type { ModelCategory, ModelData } from "../../src/types";

jest.mock("../../src/globals", () => ({
  SummarDebug: { log: jest.fn(), error: jest.fn() }
}));
jest.mock("obsidian", () => ({ normalizePath: (path: string) => path }));

it("preserves Gemini text choices when loading and saving a gateway vault", async () => {
  const stored = {
    schemaVersion: "2.0.2",
    common: { geminiApiEndpoint: "https://gateway.example" },
    web: { webModel: "gemini-3.5-flash-lite" },
    pdf: { pdfModel: "gpt-4o" },
    recording: { sttModel: "gemini-2.5-flash", transcriptSummaryModel: "gemini-3.6-flash" },
    conversation: { conversationModel: "gemini-3.8-flash" },
    custom: { command: [{ model: "gemini-2.5-flash", text: "Translate" }] }
  };
  const adapter = {
    exists: jest.fn().mockResolvedValue(true),
    read: jest.fn().mockResolvedValue(JSON.stringify(stored)),
    mkdir: jest.fn(),
    write: jest.fn()
  };
  const app = { vault: { adapter } } as unknown as App;
  const settings = new PluginSettingsV2(app, "summar");

  await settings.loadSettings();
  expect(settings.web.webModel).toBe(stored.web.webModel);
  expect(settings.recording.transcriptSummaryModel).toBe(stored.recording.transcriptSummaryModel);
  await settings.saveSettings();

  const saved = JSON.parse(adapter.write.mock.calls[0][1]);
  expect(saved.web).toMatchObject(stored.web);
  expect(saved.pdf).toMatchObject(stored.pdf);
  expect(saved.recording).toMatchObject(stored.recording);
  expect(saved.conversation).toMatchObject(stored.conversation);
  expect(saved.custom.command[0]).toMatchObject(stored.custom.command[0]);

  settings.recording.sttModel = "gemini-3-flash-preview";
  await settings.saveSettings();
  const savedAfterSttChange = JSON.parse(adapter.write.mock.calls[1][1]);
  expect(savedAfterSttChange.recording.sttModel).toBe("gemini-2.5-flash");
});

const catalog: ModelData = JSON.parse(readFileSync(resolve(__dirname, "../../src/models.json"), "utf8"));

it.each<ModelCategory>(["webModel", "transcriptSummaryModel", "customModel"])(
  "exposes the configured gateway models in %s",
  (category) => {
    const { models, default: defaultModel } = catalog.model_list[category];
    const options = filterGeminiGatewayModels(category, models);
    expect(Object.keys(options).filter((id) => id.startsWith("gemini-"))).toHaveLength(9);
    expect(options["gemini-3.5-flash-lite"]).toBe("gemini-3.5-flash-lite");
    expect(options["gemini-2.5-flash"]).toBeUndefined();
    expect(options[defaultModel]).toBe(defaultModel);
    expect(models["gemini-3-flash-preview"]).toBeDefined();
  }
);

it("keeps the legacy gateway filter for transcription", () => {
  const models = { "gemini-2.5-flash": "Legacy", "gemini-3.5-flash-lite": "Current" };
  expect(filterGeminiGatewayModels("sttModel", models)).toEqual({ "gemini-2.5-flash": "Legacy" });
  expect(filterGeminiGatewayModels("webModel", models)).toEqual({ "gemini-3.5-flash-lite": "Current" });
});

it("keeps the PDF catalog OpenAI-only", () => {
  const { models } = catalog.model_list.pdfModel;
  expect(Object.keys(models).every((id) => id.startsWith("gpt-"))).toBe(true);
  expect(filterGeminiGatewayModels("pdfModel", models)).toEqual(models);
});
