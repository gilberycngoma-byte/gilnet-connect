import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [bump, ...noteParts] = process.argv.slice(2);
const releaseNotes = noteParts.join(" ").trim();

if (!["major", "minor", "patch"].includes(bump) || !releaseNotes) {
  throw new Error('Usage: npm run release:prepare -- <major|minor|patch> "Release notes"');
}

const packagePath = path.join(root, "package.json");
const lockPath = path.join(root, "package-lock.json");
const versionPath = path.join(root, "src", "lib", "version.ts");
const appVersionPath = path.join(root, "src", "version.js");
const manifestPath = path.join(root, "public", "version.json");
const releaseBaseUrl = "https://github.com/gilberycngoma-byte/gilnet-connect/releases/download";
const packageJson = JSON.parse(await readFile(packagePath, "utf8"));
const currentVersion = packageJson.version;
const packageLock = JSON.parse(await readFile(lockPath, "utf8"));
const versionMatch = /^(\d+)\.(\d+)\.(\d+)$/.exec(packageJson.version);
if (!versionMatch) throw new Error(`Invalid package version: ${packageJson.version}`);

const [, majorText, minorText, patchText] = versionMatch;
let major = Number(majorText);
let minor = Number(minorText);
let patch = Number(patchText);
if (bump === "major") {
  major += 1;
  minor = 0;
  patch = 0;
} else if (bump === "minor") {
  minor += 1;
  patch = 0;
} else {
  patch += 1;
}
const version = `${major}.${minor}.${patch}`;

const versionSource = await readFile(versionPath, "utf8");
const appVersionSource = await readFile(appVersionPath, "utf8");
if (
  !versionSource.includes('import { APP_VERSION } from "../version.js";') ||
  !versionSource.includes("export { APP_VERSION };") ||
  !appVersionSource.includes('import packageMetadata from "../package.json";') ||
  !appVersionSource.includes("export const APP_VERSION = packageMetadata.version;")
) {
  throw new Error("The app version must be derived from package.json.");
}
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
if (manifest.latestStable !== packageJson.version) {
  throw new Error("package.json and public/version.json versions do not match.");
}

packageJson.version = version;
packageLock.version = version;
packageLock.packages[""].version = version;
manifest.latestStable = version;
manifest.releaseNotes = releaseNotes;
manifest.forced = false;
manifest.publicUrl = `${releaseBaseUrl}/v${version}/GILNET-GPM-CONNECT-${version}-Setup.exe`;
manifest.apkUrl = `${releaseBaseUrl}/v${version}/gilnet-gpm.apk`;

const nextVersionSource = versionSource.replace(
  /BUILD_DATE = "\d{4}-\d{2}-\d{2}"/,
  `BUILD_DATE = "${new Date().toISOString().slice(0, 10)}"`,
);
await writeFile(packagePath, `${JSON.stringify(packageJson, null, 2)}\n`, "utf8");
await writeFile(lockPath, `${JSON.stringify(packageLock, null, 2)}\n`, "utf8");
await writeFile(versionPath, nextVersionSource, "utf8");
await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

console.log(
  `Prepared release ${version}. Upload the Windows installer, .blockmap, latest.yml, and signed APK to the Supabase installers bucket, then publish the app_versions row.`,
);
