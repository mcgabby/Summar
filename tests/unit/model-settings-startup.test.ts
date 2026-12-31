import type { App } from "obsidian";
import { PluginSettingsV2 } from "../../src/pluginsettingsv2";
import { initializeSettings } from "../../src/settings-startup";
import { isModelCatalog, migrateSttModel, migrateTextModels } from "../../src/model-selection";
import catalog from "../../src/models.json";
import promptCatalog from "../../src/prompts.json";
import { migrateSttPrompts } from "../../src/stt-prompt-migration";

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
  expect(settings.web).toMatchObject({ webModel: "gemini-3.5-flash", webPrompt: "Keep this prompt" });
  expect(settings.pdf.pdfModel).toBe("gpt-6-luna");
  expect(settings.recording).toMatchObject({ sttModel: "gemini-3-flash-preview", transcriptSummaryModel: "gemini-4-hydrogen" });
  expect(settings.conversation.conversationModel).toBe("gpt-6-luna");
  expect(settings.custom.command[0]).toMatchObject({ model: "gpt-6-luna", text: "Translate", prompt: "Translate", hotkey: "Mod+T" });
  expect(JSON.parse(vault.files.get(settingsPath)!)).toMatchObject({ web: settings.web, custom: settings.custom });
  await start();
  expect(vault.adapter.write).toHaveBeenCalledTimes(1);
  expect(legacy).not.toHaveBeenCalled();
});

