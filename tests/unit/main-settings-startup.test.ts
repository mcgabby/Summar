import type { App, PluginManifest } from "obsidian";
import SummarPlugin from "../../src/main";
import { AudioHandler } from "../../src/audiohandler";
import * as globals from "../../src/globals";
import { PluginSettingsV2 } from "../../src/pluginsettingsv2";
import models from "../../src/models.json";
import prompts from "../../src/prompts.json";

jest.mock("obsidian", () => ({
  ...jest.requireActual("../__mocks__/obsidian.js"),
  Plugin: class { constructor(public app: App) {} },
  normalizePath: (path: string) => path
}));
jest.mock("../../src/view/SummarView", () => ({}));
jest.mock("../../src/summarsettingtab", () => ({}));

const directory = "/.obsidian/plugins/summar";
const target = "gemini-3.8-flash";
const common = { openaiApiEndpoint: "https://gateway.example", openaiApiKey: "ck-fake", googleApiKey: "public-fake" };

it("reports a missing project before reading a stopped recording", async () => {
  const readBinary = jest.fn();
  const adapter = { list: async () => ({ files: ["meeting.wav"] }), readBinary };
  const app = { vault: { adapter } } as unknown as App;
  const plugin = new SummarPlugin(app, { id: "summar" } as PluginManifest);
  Object.assign(plugin, {
    recordingManager: { getRecorderState: () => "recording", stopRecording: async () => "Meeting" },
    calendarHandler: { stopGoogleMeetWatcher: jest.fn() },
    settingsv2: new PluginSettingsV2(app, "summar"), audioHandler: new AudioHandler(plugin)
  });
  plugin.settingsv2.recording.sttModel = target;
  Object.assign(plugin.settingsv2.common, { useGenAiPat: true, genAiPat: "ck-test", genAiGatewayUrl: "https://gateway.example" });
  const load = jest.spyOn(globals, "SummarRequestUrlWithTimeout").mockRejectedValue(new Error("offline"));
  const notice = jest.spyOn(globals.SummarDebug, "Notice").mockReturnValue(null);
  const log = jest.spyOn(globals.SummarDebug, "error").mockImplementation(() => {});
  try {
    await plugin.toggleRecording();
    expect(readBinary).not.toHaveBeenCalled();
    expect(notice).toHaveBeenCalledWith(0, expect.stringContaining("company network"));
  } finally {
    load.mockRestore();
    notice.mockRestore();
    log.mockRestore();
  }
});

function startupFixture(files: Record<string, unknown>) {
  const disk = new Map(Object.entries(files).map(([name, value]) => [`${directory}/${name}`, JSON.stringify(value)]));
  const adapter = {
    exists: async (path: string) => disk.has(path),
    read: async (path: string) => disk.get(path),
    mkdir: jest.fn(),
    write: jest.fn(async (path: string, data: string) => { disk.set(path, data); }),
    rename: jest.fn(async (from: string, to: string) => { disk.set(to, disk.get(from)!); disk.delete(from); })
  };
  const app = { vault: { adapter } } as unknown as App;
  const start = async () => {
    const plugin = new SummarPlugin(app, { id: "summar" } as PluginManifest);
    Object.assign(plugin, {
      PLUGIN_DIR: directory, PLUGIN_SETTINGS: `${directory}/data.json`, PLUGIN_MODELS: `${directory}/models.json`,
      PLUGIN_PROMPTS: `${directory}/prompts.json`, PLUGIN_MODELPRICING: `${directory}/model-pricing.json`,
      settingsv2: new PluginSettingsV2(app, "summar")
    });
    await plugin.loadSettingsFromFile();
    return plugin.settingsv2;
  };
  return { start, adapter };
}

const releasedText = { default: "gpt-4.1-mini", models: { "gpt-4.1-mini": "gpt-4.1-mini" } };
const releasedModels = { model_list: {
  webModel: releasedText, customModel: releasedText, transcriptSummaryModel: releasedText,
  pdfModel: { default: "gpt-4o", models: { "gpt-4o": "gpt-4o" } },
  sttModel: { default: "whisper-1", models: { "whisper-1": "whisper-1", "gemini-2.5-flash": "gemini-2.5-flash" } }
} };
const releasedPrompts = { default_prompts: { ko: {
  webPrompt: ["다음의 Wiki컨텐츠를 읽고 의미를 놓치지 않는 수준의 내용의 한국어로 정리해줘."],
  pdfPrompt: ["이 대화는 여러 PDF 페이지를 포함합니다. 각 페이지를 인식하여 마크다운 형식으로 변환하세요."],
  transcriptSummaryPrompt: ["### 명령"], refineSummaryPrompt: ["회의의 내용을 녹음해서 텍스트로 변환 후 회의록을 작성했습니다."],
  sttPrompt: { "gpt-4o-transcribe": [""], "gemini-2.5-flash": ["You are an expert in audio-to-text transcription."] }
} } };

