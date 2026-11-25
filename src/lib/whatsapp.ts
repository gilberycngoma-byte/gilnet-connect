import { supabase } from "@/integrations/supabase/client";

export type WhatsAppConnection = {
  phone_number_id: string;
  messaging_account_id: string;
  display_phone: string;
  verified_name: string | null;
  enabled: boolean;
  safe_mode: boolean;
  updated_at?: string;
};

export type WhatsAppMessage = {
  provider_message_id: string;
  guest_phone: string;
  guest_name: string | null;
  direction: "inbound" | "outbound";
  message_type: string;
  body: string;
  status: string;
  created_at: string;
};

export type WhatsAppPreference = {
  guest_phone: string;
  status: "pending" | "opted_in" | "opted_out";
  consent_source: string | null;
  updated_at: string;
};

export type WhatsAppInbox = {
  connection: WhatsAppConnection | null;
  messages: WhatsAppMessage[];
  preferences: WhatsAppPreference[];
};

export type WhatsAppMessages = Pick<WhatsAppInbox, "messages" | "preferences">;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function callWhatsApp<T extends Record<string, unknown>>(
  body: Record<string, unknown>,
): Promise<T> {
  const { data, error } = await supabase.functions.invoke<unknown>("gpm-whatsapp", { body });
  if (error) {
    if (error.context instanceof Response) {
      const responseBody: unknown = await error.context
        .clone()
        .json()
        .catch(() => undefined);
      if (isRecord(responseBody) && typeof responseBody["error"] === "string") {
        throw new Error(responseBody["error"]);
      }
    }
    throw new Error(error.message || "The WhatsApp request failed.");
  }
  if (!isRecord(data)) throw new Error("The WhatsApp service returned an invalid response.");
  if (typeof data["error"] === "string") throw new Error(data["error"]);
  return data as T;
}
