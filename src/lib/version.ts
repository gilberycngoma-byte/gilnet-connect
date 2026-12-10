import { supabase } from "@/integrations/supabase/client";
import { APP_VERSION } from "../version.js";

export const APP_NAME = "GILNET GPM CONNECT - Property Management System";
export { APP_VERSION };
export const BUILD_DATE = "2026-12-08";
export const MIN_SUPPORTED_VERSION = "2.0.0";
export const SUPPORT_EMAIL = "support.gilnet.property.manager@gmail.com";
declare const __GPM_BUILD_ID__: string;
export const APP_BUILD_ID =
  typeof __GPM_BUILD_ID__ === "undefined" ? APP_VERSION : __GPM_BUILD_ID__;

export type VersionInfo = {
  latestStable: string;
  releaseNotes: string;
  forced: boolean;
  buildId?: string;
  androidBundleUrl?: string;
  androidBundleVersion?: string;
  androidBundleChecksum?: string;
  androidBundleAvailable?: boolean;
  apkUrl?: string;
  publicUrl?: string;
  fileName?: string;
};

export type DeploymentVersionInfo = VersionInfo & { buildId: string };

/** Returns 1 if a > b, -1 if a < b, 0 if equal. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  return 0;
}

export function getVersionStatus(
  latestVersion: string,
  installedVersion: string,
  latestBuildId?: string,
  installedBuildId?: string,
): "update-available" | "installed-newer" | "up-to-date" {
  const comparison = compareVersions(latestVersion, installedVersion);
  if (comparison > 0) return "update-available";
  if (comparison < 0) return "installed-newer";
  if (latestBuildId && installedBuildId && latestBuildId !== installedBuildId)
    return "update-available";
  return "up-to-date";
}

export async function fetchDeploymentVersion(
  baseUrl?: string,
): Promise<DeploymentVersionInfo | null> {
  if (typeof window === "undefined") return null;
  try {
    const manifestUrl = new URL("/deployment-version.json", baseUrl ?? window.location.origin);
    const response = await fetch(manifestUrl, { cache: "no-store" });
    if (!response.ok) return null;

    const data: unknown = await response.json();
    if (
      typeof data !== "object" ||
      data === null ||
      !("latestStable" in data) ||
      typeof data.latestStable !== "string" ||
      !/^\d+\.\d+\.\d+$/.test(data.latestStable) ||
      !("buildId" in data) ||
      typeof data.buildId !== "string" ||
      !data.buildId
    ) {
      console.error("The Vercel deployment has no valid version manifest.");
      return null;
    }

    let androidBundleUrl: string | undefined;
    let androidBundleVersion: string | undefined;
    let androidBundleChecksum: string | undefined;
    if (
      "androidBundleUrl" in data &&
      typeof data.androidBundleUrl === "string" &&
      "androidBundleVersion" in data &&
      typeof data.androidBundleVersion === "string" &&
      /^\d+\.\d+\.\d+-[A-Za-z0-9-]+$/.test(data.androidBundleVersion) &&
      "androidBundleChecksum" in data &&
      typeof data.androidBundleChecksum === "string" &&
      /^[a-fA-F0-9]{64}$/.test(data.androidBundleChecksum)
    ) {
      const bundleUrl = new URL(data.androidBundleUrl, manifestUrl);
      if (bundleUrl.protocol === "https:" && bundleUrl.origin === manifestUrl.origin) {
        androidBundleUrl = bundleUrl.href;
        androidBundleVersion = data.androidBundleVersion;
        androidBundleChecksum = data.androidBundleChecksum;
      } else {
        console.error("The Vercel deployment has an invalid Android bundle URL.");
      }
    } else if ("androidBundleUrl" in data || "androidBundleVersion" in data) {
      console.error("The Vercel deployment has incomplete Android bundle metadata.");
    }

    return {
      latestStable: data.latestStable,
      releaseNotes:
        "releaseNotes" in data && typeof data.releaseNotes === "string" ? data.releaseNotes : "",
      forced: false,
      buildId: data.buildId,
      ...(androidBundleUrl && androidBundleVersion && androidBundleChecksum
        ? { androidBundleUrl, androidBundleVersion, androidBundleChecksum }
        : {}),
    };
  } catch (error) {
    console.error("Could not check the Vercel deployment version.", error);
    return null;
  }
}

export async function fetchLatestVersion(): Promise<VersionInfo | null> {
  try {
    const { data, error } = await supabase
      .from("app_versions")
      .select("version, release_notes, forced, public_url, apk_url, file_name")
      .eq("is_latest", true)
      .maybeSingle();
    if (error) {
      console.error("Could not check Supabase app versions.", error);
      return null;
    }
    if (
      !data ||
      !/^\d+\.\d+\.\d+$/.test(data.version) ||
      typeof data.release_notes !== "string" ||
      typeof data.forced !== "boolean"
    ) {
      console.error("Supabase has no valid latest app version.");
      return null;
    }
    return {
      latestStable: data.version,
      releaseNotes: data.release_notes,
      forced: data.forced,
      ...(data.apk_url ? { apkUrl: data.apk_url } : {}),
      ...(data.public_url ? { publicUrl: data.public_url } : {}),
      ...(data.file_name ? { fileName: data.file_name } : {}),
    };
  } catch (error) {
    console.error("Could not check Supabase app versions.", error);
    return null;
  }
}