it.each(["V1", "2.0.2"])("runs real startup twice for %s with one migration write", async version => {
  const fixture = startupFixture(version === "V1" ? {
    "data.json": { settingsSchemaVersion: "1.0.1", ...common, sttModel: "gpt-4o-transcribe", sttPrompt: "discard" },
    "models.json": models, "prompts.json": prompts
  } : {
    "data-v2.json": { schemaVersion: version, common, recording: { sttModel: "whisper-1" } },
    "models.json": releasedModels, "prompts.json": releasedPrompts
  });
  for (const run of [1, 2]) {
    const settings = await fixture.start();
    expect(settings.schemaVersion).toBe("2.0.3");
    expect(settings.common).toMatchObject({ useGenAiPat: true, genAiGatewayUrl: "https://gateway.example", genAiPat: "ck-fake",
      openaiApiKey: "", googleApiKey: "public-fake" });
    expect(Object.keys(settings.common).filter(key => key.endsWith("ApiEndpoint"))).toEqual([]);
    expect(settings.recording.sttModel).toBe(target);
    expect(settings.recording.sttPrompt[target]).toBe(prompts.default_prompts.ko.sttPrompt[target].join("\n"));
    expect(settings.recording.sttPrompt).not.toHaveProperty("gpt-4o-transcribe");
    expect(fixture.adapter.write).toHaveBeenCalledTimes(run === 1 ? 1 : 0);
    fixture.adapter.write.mockClear();
  }
  expect(fixture.adapter.rename).toHaveBeenCalledTimes(version === "V1" ? 1 : 0);
});

it("keeps an explicitly empty target even while replacing a retired selection", async () => {
  const fixture = startupFixture({ "models.json": models, "prompts.json": prompts, "data-v2.json": {
    schemaVersion: "2.0.2", recording: { sttModel: "gemini-2.5-flash", sttPrompt: { "gemini-2.5-flash": "custom", [target]: "" } }
  } });
  const settings = await fixture.start();
  expect(settings.recording.sttModel).toBe(target);
  expect(settings.recording.sttPrompt[target]).toBe("");
});

it("does not restore a retired prompt after the user clears the active one", async () => {
  const fixture = startupFixture({ "models.json": models, "prompts.json": prompts, "data-v2.json": {
    schemaVersion: "2.0.2", recording: { sttModel: "gemini-2.5-flash", sttPrompt: { "gemini-2.5-flash": "custom" } }
  } });
  const settings = await fixture.start();
  expect(settings.recording.sttPrompt[target]).toBe("custom");
  settings.recording.sttPrompt[target] = "";
  await settings.saveSettings();
  fixture.adapter.write.mockClear();
  expect((await fixture.start()).recording.sttPrompt[target]).toBe("");
  expect(fixture.adapter.write).not.toHaveBeenCalled();
});

it.each([
  ["2.0.0", "gemini-2.0-flash", "my prompt"], ["2.0.2", "gemini-2.0-flash", "my prompt"], ["2.0.0", "gpt-4o-transcribe", undefined]
])("reads the single prompt string saved by early %s files for %s", async (schemaVersion, sttModel, kept) => {
  const fixture = startupFixture({ "models.json": models, "prompts.json": prompts, "data-v2.json": {
    schemaVersion, recording: { sttModel, sttPrompt: "my prompt" }
  } });
  const { recording } = await fixture.start();
  expect(recording.sttModel).toBe(target);
  expect(recording.sttPrompt[target]).toBe(kept ?? prompts.default_prompts.ko.sttPrompt[target].join("\n"));
  expect(Object.values(recording.sttPrompt).filter(prompt => prompt === "my prompt").length > 0).toBe(!!kept);
  fixture.adapter.write.mockClear();
  await fixture.start();
  expect(fixture.adapter.write).not.toHaveBeenCalled();
});
