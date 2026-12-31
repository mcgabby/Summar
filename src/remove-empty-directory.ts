import { Platform } from "obsidian";
import type { DataAdapter, FileSystemAdapter } from "obsidian";

type DirectoryStorage = Pick<DataAdapter, "rmdir"> & Partial<Pick<FileSystemAdapter, "getFullPath">>;

export async function removeEmptyDirectory(storage: DirectoryStorage, path: string): Promise<void> {
  try {
    await storage.rmdir(path, false);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (!Platform.isDesktopApp || !storage.getFullPath || (code !== "ERR_FS_EISDIR" && code !== "EISDIR")) throw error;
    // Some desktop adapters implement nonrecursive deletion with fs.rm, which
    // rejects even empty directories. rmdir also protects newly created children.
    const fs: typeof import("fs") = require("fs");
    await fs.promises.rmdir(storage.getFullPath(path));
  }
}
