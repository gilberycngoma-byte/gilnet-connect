const VERCEL_MANIFEST_URL = "https://gilnet-gpm-connect.vercel.app/deployment-version.json";
const TRUSTED_UPDATE_FEED_URL =
  "https://github.com/gilberycngoma-byte/gilnet-connect/releases/latest/download/";

function compareVersions(left, right) {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference) return difference > 0 ? 1 : -1;
  }
  return 0;
}

function isValidVersion(version) {
  return typeof version === "string" && /^\d+\.\d+\.\d+$/.test(version);
}

async function checkForVercelUpdate(updater, installedVersion, fetchImpl = fetch) {
  const response = await fetchImpl(VERCEL_MANIFEST_URL, { cache: "no-store" });
  if (!response.ok) {
    throw new Error(`Could not check the Vercel release manifest (${response.status}).`);
  }

  const manifest = await response.json();
  const windowsReleaseBase = `https://github.com/gilberycngoma-byte/gilnet-connect/releases/download/v${manifest?.latestStable}/`;
  if (
    !manifest ||
    typeof manifest !== "object" ||
    !isValidVersion(manifest.latestStable) ||
    typeof manifest.windowsUpdateFeedUrl !== "string" ||
    manifest.windowsUpdateFeedUrl !== TRUSTED_UPDATE_FEED_URL ||
    manifest.windowsInstallerUrl !==
      `${windowsReleaseBase}GILNET-GPM-CONNECT-${manifest.latestStable}-Setup.exe`
  ) {
    throw new Error("The Vercel manifest has invalid Windows update information.");
  }

  if (compareVersions(manifest.latestStable, installedVersion) <= 0) {
    return {
      available: false,
      version: manifest.latestStable,
      releaseNotes: typeof manifest.releaseNotes === "string" ? manifest.releaseNotes : "",
    };
  }

  updater.setFeedURL({ provider: "generic", url: manifest.windowsUpdateFeedUrl });
  const result = await updater.checkForUpdates();
  if (!result) throw new Error("The Windows installer feed returned no update information.");
  if (!result.isUpdateAvailable || result.updateInfo.version !== manifest.latestStable) {
    throw new Error(
      `Vercel lists Windows version ${manifest.latestStable}, but the matching installer is not published yet.`,
    );
  }

  const notes = result.updateInfo.releaseNotes;
  const releaseNotes =
    typeof manifest.releaseNotes === "string" && manifest.releaseNotes
      ? manifest.releaseNotes
      : typeof notes === "string"
        ? notes
        : Array.isArray(notes)
          ? notes
              .map((entry) => (typeof entry === "string" ? entry : entry.note))
              .filter(Boolean)
              .join("\n")
          : "";

  return { available: true, version: manifest.latestStable, releaseNotes };
}

async function installVercelUpdate(updater, installedVersion, fetchImpl = fetch) {
  const update = await checkForVercelUpdate(updater, installedVersion, fetchImpl);
  if (!update.available) {
    throw new Error("There is no newer Windows app version published on Vercel.");
  }
  await updater.downloadUpdate();
  updater.quitAndInstall();
}

module.exports = { checkForVercelUpdate, installVercelUpdate };
