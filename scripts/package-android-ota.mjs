import { readdir, readFile, mkdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";

if (process.env["VERCEL"] !== "1") process.exit(0);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const clientDirectory = path.join(root, "dist", "client");
const staticDirectory = path.join(root, ".vercel", "output", "static");
const manifestPath = path.join(staticDirectory, "deployment-version.json");
const packageJson = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));

if (typeof manifest.buildId !== "string" || !manifest.buildId) {
  throw new Error("The Vercel build has no deployment identifier for its Android update bundle.");
}

const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
const buildCommand =
  process.platform === "win32" ? process.env["ComSpec"] || "cmd.exe" : npmCommand;
function runNpmScript(script, env, purpose) {
  const args =
    process.platform === "win32"
      ? ["/d", "/s", "/c", `${npmCommand} run ${script}`]
      : ["run", script];
  const result = spawnSync(buildCommand, args, {
    cwd: root,
    env,
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Could not ${purpose} (exit ${result.status}).`);
  }
}

const webEnvironment = { ...process.env };
delete webEnvironment.VERCEL;
delete webEnvironment.GILNET_ANDROID_COMPAT;
runNpmScript("build", webEnvironment, "prepare the Vercel client assets");
const webShellResult = spawnSync(
  process.execPath,
  [path.join(root, "scripts", "prepare-android-web.mjs")],
  {
    cwd: root,
    env: webEnvironment,
    stdio: "inherit",
    windowsHide: true,
  },
);
if (webShellResult.error) throw webShellResult.error;
if (webShellResult.status !== 0) {
  throw new Error(`Could not render the Vercel client shell (exit ${webShellResult.status}).`);
}

const clientHtml = await readFile(path.join(clientDirectory, "index.html"), "utf8");
if (!clientHtml.includes('src="/assets/index-') || clientHtml.includes("/src/main.tsx")) {
  throw new Error("The Vercel app shell does not point to its compiled client entry.");
}

async function copyDirectory(sourceDirectory, destinationDirectory) {
  await mkdir(destinationDirectory, { recursive: true });
  for (const entry of await readdir(sourceDirectory, { withFileTypes: true })) {
    const sourcePath = path.join(sourceDirectory, entry.name);
    const destinationPath = path.join(destinationDirectory, entry.name);
    if (entry.isDirectory()) {
      await copyDirectory(sourcePath, destinationPath);
    } else if (entry.isFile()) {
      await writeFile(destinationPath, await readFile(sourcePath));
    }
  }
}

await copyDirectory(path.join(clientDirectory, "assets"), path.join(staticDirectory, "assets"));

const rendererTemplatePath = path.join(
  root,
  ".vercel",
  "output",
  "functions",
  "__server.func",
  "_chunks",
  "renderer-template.mjs",
);
const rendererTemplate = await readFile(rendererTemplatePath, "utf8");
const htmlResponsePattern = /new HTTPResponse\("(?:\\.|[^"\\])*"/s;
if (!htmlResponsePattern.test(rendererTemplate)) {
  throw new Error("The Vercel server output has no replaceable HTML shell.");
}
await writeFile(
  rendererTemplatePath,
  rendererTemplate.replace(htmlResponsePattern, `new HTTPResponse(${JSON.stringify(clientHtml)}`),
  "utf8",
);

const androidEnvironment = { ...process.env, GILNET_ANDROID_COMPAT: "1" };
delete androidEnvironment.VERCEL;
runNpmScript("android:sync", androidEnvironment, "prepare the Android update bundle");

const files = {};
async function addDirectory(directory, relativeDirectory = "") {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const relativePath = path.posix.join(relativeDirectory, entry.name);
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      await addDirectory(fullPath, relativePath);
    } else if (entry.isFile() && entry.name !== "desktop-supabase-config.json") {
      files[relativePath] = new Uint8Array(await readFile(fullPath));
    }
  }
}

await addDirectory(clientDirectory);
if (!files["index.html"] || Object.keys(files).length < 2) {
  throw new Error("The Android update archive is missing its app shell or bundled assets.");
}

const buildSuffix = manifest.buildId.slice(0, 12).replace(/[^A-Za-z0-9-]/g, "-");
const androidBundleVersion = `${packageJson.version}-${buildSuffix}`;
const archiveName = `android-${androidBundleVersion}.zip`;
const archivePath = `/ota/${archiveName}`;
const otaDirectory = path.join(staticDirectory, "ota");
await mkdir(otaDirectory, { recursive: true });
const archive = zipSync(files, { level: 6 });
await writeFile(path.join(otaDirectory, archiveName), archive);

manifest.androidBundleVersion = androidBundleVersion;
manifest.androidBundleUrl = archivePath;
manifest.androidBundleChecksum = createHash("sha256").update(archive).digest("hex");
await writeFile(manifestPath, JSON.stringify(manifest), "utf8");
console.log(`Prepared Android live-update bundle ${archiveName}.`);