it("leaves unauthenticated selections in place", async () => {
  const vault = makeVault(JSON.stringify({
    common: {},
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

});

it("persists V2 format conversion even without a model change", async () => {
  const vault = makeVault(JSON.stringify({ schemaVersion: "2.0.1", recording: { autoRecordOnZoomMeeting: true } }));
  const settings = vault.open();
  await initializeSettings(settings, jest.fn(), () => false, jest.fn());
  expect(vault.adapter.write).toHaveBeenCalledTimes(1);
  expect(JSON.parse(vault.files.get(settingsPath)!)).toMatchObject({
    schemaVersion: "2.0.3",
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

it("rejects an outdated catalog that would offer OpenAI transcription", () => {
  const sttModel = catalog.model_list.sttModel;
  expect(isModelCatalog({ model_list: { ...catalog.model_list, sttModel: {
    ...sttModel, models: { ...sttModel.models, "whisper-1": "Whisper" }
  } } })).toBe(false);
});

it("uses the migrated PAT for both text providers before the first save", async () => {
  const vault = makeVault(JSON.stringify({ schemaVersion: "2.0.2",
    common: { openaiApiEndpoint: "", openaiApiKey: "ck-test", googleApiKey: "" },
    web: { webModel: "gemini-2.5-flash" }, pdf: { pdfModel: "gpt-4o" } }));
  const settings = vault.open();
  await initializeSettings(settings, jest.fn(), () => migrateTextModels(settings, catalog), jest.fn());
  expect(vault.adapter.write).toHaveBeenCalledTimes(1);
  expect(JSON.parse(vault.files.get(settingsPath)!)).toMatchObject({
    web: { webModel: "gemini-3.5-flash" }, pdf: { pdfModel: "gpt-6-luna" }
  });
});


it.each(["whisper-1", "gpt-4o-mini-transcribe", "gpt-4o-transcribe", "gpt-transcribe", "gemini-2.5-flash", "gemini-3-flash-preview"])(
  "migrates %s once with or without credentials", async old => {
    for (const common of [{}, { openaiApiKey: "test", googleApiKey: "test" }]) {
      const vault = makeVault(JSON.stringify({ schemaVersion: "2.0.2", common,
        recording: { sttModel: old, sttPrompt: { [old]: "preserve" } } }));
      for (const settings of [vault.open(), vault.open()]) {
        await initializeSettings(settings, jest.fn(), () => {
          const changed = migrateSttModel(settings, catalog);
          return migrateSttPrompts(settings.recording, catalog, promptDefaults) || changed;
        }, jest.fn());
        expect(settings.recording.sttModel).toBe("gemini-3.8-flash");
        expect(settings.recording.sttPrompt).toEqual(old.startsWith("gemini-")
          ? { ...promptDefaults, [old]: "preserve", "gemini-3.8-flash": "preserve" } : promptDefaults);
      }
      expect(vault.adapter.write).toHaveBeenCalledTimes(1);
    }
  });

it("retains the selected V1 model's prompt and honors an existing target prompt", async () => {
  const vault = makeVault();
  const settings = vault.open();
  await settings.migrateFromV1({ googleApiKey: "test", sttModel: "gemini-2.5-flash", sttPrompt: "My meeting glossary" });
  settings.recording.sttPrompt["gemini-3.8-flash"] = "My target prompt";
  expect(migrateSttModel(settings, catalog)).toBe(true);
  expect(settings.recording.sttPrompt["gemini-2.5-flash"]).toBe("My meeting glossary");
  expect(settings.recording.sttPrompt["gemini-3.8-flash"]).toBe("My target prompt");
});

it("ships only Gemini STT choices and matching prompts in every locale", () => {
  const models = Object.keys(catalog.model_list.sttModel.models);
  expect(catalog.model_list.sttModel.default).toBe("gemini-3.8-flash");
  expect(models.every(model => model.startsWith("gemini-"))).toBe(true);
  for (const locale of Object.values(promptCatalog.default_prompts)) {
    expect(Object.keys(locale.sttPrompt).sort()).toEqual(models.sort());
  }
  const settings = makeVault().open();
  settings.recording.sttModel = "gemini-3.6-flash";
  expect(migrateSttModel(settings, catalog)).toBe(false);
  expect(settings.recording.sttModel).toBe("gemini-3.6-flash");
});

it("starts a new settings object without retired prompt keys", () => {
  expect(makeVault().open().recording.sttPrompt).toEqual({});
});

const promptDefaults: Record<string, string> = Object.fromEntries(
  Object.entries(promptCatalog.default_prompts.ko.sttPrompt).map(([id, lines]) => [id, lines.join("\n")])
);

const oldPreviewPrompt = "You are an expert in audio-to-text transcription.\n\n1. Accurately transcribe the provided audio content into text.\n2. You MUST output the transcription in SRT (SubRip Text) format only.\n3. Split each subtitle entry into segments of 2-3 seconds.\n4. Follow this strict SRT format for every output:\n   - ommit Sequential number\n   - Start time --> End time (in 00:00:00.000 --> 00:00:00.000 format)\n   - Text content\n   - Blank line (to separate from next entry)\n\n5. Include appropriate punctuation and paragraphing according to the language's grammar and context.\n6. Indicate non-verbal sounds, music, or sound effects in brackets, such as [noise], [music], [applause], etc.\n7. If multiple speakers are present, clearly indicate speaker changes (e.g., 'Speaker 1: Hello').\n\nYour response must contain ONLY the SRT format transcript with no additional explanation or text. ";

it("replaces the released Gemini default and drops all saved OpenAI prompts", () => {
  const settings = makeVault().open();
  const { recording } = settings;
  recording.sttModel = "gemini-3-flash-preview";
  recording.sttPrompt = { [recording.sttModel]: oldPreviewPrompt, "whisper-1": "old", "gpt-transcribe": "edited",
    "gpt-4o-transcribe": "long", "gpt-4o-mini-transcribe": "short", "local-stt": "local" };
  migrateSttModel(settings, catalog);
  migrateSttPrompts(recording, catalog, promptDefaults);
  expect(recording.sttPrompt).toEqual({ ...promptDefaults, "local-stt": "local" });
});

it("fills all active prompt keys on first installation and preserves later edits", () => {
  const { recording } = makeVault().open();
  expect(migrateSttPrompts(recording, catalog, promptDefaults)).toBe(true);
  expect(recording.sttPrompt).toEqual(promptDefaults);
  recording.sttPrompt["gemini-3.5-flash"] = "my subtitles";
  expect(migrateSttPrompts(recording, catalog, promptDefaults)).toBe(false);
});

it("resets a V1 prompt with no model and migrates a selected Gemini V1 prompt", async () => {
  for (const model of ["", "whisper-1", "gpt-4o-transcribe", "gemini-2.0-flash"]) {
    const settings = makeVault().open();
    await settings.migrateFromV1({ googleApiKey: "test", sttModel: model, sttPrompt: "mine" });
    migrateSttModel(settings, catalog);
    migrateSttPrompts(settings.recording, catalog, promptDefaults);
    expect(settings.recording.sttPrompt).toEqual({ ...promptDefaults, ...(model.startsWith("gemini-") ? { "gemini-3.8-flash": "mine", [model]: "mine" } : {}) });
  }
});

it("moves a recognized shared PAT in one write and retries from the original after a write failure", async () => {
  const gateway = "https://gateway.example";
  const original = JSON.stringify({ schemaVersion: "2.0.2", common: {
    openaiApiEndpoint: gateway + "/",
    openaiApiKey: "ck-fake", googleApiKey: "ck-fake"
  }, recording: { sttModel: "gpt-transcribe", sttPrompt: { "gpt-transcribe": "keep" } } });
  const vault = makeVault(original);
  vault.adapter.write.mockRejectedValueOnce(new Error("Write failed"));
  const start = async () => {
    const settings = vault.open();
    await initializeSettings(settings, jest.fn(), () => {
      const migrated = migrateSttModel(settings, catalog);
      return migrateSttPrompts(settings.recording, catalog, promptDefaults) || migrated;
    }, jest.fn());
    return settings;
  };
  await expect(start()).rejects.toThrow("Write failed");
  expect(vault.files.get(settingsPath)).toBe(original);
  const settings = await start();
  expect(settings.schemaVersion).toBe("2.0.3");
  expect(settings.common).toMatchObject({ useGenAiPat: true, genAiGatewayUrl: gateway + "/",
    genAiPat: "ck-fake", openaiApiKey: "", googleApiKey: "" });
  expect(settings.common).not.toHaveProperty("openaiApiEndpoint");
  expect(settings.recording.sttModel).toBe("gemini-3.8-flash");
  expect(settings.recording.sttPrompt).toEqual(promptDefaults);
  await start();
  expect(vault.adapter.write).toHaveBeenCalledTimes(2);
});

it.each([
  ["https://gateway.example", "ck-open", "public", "ck-open", "https://gateway.example", "", "public"],
  ["https://gateway.example/team", "ck-open", "ck-google", "ck-open", "https://gateway.example/team", "", ""],
  ["https://us.api.openai.com", "ck-open", "", "ck-open", "", "", ""],
  ["http://api.openai.com", "ck-open", "", "ck-open", "", "", ""],
  ["", "ck-open", "", "ck-open", "", "", ""],
  ["", "public", "ck-google", "ck-google", "", "public", ""],
  ["https://gateway.example/team", "", "ck-google", "ck-google", "", "", ""],
  ["https://gateway.example/team", "", "public", "", "", "", "public"],
  ["https://gateway.example", "other", "public", "", "", "", "public"],
  ["https://api.openai.com.example", "other", "", "", "", "", ""],
  ["http://api.openai.com", "other", "", "", "", "", ""],
  ["https://gateway.example", "other", "ck-google", "ck-google", "https://gateway.example/google", "", "", "https://gateway.example/google"],
  ["invalid", "other", "", "", "", "", ""],
  ["https://us.api.openai.com/v1", "public", "", "", "", "public", ""],
  ["https://api.openai.com", "public", "", "", "", "public", ""],
  ["", "public", "", "", "", "public", ""]
])("converts released settings: %s %s %s", async (openaiApiEndpoint, openaiApiKey, googleApiKey, genAiPat, genAiGatewayUrl, openKey, googleKey, geminiApiEndpoint = "") => {
  const common = { openaiApiEndpoint, openaiApiKey, googleApiKey, geminiApiEndpoint };
  for (const schemaVersion of ["V1", "2.0.0", "2.0.1", "2.0.2"]) {
    const vault = makeVault(schemaVersion === "V1" ? undefined : JSON.stringify({ schemaVersion, common }));
    for (const settings of [vault.open(), vault.open()]) {
      await initializeSettings(settings, async () => { await settings.migrateFromV1(common); return true; }, () => false, jest.fn());
      expect(settings.schemaVersion).toBe("2.0.3");
      expect(settings.common).toMatchObject({ useGenAiPat: !!genAiPat, genAiPat, genAiGatewayUrl,
        openaiApiKey: openKey, googleApiKey: googleKey });
      expect(settings.common).not.toHaveProperty("openaiApiEndpoint");
      expect(settings.common).not.toHaveProperty("geminiApiEndpoint");
    }
    expect(vault.adapter.write).toHaveBeenCalledTimes(1);
  }
});

it("keeps the loaded schema version for a future settings file", async () => {
  const vault = makeVault(JSON.stringify({ schemaVersion: "2.1.0", common: { genAiGatewayUrl: "unknown" } }));
  const settings = vault.open();
  await initializeSettings(settings, jest.fn(), () => false, jest.fn());
  expect(settings.schemaVersion).toBe("2.1.0");
  expect(settings.common.genAiGatewayUrl).toBe("unknown");
  expect(vault.adapter.write).not.toHaveBeenCalled();
});

it.each([undefined, "https://gateway.example"])("loads gateway %s without re-migrating 2.0.3", async genAiGatewayUrl => {
  const vault = makeVault(JSON.stringify({ schemaVersion: "2.0.3", common: {
    useGenAiPat: true, genAiPat: "ck-fake", genAiGatewayUrl, openaiApiKey: "hidden", extra: true } }));
  const settings = vault.open();
  await initializeSettings(settings, jest.fn(), () => false, jest.fn());
  expect(settings.common).toMatchObject({ genAiGatewayUrl: genAiGatewayUrl ?? "", geminiProject: "", useGenAiPat: true, genAiPat: "ck-fake", openaiApiKey: "hidden" });
  expect(vault.adapter.write).not.toHaveBeenCalled();
});
