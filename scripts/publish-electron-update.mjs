import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

const releaseDirectory = path.resolve("release", "windows");
const supabaseUrl = process.env.SUPABASE_URL?.replace(/\/+$/, "");
const serviceKey = process.env.SUPABASE_SERVICE_KEY;
const expectedVersion = process.env.APP_VERSION;

if (!supabaseUrl || !serviceKey || !expectedVersion) {
  throw new Error("Set SUPABASE_URL, SUPABASE_SERVICE_KEY, and APP_VERSION.");
}

const manifestPath = path.join(releaseDirectory, "latest.yml");
const manifest = await readFile(manifestPath, "utf8");
const version = /^version:\s*["']?([^"'\s]+)["']?\s*$/m.exec(manifest)?.[1];
if (version !== expectedVersion) {
  throw new Error(
    `Electron feed version ${version ?? "missing"} does not match ${expectedVersion}.`,
  );
}

const names = new Set(
  [...manifest.matchAll(/^\s*-\s+url:\s*(\S+)\s*$/gm)].map((match) => match[1]),
);
if (names.size === 0) throw new Error("The Electron update feed contains no installer files.");

const availableFiles = new Set(await readdir(releaseDirectory));
for (const name of names) {
  if (path.basename(name) !== name || !availableFiles.has(name)) {
    throw new Error(`Electron update artifact is missing or invalid: ${name}`);
  }
}

const uploadNames = new Set(names);
for (const name of names) {
  if (availableFiles.has(`${name}.blockmap`)) uploadNames.add(`${name}.blockmap`);
}

const headersFor = (fileName) => {
  const contentType = fileName.endsWith(".yml") ? "text/yaml" : "application/octet-stream";
  const headers = {
    apikey: serviceKey,
    "Content-Type": contentType,
    "x-upsert": "true",
  };
  if (!serviceKey.startsWith("sb_secret_")) {
    headers.Authorization = `Bearer ${serviceKey}`;
  }
  return headers;
};

async function upload(fileName) {
  const response = await fetch(
    `${supabaseUrl}/storage/v1/object/installers/${encodeURIComponent(fileName)}`,
    {
      method: "POST",
      headers: headersFor(fileName),
      body: await readFile(path.join(releaseDirectory, fileName)),
    },
  );
  if (!response.ok) {
    throw new Error(
      `Could not publish Electron update file ${fileName} (${response.status}): ${await response.text()}`,
    );
  }
  console.log(`Published Electron update file ${fileName}.`);
}

for (const fileName of uploadNames) await upload(fileName);
await upload("latest.yml");
