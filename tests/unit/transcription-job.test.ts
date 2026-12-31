import { markEmptyCaptions } from "../../src/gemini-transcript";
import { missingCue, inspectCues, summaryInput, partialWarning, transcriptionHeading } from "../../src/partial-transcript";
import { webcrypto } from "crypto";
import { TextEncoder } from "util";
import { mkdtemp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { TranscriptionJob } from "../../src/transcription-job";
import { speechRanges, validateSrt } from "../../src/stt-segments";

Object.defineProperty(global, "crypto", { value: webcrypto, configurable: true });
Object.assign(global, { TextEncoder });

it("reuses completed chunks across restarts, a folder move, a failed save and a crash after saving", async () => {
  const root = await mkdtemp(join(tmpdir(), "summar-job-"));
  const adapter = {
    exists: async (p: string) => stat(p).then(() => true, () => false),
    mkdir: async (p: string) => { await mkdir(p, { recursive: true }); },
    read: (p: string) => readFile(p, "utf8"),
    write: (p: string, s: string) => writeFile(p, s),
    rename,
    list: async (p: string) => {
      const entries = await readdir(p, { withFileTypes: true });
      return {
        files: entries.filter(e => e.isFile()).map(e => join(p,e.name)),
        folders: entries.filter(e => e.isDirectory()).map(e => join(p,e.name))
      };
    },
    getFullPath: (p: string) => p,
    rmdir: async (p: string, recursive: boolean) => { await rm(p, { recursive }); }
  };
  const file = { name: "meeting.wav", arrayBuffer: async () => new TextEncoder().encode("ab").buffer } as File;
  const open = (scope = "original", model = "first") =>
    TranscriptionJob.open(adapter, join(root, "jobs"), scope, [file], { model });
  let fail = true;
  let active = 0, peak = 0;
  const calls: number[] = [];
  const requests = Array.from({ length: 45 }, (_, i) => ({
    label: String(i + 1),
    run: async () => {
      calls.push(i + 1);
      active++;
      peak = Math.max(peak, active);
      await new Promise(r => setTimeout(r, i === 7 ? 10 : 1));
      active--;
      if (fail && [8,21,37].includes(i + 1)) throw new Error("interrupted");
      return "text " + (i + 1);
    }
  }));
  try {
    let job = await open();
    await expect(open()).rejects.toThrow(/progress/);
    await expect(job.transcribe(0, requests)).rejects.toThrow(/interrupted/);
    expect(calls).toHaveLength(45);
    expect(peak).toBe(2);
    await job.rememberScope("renamed");
    job.close();

    job = await open("renamed");
    calls.length = 0;
    fail = false;
    const text = await job.transcribe(0, requests);
    expect(calls.sort((a,b) => a-b)).toEqual([8,21,37]);
    expect(text.split("\n")).toEqual(requests.map(r => "text " + r.label));
    const path = join(root, "meeting.md");
    await expect(job.saveNote(() => path, text, async () => { throw new Error("disk full"); })).rejects.toThrow("disk full");
    job.close();

    job = await open("renamed");
    calls.length = 0;
    expect(await job.transcribe(0, requests)).toBe(text);
    expect(calls).toEqual([]);
    await job.saveNote(() => "wrong path", text, writeFile);
    job.close();

    job = await open("renamed");
    const create = jest.fn();
    expect(await job.saveNote(() => "wrong path", text, create)).toBe(path);
    expect(create).not.toHaveBeenCalled();
    await job.cleanup();
    job.close();
    expect(await readdir(join(root, "jobs"))).toEqual([]);
    expect(await readFile(path, "utf8")).toBe(text);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("uses file-relative speech bounds, preserves silence and bounds continuous speech", () => {
  const rate = 1000;
  expect(speechRanges(new Float32Array(1000), rate)).toEqual([]);
  const samples = new Float32Array(7000);
  samples.fill(0.02, 1000, 1600);
  samples.fill(0.01, 6000, 6500);
  const ranges = speechRanges(samples, rate);
  expect(ranges).toEqual([{ start: 850, end: 1750 }, { start: 5850, end: 6650 }]);
  const continuous = speechRanges(new Float32Array(66000).fill(0.02), rate);
  expect(continuous[0].start).toBe(0);
  expect(continuous[continuous.length-1].end).toBe(66000);
  continuous.slice(1).forEach((range,i) => expect(range.start).toBe(continuous[i].end));
});

it("preserves Gemini timestamps and detects only missing caption text", () => {
  const raw = "[ 02:36:34 --> 02:37:14 |  ] hello\r\n[ 15:00:816 --> 15:08:796 ]\r\nsecond";
  expect(markEmptyCaptions(raw, missingCue)).toBe(raw);
  expect(markEmptyCaptions("speech without a timestamp", missingCue)).toBe("speech without a timestamp");
  const empty = "[ 01:50:475 --> 01:49:835 ]";
  const note = markEmptyCaptions(empty + "\n\n" + raw, missingCue);
  expect(inspectCues(note)).toMatchObject({ missing: 1, outside: 0, invalid: 0, total: 3 });
  expect(inspectCues(note).spoken).toContain("hello");
  expect(inspectCues(markEmptyCaptions("1\n" + empty + "\n\n2\n" + empty, missingCue)).spoken).toBe("");
});

it("validates Gemini cue times and preserves text", () => {
  expect(validateSrt("00:00,300 --> 00:01,200\nhello", 2)).toBe("00:00:00.300 --> 00:00:01.200\nhello");
  expect(validateSrt("[ 00:00:00.320 --> 00:03:570 ] 오늘 회의", 4)).toBe("00:00:00.320 --> 00:00:03.570\n오늘 회의");
  expect(() => validateSrt("hello", 2)).toThrow();
});

it("normalizes Gemini fractional precision and keeps speech after a blank line", () => {
  expect(validateSrt("[ 00:05:071 --> 00:05:0831 ] hello", 900.199))
    .toBe("00:00:05.071 --> 00:00:05.083\nhello");
  expect(validateSrt("[ 00:00:00.040 --> 00:04:36.190 ]\r\n\r\nSpeaker 1: Hello", 592.99))
    .toBe("00:00:00.040 --> 00:04:36.190\nSpeaker 1: Hello");
});

it("handles short Gemini colon fractions without guessing between two ambiguous clocks", () => {
  const reported = "[ 00:08:708 -->  00:09:68 ]";
  expect(validateSrt(reported + "\nhello", 900.199)).toBe("00:00:08.708 --> 00:00:09.680\nhello");
  expect(validateSrt(reported, 900.199)).toContain("summar:missing");
  expect(validateSrt("00:09:12 --> 00:09:708 hello", 900)).toBe("00:00:09.120 --> 00:00:09.708\nhello");
  expect(inspectCues(validateSrt("00:09:12 --> 00:10:34 hello", 900))).toMatchObject({ invalid: 1, spoken: "" });
  expect(validateSrt("00:09:708 --> 00:09:68 hello", 900)).toContain("summar:invalid");
  expect(validateSrt(reported, 8)).toContain("summar:outside");
});

it("uses file duration to resolve compact Gemini times and removes an empty pipe inside the header", () => {
  const cue = "[ 02:36:34 --> 02:37:14 |  ] hello | world";
  expect(validateSrt(cue, 900.199)).toBe("00:02:36.340 --> 00:02:37.140\nhello | world");
  for (const duration of [0, 10000]) {
    const body = validateSrt("00:01.000 --> 00:02.000 before\n" + cue + "\nmore\n00:03.000 --> 00:04.000 after", duration);
    expect(body).toContain(cue);
    const stats = inspectCues(body);
    expect(stats).toMatchObject({ total: 3, invalid: 1 });
    expect(stats.spoken).toMatch(/before[\s\S]+after/);
    expect(stats.spoken).not.toMatch(/world|more|02:36:34/);
  }
  const broken = validateSrt("[ unknown --> 02:37:14 ] hello\nmore", 900.199);
  expect(inspectCues(broken)).toMatchObject({ invalid: 1, spoken: "" });
});

it("preserves out-of-file Gemini text for review and excludes it from meeting notes sent to AI", () => {
  const bad = "[ 15:00:816 --> 15:08:796 ]\nunverified\nsecond line";
  const first = validateSrt("14:57.000 --> 14:58.000 first\n" + bad, 900.199);
  expect(first).toContain("00:15:00.816 --> 00:15:08.796");
  expect(first).toContain("unverified");
  const body = first + "\n----- [second.webm] ------\n00:00:00.000 --> 00:00:01.000\nnext";
  const stats = inspectCues(body);
  expect(stats).toMatchObject({ total: 3, missing: 0, outside: 1 });
  const source = partialWarning(stats.missing, stats.total, stats.outside) + transcriptionHeading + "\n" + body;
  const input = summaryInput(source, "meeting.md");
  expect(input.spoken).toContain("first");
  expect(input.spoken).toContain("next");
  expect(input.spoken).not.toMatch(/15:08|unverified|second line|summar:outside/);
  expect(input.warning).toContain("[[meeting]]");
  expect(inspectCues(validateSrt(bad, 900.199)).spoken).toBe("");
});

it("preserves a reversed cue for review without losing valid speech around it", () => {
  const reversed = "[ 01:50:475 --> 01:49:835 ] [snicker] [chuckle] 네.";
  const before = "01:48.000 --> 01:49.000 before";
  const after = "01:50.000 --> 01:52.000 after";
  const body = validateSrt([before, reversed, after].join("\n"), 900.199);
  expect(body).toContain("00:01:50.475 --> 00:01:49.835");
  expect(body).toContain("> [snicker] [chuckle] 네.");
  const stats = inspectCues(body);
  expect(stats).toMatchObject({ total: 3, invalid: 1, missing: 0, outside: 0 });
  const note = partialWarning(stats.missing, stats.total, stats.outside, stats.invalid) + transcriptionHeading + "\n" + body;
  const input = summaryInput(note, "meeting.md");
  expect(input.spoken).toMatch(/before[\s\S]+after/);
  expect(input.spoken).not.toMatch(/snicker|01:49.835/);
  expect(input.warning).toContain("[[meeting]]");
  expect(inspectCues(validateSrt(reversed, 900.199)).spoken).toBe("");
});

it("bounds a small end overshoot, and flags a large overshoot or a start at EOF", () => {
  expect(validateSrt("14:59.000 --> 15:00.699 hello", 900.199)).toContain(" --> 00:15:00.199");
  expect(validateSrt("14:59.000 --> 15:00.700 hello", 900.199)).toContain("summar:outside");
  expect(validateSrt("15:00.199 --> 15:00.400 hello", 900.199)).toContain("summar:outside");
});

it("marks a valid empty Gemini cue and never attaches the next cue's words to it", () => {
  const first = "[ 00:00:00.040 --> 00:04:36.190 ]";
  const second = "00:04:36.200 --> 00:04:37.000";
  const note = validateSrt("1\n" + first + "\n\n2\n" + second + "\nhello", 592.99);
  expect(note).toMatch(/00:00:00.040 --> 00:04:36.190\n\[Transcription missing/);
  expect(note).toContain(second + "\nhello");
  expect(validateSrt(first, 592.99)).toContain("summar:missing");
  expect(validateSrt("00:05:071 --> 00:05:0711 x", 900)).toContain("summar:invalid");
  expect(() => validateSrt(second + " hello\n" + first, 592.99)).toThrow();
});

it("keeps STT duration costs and Gemini thinking tokens in usage records", async () => {
  const { TrackedAPIClient } = await import("../../src/summarailog");
  const pricing = (await import("../../src/model-pricing.json")).default;
  const dbManager = { version: "test", addLog: jest.fn(async (_log: unknown) => true) };
  const client = new TrackedAPIClient({ modelPricing: pricing, dbManager, manifest: { version: "test" } } as any);
  const base = { endpoint: "test", feature: "stt", requestData: "test" };
  await client.logAPICall({ ...base, provider: "openai", model: "gpt-transcribe", duration: 20,
    responseData: { text: "ok" } });
  await client.logAPICall({ ...base, provider: "gemini", model: "gemini-3.5-flash-lite",
    responseData: { usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 15, thoughtsTokenCount: 5, totalTokenCount: 120 } } });
  expect(dbManager.addLog.mock.calls[0][0]).toMatchObject({ duration: 20 });
  expect((dbManager.addLog.mock.calls[0][0] as { cost: number }).cost).toBeCloseTo(0.0015, 8);
  expect(dbManager.addLog.mock.calls[1][0]).toMatchObject({ requestTokens: 100, responseTokens: 20, totalTokens: 120 });
  expect((dbManager.addLog.mock.calls[1][0] as {cost:number}).cost).toBeCloseTo(0.00008, 8);
});

it("preserves a child created before the empty parent directory is removed", async () => {
  const { removeEmptyDirectory } = await import("../../src/remove-empty-directory");
  const root = await mkdtemp(join(tmpdir(), "summar-sibling-"));
  const checkpoint = join(root, "sibling.json");
  try {
    const adapter = {
      getFullPath: (p: string) => p,
      rmdir: async (p: string, recursive: boolean) => {
        await writeFile(checkpoint, "in progress");
        await rm(p, { recursive });
      }
    };
    await expect(removeEmptyDirectory(adapter, root)).rejects.toThrow();
    expect(await readFile(checkpoint, "utf8")).toBe("in progress");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
