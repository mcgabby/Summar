import { missingCue, excludedCue } from "./partial-transcript";
import { sttText } from "./stt-text";
// All bounds are sample offsets in the decoded source, including after a restart.
export const segmentationVersion = 1;
export type SpeechRange = { start: number; end: number };

export function speechRanges(samples: Float32Array, rate: number): SpeechRange[] {
  const frame = Math.max(1, Math.round(rate * 0.02));
  const energy: number[] = [];
  for (let start = 0; start < samples.length; start += frame) {
    const end = Math.min(samples.length, start + frame);
    let sum = 0;
    for (let i = start; i < end; i++) sum += samples[i] ** 2;
    energy.push(Math.sqrt(sum / (end - start)));
  }
  const sorted = [...energy].sort((a, b) => a - b);
  const noise = sorted[Math.floor(sorted.length * 0.1)] || 0;
  const peak = sorted[sorted.length - 1] || 0;
  const threshold = Math.max(0.0002, Math.min(noise * 2.5, peak * 0.08, 0.008));
  const ranges: SpeechRange[] = [];
  const pad = Math.round(rate * 0.15);
  let current: SpeechRange | undefined;
  for (let i = 0; i < energy.length; i++) {
    if (energy[i] < threshold) continue;
    const start = Math.max(0, i * frame - pad);
    const end = Math.min(samples.length, (i + 1) * frame + pad);
    // Prefer pauses near 20s. Bound continuous speech even without a pause.
    if (!current || start - current.end > rate * 2 ||
        (start > current.end && end - current.start >= rate * 20) ||
        end - current.start > rate * 30) {
      current = { start: Math.max(start, current?.end ?? 0), end };
      ranges.push(current);
    } else {
      current.end = end;
    }
  }
  return ranges;
}

export async function decodeSpeech(file: File): Promise<{ samples: Float32Array; rate: number }> {
  const context = new AudioContext({ sampleRate: 16000 });
  try {
    const decoded = await context.decodeAudioData(await file.arrayBuffer());
    const samples = decoded.getChannelData(0).slice();
    for (let ch = 1; ch < decoded.numberOfChannels; ch++) {
      const channel = decoded.getChannelData(ch);
      for (let i = 0; i < samples.length; i++) samples[i] += channel[i];
    }
    if (decoded.numberOfChannels > 1) {
      for (let i = 0; i < samples.length; i++) samples[i] /= decoded.numberOfChannels;
    }
    return { samples, rate: decoded.sampleRate };
  } finally {
    await context.close();
  }
}

