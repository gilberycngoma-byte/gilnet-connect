import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_VERSION } from "@/version.js";

const { fetchLatestAppUpdate, fetchDeploymentVersion, electronBridge } = vi.hoisted(() => ({
  fetchLatestAppUpdate: vi.fn(),
  fetchDeploymentVersion: vi.fn(),
  electronBridge: {
    current: null as null | {
      checkForUpdates: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    },
  },
}));

vi.mock("@/lib/app-updates", () => ({ fetchLatestAppUpdate }));
vi.mock("@/lib/version", () => ({
  APP_BUILD_ID: "commit-old",
  fetchDeploymentVersion,
  getVersionStatus: (
    latestVersion: string,
    installedVersion: string,
    latestBuildId?: string,
    installedBuildId?: string,
  ) => {
    if (latestVersion > installedVersion) return "update-available";
    if (latestBuildId && installedBuildId && latestBuildId !== installedBuildId)
      return "update-available";
    return latestVersion < installedVersion ? "installed-newer" : "up-to-date";
  },
}));
vi.mock("@/lib/electron", () => ({
  getElectronBridge: () => electronBridge.current,
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => false },
}));

import { useAppUpdate } from "@/hooks/useAppUpdate";

const [major, minor, patch] = APP_VERSION.split(".").map(Number);
const nextVersion = `${major}.${minor}.${(patch ?? 0) + 1}`;
const latestUpdate = {
  version: nextVersion,
  apk_url: `https://github.com/gilberycngoma-byte/gilnet-connect/releases/download/v${nextVersion}/gilnet-gpm.apk`,
  message: "Faster check-in",
  force_update: false,
  created_at: "2026-11-21T12:00:00.000Z",
};

afterEach(() => {
  vi.restoreAllMocks();
});

beforeEach(() => {
  electronBridge.current = null;
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  fetchLatestAppUpdate.mockReset().mockResolvedValue(latestUpdate);
  fetchDeploymentVersion.mockReset().mockResolvedValue({
    latestStable: APP_VERSION,
    releaseNotes: "",
    forced: false,
    buildId: "commit-new",
  });
});

describe("app update startup hook", () => {
  it("shows a new Vercel web deployment as soon as the root app checks", async () => {
    const { result } = renderHook(() => useAppUpdate());

    await waitFor(() => expect(result.current.showUpdate).toBe(true));
    expect(result.current.update).toEqual({
      version: APP_VERSION,
      message: "A new web deployment is available.",
      force_update: false,
      target: "web",
      updateId: "commit-new",
    });
    expect(fetchLatestAppUpdate).not.toHaveBeenCalled();
  });

  it("retries after connectivity returns", async () => {
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const { result } = renderHook(() => useAppUpdate());

    expect(fetchDeploymentVersion).not.toHaveBeenCalled();
    online.mockReturnValue(true);
    act(() => window.dispatchEvent(new Event("online")));

    await waitFor(() => expect(result.current.showUpdate).toBe(true));
    expect(fetchDeploymentVersion).toHaveBeenCalledTimes(1);
  });

  it("checks the Electron release feed and shows desktop updates", async () => {
    const checkForUpdates = vi.fn().mockResolvedValue({
      available: true,
      version: nextVersion,
      releaseNotes: "Desktop fixes",
    });
    electronBridge.current = { checkForUpdates, update: vi.fn() };

    const { result } = renderHook(() => useAppUpdate());

    await waitFor(() => expect(result.current.showUpdate).toBe(true));
    expect(fetchLatestAppUpdate).not.toHaveBeenCalled();
    expect(result.current.update).toEqual({
      version: nextVersion,
      message: "Desktop fixes",
      force_update: false,
      target: "electron",
    });
  });

  it("does not reopen the same optional update after Later is chosen", async () => {
    const { result } = renderHook(() => useAppUpdate());
    await waitFor(() => expect(result.current.showUpdate).toBe(true));

    act(() => result.current.dismissUpdate());
    act(() => window.dispatchEvent(new Event("online")));
    await waitFor(() => expect(fetchDeploymentVersion).toHaveBeenCalledTimes(2));

    expect(result.current.showUpdate).toBe(false);
  });
});
