import type { App } from "obsidian";
import { PluginSettingsV2 } from "../../src/pluginsettingsv2";
import { initializeSettings } from "../../src/settings-startup";
import { defaultTextModel, isModelCatalog, migrateTextModels } from "../../src/model-selection";
import catalog from "../../src/models.json";

jest.mock("../../src/globals", () => ({
  SummarDebug: { log: jest.fn(), error: jest.fn() }
}));
jest.mock("obsidian", () => ({ normalizePath: (path: string) => path }));

const settingsPath = "/.obsidian/plugins/summar/data-v2.json";

function makeVault(initial?: string) {
  const files = new Map<string, string>();
  if (initial !== undefined) files.set(settingsPath, initial);
  const adapter = {
    exists: jest.fn(async (path: string) => files.has(path)),
    read: jest.fn(async (path: string) => files.get(path)),
    mkdir: jest.fn(async () => {}),
    write: jest.fn(async (path: string, value: string) => { files.set(path, value); })
  };
  const app = { vault: { adapter } } as unknown as App;
  return { adapter, files, open: () => new PluginSettingsV2(app, "summar") };
}

it("protects an unreadable existing V2 file from later saves", async () => {
  const vault = makeVault("{");
  const settings = vault.open();
  await expect(settings.loadSettings()).rejects.toThrow();
  await expect(settings.saveSettings()).rejects.toThrow();
  expect(vault.adapter.write).not.toHaveBeenCalled();
  expect(vault.files.get(settingsPath)).toBe("{");
});

it("migrates public selections within the same provider and saves only once", async () => {
  const vault = makeVault(JSON.stringify({
    schemaVersion: "2.0.2",
    common: { openaiApiKey: "test", googleApiKey: "test", openaiApiEndpoint: "https://api.openai.com/" },
    web: { webModel: "gemini-2.5-flash", webPrompt: "Keep this prompt" },
    pdf: { pdfModel: "gpt-4o" },
    recording: { sttModel: "gemini-3-flash-preview", transcriptSummaryModel: "gemini-3.1-pro-preview" },
    conversation: { conversationModel: "gpt-4.1-mini" },
    custom: { command: [{ model: "o3-mini", text: "Translate", prompt: "Translate", hotkey: "Mod+T" }] }
  }));
  const legacy = jest.fn().mockResolvedValue(false);
  const backup = jest.fn();
  const start = async () => {
    const settings = vault.open();
    await initializeSettings(settings, legacy, () => migrateTextModels(settings, catalog), backup);
    return settings;
  };
  const settings = await start();
  expect(settings.web).toMatchObject({ webModel: "gemini-3.5-flash-lite", webPrompt: "Keep this prompt" });
  expect(settings.pdf.pdfModel).toBe("gpt-6-luna");
  expect(settings.recording).toMatchObject({ sttModel: "gemini-3-flash-preview", transcriptSummaryModel: "gemini-3.1-pro-preview" });
  expect(settings.conversation.conversationModel).toBe("gpt-6-luna");
  expect(settings.custom.command[0]).toMatchObject({ model: "gpt-6-luna", text: "Translate", prompt: "Translate", hotkey: "Mod+T" });
  expect(JSON.parse(vault.files.get(settingsPath)!)).toMatchObject({ web: settings.web, custom: settings.custom });
  await start();
  expect(vault.adapter.write).toHaveBeenCalledTimes(1);
  expect(legacy).not.toHaveBeenCalled();
});

it("leaves unsupported proxy and unauthenticated selections in place", async () => {
  const vault = makeVault(JSON.stringify({
    common: { googleApiKey: "test", geminiApiEndpoint: "https://gateway.example" },
    web: { webModel: "gemini-2.5-flash" },
    pdf: { pdfModel: "gemini-2.5-flash" },
    custom: { command: [{ model: "gpt-4o", text: "Translate" }] }
  }));
  const settings = vault.open();
  await initializeSettings(settings, jest.fn(), () => migrateTextModels(settings, catalog), jest.fn());
  expect(settings.web.webModel).toBe("gemini-2.5-flash");
  expect(settings.pdf.pdfModel).toBe("gemini-2.5-flash");
  expect(settings.custom.command[0].model).toBe("gpt-4o");
  expect(vault.adapter.write).not.toHaveBeenCalled();
  settings.common.openaiApiEndpoint = "https://openai-mirror.example";
  expect(defaultTextModel(catalog, "customModel", settings.common)).toBe("");
  settings.common.geminiApiEndpoint = "";
  expect(defaultTextModel(catalog, "customModel", settings.common)).toBe("gemini-3.5-flash-lite");
});

it("persists V2 format conversion even without a model change", async () => {
  const vault = makeVault(JSON.stringify({ schemaVersion: "2.0.1", recording: { autoRecordOnZoomMeeting: true } }));
  const settings = vault.open();
  await initializeSettings(settings, jest.fn(), () => false, jest.fn());
  expect(vault.adapter.write).toHaveBeenCalledTimes(1);
  expect(JSON.parse(vault.files.get(settingsPath)!)).toMatchObject({
    schemaVersion: "2.0.2",
    recording: { autoRecordOnVideoMeeting: true }
  });
});

it("does not repeat a V1 conversion when a valid V2 remains after backup fails", async () => {
  const vault = makeVault();
  const first = vault.open();
  const legacy = jest.fn(async () => {
    await first.migrateFromV1({ openaiApiKey: "test", webModel: "gpt-4o" });
    return true;
  });
  const backup = jest.fn().mockRejectedValue(new Error("Backup failed"));
  await expect(initializeSettings(first, legacy, () => migrateTextModels(first, catalog), backup)).rejects.toThrow("Backup failed");
  expect(vault.adapter.write).toHaveBeenCalledTimes(1);
  first.web.webModel = "gpt-5.2";
  await first.saveSettings();

  const second = vault.open();
  await initializeSettings(second, legacy, () => migrateTextModels(second, catalog), backup);
  expect(second.web.webModel).toBe("gpt-5.2");
  expect(legacy).toHaveBeenCalledTimes(1);
  expect(backup).toHaveBeenCalledTimes(1);
  expect(vault.adapter.write).toHaveBeenCalledTimes(2);
});

it("does not back up V1 after a failed V2 save", async () => {
  const vault = makeVault();
  vault.adapter.write.mockRejectedValueOnce(new Error("Write failed"));
  const settings = vault.open();
  const backup = jest.fn();
  await expect(initializeSettings(settings, async () => true, () => false, backup)).rejects.toThrow("Write failed");
  expect(backup).not.toHaveBeenCalled();
  expect(vault.files.has(settingsPath)).toBe(false);
});

it("rejects an incomplete catalog as a source for migration", () => {
  expect(isModelCatalog(catalog)).toBe(true);
  expect(isModelCatalog({ model_list: { webModel: catalog.model_list.webModel } })).toBe(false);
});
