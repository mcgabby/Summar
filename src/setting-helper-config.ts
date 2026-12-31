import { isGeminiProject, normalizedGateway } from "./genai-connection";
import { genAiText } from "./genai-text";
import { SummarRequestUrlWithTimeout } from "./globals";
import type SummarPlugin from "./main";
import type { SettingHelperConfig } from "./types";

const defaultHelperUrl = "https://line-objects-dev.com/summar/summar_common.json";
const pendingProjects = new WeakMap<SummarPlugin, Promise<void>>();

export async function loadSettingHelper(plugin: SummarPlugin): Promise<SettingHelperConfig | undefined> {
  const url = plugin.settingsv2.system.settingHelper?.trim() || defaultHelperUrl;
  const response = await SummarRequestUrlWithTimeout(plugin, url, 2000);
  return response.status === 200 ? response.json : undefined;
}

async function loadProject(plugin: SummarPlugin): Promise<void> {
  const settings = plugin.settingsv2;
  const project = (await loadSettingHelper(plugin))?.common?.geminiProject;
  if (!isGeminiProject(project)) throw new Error(genAiText("projectUnavailable"));
  if (isGeminiProject(settings.common.geminiProject)) return;
  settings.common.geminiProject = project;
  try {
    await settings.saveSettings();
  } catch (error) {
    if (settings.common.geminiProject === project) settings.common.geminiProject = "";
    throw error;
  }
}

export async function ensureGeminiProject(plugin: SummarPlugin): Promise<void> {
  const { common } = plugin.settingsv2;
  if (!common.useGenAiPat || !common.genAiPat?.trim() || !normalizedGateway(common.genAiGatewayUrl)) return;
  const pending = pendingProjects.get(plugin);
  if (pending) return pending;
  if (isGeminiProject(common.geminiProject)) return;
  const loading = loadProject(plugin)
    .catch(() => { throw new Error(genAiText("projectUnavailable")); })
    .finally(() => pendingProjects.delete(plugin));
  pendingProjects.set(plugin, loading);
  return loading;
}
