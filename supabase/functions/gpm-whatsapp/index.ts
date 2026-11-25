import { createClient } from "npm:@supabase/supabase-js@2";
import {
  classifyConsentReply,
  CONSENT_PROMPT,
  CONSENT_PROMPT_SOURCE,
} from "../_shared/whatsapp-consent.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function normalizePhone(value: string): string {
  return value.replace(/\D/g, "");
}

function constantTimeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

function graphVersion(): string {
  const version = Deno.env.get("WHATSAPP_GRAPH_API_VERSION") ?? "";
  if (!/^v\d+\.\d+$/.test(version)) {
    throw new Error("WHATSAPP_GRAPH_API_VERSION is not configured.");
  }
  return version;
}

async function encryptionKey(): Promise<CryptoKey> {
  const encoded = Deno.env.get("WHATSAPP_ENCRYPTION_KEY") ?? "";
  let raw: Uint8Array;
  try {
    raw = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
  } catch {
    throw new Error("WHATSAPP_ENCRYPTION_KEY must be a base64-encoded 32-byte key.");
  }
  if (raw.length !== 32) {
    throw new Error("WHATSAPP_ENCRYPTION_KEY must be a base64-encoded 32-byte key.");
  }
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function encryptToken(token: string): Promise<string> {
  const key = await encryptionKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(token),
  );
  const combined = new Uint8Array(iv.length + ciphertext.byteLength);
  combined.set(iv);
  combined.set(new Uint8Array(ciphertext), iv.length);
  return btoa(String.fromCharCode(...combined));
}

async function decryptToken(value: string): Promise<string> {
  const key = await encryptionKey();
  const combined = Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
  if (combined.length <= 12) throw new Error("The stored WhatsApp credential is invalid.");
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: combined.slice(0, 12) },
    key,
    combined.slice(12),
  );
  return new TextDecoder().decode(plaintext);
}

