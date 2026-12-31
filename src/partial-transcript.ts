import { isCaptionLine, isCaptionMetadata } from "./gemini-transcript";
import { sttText } from "./stt-text";

const partialTag = "<!-- summar:partial -->";
const outsideTag = "<!-- summar:outside -->";
const invalidTag = "<!-- summar:invalid -->";
const unresolvedTag = "<!-- summar:unresolved -->";
const missingTag = "<!-- summar:missing -->";
export const transcriptionHeading = "## 📝 Transcription";

export function missingCue(label: string) {
  return label + "\n[" + sttText("missingCue") + "] " + missingTag + "\n";
}

export function excludedCue(label: string, body: string, reason: "outside" | "invalid" | "unresolved") {
  if (reason === "unresolved") {
    const source = body ? label + "\n" + body : label;
    return "[" + sttText("unresolvedTime") + "] " + unresolvedTag + "\n" + quoteCue(source);
  }
  const description = reason === "outside" ? sttText("outsideAudio") : sttText("invalidBounds");
  const annotation = label + "\n[" + description + "] " + (reason === "outside" ? outsideTag : invalidTag);
  return body ? annotation + "\n" + quoteCue(body) : annotation;
}

function quoteCue(body: string) {
  return body.split("\n").map(line => "> " + line).join("\n");
}

// Read our Markdown annotations independently of the language used when saving.
export function inspectCues(body: string) {
  const lines = body.split(/\r?\n/);
  const kept: string[] = [];
  let header = "";
  let missing = 0;
  let outside = 0;
  let invalid = 0;
  let total = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("[") && line.trimEnd().endsWith(unresolvedTag)) {
      total++;
      invalid++;
      while (lines[i + 1]?.startsWith("> ")) i++;
      continue;
    }
    if (isCaptionLine(line)) {
      total++;
      const annotation = lines[i + 1]?.trimEnd();
      if (annotation?.endsWith(outsideTag) || annotation?.endsWith(invalidTag)) {
        if (annotation.endsWith(invalidTag)) invalid++;
        else outside++;
        i++;
        while (lines[i + 1]?.startsWith("> ")) i++;
        continue;
      }
      if (lines[i + 1]?.endsWith(missingTag)) {
        missing++;
        i++;
        continue;
      }
    }
    if (isCaptionMetadata(lines, i)) continue;
    if (line.startsWith("----- [") && line.endsWith("] ------")) {
      header = line;
    } else if (line.trim()) {
      if (header) kept.push(header);
      header = "";
      kept.push(line);
    } else {
      kept.push(line);
    }
  }
  return { missing, outside, invalid, total, spoken: kept.join("\n").trim() };
}

export function partialWarning(missing: number, total: number, outside = 0, invalid = 0) {
  const counts = sttText("cueCounts").replace("{total}", String(total))
    .replace("{done}", String(total - missing - outside - invalid)).replace("{missing}", String(missing));
  return "> [!warning] " + sttText(outside || invalid ? "excludedTitle" : "partialTitle") + " " + partialTag + "\n> " + counts + excludedCounts(outside, invalid) + "\n\n";
}

function excludedCounts(outside: number, invalid: number) {
  const bounds = invalid ? " · " + sttText("invalidCount").replace("{invalid}", String(invalid)) : "";
  return (outside ? " · " + sttText("outsideCount").replace("{outside}", String(outside)) : "") + bounds;
}

export function summaryInput(note: string, path: string) {
  if (!note.includes(partialTag)) return { spoken: note, warning: "" };
  const lines = note.split(/\r?\n/);
  const warningLine = lines.findIndex(line => line.startsWith("> [!warning] ") && line.trimEnd().endsWith(partialTag));
  if (warningLine < 0) return { spoken: note, warning: "" };
  const heading = lines.indexOf(transcriptionHeading, warningLine + 1);
  if (heading < 0) throw new Error(sttText("missingHeading"));
  const { missing, outside, invalid, spoken } = inspectCues(lines.slice(heading + 1).join("\n"));
  const warning = missing || outside || invalid ? "> [!warning] " + sttText("missingCount").replace("{missing}", String(missing)) + excludedCounts(outside, invalid) +
    " · [[" + path.replace(/\.md$/i, "") + "]]\n\n" : "";
  return { spoken, warning };
}
