import { beforeEach, describe, expect, it, vi } from "vitest";

const { current, download, set, fetchDeploymentVersion } = vi.hoisted(() => ({
  current: vi.fn(),
  download: vi.fn(),
  set: vi.fn(),
  fetchDeploymentVersion: vi.fn(),
}));

vi.mock("@capgo/capacitor-updater", () => ({
  CapacitorUpdater: { current, download, set },
}));
vi.mock("@/lib/version", () => ({
  APP_BUILD_ID: "installed-build",
  compareVersions: (left: string, right: string) => {
    const a = left.split(".").map(Number);
    const b = right.split(".").map(Number);
    for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
      const difference = (a[index] ?? 0) - (b[index] ?? 0);
      if (difference) return difference > 0 ? 1 : -1;
    }
    return 0;
  },
  fetchDeploymentVersion,
}));

import {
  applyNativeBundleUpdate,
  fetchNativeBundleRelease,
  NATIVE_UPDATE_ORIGIN,
} from "@/lib/native-app-updates";
import { keys } from "@/lib/db";

const release = {
  latestStable: "2.5.8",
  releaseNotes: "",
  forced: false,
  buildId: "new-build",
  androidBundleUrl: `${NATIVE_UPDATE_ORIGIN}/ota/android-2.5.8-new-build.zip`,
  androidBundleVersion: "2.5.8-new-build",
  androidBundleChecksum: "a".repeat(64),
};

beforeEach(() => {
  localStorage.clear();
  current.mockReset().mockResolvedValue({
    bundle: { id: "builtin", version: "2.5.7" },
    native: "2.5.7",
  });
  download.mockReset().mockResolvedValue({ id: "downloaded-bundle" });
  set.mockReset().mockResolvedValue(undefined);
  fetchDeploymentVersion.mockReset().mockResolvedValue(release);
});

describe("Android Vercel bundle updates", () => {
  it("detects a newer deployment while retaining the installed app version", async () => {
    await expect(fetchNativeBundleRelease()).resolves.toMatchObject({
      ...release,
      androidBundleAvailable: true,
    });
  });

  it("detects a new OTA bundle without changing the app version", async () => {
    const sameVersionRelease = {
      ...release,
      latestStable: "2.5.7",
      buildId: "new-build",
      androidBundleVersion: "2.5.7-new-build",
      androidBundleUrl: `${NATIVE_UPDATE_ORIGIN}/ota/android-2.5.7-new-build.zip`,
    };
    fetchDeploymentVersion.mockResolvedValue(sameVersionRelease);
    current.mockResolvedValue({
      bundle: { id: "builtin", version: "2.5.7" },
      native: "2.5.7",
    });

    await expect(fetchNativeBundleRelease()).resolves.toMatchObject({
      ...sameVersionRelease,
      androidBundleAvailable: true,
    });
  });

  it("does not offer a bundle that is already active", async () => {
    current.mockResolvedValue({
      bundle: { id: "active-bundle", version: release.androidBundleVersion },
      native: "2.5.7",
    });

    await expect(fetchNativeBundleRelease()).resolves.toMatchObject({
      androidBundleAvailable: false,
    });
  });

  it("refuses to install while local changes are waiting to sync", async () => {
    localStorage.setItem(keys.outbox("PROPERTY"), JSON.stringify({ "rooms:1": { revision: 1 } }));

    await expect(
      applyNativeBundleUpdate(
        {
          androidBundleUrl: release.androidBundleUrl,
          androidBundleVersion: release.androidBundleVersion,
          androidBundleChecksum: release.androidBundleChecksum,
        },
        "PROPERTY",
      ),
    ).rejects.toThrow("Push the 1 pending change before installing this update.");
    expect(download).not.toHaveBeenCalled();
  });

  it("downloads only from the Vercel origin before activating the bundle", async () => {
    await applyNativeBundleUpdate(
      {
        androidBundleUrl: release.androidBundleUrl,
        androidBundleVersion: release.androidBundleVersion,
        androidBundleChecksum: release.androidBundleChecksum,
      },
      "PROPERTY",
    );

    expect(download).toHaveBeenCalledWith({
      url: release.androidBundleUrl,
      version: release.androidBundleVersion,
      checksum: release.androidBundleChecksum,
    });
    expect(set).toHaveBeenCalledWith({ id: "downloaded-bundle" });
  });

  it("rejects bundle URLs outside the configured Vercel origin", async () => {
    await expect(
      applyNativeBundleUpdate(
        {
          androidBundleUrl: "https://updates.example.com/android.zip",
          androidBundleVersion: release.androidBundleVersion,
          androidBundleChecksum: release.androidBundleChecksum,
        },
        "PROPERTY",
      ),
    ).rejects.toThrow("not hosted on the trusted Vercel deployment");
    expect(download).not.toHaveBeenCalled();
  });

  it("ignores bundle metadata that does not include a valid checksum", async () => {
    fetchDeploymentVersion.mockResolvedValue({
      ...release,
      androidBundleChecksum: "",
    });

    await expect(fetchNativeBundleRelease()).resolves.toBeNull();
    expect(current).not.toHaveBeenCalled();
  });

  it("rejects an invalid checksum before downloading", async () => {
    await expect(
      applyNativeBundleUpdate(
        {
          androidBundleUrl: release.androidBundleUrl,
          androidBundleVersion: release.androidBundleVersion,
          androidBundleChecksum: "not-a-checksum",
        },
        "PROPERTY",
      ),
    ).rejects.toThrow("The Android update checksum is invalid.");
    expect(download).not.toHaveBeenCalled();
  });
});
