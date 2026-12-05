import type { PluginSettingsV2 } from "./pluginsettingsv2";

export async function initializeSettings(
  settings: PluginSettingsV2,
  loadLegacy: () => Promise<boolean>,
  prepare: () => boolean,
  backupLegacy: () => Promise<void>
): Promise<void> {
  const loaded = await settings.loadSettings();
  const convertedLegacy = loaded === "missing" && await loadLegacy();
  const changed = prepare();
  if (convertedLegacy || loaded === "migrated" || changed) await settings.saveSettings();
  if (convertedLegacy) await backupLegacy();
}
