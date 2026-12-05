export const SUMMAR_UPDATE_BASE_URL = "https://github.com/mcgabby/Summar/releases/latest/download";

export function getUpdateSource(configuredBaseUrl?: string) {
  const override = typeof configuredBaseUrl === "string" ? configuredBaseUrl.trim().replace(/\/+$/, "") : "";
  const baseUrl = override || SUMMAR_UPDATE_BASE_URL;

  return {
    manifestUrl: `${baseUrl}/manifest.json`,
    zipUrl: `${baseUrl}/summar.zip`,
    usesGitHubReleaseNotes: baseUrl === SUMMAR_UPDATE_BASE_URL
  };
}
