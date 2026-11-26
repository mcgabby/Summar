import { SummarDebug, SummarRequestUrl } from "./globals";

export const SUMMAR_UPDATE_BASE_URL = "https://github.com/mcgabby/Summar/releases/latest/download";

export function getUpdateSource(configuredBaseUrl: string | undefined) {
  const baseUrl = (configuredBaseUrl?.trim() || SUMMAR_UPDATE_BASE_URL).replace(/\/+$/, "");

  SummarDebug.Notice(1, `Downloading plugin as ${configuredBaseUrl}`);

  return {
    manifestUrl: `${baseUrl}/manifest.json`,
    zipUrl: `${baseUrl}/summar.zip`,
    usesGitHubReleaseNotes: baseUrl === SUMMAR_UPDATE_BASE_URL
  };
}
