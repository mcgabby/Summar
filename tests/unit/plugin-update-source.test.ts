import type { App } from "obsidian";
import type SummarPlugin from "../../src/main";
import { PluginSettingsV2 } from "../../src/pluginsettingsv2";
import { PluginUpdater } from "../../src/pluginupdater";
import { SummarRequestUrl } from "../../src/globals";

jest.mock("../../src/globals", () => ({
  SummarDebug: { log: jest.fn(), error: jest.fn() },
  SummarRequestUrl: jest.fn()
}));
jest.mock("obsidian", () => ({ normalizePath: (path: string) => path }));

const production = "https://github.com/mcgabby/Summar/releases/latest/download";
const mirror = "http://127.0.0.1:8765/test/releases";

it.each([
  [undefined, production],
  ["   ", production],
  [mirror, mirror],
  [`  ${mirror}/  `, mirror]
])("checks and downloads from the source saved in the vault (%p)", async (configured, expected) => {
  const settingsJson = JSON.stringify({ schemaVersion: "2.0.2", system: { updateBaseUrl: configured } });
  const adapter = {
    exists: jest.fn().mockResolvedValue(true),
    read: jest.fn((path: string) => Promise.resolve(
      path.endsWith("data-v2.json") ? settingsJson : '{"version":"1.0.0"}'
    ))
  };
  const app = { vault: { adapter } } as unknown as App;
  const settingsv2 = new PluginSettingsV2(app, "summar");
  await settingsv2.loadSettings();
  const plugin = { app, settingsv2, PLUGIN_DIR: "summar", PLUGIN_ID: "summar", PLUGIN_MANIFEST: "summar/manifest.json" };
  const updater = new PluginUpdater(plugin as SummarPlugin);
  const request = SummarRequestUrl as jest.Mock;
  request.mockReset();
  request.mockResolvedValueOnce({ status: 200, text: '{"version":"2.0.0"}' })
    .mockRejectedValueOnce(new Error("Stop after observing the ZIP request"));
  await updater.updatePluginIfNeeded();
  expect(request.mock.calls.map(([, param]) => typeof param === "string" ? param : param.url))
    .toEqual([`${expected}/manifest.json`, `${expected}/summar.zip`]);
});
