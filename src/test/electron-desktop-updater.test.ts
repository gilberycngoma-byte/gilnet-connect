import { beforeEach, describe, expect, it, vi } from "vitest";
import { checkForVercelUpdate, installVercelUpdate } from "../../electron/desktop-updater.cjs";

const feedUrl = "https://github.com/gilberycngoma-byte/gilnet-connect/releases/latest/download/";
const manifest = {
  latestStable: "2.6.7",
  releaseNotes: "Desktop improvements",
  buildId: "commit-new",
  windowsUpdateFeedUrl: feedUrl,
  windowsInstallerUrl:
    "https://github.com/gilberycngoma-byte/gilnet-connect/releases/download/v2.6.7/GILNET-GPM-CONNECT-2.6.7-Setup.exe",
  androidInstallerUrl:
    "https://github.com/gilberycngoma-byte/gilnet-connect/releases/download/v2.6.7/gilnet-gpm.apk",
};

function createUpdater(isUpdateAvailable = true, version = manifest.latestStable) {
  return {
    setFeedURL: vi.fn(),
    checkForUpdates: vi.fn().mockResolvedValue({
      isUpdateAvailable,
      updateInfo: { version, releaseNotes: "Installer notes" },
    }),
    downloadUpdate: vi.fn().mockResolvedValue([]),
    quitAndInstall: vi.fn(),
  };
}

function createFetch(responseManifest = manifest) {
  return vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: vi.fn().mockResolvedValue(responseManifest),
  });
}

describe("Vercel-backed Windows desktop updates", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uses Vercel as the version authority and the published Windows feed for downloads", async () => {
    const updater = createUpdater();
    const fetchManifest = createFetch();

    await expect(checkForVercelUpdate(updater, "2.6.6", fetchManifest)).resolves.toEqual({
      available: true,
      version: "2.6.7",
      releaseNotes: "Desktop improvements",
    });

    expect(fetchManifest).toHaveBeenCalledWith(
      "https://gilnet-gpm-connect.vercel.app/deployment-version.json",
      { cache: "no-store" },
    );
    expect(updater.setFeedURL).toHaveBeenCalledWith({ provider: "generic", url: feedUrl });
    expect(updater.checkForUpdates).toHaveBeenCalledOnce();
  });

  it("reports no update when the Vercel version is already installed", async () => {
    const updater = createUpdater();

    await expect(checkForVercelUpdate(updater, "2.6.7", createFetch())).resolves.toMatchObject({
      available: false,
      version: "2.6.7",
    });
    expect(updater.checkForUpdates).not.toHaveBeenCalled();
  });

  it("refuses to offer an installer whose version differs from the Vercel release", async () => {
    const updater = createUpdater(true, "2.6.6");

    await expect(checkForVercelUpdate(updater, "2.6.5", createFetch())).rejects.toThrow(
      "matching installer is not published yet",
    );
  });

  it("downloads and installs only after the Vercel version matches the Windows feed", async () => {
    const updater = createUpdater();

    await installVercelUpdate(updater, "2.6.6", createFetch());

    expect(updater.downloadUpdate).toHaveBeenCalledOnce();
    expect(updater.quitAndInstall).toHaveBeenCalledOnce();
  });

  it("rejects an update feed that is not the trusted installer bucket", async () => {
    const updater = createUpdater();

    await expect(
      checkForVercelUpdate(
        updater,
        "2.6.6",
        createFetch({ ...manifest, windowsUpdateFeedUrl: "https://updates.example.com/" }),
      ),
    ).rejects.toThrow("invalid Windows update information");
    expect(updater.checkForUpdates).not.toHaveBeenCalled();
  });

  it("rejects a Windows installer URL for a different release version", async () => {
    const updater = createUpdater();

    await expect(
      checkForVercelUpdate(
        updater,
        "2.6.6",
        createFetch({
          ...manifest,
          windowsInstallerUrl:
            "https://github.com/gilberycngoma-byte/gilnet-connect/releases/download/v2.6.6/GILNET-GPM-CONNECT-2.6.6-Setup.exe",
        }),
      ),
    ).rejects.toThrow("invalid Windows update information");
    expect(updater.checkForUpdates).not.toHaveBeenCalled();
  });
});
