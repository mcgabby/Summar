import { genAiDefaults } from "../../src/genai-connection";
import { SummarSettingsTab } from "../../src/summarsettingtab";
import { SettingHelperModal } from "../../src/settinghelper";

jest.mock("../../src/foldersuggest", () => ({}));
jest.mock("obsidian", () => ({
  ...jest.requireActual("../__mocks__/obsidian.js"),
  PluginSettingTab: class {},
  Setting: class {
    constructor(controls: any[] | HTMLElement) { if (Array.isArray(controls)) controls.push(this); }
    addButton() { return this; }
    inputEl = document.createElement("input");
    options: string[] = [];
    setName(name: string) { return Object.assign(this, { name }); }
    setDesc(description: string) { return Object.assign(this, { description }); }
    setPlaceholder(value: string) { this.inputEl.placeholder = value; return this; }
    setValue(value: unknown) { return Object.assign(this, { value }); }
    addOption(value: string) { this.options.push(value); return this; }
    onChange(change: Function) { return Object.assign(this, { change }); }
    addText(setup: Function) { setup(this); return this; }
    addToggle(setup: Function) { setup(this); return this; }
    addDropdown(setup: Function) { setup(this); return this; }
  }
}));

it("renders only the active fields and saves both sets of credentials across toggles", async () => {
  const controls = Object.assign([] as any[], { empty: () => { controls.length = 0; } });
  const common = { ...genAiDefaults, openaiApiKey: "", googleApiKey: "" };
  const saveSettings = jest.fn(async () => ({ ...common }));
  const tab = Object.create(SummarSettingsTab.prototype);
  tab.plugin = { settingsv2: { common, saveSettings } };
  tab.displayGenAiSettings({ createDiv: () => controls });
  const names = () => controls.map(control => control.name);
  expect(names()).toEqual(["use GenAI PAT", "OpenAI API Key", "Gemini API Key"]);
  expect(controls[0].description).toMatch(/directly.*OpenAI.*Gemini/);
  expect(controls.slice(1).map(control => control.inputEl.type)).toEqual(["text", "text"]);
  await controls[1].change("open");
  await controls[2].change("google");
  await controls[0].change(true);
  expect(names()).toEqual(["use GenAI PAT", "Enter PAT", "GenAI GW"]);
  expect(controls[1].inputEl.type).toBe("text");
  expect(controls[2].inputEl.placeholder).toBe("https://");
  expect(controls[2].value).toBe("");
  await controls[1].change("ck-test");
  await controls[2].change("https://gateway.example/team");
  await controls[0].change(false);
  expect(controls.map(control => control.value)).toEqual([false, "open", "google"]);
  await expect(saveSettings.mock.results.at(-1)?.value).resolves.toEqual({ useGenAiPat: false,
    geminiProject: "", genAiPat: "ck-test", genAiGatewayUrl: "https://gateway.example/team", openaiApiKey: "open", googleApiKey: "google" });
  await controls[0].change(true);
  expect(controls.map(control => control.value)).toEqual([true, "ck-test", "https://gateway.example/team"]);
});

function modalElement(tag = "div"): HTMLElement {
  const element = document.createElement(tag);
  return Object.assign(element, {
    empty: () => element.replaceChildren(),
    createDiv: () => element.appendChild(modalElement()),
    createEl: (name: string) => element.appendChild(modalElement(name))
  });
}

it.each(["https://gateway.example", "http://gateway.example", undefined])("only applies an available gateway: %s", address => {
  const helper = Object.create(SettingHelperModal.prototype);
  const common = { ...genAiDefaults };
  helper.plugin = { settingsv2: { common, saveSettings: jest.fn().mockResolvedValue(undefined) } };
  helper.helperConfig = { common: { openaiApiEndpoint: address, geminiProject: "example-project" } };
  const available = address === "https://gateway.example";
  helper.modalEl = modalElement();
  helper.contentEl = modalElement();
  helper.onOpen();
  expect(helper.gatewayCheckbox.disabled).toBe(!available);
  expect(helper.gatewayCheckbox.checked).toBe(available);
  expect(helper.gatewayCheckbox.parentElement.textContent).toBe(`GenAI GW · ${available ? address : "Unavailable"}`);
  helper.applySelectedSettings();
  expect(common.genAiGatewayUrl).toBe(available ? address : "");
  expect(common.geminiProject).toBe(available ? "example-project" : "");
  expect(helper.plugin.settingsv2.saveSettings).toHaveBeenCalledTimes(available ? 1 : 0);
});
