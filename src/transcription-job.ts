import { missingCue } from "./partial-transcript";
import { removeEmptyDirectory } from "./remove-empty-directory";
import { sttText } from "./stt-text";
import type { DataAdapter } from "obsidian";

type Storage = Pick<DataAdapter, "exists" | "mkdir" | "read" | "write" | "rename" | "list" | "rmdir">;
export type ChunkRequest = { label: string; run: () => Promise<string> };

export class EmptyTranscriptionError extends Error {
  constructor() { super(sttText("empty")); }
}

export function transcriptionErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

async function digest(bytes: ArrayBuffer): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, value => value.toString(16).padStart(2, "0")).join("");
}

function textDigest(value: string) {
  return digest(new TextEncoder().encode(value).buffer);
}

// Keep input order even if a later request finishes first. Finish the remaining
// items after an error so a restart only has to fill the actual gaps.
export async function processInOrder<T>(items: T[], limit: number, run: (item: T, index: number) => Promise<string>) {
  let next = 0;
  const results: string[] = [];
  const errors: string[] = [];
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      try {
        results[index] = await run(items[index], index);
      } catch (error) {
        errors[index] = transcriptionErrorMessage(error);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(items.length, limit) }, worker));
  if (errors.length) throw new Error(errors.filter(message => message !== undefined).join("\n"));
  return results;
}

export class TranscriptionJob {
  private static active = new Set<string>();

  private constructor(private storage: Storage, private directory: string) {}

  static async open(storage: Storage, root: string, scope: string, files: File[], configuration: unknown) {
    const originals = [];
    for (const file of files) {
      originals.push([file.webkitRelativePath || file.name, await digest(await file.arrayBuffer())]);
    }
    const group = root + "/" + await textDigest(JSON.stringify([configuration, originals]));
    const scopeId = await textDigest(scope);
    await storage.mkdir(root);
    await storage.mkdir(group);
    let directory = group + "/" + scopeId;
    // The calendar integration may move a recording before the note is saved.
    for (const candidate of (await storage.list(group)).folders) {
      if (await storage.exists(candidate + "/scope-" + scopeId)) {
        directory = candidate;
        break;
      }
    }
    if (this.active.has(directory)) throw new Error(sttText("active"));
    this.active.add(directory);
    try {
      await storage.mkdir(directory);
      return new TranscriptionJob(storage, directory);
    } catch (error) {
      this.active.delete(directory);
      throw error;
    }
  }

  close() {
    TranscriptionJob.active.delete(this.directory);
  }

  async rememberScope(scope: string) {
    const path = this.directory + "/scope-" + await textDigest(scope);
    if (!await this.storage.exists(path)) await this.storage.write(path, "");
  }

  async remember<T>(key: string, create: () => Promise<T>): Promise<T> {
    const path = this.directory + "/" + key + ".json";
    if (await this.storage.exists(path)) return JSON.parse(await this.storage.read(path));
    const value = await create();
    // Every chunk has one writer. A crash can leave a .part file, never a partial result.
    await this.storage.write(path + ".part", JSON.stringify(value));
    await this.storage.rename(path + ".part", path);
    return value;
  }

  async transcribe(fileIndex: number | string, requests: ChunkRequest[]): Promise<string> {
    const output = await processInOrder(requests, 2, async (request, index) => {
      try {
        return await this.remember(fileIndex + "-" + index, async () => {
          const text = await retryTransient(request.run);
          if (!text?.trim()) throw new Error(sttText("empty"));
          return text;
        });
      } catch (error) {
        if (error instanceof EmptyTranscriptionError) return missingCue(request.label);
        throw new Error(request.label + " — " + transcriptionErrorMessage(error));
      }
    });
    return output.join("\n");
  }

  async saveNote(selectPath: () => string, content: string, create: (path: string, text: string) => Promise<unknown>) {
    const receipt = await this.remember("note", async () => ({
      path: selectPath(), content
    }));
    if (await this.storage.exists(receipt.path)) {
      if (await this.storage.read(receipt.path) !== receipt.content) {
        throw new Error(sttText("changedNote") + ": " + receipt.path);
      }
    } else {
      await create(receipt.path, receipt.content);
    }
    return receipt.path;
  }

  async cleanup() {
    await this.storage.rmdir(this.directory, true);
    const parent = this.directory.substring(0, this.directory.lastIndexOf("/"));
    const remaining = await this.storage.list(parent);
    if (!remaining.folders.length && !remaining.files.length) await removeEmptyDirectory(this.storage, parent);
  }
}

async function retryTransient(run: () => Promise<string>): Promise<string> {
  let retriedEmpty = false;
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      const status = Number((error as { status?: number })?.status);
      const transient = [408, 429, 500, 502, 503, 504].includes(status);
      const retryEmpty = error instanceof EmptyTranscriptionError && !retriedEmpty;
      if (!retryEmpty && (!transient || attempt >= 3)) throw error;
      if (retryEmpty) retriedEmpty = true;
      await new Promise(resolve => setTimeout(resolve, attempt * 1000));
    }
  }
}
