import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { from, maybeSingle, order, limit } = vi.hoisted(() => ({
  from: vi.fn(),
  maybeSingle: vi.fn(),
  order: vi.fn(),
  limit: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from },
}));

import { fetchLatestAppUpdate } from "@/lib/app-updates";
import { APP_VERSION } from "@/version.js";

afterEach(() => {
  vi.restoreAllMocks();
});

beforeEach(() => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  from.mockReset().mockReturnValue({
    select: () => ({
      order: (...args: unknown[]) => {
        order(...args);
        return {
          limit: (...limitArgs: unknown[]) => {
            limit(...limitArgs);
            return { maybeSingle };
          },
        };
      },
    }),
  });
  maybeSingle.mockReset();
  order.mockReset();
  limit.mockReset();
});

describe("startup app updates", () => {
  it("uses the package version in the built app", () => {
    const packageMetadata = JSON.parse(readFileSync("package.json", "utf8")) as {
      version: string;
    };
    expect(APP_VERSION).toBe(packageMetadata.version);
  });

  it("loads the newest update metadata from Supabase", async () => {
    const update = {
      version: "2.5.9",
      apk_url:
        "https://github.com/gilberycngoma-byte/gilnet-connect/releases/download/v2.5.9/gilnet-gpm.apk",
      message: "Faster check-in",
      force_update: false,
      created_at: "2026-11-21T12:00:00.000Z",
    };
    maybeSingle.mockResolvedValue({ data: update, error: null });

    await expect(fetchLatestAppUpdate()).resolves.toEqual(update);

    expect(from).toHaveBeenCalledWith("app_updates");
    expect(order).toHaveBeenCalledWith("created_at", { ascending: false });
    expect(limit).toHaveBeenCalledWith(1);
  });

  it("skips the network query while offline", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);

    await expect(fetchLatestAppUpdate()).resolves.toBeNull();

    expect(from).not.toHaveBeenCalled();
  });

  it("rejects insecure download links", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    maybeSingle.mockResolvedValue({
      data: {
        version: "2.5.9",
        apk_url: "http://downloads.example/app.apk",
        message: "Update",
        force_update: false,
        created_at: "2026-11-21T12:00:00.000Z",
      },
      error: null,
    });

    await expect(fetchLatestAppUpdate()).resolves.toBeNull();
    expect(console.error).toHaveBeenCalledWith(
      "Supabase returned an app update URL that is not HTTPS.",
    );
  });

  it("logs update query errors and keeps the app usable", async () => {
    const queryError = { message: "Connection unavailable" };
    vi.spyOn(console, "error").mockImplementation(() => {});
    maybeSingle.mockResolvedValue({ data: null, error: queryError });

    await expect(fetchLatestAppUpdate()).resolves.toBeNull();
    expect(console.error).toHaveBeenCalledWith("Could not check for app updates.", queryError);
  });
});
