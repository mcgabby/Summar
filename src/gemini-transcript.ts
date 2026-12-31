// Match the shape of a cue header only to distinguish a caption from its text.
// Its clock values are opaque and always remain as returned by Gemini.
const cuePrefix = /^\s*\[?\s*[\d:.,]+\s*-->\s*[\d:.,]+(?:\s*\|\s*)?\s*\]?/;

export function isCaptionLine(line: string) {
  return cuePrefix.test(line);
}

export function isCaptionMetadata(lines: string[], i: number) {
  const line = lines[i].trim();
  return /^`{3}(?:srt)?$/i.test(line) ||
    (/^\d+$/.test(line) && (i === 0 || !lines[i - 1].trim() || lines[i - 1].startsWith("----- [") ||
      /^`{3}srt$/i.test(lines[i - 1].trim())) && isCaptionLine(lines[i + 1] || ""));
}

export function markEmptyCaptions(text: string, missing: (label: string) => string) {
  const lines = text.split(/\r?\n/);
  let pending = -1;
  let changed = false;
  for (let i = 0; i <= lines.length; i++) {
    const line = lines[i];
    const header = line?.match(cuePrefix);
    if (header || line === undefined) {
      if (pending >= 0) {
        lines[pending] = missing(lines[pending]).trimEnd();
        changed = true;
      }
      pending = header && !line.slice(header[0].length).trim() ? i : -1;
    } else if (line.trim() && !isCaptionMetadata(lines, i)) {
      pending = -1;
    }
  }
  return changed ? lines.join("\n") : text;
}
