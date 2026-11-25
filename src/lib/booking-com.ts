import { supabase } from "@/integrations/supabase/client";

export type BookingComConnection = {
  property_code: string;
  external_property_id: string;
  enabled: boolean;
  last_sync_at: string | null;
  last_success_at: string | null;
  last_error: string | null;
};

export type BookingComSyncSummary = {
  received: number;
  imported: number;
  updated: number;
  cancelled: number;
  unacknowledged: number;
  error: string | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function callBookingCom<T extends Record<string, unknown>>(
  body: Record<string, unknown>,
): Promise<T> {
  const { data, error } = await supabase.functions.invoke<unknown>("gpm-booking-com", { body });
  if (error) {
    if (error.context instanceof Response) {
      const responseBody: unknown = await error.context
        .clone()
        .json()
        .catch(() => undefined);
      if (isRecord(responseBody) && typeof responseBody["error"] === "string") {
        throw new Error(responseBody["error"]);
      }
      if (isRecord(responseBody) && typeof responseBody["message"] === "string") {
        const code = typeof responseBody["code"] === "string" ? ` (${responseBody["code"]})` : "";
        throw new Error(`${responseBody["message"]}${code}`);
      }
    }
    throw new Error(error.message || "The Booking.com request failed.");
  }
  if (!isRecord(data)) throw new Error("The Booking.com service returned an invalid response.");
  if (typeof data["error"] === "string") throw new Error(data["error"]);
  return data as T;
}
