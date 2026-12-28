type UpdateInfo = {
  version: string;
  releaseNotes?: string | Array<string | { note: string }>;
};

type Updater = {
  setFeedURL: (feed: { provider: "generic"; url: string }) => void;
  checkForUpdates: () => Promise<{ isUpdateAvailable: boolean; updateInfo: UpdateInfo } | null>;
  downloadUpdate: () => Promise<unknown>;
  quitAndInstall: () => void;
};

type FetchResponse = {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
};

export function checkForVercelUpdate(
  updater: Updater,
  installedVersion: string,
  fetchImpl?: (url: string, init: { cache: "no-store" }) => Promise<FetchResponse>,
): Promise<{ available: boolean; version: string; releaseNotes: string }>;

export function installVercelUpdate(
  updater: Updater,
  installedVersion: string,
  fetchImpl?: (url: string, init: { cache: "no-store" }) => Promise<FetchResponse>,
): Promise<void>;
