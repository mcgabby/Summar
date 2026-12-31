import type { App } from "obsidian";
import type SummarPlugin from "../../src/main";
import { PluginSettingsV2 } from "../../src/pluginsettingsv2";
import { PluginUpdater } from "../../src/pluginupdater";
import { SummarRequestUrl } from "../../src/globals";
import { initializeSettings } from "../../src/settings-startup";

jest.mock("../../src/globals", () => ({
  SummarDebug: { log: jest.fn(), error: jest.fn(), Notice: jest.fn() },
  SummarRequestUrl: jest.fn(),
  SummarRequestUrlWithTimeout: (...args: unknown[]) => jest.requireMock("../../src/globals").SummarRequestUrl(...args)
}));
jest.mock("obsidian", () => ({ normalizePath: (path: string) => path }));

const production = "https://github.com/mcgabby/Summar/releases/latest/download";
const mirror = "http://127.0.0.1:8765/test/releases";
const request = SummarRequestUrl as jest.Mock;

async function openPlugin(configured?: string | null, localVersion = "1.0.0") {
  const settingsJson = (updateBaseUrl: unknown, schemaVersion = "2.0.2") =>
    JSON.stringify({ schemaVersion, system: { updateBaseUrl, debugLevel: 2 } });
  let savedSettings = settingsJson(configured);
  const adapter = {
    exists: jest.fn().mockResolvedValue(true),
    read: jest.fn((path: string) => Promise.resolve(
      path.endsWith("data-v2.json") ? savedSettings : JSON.stringify({ version: localVersion })
    )),
    mkdir: jest.fn().mockResolvedValue(undefined),
    write: jest.fn(async (_path: string, json: string) => { savedSettings = json; })
  };
  const app = { vault: { adapter } } as unknown as App;
  const settingsv2 = new PluginSettingsV2(app, "summar");
  await settingsv2.loadSettings();
  const plugin = { app, settingsv2, PLUGIN_DIR: "summar", PLUGIN_ID: "summar", PLUGIN_MANIFEST: "summar/manifest.json" };
  return {
    updater: new PluginUpdater(plugin as SummarPlugin),
    settingsv2,
    adapter,
    editSettings: (value: unknown, schemaVersion?: string) => { savedSettings = settingsJson(value, schemaVersion); },
    replaceSettings: (raw: string) => { savedSettings = raw; },
    readSavedSystem: () => JSON.parse(savedSettings).system
  };
}

function requestedUrls(): string[] {
  return request.mock.calls.map(([, param]) => typeof param === "string" ? param : param.url);
}

beforeEach(() => request.mockReset());

it.each([
  [undefined, production],
  [null, production],
  ["", production],
  ["   ", production],
  ["///", production],
  [mirror, mirror],
  [`  ${mirror}/  `, mirror]
])("checks and downloads from the source saved in the vault (%p)", async (configured, expected) => {
  const { updater, adapter } = await openPlugin(configured);
  request.mockResolvedValueOnce({ status: 200, text: '{"version":"2.0.0"}' })
    .mockRejectedValueOnce(new Error("Stop after observing the ZIP request"));
  await updater.updatePluginIfNeeded();
  expect(requestedUrls()).toEqual([`${expected}/manifest.json`, `${expected}/summar.zip`]);
  expect(adapter.write).not.toHaveBeenCalled();
});

it.each([
  { status: 404, text: '{"version":"2.0.0"}' },
  { status: 200, text: '<html>Sign in</html>' },
  { status: 200, text: 'null' },
  { status: 200, text: '{"version":42}' },
  { status: 200, text: '{"version":"latest"}' },
  { status: 200, text: '{}' },
  { status: 200, text: '{"id":"other-plugin","version":"2.0.0"}' }
])("retries the default manifest and downloads its ZIP after an invalid manifest (%p)", async (invalid) => {
  const { updater, adapter } = await openPlugin(mirror);
  request.mockResolvedValueOnce(invalid)
    .mockResolvedValueOnce({ status: 200, text: '{"id":"summar","version":"2.0.0"}' })
    .mockRejectedValueOnce(new Error("Stop after observing the ZIP request"));
  await updater.updatePluginIfNeeded();
  expect(requestedUrls()).toEqual([`${mirror}/manifest.json`, `${production}/manifest.json`, `${production}/summar.zip`]);
  expect(adapter.write).not.toHaveBeenCalled();
});

it.each(["1.0.0", "0.9.0"])("compares the fallback version %s before downloading", async (version) => {
  const { updater } = await openPlugin(mirror);
  request.mockRejectedValueOnce(new Error("Mirror unreachable"))
    .mockResolvedValueOnce({ status: 200, text: JSON.stringify({ version }) });
  await updater.updatePluginIfNeeded();
  expect(requestedUrls()).toEqual([`${mirror}/manifest.json`, `${production}/manifest.json`]);
});