export function waveChunk(samples: Float32Array, range: SpeechRange, rate: number): Blob {
  const length = range.end - range.start;
  const buffer = new ArrayBuffer(44 + length * 2);
  const view = new DataView(buffer);
  function label(offset: number, value: string) {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  }
  label(0, "RIFF");
  view.setUint32(4, buffer.byteLength - 8, true);
  label(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  label(36, "data");
  view.setUint32(40, length * 2, true);
  for (let i = 0; i < length; i++) {
    const sample = Math.max(-1, Math.min(1, samples[range.start + i]));
    view.setInt16(44 + i * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
  }
  return new Blob([buffer], { type: "audio/wav" });
}

export function timestamp(seconds: number): string {
  return new Date(Math.round(seconds * 1000)).toISOString().slice(11, 23);
}

function cueMilliseconds(value: string, otherBound: string, duration: number): number {
  // Gemini also uses MM:SS:fraction. Normalize precision before comparing bounds.
  const match = /^(?:(\d{2}):)?([0-5]\d):([0-5]\d)([.,:])(\d{1,9})$/.exec(value);
  if (!match) return NaN;
  const seconds = Number(match[1] || 0) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  const milliseconds = seconds * 1000 + Math.round(Number("0." + match[5]) * 1000);
  // MM:SS:ff can also read as HH:MM:SS. Only infer the shorter fraction
  // when the other bound establishes the format or the longer reading exceeds the file duration.
  if (!match[1] && match[4] === ":" && match[5].length <= 2 && Number(match[5]) < 60) {
    const compactFraction = /^[0-5]\d:[0-5]\d(?:[.,]\d{1,9}|:(?:\d{3,9}|[6-9]\d))$/;
    const wholeClockSeconds = Number(match[2]) * 3600 + Number(match[3]) * 60 + Number(match[5]);
    const onlyFractionFits = duration > 0 && wholeClockSeconds > duration + 0.5 && milliseconds <= duration * 1000;
    if (!onlyFractionFits && !compactFraction.test(otherBound)) return NaN;
  }
  return milliseconds;
}

type TimedCue = { label: string; exclusion?: "outside" | "invalid" | "unresolved" };

export function fileCueValidator(duration: number) {
  const fileEnd = duration > 0 ? Math.round(duration * 1000) : Infinity;
  let last = -1;
  return (startMs: number, endMs: number, source = startMs + " --> " + endMs + " ms"): TimedCue => {
    const start = Math.round(startMs);
    const end = Math.round(endMs);
    if (!Number.isFinite(start) || !Number.isFinite(end) || startMs < 0 || endMs < 0) {
      throw new Error(sttText("invalidTime") + ": " + source);
    }
    if (start >= end) {
      return { label: timestamp(start / 1000) + " --> " + timestamp(end / 1000), exclusion: "invalid" };
    }
    const outside = start >= fileEnd || end > fileEnd + 500;
    if (!outside) {
      if (start < last) throw new Error(sttText("unorderedTime") + ": " + source);
      last = start;
    }
    const displayedEnd = outside ? end : Math.min(end, fileEnd);
    return { label: timestamp(start / 1000) + " --> " + timestamp(displayedEnd / 1000), exclusion: outside ? "outside" : undefined };
  };
}

export function formatCue(cue: TimedCue, text: string) {
  const body = text.trim();
  if (cue.exclusion) return excludedCue(cue.label, body, cue.exclusion);
  return body ? cue.label + "\n" + body : missingCue(cue.label).trimEnd();
}

export function validateSrt(text: string, duration: number): string {
  const lines = text.trim().replace(/^```(?:srt)?\s*\r?\n|\r?\n```$/gi, "").split(/\r?\n/);
  const validate = fileCueValidator(duration);
  let current: TimedCue | undefined;
  let words: string[] = [];
  const cues: string[] = [];
  const flush = () => {
    if (current) cues.push(formatCue(current, words.join("\n")));
  };
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim();
    if (!line.includes("-->")) {
      // A numbered SRT entry places its index directly before the timestamp.
      if (/^\d+$/.test(line) && (!index || !lines[index - 1].trim()) && lines[index + 1]?.includes("-->")) continue;
      if (!current && line) throw new Error(sttText("missingTimes"));
      if (current) words.push(line);
      continue;
    }
    // Some Gemini responses leave an empty metadata field before the closing bracket.
    const cue = line.startsWith("[")
      ? /^\[\s*([\d:.,]+)\s*-->\s*([\d:.,]+)\s*(?:\|\s*)?\]\s*(.*)$/.exec(line)
      : /^([\d:.,]+)\s*-->\s*([\d:.,]+)(?:\s+(.*))?$/.exec(line);
    const start = cue ? cueMilliseconds(cue[1], cue[2], duration) : NaN;
    const end = cue ? cueMilliseconds(cue[2], cue[1], duration) : NaN;
    flush();
    if (cue && Number.isFinite(start) && Number.isFinite(end)) {
      current = validate(start, end, line);
      words = cue[3] ? [cue[3]] : [];
    } else {
      current = { label: line, exclusion: "unresolved" };
      words = [];
    }
  }
  if (!current) throw new Error(sttText("missingTimes"));
  flush();
  return cues.join("\n\n");
}
