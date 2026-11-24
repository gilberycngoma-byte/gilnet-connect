import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";

export type AppUpdate = Database["public"]["Tables"]["app_updates"]["Row"];

export async function fetchLatestAppUpdate(): Promise<AppUpdate | null> {
  if (typeof navigator !== "undefined" && !navigator.onLine) return null;

  try {
    const { data, error } = await supabase
      .from("app_updates")
      .select("version, apk_url, message, force_update, created_at")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      console.error("Could not check for app updates.", error);
      return null;
    }
    if (!data) return null;
    if (
      !/^\d+\.\d+\.\d+$/.test(data.version) ||
      typeof data.message !== "string" ||
      typeof data.force_update !== "boolean"
    ) {
      console.error("Supabase returned an invalid app update record.");
      return null;
    }

    const apkUrl = new URL(data.apk_url);
    if (apkUrl.protocol !== "https:") {
      console.error("Supabase returned an app update URL that is not HTTPS.");
      return null;
    }

    return data;
  } catch (error) {
    console.error("Could not check for app updates.", error);
    return null;
  }
}
