import { XMLParser, XMLValidator } from "npm:fast-xml-parser@5.12.1";
import type { BookingAdminClient as AdminClient } from "./database.ts";
import {
  parseBookingComReservations,
  type BookingComAcknowledgementId,
  type BookingComReservationEvent,
} from "./ota.ts";

type BookingToken = { value: string; target: "Test" | "Production" };
type ApiResponse = { body: string; target: "Test" | "Production" };

class CachedTokenDecryptionError extends Error {}

const authUrl =
  "https://connectivity-authentication.booking.com/token-based-authentication/exchange";
const reservationsUrl = "https://secure-supply-xml.booking.com/hotels/ota";
const maxXmlBytes = 8 * 1024 * 1024;
const parser = new XMLParser({
  attributeNamePrefix: "@_",
  ignoreAttributes: false,
  parseAttributeValue: false,
  removeNSPrefix: true,
  trimValues: true,
});

function credentials() {
  const clientId = Deno.env.get("BOOKING_COM_CLIENT_ID") ?? "";
  const clientSecret = Deno.env.get("BOOKING_COM_CLIENT_SECRET") ?? "";
  if (!clientId || !clientSecret) {
    throw new Error("Booking.com machine-account credentials are not configured.");
  }
  return { clientId, clientSecret };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function encodeBase64(value: Uint8Array): string {
  return btoa(String.fromCharCode(...value));
}

function decodeBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}

async function tokenEncryptionKey(clientSecret: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(clientSecret));
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

async function encryptToken(value: string, clientSecret: string): Promise<string> {
  const key = await tokenEncryptionKey(clientSecret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(value),
  );
  const combined = new Uint8Array(iv.length + encrypted.byteLength);
  combined.set(iv);
  combined.set(new Uint8Array(encrypted), iv.length);
  return encodeBase64(combined);
}

async function decryptToken(value: string, clientSecret: string): Promise<string> {
  const combined = decodeBase64(value);
  if (combined.length <= 12) throw new Error("The cached Booking.com token is invalid.");
  const key = await tokenEncryptionKey(clientSecret);
  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: combined.slice(0, 12) },
    key,
    combined.slice(12),
  );
  return new TextDecoder().decode(decrypted);
}

function tokenClaims(token: string): Record<string, unknown> {
  const payload = token.split(".")[1];
  if (!payload) throw new Error("Booking.com returned an invalid access token.");
  const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
  const decoded = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="));
  const claims: unknown = JSON.parse(decoded);
  if (!isRecord(claims) || typeof claims["exp"] !== "number") {
    throw new Error("Booking.com access token has no valid expiry.");
  }
  return claims;
}

function targetFromClaims(claims: Record<string, unknown>): "Test" | "Production" {
  const test = claims["test"];
  return test === true || test === "true" ? "Test" : "Production";
}

async function cachedToken(
  client: AdminClient,
  clientSecret: string,
): Promise<BookingToken | null> {
  const { data, error } = await client
    .from("booking_com_token_cache")
    .select("token_encrypted,expires_at")
    .eq("id", true)
    .maybeSingle();
  if (error) throw new Error("Booking.com token cache could not be read.");
  if (
    typeof data?.token_encrypted !== "string" ||
    typeof data.expires_at !== "string" ||
    Date.parse(data.expires_at) <= Date.now() + 5 * 60 * 1000
  ) {
    return null;
  }
  let value: string;
  try {
    value = await decryptToken(data.token_encrypted, clientSecret);
  } catch {
    throw new CachedTokenDecryptionError("The cached Booking.com token could not be decrypted.");
  }
  const claims = tokenClaims(value);
  if (Number(claims["exp"]) * 1000 <= Date.now() + 5 * 60 * 1000) return null;
  return { value, target: targetFromClaims(claims) };
}

async function exchangeToken(client: AdminClient, clientSecret: string): Promise<BookingToken> {
  const { clientId } = credentials();
  const response = await fetch(authUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: clientId, client_secret: clientSecret }),
    signal: AbortSignal.timeout(300_000),
  });
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok || !isRecord(body) || typeof body["jwt"] !== "string") {
    throw new Error(`Booking.com token exchange failed with HTTP ${response.status}.`);
  }
  const value = body["jwt"];
  const claims = tokenClaims(value);
  const expiresAt = Number(claims["exp"]) * 1000;
  if (expiresAt <= Date.now() + 5 * 60 * 1000) {
    throw new Error("Booking.com returned an access token that is about to expire.");
  }
  const tokenEncrypted = await encryptToken(value, clientSecret);
  const { error } = await client.from("booking_com_token_cache").upsert(
    {
      id: true,
      token_encrypted: tokenEncrypted,
      expires_at: new Date(expiresAt).toISOString(),
      refresh_lease_until: null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "id" },
  );
  if (error) throw new Error("Booking.com token could not be securely cached.");
  return { value, target: targetFromClaims(claims) };
}

async function waitForTokenRefresh(
  client: AdminClient,
  clientSecret: string,
): Promise<BookingToken> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    try {
      const token = await cachedToken(client, clientSecret);
      if (token) return token;
    } catch (error) {
      if (!(error instanceof CachedTokenDecryptionError)) throw error;
      console.warn("Booking.com cached token needs refreshing.");
      if (attempt === 19) throw error;
    }
  }
  throw new Error("Booking.com access-token refresh is already running; retry shortly.");
}