it("uses the fallback ZIP and GitHub release notes after a manual check, and reports ZIP failures", async () => {
  const { updater, readSavedSystem } = await openPlugin(mirror);
  request.mockRejectedValueOnce(new Error("Mirror unreachable"))
    .mockResolvedValueOnce({ status: 200, text: '{"version":"2.0.0"}' })
    .mockRejectedValueOnce(new Error("ZIP unavailable"));
  await expect(updater.getRemoteVersion()).resolves.toBe("2.0.0");
  expect(updater.source?.usesGitHubReleaseNotes).toBe(true);
  await expect(updater.updatePlugin(true)).rejects.toThrow("ZIP unavailable");
  expect(requestedUrls()).toEqual([`${mirror}/manifest.json`, `${production}/manifest.json`, `${production}/summar.zip`]);
  expect(readSavedSystem().updateBaseUrl).toBe(mirror);
});

it.each([mirror, undefined, `${production}/`])("tries each distinct source once and skips installation if both fail (%p)", async (configured) => {
  const { updater } = await openPlugin(configured);
  request.mockRejectedValue(new Error("Unreachable"));
  await expect(updater.getRemoteVersion()).resolves.toBeNull();
  await updater.updatePlugin(true);
  expect(requestedUrls()).toEqual([
    ...(configured === mirror ? [`${mirror}/manifest.json`] : []),
    `${production}/manifest.json`
  ]);
});

it.each([undefined, "", null, `  ${mirror}/  `])("preserves the on-disk update override during settings saves (%p)", async (value) => {
  const { settingsv2, editSettings, readSavedSystem } = await openPlugin(mirror);
  editSettings(value);
  settingsv2.system.debugLevel = 3;
  await settingsv2.saveSettings();
  expect(readSavedSystem()).toMatchObject({ debugLevel: 3 });
  if (value === undefined) {
    expect(readSavedSystem()).not.toHaveProperty("updateBaseUrl");
  } else {
    expect(readSavedSystem().updateBaseUrl).toBe(value);
  }
});

it("preserves the override from the atomic callback when the adapter supports process", async () => {
  const { settingsv2, adapter, replaceSettings, readSavedSystem } = await openPlugin(mirror);
  const process = jest.fn(async (_path: string, change: (raw: string) => string) => {
    const next = change('{"system":{"updateBaseUrl":"https://new.example.com"}}');
    replaceSettings(next);
    return next;
  });
  Object.assign(adapter, { process });
  await settingsv2.saveSettings();
  expect(process).toHaveBeenCalledTimes(1);
  expect(adapter.write).not.toHaveBeenCalled();
  expect(readSavedSystem().updateBaseUrl).toBe("https://new.example.com");
});

it("leaves settings untouched when the latest file cannot be parsed", async () => {
  const { settingsv2, adapter, replaceSettings } = await openPlugin(mirror);
  replaceSettings("{");
  await expect(settingsv2.saveSettings()).rejects.toThrow();
  expect(adapter.write).not.toHaveBeenCalled();
});

it("preserves the override when startup migrates an existing settings file", async () => {
  const { settingsv2, adapter, editSettings, readSavedSystem } = await openPlugin();
  const override = `  ${mirror}/  `;
  editSettings(override, "2.0.1");
  await initializeSettings(settingsv2, jest.fn(), () => false, jest.fn());
  expect(settingsv2.schemaVersion).toBe("2.0.3");
  expect(adapter.write).toHaveBeenCalledTimes(1);
  expect(readSavedSystem().updateBaseUrl).toBe(override);
});

it("checks the configured server again after it recovers", async () => {
  const { updater } = await openPlugin(mirror);
  request.mockRejectedValueOnce(new Error("Mirror unreachable"))
    .mockResolvedValueOnce({ status: 200, text: '{"version":"2.0.0"}' })
    .mockResolvedValueOnce({ status: 200, text: '{"version":"1.1.0"}' });
  await expect(updater.getRemoteVersion()).resolves.toBe("2.0.0");
  await expect(updater.getRemoteVersion()).resolves.toBe("1.1.0");
  expect(updater.source?.usesGitHubReleaseNotes).toBe(false);
  expect(requestedUrls()).toEqual([`${mirror}/manifest.json`, `${production}/manifest.json`, `${mirror}/manifest.json`]);
});

it("does not add an override when creating a settings file", async () => {
  const { settingsv2, adapter, readSavedSystem } = await openPlugin();
  adapter.exists.mockResolvedValue(false);
  await settingsv2.loadSettings();
  await settingsv2.saveSettings();
  expect(readSavedSystem()).not.toHaveProperty("updateBaseUrl");
});