async function verifyWebhookSignature(rawBody: string, signature: string): Promise<boolean> {
  const secret = Deno.env.get("WHATSAPP_APP_SECRET") ?? "";
  if (!secret || !/^sha256=[a-f0-9]{64}$/i.test(signature)) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody)),
  );
  const expected = `sha256=${Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  return constantTimeEqual(expected, signature.toLowerCase());
}

function serviceClient() {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("Supabase server credentials are not configured.");
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

type AccessResult =
  | {
      ok: true;
      client: ReturnType<typeof serviceClient>;
      user: { id: string };
      propertyCode: string;
      role: string;
    }
  | { ok: false; response: Response };

async function propertyForToken(token: string): Promise<AccessResult> {
  const client = serviceClient();
  const { data: authData, error: authError } = await client.auth.getUser(token);
  if (authError || !authData.user) {
    return { ok: false, response: jsonResponse({ error: "Sign in again." }, 401) };
  }

  const { data: role, error: roleError } = await client
    .from("user_roles")
    .select("property_code,role")
    .eq("user_id", authData.user.id)
    .maybeSingle();
  if (roleError) {
    console.error("WhatsApp property access lookup failed.", roleError);
    return {
      ok: false,
      response: jsonResponse({ error: "Your property access could not be verified." }, 500),
    };
  }
  if (!role?.property_code) {
    return { ok: false, response: jsonResponse({ error: "Property access required." }, 403) };
  }
  return {
    ok: true,
    client,
    user: authData.user,
    propertyCode: role.property_code,
    role: role.role,
  };
}

function canUseInbox(role: string): boolean {
  return role === "Front Desk";
}

function canConfigure(role: string): boolean {
  return role === "Admin" || role === "property_admin";
}

function parseBody(value: unknown): JsonRecord | null {
  return isRecord(value) ? value : null;
}

async function updatePreference(
  client: ReturnType<typeof serviceClient>,
  propertyCode: string,
  phone: string,
  status: "opted_in" | "opted_out",
  source: string | null,
  userId: string | null,
) {
  const { error } = await client.from("whatsapp_guest_preferences").upsert(
    {
      property_code: propertyCode,
      guest_phone: phone,
      status,
      consent_source: source,
      updated_by: userId,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "property_code,guest_phone" },
  );
  if (error) {
    console.error("WhatsApp guest preference could not be saved.", error);
    throw new Error("The guest WhatsApp preference could not be saved.");
  }
}

function readableMessage(message: JsonRecord, type: string): string {
  const content = isRecord(message[type]) ? message[type] : {};
  if (type === "text" && typeof content["body"] === "string") {
    return content["body"].slice(0, 4096);
  }
  if (type === "image" || type === "video" || type === "document" || type === "audio") {
    const caption = typeof content["caption"] === "string" ? `: ${content["caption"]}` : "";
    return `[${type} message${caption}]`;
  }
  if (type === "revoke") return "[Message deleted in WhatsApp]";
  if (type === "edit" && isRecord(content["text"])) {
    const edited = content["text"]["body"];
    if (typeof edited === "string") return edited.slice(0, 4096);
  }
  return `[${type} message]`;
}

async function saveMessage(
  client: ReturnType<typeof serviceClient>,
  propertyCode: string,
  item: JsonRecord,
  direction: "inbound" | "outbound",
  contactNames: Map<string, string>,
) {
  const providerId = typeof item["id"] === "string" ? item["id"] : "";
  const rawPhone =
    direction === "inbound"
      ? typeof item["from"] === "string"
        ? item["from"]
        : ""
      : typeof item["to"] === "string"
        ? item["to"]
        : "";
  const phone = normalizePhone(rawPhone);
  if (!providerId || phone.length < 8 || phone.length > 15) return;
  const type = typeof item["type"] === "string" ? item["type"] : "unknown";
  const { error } = await client.from("whatsapp_messages").upsert(
    {
      property_code: propertyCode,
      provider_message_id: providerId,
      guest_phone: phone,
      guest_name: contactNames.get(phone) ?? null,
      direction,
      message_type: type,
      body: readableMessage(item, type),
      status: direction === "inbound" ? "received" : "sent",
      created_at:
        typeof item["timestamp"] === "string" && Number.isFinite(Number(item["timestamp"]))
          ? new Date(Number(item["timestamp"]) * 1000).toISOString()
          : new Date().toISOString(),
    },
    { onConflict: "provider_message_id", ignoreDuplicates: true },
  );
  if (error) {
    console.error("WhatsApp message could not be saved.", error);
    throw new Error("WhatsApp webhook message persistence failed.");
  }

  if (direction === "inbound") {
    const body = readableMessage(item, type).trim();
    await recordInboundConsent(client, propertyCode, phone, body);
  }
}

async function recordInboundConsent(
  client: ReturnType<typeof serviceClient>,
  propertyCode: string,
  phone: string,
  body: string,
) {
  const { data: preference, error: preferenceError } = await client
    .from("whatsapp_guest_preferences")
    .select("status")
    .eq("property_code", propertyCode)
    .eq("guest_phone", phone)
    .maybeSingle();
  if (preferenceError) {
    console.error("WhatsApp guest preference lookup failed.", preferenceError);
    throw new Error("The guest WhatsApp preference could not be checked.");
  }

  const status = classifyConsentReply(body, preference?.status === "pending");
  if (status) {
    await updatePreference(
      client,
      propertyCode,
      phone,
      status,
      status === "opted_in" ? "Guest affirmative WhatsApp reply" : "Guest WhatsApp reply",
      null,
    );
    return;
  }
  if (preference) return;

  const { data: claim, error: claimError } = await client
    .from("whatsapp_guest_preferences")
    .upsert(
      {
        property_code: propertyCode,
        guest_phone: phone,
        status: "pending",
        consent_source: CONSENT_PROMPT_SOURCE,
        updated_by: null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "property_code,guest_phone", ignoreDuplicates: true },
    )
    .select("guest_phone")
    .maybeSingle();
  if (claimError) {
    console.error("WhatsApp consent prompt could not be claimed.", claimError);
    throw new Error("The guest WhatsApp consent prompt could not be prepared.");
  }
  if (!claim) return;

  let acceptedByMeta = false;
  try {
    const { data: connection, error: connectionError } = await client
      .from("whatsapp_business_connections")
      .select("phone_number_id,access_token_encrypted,safe_mode")
      .eq("property_code", propertyCode)
      .eq("enabled", true)
      .maybeSingle();
    if (connectionError) {
      console.error("WhatsApp consent prompt connection lookup failed.", connectionError);
      throw new Error("The WhatsApp connection could not be loaded for the consent prompt.");
    }
    if (!connection) throw new Error("The WhatsApp connection is no longer enabled.");
    if (connection.safe_mode !== true) {
      throw new Error("Meta-safe sending is disabled for this WhatsApp number.");
    }

    const accessToken = await decryptToken(connection.access_token_encrypted);
    const response = await graphRequest(`${connection.phone_number_id}/messages`, accessToken, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: phone,
        type: "text",
        text: { preview_url: false, body: CONSENT_PROMPT },
      }),
    });
    const responseData: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      console.warn("WhatsApp consent prompt send failed.", response.status);
      throw new Error("Meta could not send the WhatsApp consent prompt.");
    }
    acceptedByMeta = true;
    const providerMessage =
      isRecord(responseData) && Array.isArray(responseData["messages"])
        ? responseData["messages"][0]
        : undefined;
    if (!isRecord(providerMessage) || typeof providerMessage["id"] !== "string") {
      throw new Error("Meta accepted the consent prompt without returning a message ID.");
    }

    await saveMessage(
      client,
      propertyCode,
      {
        id: providerMessage["id"],
        to: phone,
        type: "text",
        text: { body: CONSENT_PROMPT },
      },
      "outbound",
      new Map(),
    );
  } catch (error) {
    if (!acceptedByMeta) {
      const { error: cleanupError } = await client
        .from("whatsapp_guest_preferences")
        .delete()
        .eq("property_code", propertyCode)
        .eq("guest_phone", phone)
        .eq("status", "pending")
        .eq("consent_source", CONSENT_PROMPT_SOURCE);
      if (cleanupError) {
        console.error("Failed WhatsApp consent prompt claim could not be cleared.", cleanupError);
      }
    }
    throw error;
  }
}

async function handleWebhook(client: ReturnType<typeof serviceClient>, body: unknown) {
  if (!isRecord(body) || !Array.isArray(body["entry"])) return;
  for (const entry of body["entry"]) {
    if (!isRecord(entry) || !Array.isArray(entry["changes"])) continue;
    const accountId = typeof entry["id"] === "string" ? entry["id"] : "";
    for (const change of entry["changes"]) {
      if (!isRecord(change) || !isRecord(change["value"])) continue;
      const field = typeof change["field"] === "string" ? change["field"] : "";
      const value = change["value"];
      const metadata = isRecord(value["metadata"]) ? value["metadata"] : {};
      const phoneNumberId =
        typeof metadata["phone_number_id"] === "string" ? metadata["phone_number_id"] : "";

      if (field === "account_update") {
        const event =
          typeof value["event"] === "string"
            ? value["event"]
            : isRecord(value["account_update"]) &&
                typeof value["account_update"]["event"] === "string"
              ? value["account_update"]["event"]
              : "";
        if (event === "PARTNER_REMOVED" && accountId) {
          const { error } = await client
            .from("whatsapp_business_connections")
            .update({ enabled: false, updated_at: new Date().toISOString() })
            .eq("messaging_account_id", accountId);
          if (error) {
            console.error("Disconnected WhatsApp account could not be disabled.", error);
            throw new Error("WhatsApp account status persistence failed.");
          }
        }
        continue;
      }

      if (!phoneNumberId) continue;
      const { data: connection, error: connectionError } = await client
        .from("whatsapp_business_connections")
        .select("property_code")
        .eq("phone_number_id", phoneNumberId)
        .eq("enabled", true)
        .maybeSingle();
      if (connectionError) {
        console.error("WhatsApp webhook connection lookup failed.", connectionError);
        continue;
      }
      if (!connection) continue;
      const propertyCode = connection.property_code;

      const contacts = Array.isArray(value["contacts"]) ? value["contacts"] : [];
      const contactNames = new Map<string, string>();
      for (const contact of contacts) {
        if (!isRecord(contact)) continue;
        const waId = typeof contact["wa_id"] === "string" ? normalizePhone(contact["wa_id"]) : "";
        const profile = isRecord(contact["profile"]) ? contact["profile"] : {};
        if (waId && typeof profile["name"] === "string") contactNames.set(waId, profile["name"]);
      }

      if (field === "messages" && Array.isArray(value["messages"])) {
        for (const item of value["messages"]) {
          if (isRecord(item))
            await saveMessage(client, propertyCode, item, "inbound", contactNames);
        }
      }

      if (field === "smb_message_echoes" && Array.isArray(value["message_echoes"])) {
        for (const item of value["message_echoes"]) {
          if (isRecord(item))
            await saveMessage(client, propertyCode, item, "outbound", contactNames);
        }
      }

      if (field === "messages" && Array.isArray(value["statuses"])) {
        for (const status of value["statuses"]) {
          if (!isRecord(status)) continue;
          const providerId = typeof status["id"] === "string" ? status["id"] : "";
          const messageStatus = typeof status["status"] === "string" ? status["status"] : "";
          if (!providerId || !["sent", "delivered", "read", "failed"].includes(messageStatus))
            continue;
          const { error } = await client
            .from("whatsapp_messages")
            .update({ status: messageStatus, updated_at: new Date().toISOString() })
            .eq("property_code", propertyCode)
            .eq("provider_message_id", providerId);
          if (error) {
            console.error("WhatsApp delivery status could not be saved.", error);
            throw new Error("WhatsApp delivery status persistence failed.");
          }
        }
      }
    }
  }
}

async function graphRequest(
  path: string,
  accessToken: string,
  init?: RequestInit,
): Promise<Response> {
  return fetch(`https://graph.facebook.com/${graphVersion()}/${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init?.headers ?? {}),
    },
  });
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  if (request.method === "GET") {
    const url = new URL(request.url);
    const expectedToken = Deno.env.get("WHATSAPP_WEBHOOK_VERIFY_TOKEN") ?? "";
    if (
      url.searchParams.get("hub.mode") === "subscribe" &&
      expectedToken &&
      constantTimeEqual(url.searchParams.get("hub.verify_token") ?? "", expectedToken)
    ) {
      return new Response(url.searchParams.get("hub.challenge") ?? "", { status: 200 });
    }
    return new Response("Forbidden", { status: 403 });
  }

  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405);

  const rawBody = await request.text();
  const webhookSignature = request.headers.get("x-hub-signature-256");
  if (webhookSignature) {
    if (!(await verifyWebhookSignature(rawBody, webhookSignature))) {
      return new Response("Invalid webhook signature", { status: 401 });
    }
    try {
      await handleWebhook(serviceClient(), JSON.parse(rawBody) as unknown);
      return new Response("EVENT_RECEIVED", { status: 200 });
    } catch (error) {
      console.error("WhatsApp webhook processing failed.", error);
      return new Response("Webhook processing failed", { status: 500 });
    }
  }

  const token = request.headers.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return jsonResponse({ error: "Sign in to continue." }, 401);
  const access = await propertyForToken(token);
  if (!access.ok) return access.response;
  const { client, propertyCode, user, role } = access;

  let body: unknown;
  try {
    body = JSON.parse(rawBody) as unknown;
  } catch {
    return jsonResponse({ error: "A valid JSON request body is required." }, 400);
  }
  const input = parseBody(body);
  if (!input || typeof input["action"] !== "string") {
    return jsonResponse({ error: "Invalid WhatsApp request." }, 400);
  }

  if (input["action"] === "status") {
    if (!canConfigure(role) && !canUseInbox(role)) {
      return jsonResponse({ error: "WhatsApp setup access is not allowed." }, 403);
    }
    try {
      const { data, error } = await client
        .from("whatsapp_business_connections")
        .select(
          "phone_number_id,messaging_account_id,display_phone,verified_name,enabled,safe_mode,updated_at",
        )
        .eq("property_code", propertyCode)
        .maybeSingle();
      if (error) throw error;
      return jsonResponse({
        connection: data,
        signup: {
          appId: Deno.env.get("WHATSAPP_META_APP_ID") ?? "",
          configId: Deno.env.get("WHATSAPP_META_CONFIG_ID") ?? "",
          graphApiVersion: Deno.env.get("WHATSAPP_GRAPH_API_VERSION") ?? "",
        },
      });
    } catch (error) {
      console.error("WhatsApp status lookup failed.", error);
      return jsonResponse({ error: "WhatsApp connection status could not be loaded." }, 500);
    }
  }

  if (input["action"] === "complete_signup") {
    if (!canConfigure(role)) {
      return jsonResponse(
        { error: "Only the property Admin can connect its WhatsApp number." },
        403,
      );
    }
    const { data: existingConnection, error: existingConnectionError } = await client
      .from("whatsapp_business_connections")
      .select("enabled")
      .eq("property_code", propertyCode)
      .maybeSingle();
    if (existingConnectionError) {
      console.error("Existing WhatsApp connection could not be checked.", existingConnectionError);
      return jsonResponse({ error: "The current WhatsApp connection could not be checked." }, 500);
    }
    if (existingConnection?.enabled) {
      return jsonResponse(
        {
          error:
            "This property already has an active WhatsApp connection. Remove it before starting setup again.",
        },
        409,
      );
    }
    const code = typeof input["code"] === "string" ? input["code"].trim() : "";
    const phoneNumberId =
      typeof input["phoneNumberId"] === "string" ? input["phoneNumberId"].trim() : "";
    const messagingAccountId =
      typeof input["messagingAccountId"] === "string" ? input["messagingAccountId"].trim() : "";
    const appId = Deno.env.get("WHATSAPP_META_APP_ID") ?? "";
    const appSecret = Deno.env.get("WHATSAPP_APP_SECRET") ?? "";
    if (
      !code ||
      code.length > 4096 ||
      !/^\d{5,30}$/.test(phoneNumberId) ||
      !/^\d{5,30}$/.test(messagingAccountId) ||
      !appId ||
      !appSecret
    ) {
      return jsonResponse(
        {
          error:
            "WhatsApp Embedded Signup is not configured or returned incomplete account details.",
        },
        400,
      );
    }

    try {
      const exchangeUrl = new URL(
        `https://graph.facebook.com/${graphVersion()}/oauth/access_token`,
      );
      exchangeUrl.searchParams.set("client_id", appId);
      exchangeUrl.searchParams.set("client_secret", appSecret);
      exchangeUrl.searchParams.set("code", code);
      const tokenResponse = await fetch(exchangeUrl);
      const tokenData: unknown = await tokenResponse.json().catch(() => undefined);
      if (
        !tokenResponse.ok ||
        !isRecord(tokenData) ||
        typeof tokenData["access_token"] !== "string"
      ) {
        console.warn("Meta Embedded Signup token exchange failed.", tokenResponse.status);
        return jsonResponse(
          { error: "Meta could not complete number authorization. Start Embedded Signup again." },
          502,
        );
      }
      const businessToken = tokenData["access_token"];

      const phoneResponse = await graphRequest(
        `${phoneNumberId}?fields=display_phone_number,verified_name,is_on_biz_app,platform_type`,
        businessToken,
      );
      const phoneData: unknown = await phoneResponse.json().catch(() => undefined);
      if (
        !phoneResponse.ok ||
        !isRecord(phoneData) ||
        phoneData["is_on_biz_app"] !== true ||
        phoneData["platform_type"] !== "CLOUD_API" ||
        typeof phoneData["display_phone_number"] !== "string"
      ) {
        console.warn(
          "Meta number did not verify as an active coexistence account.",
          phoneResponse.status,
        );
        return jsonResponse(
          {
            error:
              "The number was not confirmed as active in both WhatsApp Business App and Cloud API. GILNET did not connect it.",
          },
          409,
        );
      }

      const accountResponse = await graphRequest(
        `${messagingAccountId}/phone_numbers?fields=id&limit=100`,
        businessToken,
      );
      const accountData: unknown = await accountResponse.json().catch(() => undefined);
      const accountPhones =
        isRecord(accountData) && Array.isArray(accountData["data"]) ? accountData["data"] : [];
      if (
        !accountResponse.ok ||
        !accountPhones.some((item) => isRecord(item) && item["id"] === phoneNumberId)
      ) {
        return jsonResponse(
          {
            error:
              "Meta did not confirm that this number belongs to the selected WhatsApp account.",
          },
          409,
        );
      }

      const subscribeResponse = await graphRequest(
        `${messagingAccountId}/subscribed_apps`,
        businessToken,
        { method: "POST" },
      );
      const subscribeData: unknown = await subscribeResponse.json().catch(() => undefined);
      if (!subscribeResponse.ok || !isRecord(subscribeData) || subscribeData["success"] !== true) {
        console.warn("Meta webhook subscription failed.", subscribeResponse.status);
        return jsonResponse(
          {
            error:
              "Meta authorized the number but could not subscribe GILNET to its webhooks. Contact GILNET support before retrying.",
          },
          502,
        );
      }

      const encryptedToken = await encryptToken(businessToken);
      const { error } = await client.from("whatsapp_business_connections").upsert(
        {
          property_code: propertyCode,
          phone_number_id: phoneNumberId,
          messaging_account_id: messagingAccountId,
          display_phone: phoneData["display_phone_number"],
          verified_name:
            typeof phoneData["verified_name"] === "string" ? phoneData["verified_name"] : null,
          access_token_encrypted: encryptedToken,
          enabled: true,
          safe_mode: true,
          updated_by: user.id,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "property_code" },
      );
      if (error) {
        console.error("WhatsApp connection could not be saved after account authorization.", error);
        return jsonResponse(
          {
            error:
              "Meta authorized the number, but GILNET could not save the encrypted connection. Contact support before trying setup again.",
          },
          500,
        );
      }
      return jsonResponse({
        connection: {
          phone_number_id: phoneNumberId,
          messaging_account_id: messagingAccountId,
          display_phone: phoneData["display_phone_number"],
          verified_name:
            typeof phoneData["verified_name"] === "string" ? phoneData["verified_name"] : null,
          enabled: true,
          safe_mode: true,
        },
      });
    } catch (error) {
      console.error("WhatsApp Embedded Signup completion failed.", error);
      return jsonResponse(
        {
          error:
            "WhatsApp setup could not be completed. Check the Meta app configuration and try again.",
        },
        500,
      );
    }
  }

  if (input["action"] === "disconnect") {
    if (!canConfigure(role)) {
      return jsonResponse({ error: "Only the property Admin can disconnect WhatsApp." }, 403);
    }
    const { data: connection, error: lookupError } = await client
      .from("whatsapp_business_connections")
      .select("messaging_account_id,access_token_encrypted,enabled")
      .eq("property_code", propertyCode)
      .maybeSingle();
    if (lookupError) {
      console.error("WhatsApp connection could not be loaded for removal.", lookupError);
      return jsonResponse({ error: "WhatsApp connection could not be loaded." }, 500);
    }
    if (connection?.enabled) {
      try {
        const accessToken = await decryptToken(connection.access_token_encrypted);
        const unsubscribeResponse = await graphRequest(
          `${connection.messaging_account_id}/subscribed_apps`,
          accessToken,
          { method: "DELETE" },
        );
        if (!unsubscribeResponse.ok) {
          console.warn("Meta webhook unsubscription failed.", unsubscribeResponse.status);
          return jsonResponse(
            {
              error:
                "Meta could not remove GILNET's webhook subscription. The saved connection was kept.",
            },
            502,
          );
        }
      } catch (error) {
        console.error("WhatsApp webhook subscription could not be removed.", error);
        return jsonResponse(
          {
            error:
              "GILNET could not remove its Meta webhook subscription. The saved connection was kept.",
          },
          502,
        );
      }
    }
    const { error } = await client
      .from("whatsapp_business_connections")
      .delete()
      .eq("property_code", propertyCode);
    if (error) {
      console.error("WhatsApp connection could not be disconnected.", error);
      return jsonResponse({ error: "WhatsApp could not be disconnected from GILNET." }, 500);
    }
    return jsonResponse({ ok: true });
  }

  if (!canUseInbox(role)) {
    return jsonResponse({ error: "Only Front Desk staff can use the WhatsApp inbox." }, 403);
  }

  if (input["action"] === "messages") {
    const { data: messages, error: messagesError } = await client
      .from("whatsapp_messages")
      .select(
        "provider_message_id,guest_phone,guest_name,direction,message_type,body,status,created_at",
      )
      .eq("property_code", propertyCode)
      .order("created_at", { ascending: false })
      .limit(300);
    if (messagesError) {
      console.error("WhatsApp messages could not be loaded.", messagesError);
      return jsonResponse({ error: "WhatsApp messages could not be loaded." }, 500);
    }
    const { data: preferences, error: preferencesError } = await client
      .from("whatsapp_guest_preferences")
      .select("guest_phone,status,consent_source,updated_at")
      .eq("property_code", propertyCode)
      .limit(500);
    if (preferencesError) {
      console.error("WhatsApp guest preferences could not be loaded.", preferencesError);
      return jsonResponse({ error: "WhatsApp guest preferences could not be loaded." }, 500);
    }
    return jsonResponse({ messages: messages ?? [], preferences: preferences ?? [] });
  }

  if (input["action"] === "consent") {
    const phone = typeof input["phone"] === "string" ? normalizePhone(input["phone"]) : "";
    const status = input["status"];
    const source = typeof input["source"] === "string" ? input["source"].trim().slice(0, 200) : "";
    if (
      !phone ||
      phone.length < 8 ||
      phone.length > 15 ||
      (status !== "opted_in" && status !== "opted_out")
    ) {
      return jsonResponse({ error: "Choose a valid guest phone number and consent status." }, 400);
    }
    if (status === "opted_in" && source.length < 5) {
      return jsonResponse(
        { error: "Record where and when the guest gave consent before opting them in." },
        400,
      );
    }
    try {
      await updatePreference(
        client,
        propertyCode,
        phone,
        status,
        status === "opted_in" ? source : "Staff recorded opt-out",
        user.id,
      );
      return jsonResponse({ ok: true });
    } catch {
      return jsonResponse({ error: "The guest WhatsApp preference could not be saved." }, 500);
    }
  }

  if (input["action"] === "send") {
    const phone = typeof input["phone"] === "string" ? normalizePhone(input["phone"]) : "";
    const mode = input["mode"];
    if (!phone || phone.length < 8 || phone.length > 15) {
      return jsonResponse({ error: "Enter a valid international guest phone number." }, 400);
    }
    const { data: connection, error: connectionError } = await client
      .from("whatsapp_business_connections")
      .select("phone_number_id,access_token_encrypted,enabled,safe_mode")
      .eq("property_code", propertyCode)
      .maybeSingle();
    if (connectionError) {
      console.error("WhatsApp connection lookup failed.", connectionError);
      return jsonResponse({ error: "WhatsApp connection could not be loaded." }, 500);
    }
    if (!connection?.enabled)
      return jsonResponse({ error: "WhatsApp is not connected for this property." }, 409);
    if (connection.safe_mode !== true) {
      return jsonResponse(
        { error: "Meta-safe sending is disabled for this WhatsApp number." },
        409,
      );
    }

    const { data: preference, error: preferenceError } = await client
      .from("whatsapp_guest_preferences")
      .select("status")
      .eq("property_code", propertyCode)
      .eq("guest_phone", phone)
      .maybeSingle();
    if (preferenceError) {
      console.error("WhatsApp guest preference lookup failed.", preferenceError);
      return jsonResponse({ error: "The guest messaging preference could not be checked." }, 500);
    }
    if (preference?.status === "opted_out") {
      return jsonResponse({ error: "This guest opted out of WhatsApp messages." }, 409);
    }

    let payload: JsonRecord;
    let bodyText: string;
    let messageType: string;
    if (mode === "reply") {
      const message = typeof input["message"] === "string" ? input["message"].trim() : "";
      if (!message || message.length > 4096) {
        return jsonResponse({ error: "Enter a message between 1 and 4096 characters." }, 400);
      }
      const windowStart = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const { data: recentInbound, error: recentError } = await client
        .from("whatsapp_messages")
        .select("created_at")
        .eq("property_code", propertyCode)
        .eq("guest_phone", phone)
        .eq("direction", "inbound")
        .gte("created_at", windowStart)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (recentError) {
        console.error("WhatsApp service-window lookup failed.", recentError);
        return jsonResponse({ error: "The guest conversation window could not be checked." }, 500);
      }
      if (!recentInbound) {
        return jsonResponse(
          {
            error:
              "The 24-hour service window is closed. Use an approved template and recorded guest opt-in.",
          },
          409,
        );
      }
      payload = {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: phone,
        type: "text",
        text: { preview_url: false, body: message },
      };
      bodyText = message;
      messageType = "text";
    } else if (mode === "template") {
      if (preference?.status !== "opted_in") {
        return jsonResponse(
          { error: "Record the guest's opt-in before sending an approved template." },
          409,
        );
      }
      const templateName =
        typeof input["templateName"] === "string" ? input["templateName"].trim() : "";
      const languageCode =
        typeof input["languageCode"] === "string" ? input["languageCode"].trim() : "";
      const parameters = Array.isArray(input["parameters"])
        ? input["parameters"].filter((item): item is string => typeof item === "string")
        : [];
      if (
        !/^[a-z0-9_]{1,512}$/i.test(templateName) ||
        !/^[a-z]{2,3}(?:_[A-Z]{2})?$/.test(languageCode) ||
        parameters.length > 20 ||
        parameters.some((parameter) => parameter.length > 1024)
      ) {
        return jsonResponse(
          {
            error: "Enter an approved template name, language code, and valid placeholder values.",
          },
          400,
        );
      }
      const template: JsonRecord = { name: templateName, language: { code: languageCode } };
      if (parameters.length) {
        template["components"] = [
          {
            type: "body",
            parameters: parameters.map((text) => ({ type: "text", text })),
          },
        ];
      }
      payload = {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: phone,
        type: "template",
        template,
      };
      bodyText = `[Approved template: ${templateName}]${parameters.length ? ` ${parameters.join(" · ")}` : ""}`;
      messageType = "template";
    } else {
      return jsonResponse({ error: "Choose a valid WhatsApp message type." }, 400);
    }

    let accessToken: string;
    try {
      accessToken = await decryptToken(connection.access_token_encrypted);
    } catch (error) {
      console.error("WhatsApp access token decryption failed.", error);
      return jsonResponse(
        {
          error:
            "WhatsApp credentials are unavailable. Ask the property Admin to reconnect the number.",
        },
        500,
      );
    }
    const sendResponse = await graphRequest(`${connection.phone_number_id}/messages`, accessToken, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const sendData: unknown = await sendResponse.json().catch(() => undefined);
    if (!sendResponse.ok || !isRecord(sendData) || !Array.isArray(sendData["messages"])) {
      console.warn("WhatsApp message send failed.", sendResponse.status);
      return jsonResponse(
        {
          error:
            "WhatsApp could not send the message. Check the connection, template approval, and recipient number.",
        },
        502,
      );
    }
    const providerMessage = sendData["messages"][0];
    if (!isRecord(providerMessage) || typeof providerMessage["id"] !== "string") {
      return jsonResponse(
        { error: "WhatsApp accepted no message identifier; check the inbox before retrying." },
        502,
      );
    }
    const { error: insertError } = await client.from("whatsapp_messages").upsert(
      {
        property_code: propertyCode,
        provider_message_id: providerMessage["id"],
        guest_phone: phone,
        direction: "outbound",
        message_type: messageType,
        body: bodyText,
        status: "sent",
      },
      { onConflict: "provider_message_id", ignoreDuplicates: true },
    );
    if (insertError) {
      console.error("Accepted WhatsApp message could not be saved.", insertError);
      return jsonResponse(
        {
          error:
            "WhatsApp accepted the message, but GILNET could not save it. Refresh the inbox before retrying.",
        },
        500,
      );
    }
    return jsonResponse({ ok: true });
  }

  return jsonResponse({ error: "Unsupported WhatsApp action." }, 400);
});
