import { CapacitorUpdater } from "@capgo/capacitor-updater";
import { APP_BUILD_ID, compareVersions, fetchDeploymentVersion } from "@/lib/version";
import { keys, read } from "@/lib/db";

export const NATIVE_UPDATE_ORIGIN = "https://gilnet-gpm-connect.vercel.app";

export async function fetchNativeBundleRelease() {
  const deployment = await fetchDeploymentVersion(NATIVE_UPDATE_ORIGIN);
  const { androidBundleUrl, androidBundleVersion, androidBundleChecksum } = deployment ?? {};
  if (!deployment || !androidBundleUrl || !androidBundleVersion || !androidBundleChecksum) {
    return null;
  }

  const current = await CapacitorUpdater.current();
  const activeVersion = current.bundle.id === "builtin" ? current.native : current.bundle.version;
  const activeStableVersion = /^(\d+\.\d+\.\d+)/.exec(activeVersion)?.[1] ?? activeVersion;
  const versionComparison = compareVersions(deployment.latestStable, activeStableVersion);
  const androidBundleAvailable =
    versionComparison > 0 ||
    (versionComparison === 0 &&
      (current.bundle.id === "builtin"
        ? deployment.buildId !== APP_BUILD_ID
        : current.bundle.version !== deployment.androidBundleVersion));

  return {
    ...deployment,
    androidBundleUrl,
    androidBundleVersion,
    androidBundleChecksum,
    androidBundleAvailable,
  };
}

export async function applyNativeBundleUpdate(
  update: {
    androidBundleUrl: string;
    androidBundleVersion: string;
    androidBundleChecksum: string;
  },
  propertyCode: string,
) {
  if (!propertyCode) throw new Error("Sign in before installing an app update.");
  const outbox = read<Record<string, unknown>>(keys.outbox(propertyCode), {});
  const pendingCount = Object.keys(outbox).length;
  if (pendingCount) {
    throw new Error(
      `Push the ${pendingCount} pending change${pendingCount === 1 ? "" : "s"} before installing this update.`,
    );
  }

  const bundleUrl = new URL(update.androidBundleUrl);
  if (bundleUrl.protocol !== "https:" || bundleUrl.origin !== NATIVE_UPDATE_ORIGIN) {
    throw new Error("The Android update bundle is not hosted on the trusted Vercel deployment.");
  }
  if (!/^\d+\.\d+\.\d+-[A-Za-z0-9-]+$/.test(update.androidBundleVersion)) {
    throw new Error("The Android update version is invalid.");
  }
  if (!/^[a-fA-F0-9]{64}$/.test(update.androidBundleChecksum)) {
    throw new Error("The Android update checksum is invalid.");
  }

  const bundle = await CapacitorUpdater.download({
    url: bundleUrl.href,
    version: update.androidBundleVersion,
    checksum: update.androidBundleChecksum,
  });
  await CapacitorUpdater.set({ id: bundle.id });
}
