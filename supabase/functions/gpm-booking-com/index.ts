import { createClient } from "npm:@supabase/supabase-js@2";
import type { BookingAdminClient, BookingComDatabase } from "./database.ts";
import { syncBookingComConnection, type BookingComConnection, type SyncSummary } from "./sync.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-gpm-booking-com-secret",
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

function serviceClient(): BookingAdminClient {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("Supabase server credentials are not configured.");
  return createClient<BookingComDatabase>(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

function credentialsConfigured(): boolean {
  return Boolean(
    Deno.env.get("BOOKING_COM_CLIENT_ID") && Deno.env.get("BOOKING_COM_CLIENT_SECRET"),
  );
}

function constantTimeEqual(left: string, right: string): boolean {
  const leftBytes = new TextEncoder().encode(left);
  const rightBytes = new TextEncoder().encode(right);
  let difference = leftBytes.length ^ rightBytes.length;
  const length = Math.max(leftBytes.length, rightBytes.length);
  for (let index = 0; index < length; index += 1) {
    difference |= (leftBytes[index] ?? 0) ^ (rightBytes[index] ?? 0);
  }
  return difference === 0;
}

type AccessResult =
  | {
      ok: true;
      client: ReturnType<typeof serviceClient>;
      userId: string;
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
    console.error("Booking.com property access lookup failed.");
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
    userId: authData.user.id,
    propertyCode: role.property_code,
    role: role.role,
  };
}

function isAdmin(role: string): boolean {
  return role === "Admin" || role === "property_admin";
}

async function connectionForProperty(
  client: ReturnType<typeof serviceClient>,
  propertyCode: string,
) {
  const { data, error } = await client
    .from("booking_com_connections")
    .select("property_code,external_property_id,enabled,last_sync_at,last_success_at,last_error")
    .eq("property_code", propertyCode)
    .maybeSingle();
  if (error) throw new Error("Booking.com connection status could not be loaded.");
  return data;
}

async function configureConnection(
  client: ReturnType<typeof serviceClient>,
  propertyCode: string,
  userId: string,
  input: JsonRecord,
) {
  const externalPropertyId =
    typeof input["externalPropertyId"] === "string" ? input["externalPropertyId"].trim() : "";
  if (!/^\d{1,20}$/.test(externalPropertyId)) {
    return jsonResponse({ error: "Enter the numeric Booking.com property ID." }, 400);
  }
  if (!credentialsConfigured()) {
    return jsonResponse(
      { error: "Booking.com machine-account credentials are not configured in Supabase." },
      503,
    );
  }

  const current = await connectionForProperty(client, propertyCode);
  if (current?.enabled && current.external_property_id !== externalPropertyId) {
    return jsonResponse(
      {
        error:
          "Disable the existing GILNET connection before changing its Booking.com property ID.",
      },
      409,
    );
  }
  if (current && current.external_property_id !== externalPropertyId) {
    const { data: imports, error: importsError } = await client
      .from("operation_rows")
      .select("id")
      .eq("property_code", propertyCode)
      .eq("kind", "reservations")
      .eq("deleted", false)
      .filter("payload->>booking_com_hotel_id", "eq", current.external_property_id)
      .limit(1);
    if (importsError) {
      return jsonResponse(
        { error: "Existing Booking.com reservations could not be checked." },
        500,
      );
    }
    if (imports?.length) {
      return jsonResponse(
        {
          error:
            "This property already has imported Booking.com reservations. Contact GILNET support before changing the connected property.",
        },
        409,
      );
    }
  }

  const { error } = await client.from("booking_com_connections").upsert(
    {
      property_code: propertyCode,
      external_property_id: externalPropertyId,
      enabled: true,
      last_error: null,
      updated_by: userId,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "property_code" },
  );
  if (error) {
    console.error("Booking.com connection could not be saved.");
    return jsonResponse({ error: "Booking.com connection could not be saved." }, 500);
  }
  return jsonResponse({ connection: await connectionForProperty(client, propertyCode) });
}

async function disableConnection(client: ReturnType<typeof serviceClient>, propertyCode: string) {
  const { error } = await client
    .from("booking_com_connections")
    .update({ enabled: false, updated_at: new Date().toISOString() })
    .eq("property_code", propertyCode);
  if (error) {
    console.error("Booking.com connection could not be disabled.");
    return jsonResponse({ error: "Booking.com connection could not be disabled." }, 500);
  }
  return jsonResponse({ connection: await connectionForProperty(client, propertyCode) });
}

function emptySummary(): SyncSummary {
  return {
    received: 0,
    imported: 0,
    updated: 0,
    cancelled: 0,
    unacknowledged: 0,
    error: null,
  };
}

function addSummary(total: SyncSummary, current: SyncSummary) {
  total.received += current.received;
  total.imported += current.imported;
  total.updated += current.updated;
  total.cancelled += current.cancelled;
  total.unacknowledged += current.unacknowledged;
  if (current.error) total.error = total.error ? `${total.error} ${current.error}` : current.error;
}

async function runScheduledSync(request: Request): Promise<Response> {
  const expectedSecret = Deno.env.get("GPM_BOOKING_COM_CRON_SECRET") ?? "";
  const presentedSecret = request.headers.get("x-gpm-booking-com-secret") ?? "";
  if (!expectedSecret || !constantTimeEqual(presentedSecret, expectedSecret)) {
    return jsonResponse({ error: "Unauthorized." }, 401);
  }
  if (!credentialsConfigured()) {
    return jsonResponse(
      { error: "Booking.com machine-account credentials are not configured." },
      503,
    );
  }

  const client = serviceClient();
  const { data: claimed, error: claimError } = await client.rpc("gpm_claim_booking_com_worker", {
    p_lease_seconds: 180,
  });
  if (claimError) {
    console.error("Booking.com sync worker lease could not be claimed.");
    return jsonResponse({ error: "Booking.com sync worker could not start." }, 500);
  }
  if (claimed !== true)
    return jsonResponse({ skipped: true, reason: "A sync is already running." });

  try {
    const { data: connections, error: connectionError } = await client
      .from("booking_com_connections")
      .select("property_code,external_property_id,enabled")
      .eq("enabled", true);
    if (connectionError) throw new Error("Enabled Booking.com connections could not be loaded.");
    const activeConnections = (connections ?? []) as BookingComConnection[];
    const totals = emptySummary();
    if (activeConnections.length === 0) return jsonResponse({ properties: 0, ...totals });

    const startedAt = Date.now();
    for (let round = 0; round < 3; round += 1) {
      const nextPollAt = startedAt + round * 20_000;
      const waitMs = nextPollAt - Date.now();
      if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
      const results = await Promise.all(
        activeConnections.map(async (connection) => {
          try {
            return await syncBookingComConnection(client, connection);
          } catch {
            console.error("Scheduled Booking.com sync failed for a property.");
            const { error } = await client
              .from("booking_com_connections")
              .update({
                last_sync_at: new Date().toISOString(),
                last_error: "Booking.com sync failed. Check the property connection and retry.",
                updated_at: new Date().toISOString(),
              })
              .eq("property_code", connection.property_code);
            if (error) console.error("Booking.com sync failure status could not be saved.");
            return {
              ...emptySummary(),
              error: "Booking.com sync failed. Check the property connection and retry.",
            };
          }
        }),
      );
      for (const result of results) addSummary(totals, result);
    }
    return jsonResponse({ properties: activeConnections.length, ...totals });
  } catch (error) {
    console.error("Scheduled Booking.com sync could not complete.");
    return jsonResponse(
      {
        error: error instanceof Error ? error.message : "Scheduled Booking.com sync failed.",
      },
      500,
    );
  } finally {
    const { error } = await client
      .from("booking_com_worker_lease")
      .update({ lease_until: null })
      .eq("id", true);
    if (error) console.error("Booking.com sync worker lease could not be released.");
  }
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "A valid JSON request body is required." }, 400);
  }
  if (!isRecord(body) || typeof body["action"] !== "string") {
    return jsonResponse({ error: "Invalid Booking.com request." }, 400);
  }
  if (body["action"] === "scheduled_sync") {
    return runScheduledSync(request);
  }

  const token = request.headers.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return jsonResponse({ error: "Sign in to continue." }, 401);
  const access = await propertyForToken(token);
  if (!access.ok) return access.response;
  const { client, propertyCode, role, userId } = access;
  if (!isAdmin(role)) {
    return jsonResponse({ error: "Only the property Admin can manage Booking.com sync." }, 403);
  }

  if (body["action"] === "status") {
    try {
      return jsonResponse({
        connection: await connectionForProperty(client, propertyCode),
        credentialsConfigured: credentialsConfigured(),
      });
    } catch (error) {
      return jsonResponse(
        {
          error: error instanceof Error ? error.message : "Booking.com status could not be loaded.",
        },
        500,
      );
    }
  }

  if (body["action"] === "configure") {
    return configureConnection(client, propertyCode, userId, body);
  }
  if (body["action"] === "disable") {
    return disableConnection(client, propertyCode);
  }
  if (body["action"] === "sync_now") {
    try {
      const connection = await connectionForProperty(client, propertyCode);
      if (!connection?.enabled) {
        return jsonResponse({ error: "Connect a Booking.com property before syncing." }, 409);
      }
      if (!credentialsConfigured()) {
        return jsonResponse(
          { error: "Booking.com machine-account credentials are not configured in Supabase." },
          503,
        );
      }
      const summary = await syncBookingComConnection(client, connection);
      return jsonResponse({ summary });
    } catch (error) {
      console.error("Manual Booking.com sync failed.");
      return jsonResponse(
        { error: error instanceof Error ? error.message : "Booking.com sync failed." },
        500,
      );
    }
  }
  return jsonResponse({ error: "Unsupported Booking.com action." }, 400);
});
