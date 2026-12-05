import { copyFile, mkdir, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const sourceManifest = resolve(projectRoot, "src/manifest.json");
const { updateBaseDirectory } = JSON.parse(await readFile(sourceManifest, "utf8"));

if (updateBaseDirectory !== undefined) {
  if (typeof updateBaseDirectory !== "string" || !updateBaseDirectory.trim() ||
      /^[a-z][a-z\d+.-]*:\/\//i.test(updateBaseDirectory.trim())) {
    throw new Error("src/manifest.json: updateBaseDirectory must be a local directory path.");
  }

  const dist = resolve(projectRoot, "dist");
  const directory = updateBaseDirectory.trim();
  const destination = directory.startsWith("~/")
    ? join(homedir(), directory.slice(2))
    : resolve(projectRoot, directory);
  await mkdir(destination, { recursive: true });

  if (await realpath(destination) !== await realpath(dist)) {
    // Publish the manifest after the ZIP because clients check it first.
    for (const file of ["summar.zip", "manifest.json"]) {
      await copyFile(resolve(dist, file), resolve(destination, file));
    }
    console.log(`Copied update artifacts to ${destination}`);
  }
}