async function getBookingToken(client: AdminClient): Promise<BookingToken> {
  const { clientSecret } = credentials();
  try {
    const token = await cachedToken(client, clientSecret);
    if (token) return token;
  } catch (cacheError) {
    if (!(cacheError instanceof CachedTokenDecryptionError)) throw cacheError;
    console.warn("Booking.com token cache could not be decrypted; requesting a fresh token.");
    const { error: invalidateError } = await client
      .from("booking_com_token_cache")
      .update({ expires_at: new Date(0).toISOString() })
      .eq("id", true);
    if (invalidateError) throw new Error("Booking.com token cache could not be invalidated.");
  }

  const { data: claimed, error: claimError } = await client.rpc(
    "gpm_claim_booking_com_token_refresh",
    { p_lease_seconds: 60 },
  );
  if (claimError) throw new Error("Booking.com token refresh could not be claimed.");
  if (claimed !== true) return waitForTokenRefresh(client, clientSecret);

  try {
    return await exchangeToken(client, clientSecret);
  } catch (error) {
    const { error: releaseError } = await client
      .from("booking_com_token_cache")
      .update({ refresh_lease_until: null })
      .eq("id", true);
    if (releaseError) console.error("Could not release the Booking.com token refresh lease.");
    throw error;
  }
}

async function invalidateCachedToken(client: AdminClient): Promise<void> {
  const { error } = await client
    .from("booking_com_token_cache")
    .update({ expires_at: new Date(0).toISOString() })
    .eq("id", true);
  if (error) throw new Error("Booking.com access token could not be refreshed.");
}

async function authenticatedRequest(
  client: AdminClient,
  path: string,
  method: "GET" | "POST",
  body?: (target: "Test" | "Production") => string,
): Promise<ApiResponse> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const token = await getBookingToken(client);
    const response = await fetch(`${reservationsUrl}/${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token.value}`,
        ...(body ? { "Content-Type": "application/xml" } : {}),
      },
      ...(body ? { body: body(token.target) } : {}),
      signal: AbortSignal.timeout(300_000),
    });
    if (response.status === 401 && attempt === 0) {
      await invalidateCachedToken(client);
      continue;
    }
    const responseBody = await response.text();
    if (new TextEncoder().encode(responseBody).byteLength > maxXmlBytes) {
      throw new Error("Booking.com reservation response exceeded the size limit.");
    }
    if (!response.ok) {
      throw new Error(`Booking.com reservation API returned HTTP ${response.status}.`);
    }
    return { body: responseBody, target: token.target };
  }
  throw new Error("Booking.com rejected its refreshed access token.");
}

function parseXml(xml: string): unknown {
  const validation = XMLValidator.validate(xml);
  if (validation !== true) throw new Error("Booking.com returned malformed XML.");
  return parser.parse(xml) as unknown;
}

export async function retrieveReservations(
  client: AdminClient,
  hotelId: string,
  kind: "new" | "modified",
): Promise<{ events: BookingComReservationEvent[]; target: "Test" | "Production" }> {
  const endpoint = kind === "new" ? "OTA_HotelResNotif" : "OTA_HotelResModifyNotif";
  const query = new URLSearchParams({ hotel_ids: hotelId, limit: "200" });
  const response = await authenticatedRequest(client, `${endpoint}?${query.toString()}`, "GET");
  return {
    events: parseBookingComReservations(parseXml(response.body), kind, hotelId),
    target: response.target,
  };
}

function escapeXmlAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/'/g, "&apos;");
}

function reservationIdXml(ids: BookingComAcknowledgementId[]): string {
  return ids
    .map((id) => {
      const attributes = [
        `ResID_Value="${escapeXmlAttribute(id.value)}"`,
        ...(id.source ? [`ResID_Source="${escapeXmlAttribute(id.source)}"`] : []),
        ...(id.type ? [`ResID_Type="${escapeXmlAttribute(id.type)}"`] : []),
        ...(id.date ? [`ResID_Date="${escapeXmlAttribute(id.date)}"`] : []),
      ];
      return `<HotelReservationID ${attributes.join(" ")}/>`;
    })
    .join("");
}

export async function acknowledgeReservations(
  client: AdminClient,
  kind: "new" | "modified",
  events: BookingComReservationEvent[],
): Promise<void> {
  if (events.length === 0) return;
  const isNew = kind === "new";
  const endpoint = isNew ? "OTA_HotelResNotif" : "OTA_HotelResModifyNotif";
  const rootName = isNew ? "OTA_HotelResNotifRS" : "OTA_HotelResModifyNotifRS";
  const collectionName = isNew ? "HotelReservations" : "HotelResModifies";
  const itemName = isNew ? "HotelReservation" : "HotelResModify";
  const response = await authenticatedRequest(client, endpoint, "POST", (target) => {
    const reservations = events
      .map(
        (event) =>
          `<${itemName}><ResGlobalInfo><HotelReservationIDs>${reservationIdXml(event.acknowledgementIds)}</HotelReservationIDs></ResGlobalInfo></${itemName}>`,
      )
      .join("");
    return `<?xml version="1.0" encoding="UTF-8"?><${rootName} TimeStamp="${new Date().toISOString()}" Target="${target}"><Success/><${collectionName}>${reservations}</${collectionName}></${rootName}>`;
  });
  const parsed = parseXml(response.body);
  const root = isRecord(parsed) ? Object.values(parsed)[0] : undefined;
  if (!isRecord(root) || !Object.hasOwn(root, "Success") || Object.hasOwn(root, "Errors")) {
    throw new Error("Booking.com did not confirm reservation acknowledgement.");
  }
}
