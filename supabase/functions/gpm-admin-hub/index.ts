import { createClient, type User } from "npm:@supabase/supabase-js@2";
import { getAdminHubAccessError } from "./access.ts";

const allowedOrigins = new Set([
  "https://gilnet-gpm.netlify.app",
  "https://gilnet.app",
  "https://www.gilnet.app",
  "https://localhost",
  "capacitor://localhost",
  "http://localhost:41287",
  "http://127.0.0.1:41287",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
]);

class RequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

type HubAuthUser = Pick<User, "email" | "id" | "app_metadata">;

const auditedAdminActions = new Set([
  "update_property",
  "set_access_role",
  "set_account_status",
  "save_subscription",
  "save_payout",
  "send_invite",
  "sync_invite_replies",
  "reply_to_invite",
  "save_announcement",
  "delete_announcement",
  "save_content",
  "save_link",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function corsHeaders(origin: string | null): Headers {
  const headers = new Headers({
    "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Cache-Control": "no-store",
    Vary: "Origin",
  });
  if (origin && isAllowedOrigin(origin)) headers.set("Access-Control-Allow-Origin", origin);
  return headers;
}

function isAllowedOrigin(origin: string): boolean {
  if (allowedOrigins.has(origin)) return true;
  try {
    const url = new URL(origin);
    return (
      url.protocol === "https:" &&
      (url.hostname === "gilnet.app" || url.hostname.endsWith(".gilnet.app"))
    );
  } catch {
    return false;
  }
}

function jsonResponse(request: Request, body: unknown, status = 200): Response {
  const headers = corsHeaders(request.headers.get("origin"));
  headers.set("Content-Type", "application/json");
  return new Response(JSON.stringify(body), { status, headers });
}

function requiredString(input: Record<string, unknown>, key: string, maximum: number): string {
  const value = input[key];
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maximum) {
    throw new RequestError(`Invalid ${key.replaceAll("_", " ")}.`, 400);
  }
  return value.trim();
}

function optionalString(
  input: Record<string, unknown>,
  key: string,
  maximum: number,
): string | null {
  const value = input[key];
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.length > maximum) {
    throw new RequestError(`Invalid ${key.replaceAll("_", " ")}.`, 400);
  }
  return value.trim();
}

function requireUuid(value: string, label: string): string {
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)) {
    throw new RequestError(`Invalid ${label}.`, 400);
  }
  return value;
}

function requireEmail(value: string): string {
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || /[\r\n]/.test(email)) {
    throw new RequestError("Enter a valid email address.", 400);
  }
  return email;
}

function requireIsoDate(value: string | null): string | null {
  if (value === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new RequestError("Enter a valid calendar date.", 400);
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new RequestError("Enter a valid calendar date.", 400);
  }
  return value;
}

function assuranceLevel(token: string): string | null {
  try {
    const encoded = token.split(".")[1];
    if (!encoded) return null;
    const normalized = encoded.replace(/-/g, "+").replace(/_/g, "/");
    const payload: unknown = JSON.parse(
      atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=")),
    );
    return isRecord(payload) && typeof payload["aal"] === "string" ? payload["aal"] : null;
  } catch {
    return null;
  }
}

async function getAdminClient() {
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) {
    console.error("Admin Hub service credentials are not configured.");
    throw new RequestError("Admin Hub service is not configured.", 500);
  }
  return createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

function requireActionAccess(user: HubAuthUser, action: string): void {
  const accessError = getAdminHubAccessError(user.app_metadata, action);
  if (accessError) throw new RequestError(accessError, 403);
}

function requireMfa(token: string): void {
  if (assuranceLevel(token) !== "aal2") {
    throw new RequestError("Complete TOTP MFA before changing privileged account access.", 403);
  }
}

function auditSummary(action: string, input: Record<string, unknown>) {
  const propertyCode =
    typeof input["property_code"] === "string" ? input["property_code"].trim().toUpperCase() : "";
  const updateAction =
    typeof input["property_action"] === "string" ? input["property_action"].trim() : "";
  const accountId = typeof input["user_id"] === "string" ? input["user_id"].trim() : "";
  const targetId = typeof input["id"] === "string" ? input["id"].trim() : "";
  switch (action) {
    case "update_property":
      return {
        summary: `${updateAction.charAt(0).toUpperCase()}${updateAction.slice(1)} property ${propertyCode}.`,
        targetType: "property",
        targetId: propertyCode,
      };
    case "set_access_role":
      return {
        summary: `Changed Admin Hub access for account ${accountId}.`,
        targetType: "account",
        targetId: accountId,
      };
    case "set_account_status":
      return {
        summary: `Changed account ${accountId} status to ${String(input["account_status"])}.`,
        targetType: "account",
        targetId: accountId,
      };
    case "save_subscription":
      return {
        summary: `Updated the subscription for property ${propertyCode}.`,
        targetType: "property",
        targetId: propertyCode,
      };
    case "save_payout":
      return {
        summary: "Updated the payout account details.",
        targetType: "payout",
        targetId: "paypal",
      };
    case "send_invite":
      return {
        summary: `Sent a company invitation to ${String(input["recipient_email"])}.`,
        targetType: "invitation",
        targetId: String(input["recipient_email"]),
      };
    case "sync_invite_replies":
      return {
        summary: "Synced company invitation replies.",
        targetType: "invitation",
        targetId: null,
      };
    case "reply_to_invite":
      return {
        summary: `Replied to company invitation ${targetId}.`,
        targetType: "invitation",
        targetId,
      };
    case "save_announcement":
      return {
        summary: `${targetId ? "Updated" : "Created"} an app announcement.`,
        targetType: "announcement",
        targetId: targetId || null,
      };
    case "delete_announcement":
      return {
        summary: `Deleted app announcement ${targetId}.`,
        targetType: "announcement",
        targetId,
      };
    case "save_content":
      return {
        summary: "Updated app content and user agreement.",
        targetType: "app_content",
        targetId: null,
      };
    case "save_link":
      return {
        summary: `${targetId ? "Updated" : "Added"} an external account link.`,
        targetType: "external_link",
        targetId: targetId || null,
      };
    default:
      throw new RequestError("This Admin Hub action cannot be audited.", 500);
  }
}

async function recordAdminHubAction(
  admin: ReturnType<typeof createClient>,
  user: HubAuthUser,
  action: string,
  input: Record<string, unknown>,
) {
  if (!auditedAdminActions.has(action)) return null;
  const details = auditSummary(action, input);
  const { error } = await admin.from("admin_hub_audit_logs").insert({
    actor_user_id: user.id,
    actor_email: user.email ?? null,
    action,
    summary: details.summary.slice(0, 1000),
    target_type: details.targetType,
    target_id: details.targetId?.slice(0, 200) ?? null,
  });
  if (!error) return null;
  console.error("Could not record an Admin Hub audit event.", error);
  return "The Admin Hub action completed, but its audit event could not be recorded.";
}

async function listProperties(admin: ReturnType<typeof createClient>) {
  const { data, error } = await admin
    .from("properties")
    .select(
      "code,name,address,status,is_approved,plan,subscription_expiry,billing_email,owner,created_at",
    )
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data ?? [];
}

async function listHubAccounts(admin: ReturnType<typeof createClient>) {
  const accounts: User[] = [];
  for (let page = 1; page <= 5; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    accounts.push(...data.users);
    if (data.users.length < 1000) break;
  }

  const ids = accounts
    .map((account) => account["id"])
    .filter((id): id is string => typeof id === "string");
  if (!ids.length) return [];

  const [{ data: roles, error: rolesError }, { data: profiles, error: profilesError }] =
    await Promise.all([
      admin.from("user_roles").select("user_id,property_code,role").in("user_id", ids),
      admin.from("profiles").select("id,name").in("id", ids),
    ]);
  if (rolesError) throw rolesError;
  if (profilesError) throw profilesError;
  const roleByUser = new Map((roles ?? []).map((row) => [row.user_id, row]));
  const nameByUser = new Map((profiles ?? []).map((row) => [row.id, row.name]));

  return accounts.map((account) => {
    const id = String(account["id"]);
    const metadata = isRecord(account["app_metadata"]) ? account["app_metadata"] : {};
    const role = roleByUser.get(id);
    return {
      id,
      email: typeof account["email"] === "string" ? account["email"] : "",
      name:
        nameByUser.get(id) ??
        (isRecord(account["user_metadata"]) && typeof account["user_metadata"]["name"] === "string"
          ? account["user_metadata"]["name"]
          : ""),
      property_code: role?.property_code ?? null,
      property_role: role?.role ?? null,
      access_role:
        metadata["super_admin"] === true
          ? "super_admin"
          : metadata["technical_admin"] === true
            ? "technical_admin"
            : "user",
      technical_admin_permissions: Array.isArray(metadata["technical_admin_permissions"])
        ? metadata["technical_admin_permissions"]
        : [],
      created_at: account["created_at"] ?? null,
      last_sign_in_at: account["last_sign_in_at"] ?? null,
      banned_until: account["banned_until"] ?? null,
    };
  });
}

async function getSubscriptionOverview(admin: ReturnType<typeof createClient>) {
  const [
    { data: plans, error: plansError },
    { data: subscriptions, error: subscriptionsError },
    properties,
  ] = await Promise.all([
    admin
      .from("subscription_plans")
      .select("id,name,price,currency,billing_interval,description,active")
      .order("price", { ascending: true }),
    admin
      .from("property_subscriptions")
      .select("property_code,plan_id,status,expires_on,selected_at")
      .order("selected_at", { ascending: false }),
    listProperties(admin),
  ]);
  if (plansError) throw plansError;
  if (subscriptionsError) throw subscriptionsError;
  return { plans: plans ?? [], subscriptions: subscriptions ?? [], properties };
}

function gmailConfiguration() {
  const clientId = Deno.env.get("GMAIL_CLIENT_ID");
  const clientSecret = Deno.env.get("GMAIL_CLIENT_SECRET");
  const refreshToken = Deno.env.get("GMAIL_REFRESH_TOKEN");
  if (!clientId || !clientSecret || !refreshToken) {
    throw new RequestError("Company email is not configured on the Supabase function.", 503);
  }
  return { clientId, clientSecret, refreshToken };
}

async function getGmailAccessToken(): Promise<string> {
  const credentials = gmailConfiguration();
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      refresh_token: credentials.refreshToken,
      grant_type: "refresh_token",
    }),
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok || !isRecord(body) || typeof body["access_token"] !== "string") {
    console.error("Admin Hub could not refresh the company email access token.");
    throw new RequestError("Company email authorization failed. Check its Supabase secrets.", 502);
  }
  return body["access_token"];
}

function base64Url(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function encodeSubject(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `=?UTF-8?B?${btoa(binary)}?=`;
}

async function gmailRequest(
  accessToken: string,
  path: string,
  init?: RequestInit,
): Promise<unknown> {
  const response = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init?.headers ?? {}),
    },
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    console.error("Admin Hub company email request failed.", response.status);
    throw new RequestError("The company email request could not be completed.", 502);
  }
  return body;
}

async function gmailProfile(accessToken: string): Promise<string> {
  const profile = await gmailRequest(accessToken, "profile");
  if (!isRecord(profile) || typeof profile["emailAddress"] !== "string") {
    throw new RequestError("The company email address could not be verified.", 502);
  }
  return requireEmail(profile["emailAddress"]);
}

async function sendGmailMessage(
  accessToken: string,
  input: {
    to: string;
    subject: string;
    body: string;
    threadId?: string;
    inReplyTo?: string;
  },
) {
  const to = requireEmail(input.to);
  if (!input.subject || input.subject.length > 200 || /[\r\n]/.test(input.subject)) {
    throw new RequestError("The email subject is invalid.", 400);
  }
  const from = await gmailProfile(accessToken);
  const headers = [
    `To: ${to}`,
    `From: ${from}`,
    `Subject: ${encodeSubject(input.subject)}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: 8bit",
  ];
  if (input.inReplyTo) {
    headers.push(`In-Reply-To: ${input.inReplyTo}`, `References: ${input.inReplyTo}`);
  }
  const raw = base64Url(`${headers.join("\r\n")}\r\n\r\n${input.body}`);
  const response = await gmailRequest(accessToken, "messages/send", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      raw,
      ...(input.threadId ? { threadId: input.threadId } : {}),
    }),
  });
  if (
    !isRecord(response) ||
    typeof response["id"] !== "string" ||
    typeof response["threadId"] !== "string"
  ) {
    throw new RequestError("The company email provider returned an invalid send response.", 502);
  }
  return { id: response["id"], threadId: response["threadId"], from };
}

function messageHeader(message: Record<string, unknown>, name: string): string {
  const payload = message["payload"];
  if (!isRecord(payload) || !Array.isArray(payload["headers"])) return "";
  const header = payload["headers"].find(
    (item) =>
      isRecord(item) &&
      typeof item["name"] === "string" &&
      item["name"].toLowerCase() === name.toLowerCase(),
  );
  return isRecord(header) && typeof header["value"] === "string" ? header["value"] : "";
}

function emailFromHeader(value: string): string {
  const angleAddress = value.match(/<([^<>]+)>/);
  return (angleAddress?.[1] ?? value).trim().toLowerCase();
}

function decodeBase64Url(value: string): string {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="));
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function plainTextFromPayload(payload: unknown, depth = 0): string {
  if (!isRecord(payload) || depth > 8) return "";
  const body = payload["body"];
  if (payload["mimeType"] === "text/plain" && isRecord(body) && typeof body["data"] === "string") {
    return decodeBase64Url(body["data"]);
  }
  if (!Array.isArray(payload["parts"])) return "";
  for (const part of payload["parts"]) {
    const text = plainTextFromPayload(part, depth + 1);
    if (text) return text;
  }
  return "";
}

async function gmailThread(
  accessToken: string,
  threadId: string,
): Promise<Record<string, unknown>> {
  const thread = await gmailRequest(
    accessToken,
    `threads/${encodeURIComponent(threadId)}?format=full`,
  );
  if (!isRecord(thread) || !Array.isArray(thread["messages"])) {
    throw new RequestError("An invitation email thread could not be loaded.", 502);
  }
  return thread;
}

async function listInvites(admin: ReturnType<typeof createClient>) {
  const { data: invites, error } = await admin
    .from("admin_hub_company_invites")
    .select(
      "id,recipient_email,subject,message_body,status,provider_message_id,provider_thread_id,error_message,sent_by,created_at,last_reply_at,last_reply_sync_at",
    )
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) throw error;
  const ids = (invites ?? []).map((invite) => invite.id);
  if (!ids.length) return { invites: [], replies: [] };
  const { data: replies, error: repliesError } = await admin
    .from("admin_hub_company_invite_replies")
    .select(
      "id,invite_id,provider_message_id,direction,from_email,to_email,subject,body_text,sent_by,created_at",
    )
    .in("invite_id", ids)
    .order("created_at", { ascending: true });
  if (repliesError) throw repliesError;
  return { invites: invites ?? [], replies: replies ?? [] };
}

async function saveEmailFailure(
  admin: ReturnType<typeof createClient>,
  actorId: string,
  recipient: string,
  subject: string,
  body: string,
  error: unknown,
) {
  const safeMessage =
    error instanceof RequestError ? error.message : "The company email could not be sent.";
  const { error: saveError } = await admin.from("admin_hub_company_invites").insert({
    recipient_email: recipient,
    subject,
    message_body: body,
    status: "failed",
    error_message: safeMessage.slice(0, 800),
    sent_by: actorId,
  });
  if (saveError) {
    console.error("Could not record a failed Admin Hub invitation.", saveError);
    throw new RequestError("Email delivery failed and the attempt could not be recorded.", 500);
  }
}

async function handleAction(
  admin: ReturnType<typeof createClient>,
  user: HubAuthUser,
  token: string,
  input: Record<string, unknown>,
) {
  const action = requiredString(input, "action", 64);
  requireActionAccess(user, action);
  const userId = user.id;

  if (action === "overview") {
    const [properties, accounts, backupResult] = await Promise.all([
      listProperties(admin),
      listHubAccounts(admin),
      admin.rpc("admin_hub_property_backup_overview"),
    ]);
    if (backupResult.error) throw backupResult.error;
    const pending = properties.filter(
      (property) => property.is_approved !== true && property.status !== "rejected",
    ).length;
    const active = properties.filter(
      (property) => property.is_approved === true && property.status !== "suspended",
    ).length;
    const suspended = properties.filter((property) => property.status === "suspended").length;
    return {
      overview: {
        total_properties: properties.length,
        active_properties: active,
        pending_properties: pending,
        suspended_properties: suspended,
        total_accounts: accounts.length,
        backup_properties: Array.isArray(backupResult.data) ? backupResult.data.length : 0,
      },
    };
  }

  if (action === "audit_logs") {
    const [
      { data: adminLogs, error: adminLogsError },
      { data: propertyLogs, error: propertyLogsError },
      properties,
    ] = await Promise.all([
      admin
        .from("admin_hub_audit_logs")
        .select("id,actor_email,action,summary,target_type,target_id,created_at")
        .order("created_at", { ascending: false })
        .limit(200),
      admin
        .from("activity_logs")
        .select("id,property_code,user_name,role,action,room_number,amount,created_at")
        .order("created_at", { ascending: false })
        .limit(200),
      listProperties(admin),
    ]);
    if (adminLogsError) throw adminLogsError;
    if (propertyLogsError) throw propertyLogsError;
    const propertyNames = new Map(properties.map((property) => [property.code, property.name]));
    const logs = [
      ...(adminLogs ?? []).map((row) => ({
        id: `admin:${row.id}`,
        source: "admin",
        action: row.action,
        summary: row.summary,
        actor: row.actor_email ?? "Super Admin",
        role: null,
        property_code: row.target_type === "property" ? row.target_id : null,
        property_name:
          row.target_type === "property" && row.target_id
            ? (propertyNames.get(row.target_id) ?? row.target_id)
            : null,
        room_number: null,
        amount: null,
        created_at: row.created_at,
      })),
      ...(propertyLogs ?? []).map((row) => ({
        id: `property:${row.property_code}:${row.id}`,
        source: "property",
        action: row.action,
        summary: row.action,
        actor: row.user_name,
        role: row.role,
        property_code: row.property_code,
        property_name: propertyNames.get(row.property_code) ?? row.property_code,
        room_number: row.room_number,
        amount: row.amount,
        created_at: row.created_at,
      })),
    ]
      .sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at))
      .slice(0, 200);
    return { logs };
  }

  if (action === "properties") return { properties: await listProperties(admin) };

  if (action === "update_property") {
    const code = requiredString(input, "property_code", 32).toUpperCase();
    const updateAction = requiredString(input, "property_action", 32);
    const changes: Record<string, unknown> = {};
    if (updateAction === "approve" || updateAction === "restore") {
      changes["is_approved"] = true;
      changes["status"] = "active";
    } else if (updateAction === "reject") {
      changes["is_approved"] = false;
      changes["status"] = "rejected";
    } else if (updateAction === "suspend") {
      changes["status"] = "suspended";
    } else {
      throw new RequestError("Invalid property action.", 400);
    }
    const { data, error } = await admin
      .from("properties")
      .update(changes)
      .eq("code", code)
      .select("code,name,status,is_approved,plan,subscription_expiry")
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new RequestError("The selected property was not found.", 404);
    return { property: data };
  }

  if (action === "accounts") return { accounts: await listHubAccounts(admin) };

  if (action === "set_access_role") {
    requireMfa(token);
    const targetUserId = requireUuid(requiredString(input, "user_id", 64), "account");
    const role = requiredString(input, "access_role", 32);
    if (!["super_admin", "technical_admin", "user"].includes(role)) {
      throw new RequestError("Choose a supported Admin Hub access role.", 400);
    }
    const { error } = await admin.rpc("admin_hub_set_access_role", {
      target_user_id: targetUserId,
      requested_role: role,
    });
    if (error) throw error;
    return { updated: true };
  }

  if (action === "set_account_status") {
    requireMfa(token);
    const targetUserId = requireUuid(requiredString(input, "user_id", 64), "account");
    const status = requiredString(input, "account_status", 16);
    if (targetUserId === userId && status === "suspended") {
      throw new RequestError("You cannot suspend your own signed-in account.", 400);
    }
    if (status !== "active" && status !== "suspended") {
      throw new RequestError("Choose active or suspended.", 400);
    }
    const { data: target, error: targetError } = await admin.auth.admin.getUserById(targetUserId);
    if (targetError) throw targetError;
    if (!target.user) throw new RequestError("The selected account was not found.", 404);
    if (
      user.app_metadata["technical_admin"] === true &&
      (target.user.app_metadata["super_admin"] === true ||
        target.user.app_metadata["technical_admin"] === true)
    ) {
      throw new RequestError(
        "Technical Admins cannot suspend or restore administrator accounts.",
        403,
      );
    }
    const { error } = await admin.auth.admin.updateUserById(targetUserId, {
      ban_duration: status === "suspended" ? "87600h" : "none",
    });
    if (error) throw error;
    return { updated: true };
  }

  if (action === "billing") return await getSubscriptionOverview(admin);

  if (action === "save_subscription") {
    const propertyCode = requiredString(input, "property_code", 32).toUpperCase();
    const planId = requireUuid(requiredString(input, "plan_id", 64), "plan");
    const status = requiredString(input, "status", 32);
    const expiresOn = requireIsoDate(optionalString(input, "expires_on", 10));
    if (!["pending_payment", "active", "cancelled"].includes(status)) {
      throw new RequestError("Choose a supported subscription status.", 400);
    }
    const { error } = await admin.rpc("admin_hub_save_property_subscription", {
      target_property_code: propertyCode,
      target_plan_id: planId,
      target_status: status,
      target_expires_on: expiresOn,
      target_updated_by: userId,
    });
    if (error) throw error;
    return { updated: true };
  }

  if (action === "payout") {
    const { data, error } = await admin
      .from("admin_hub_payout_accounts")
      .select("provider,account_identifier,updated_at,updated_by")
      .eq("provider", "paypal")
      .maybeSingle();
    if (error) throw error;
    return { payout: data };
  }

  if (action === "save_payout") {
    const email = requiredString(input, "account_identifier", 254);
    if (!/^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i.test(email)) {
      throw new RequestError("Enter a valid PayPal email address.", 400);
    }
    const { error } = await admin.rpc("admin_hub_save_payout_account", {
      target_provider: "paypal",
      target_account_identifier: email,
      target_updated_by: userId,
    });
    if (error) throw error;
    return { updated: true };
  }

  if (action === "invites") return await listInvites(admin);

  if (action === "send_invite") {
    const recipient = requireEmail(requiredString(input, "recipient_email", 254));
    const subject = requiredString(input, "subject", 200);
    const body = requiredString(input, "message_body", 10000);
    if (/[\r\n]/.test(subject))
      throw new RequestError("The subject contains invalid characters.", 400);
    const accessToken = await getGmailAccessToken();
    let sent: { id: string; threadId: string; from: string };
    try {
      sent = await sendGmailMessage(accessToken, { to: recipient, subject, body });
    } catch (error) {
      await saveEmailFailure(admin, userId, recipient, subject, body, error);
      throw error;
    }
    const { data, error } = await admin
      .from("admin_hub_company_invites")
      .insert({
        recipient_email: recipient,
        subject,
        message_body: body,
        status: "sent",
        provider_message_id: sent.id,
        provider_thread_id: sent.threadId,
        sent_by: userId,
      })
      .select("id,recipient_email,subject,status,created_at,provider_thread_id")
      .single();
    if (error) {
      console.error("Invitation email sent, but its record could not be saved.", error);
      throw new RequestError(
        "The invitation email was sent, but its tracking record could not be saved.",
        500,
      );
    }
    await admin.from("admin_hub_company_invite_replies").insert({
      invite_id: data.id,
      provider_message_id: sent.id,
      provider_thread_id: sent.threadId,
      direction: "outgoing",
      from_email: sent.from,
      to_email: recipient,
      subject,
      body_text: body,
      sent_by: userId,
      created_at: new Date().toISOString(),
    });
    if (replyError) {
      console.error("Invitation sent, but its first message could not be recorded.", replyError);
      return {
        invite: data,
        warning: "The invitation was sent, but the first message could not be added to its thread.",
      };
    }
    return { invite: data };
  }

  if (action === "sync_invite_replies") {
    const accessToken = await getGmailAccessToken();
    const from = (await gmailProfile(accessToken)).toLowerCase();
    const { data: invites, error } = await admin
      .from("admin_hub_company_invites")
      .select("id,provider_message_id,provider_thread_id")
      .eq("status", "sent")
      .not("provider_thread_id", "is", null)
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) throw error;
    let saved = 0;
    for (const invite of invites ?? []) {
      const threadId = invite.provider_thread_id;
      if (typeof threadId !== "string") continue;
      const thread = await gmailThread(accessToken, threadId);
      const messages = thread["messages"];
      if (!Array.isArray(messages)) continue;
      for (const message of messages) {
        if (
          !isRecord(message) ||
          typeof message["id"] !== "string" ||
          message["id"] === invite.provider_message_id
        )
          continue;
        const sender = emailFromHeader(messageHeader(message, "From"));
        if (!sender || sender === from) continue;
        const internalDate =
          typeof message["internalDate"] === "string"
            ? Number(message["internalDate"])
            : Number.NaN;
        const timestamp = Number.isFinite(internalDate)
          ? new Date(internalDate).toISOString()
          : new Date().toISOString();
        const { data: inserted, error: insertError } = await admin
          .from("admin_hub_company_invite_replies")
          .upsert(
            {
              invite_id: invite.id,
              provider_message_id: message["id"],
              provider_thread_id: threadId,
              direction: "incoming",
              from_email: sender,
              to_email: emailFromHeader(messageHeader(message, "To")) || from,
              subject: messageHeader(message, "Subject") || "Invitation reply",
              body_text: plainTextFromPayload(message["payload"]).slice(0, 20000),
              rfc_message_id: messageHeader(message, "Message-ID") || null,
              created_at: timestamp,
            },
            { onConflict: "provider_message_id", ignoreDuplicates: true },
          )
          .select("id");
        if (insertError) throw insertError;
        if (!inserted?.length) continue;
        saved += inserted.length;
        const { error: updateError } = await admin
          .from("admin_hub_company_invites")
          .update({ last_reply_at: timestamp })
          .eq("id", invite.id);
        if (updateError) throw updateError;
      }
      const { error: syncError } = await admin
        .from("admin_hub_company_invites")
        .update({ last_reply_sync_at: new Date().toISOString() })
        .eq("id", invite.id);
      if (syncError) throw syncError;
    }
    return { saved };
  }

  if (action === "reply_to_invite") {
    const inviteId = requireUuid(requiredString(input, "invite_id", 64), "invitation");
    const body = requiredString(input, "message_body", 20000);
    const { data: invite, error } = await admin
      .from("admin_hub_company_invites")
      .select("id,recipient_email,subject,provider_thread_id")
      .eq("id", inviteId)
      .maybeSingle();
    if (error) throw error;
    if (!invite || !invite.provider_thread_id) {
      throw new RequestError("The invitation email thread is unavailable.", 404);
    }
    const accessToken = await getGmailAccessToken();
    const thread = await gmailThread(accessToken, invite.provider_thread_id);
    const messages = thread["messages"] as unknown[];
    const lastMessage = [...messages].reverse().find(isRecord);
    const reference = lastMessage ? messageHeader(lastMessage, "Message-ID") : "";
    const sent = await sendGmailMessage(accessToken, {
      to: invite.recipient_email,
      subject: invite.subject,
      body,
      threadId: invite.provider_thread_id,
      ...(reference ? { inReplyTo: reference } : {}),
    });
    const now = new Date().toISOString();
    const { error: replyError } = await admin.from("admin_hub_company_invite_replies").insert({
      invite_id: invite.id,
      provider_message_id: sent.id,
      provider_thread_id: sent.threadId,
      direction: "outgoing",
      from_email: sent.from,
      to_email: invite.recipient_email,
      subject: invite.subject,
      body_text: body,
      sent_by: userId,
      created_at: now,
    });
    if (replyError) {
      console.error("Invitation reply sent, but its record could not be saved.", replyError);
      throw new RequestError(
        "The reply was sent, but its tracking record could not be saved.",
        500,
      );
    }
    const { error: updateError } = await admin
      .from("admin_hub_company_invites")
      .update({ last_reply_at: now })
      .eq("id", invite.id);
    if (updateError) throw updateError;
    return { sent: true };
  }

  if (action === "announcements") {
    const { data, error } = await admin
      .from("gpm_announcements")
      .select("id,message,active,starts_at,ends_at,property_code,created_at,updated_at")
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) throw error;
    return { announcements: data ?? [], properties: await listProperties(admin) };
  }

  if (action === "save_announcement") {
    const id = optionalString(input, "id", 64);
    const message = requiredString(input, "message", 500);
    const propertyCode = optionalString(input, "property_code", 32);
    const startsAt = optionalString(input, "starts_at", 40);
    const endsAt = optionalString(input, "ends_at", 40);
    const active = input["active"];
    if (typeof active !== "boolean") {
      throw new RequestError("Choose whether the announcement is active.", 400);
    }
    const startDate = startsAt ? new Date(startsAt) : new Date();
    const endDate = endsAt ? new Date(endsAt) : null;
    if (
      Number.isNaN(startDate.getTime()) ||
      (endDate && (Number.isNaN(endDate.getTime()) || endDate <= startDate))
    ) {
      throw new RequestError("Enter a valid announcement schedule.", 400);
    }
    const record = {
      message,
      active,
      starts_at: startDate.toISOString(),
      ends_at: endDate?.toISOString() ?? null,
      property_code: propertyCode?.toUpperCase() ?? null,
      updated_at: new Date().toISOString(),
      ...(id ? {} : { created_by: userId }),
    };
    const query = id
      ? admin.from("gpm_announcements").update(record).eq("id", requireUuid(id, "announcement"))
      : admin.from("gpm_announcements").insert(record);
    const { data, error } = await query
      .select("id,message,active,starts_at,ends_at,property_code,created_at,updated_at")
      .single();
    if (error) throw error;
    return { announcement: data };
  }

  if (action === "delete_announcement") {
    const id = requireUuid(requiredString(input, "id", 64), "announcement");
    const { error } = await admin
      .from("gpm_announcements")
      .update({ active: false, updated_at: new Date().toISOString() })
      .eq("id", id);
    if (error) throw error;
    return { updated: true };
  }

  if (action === "content") {
    const { data, error } = await admin
      .from("gpm_app_content")
      .select("about_text,agreement_text,agreement_effective_date,agreement_revision,updated_at")
      .eq("id", 1)
      .maybeSingle();
    if (error) throw error;
    return { content: data };
  }

  if (action === "save_content") {
    const aboutText = requiredString(input, "about_text", 10000);
    const agreementText = requiredString(input, "agreement_text", 30000);
    const effectiveDate = requiredString(input, "agreement_effective_date", 80);
    const { data, error } = await admin.rpc("admin_hub_save_gpm_app_content", {
      target_about_text: aboutText,
      target_agreement_text: agreementText,
      target_agreement_effective_date: effectiveDate,
      target_updated_by: userId,
    });
    if (error) throw error;
    return { agreement_revision: data };
  }

  if (action === "backups") {
    const { data, error } = await admin.rpc("admin_hub_property_backup_overview");
    if (error) throw error;
    return { backups: data ?? [] };
  }

  if (action === "backup_link") {
    const propertyCode = requiredString(input, "property_code", 32).toUpperCase();
    const backupPath = requiredString(input, "backup_path", 2048);
    const { data, error } = await admin.rpc("admin_hub_property_backup_overview");
    if (error) throw error;
    const isLatestSuccessfulBackup =
      Array.isArray(data) &&
      data.some(
        (entry) =>
          isRecord(entry) &&
          entry["property_code"] === propertyCode &&
          entry["latest_backup_path"] === backupPath,
      );
    if (!isLatestSuccessfulBackup) {
      throw new RequestError("The selected successful backup could not be verified.", 404);
    }
    const url = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !serviceKey) throw new RequestError("Backup service is not configured.", 500);
    const storage = createClient(url, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: signed, error: signError } = await storage.storage
      .from("gilnet-backups")
      .createSignedUrl(backupPath, 60 * 15);
    if (signError) throw signError;
    return { url: signed.signedUrl };
  }

  if (action === "links") {
    const { data, error } = await admin
      .from("admin_hub_external_account_links")
      .select("id,name,url,created_at,updated_at")
      .order("name", { ascending: true });
    if (error) throw error;
    return { links: data ?? [] };
  }

  if (action === "save_link") {
    const id = optionalString(input, "id", 64);
    const name = requiredString(input, "name", 80);
    const rawUrl = requiredString(input, "url", 2048);
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      throw new RequestError("Enter a valid external account URL.", 400);
    }
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
      throw new RequestError(
        "Use an HTTPS URL without credentials, query strings, or fragments.",
        400,
      );
    }
    const record = {
      name,
      url: url.toString(),
      updated_at: new Date().toISOString(),
      updated_by: userId,
    };
    const query = id
      ? admin
          .from("admin_hub_external_account_links")
          .update(record)
          .eq("id", requireUuid(id, "external link"))
      : admin.from("admin_hub_external_account_links").insert(record);
    const { data, error } = await query.select("id,name,url,updated_at").single();
    if (error) throw error;
    return { link: data };
  }

  throw new RequestError("Unknown Admin Hub action.", 400);
}

Deno.serve(async (request) => {
  const origin = request.headers.get("origin");
  if (origin && !isAllowedOrigin(origin)) {
    return jsonResponse(request, { error: "This origin is not allowed." }, 403);
  }
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(origin) });
  }
  if (request.method !== "POST") {
    return jsonResponse(request, { error: "Method not allowed." }, 405);
  }
  const token = request.headers.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return jsonResponse(request, { error: "Sign in to continue." }, 401);

  let input: unknown;
  try {
    input = await request.json();
  } catch {
    return jsonResponse(request, { error: "A valid JSON request body is required." }, 400);
  }
  if (!isRecord(input)) {
    return jsonResponse(request, { error: "Invalid Admin Hub request." }, 400);
  }

  try {
    const admin = await getAdminClient();
    const { data, error } = await admin.auth.getUser(token);
    if (error || !data.user) {
      return jsonResponse(request, { error: "Your session is invalid or has expired." }, 401);
    }
    const result = await handleAction(admin, data.user, token, input);
    const action = typeof input["action"] === "string" ? input["action"] : "";
    const auditWarning = await recordAdminHubAction(admin, data.user, action, input);
    return jsonResponse(request, auditWarning ? { ...result, warning: auditWarning } : result);
  } catch (error) {
    if (error instanceof RequestError) {
      return jsonResponse(request, { error: error.message }, error.status);
    }
    console.error("Admin Hub request failed.", error);
    return jsonResponse(request, { error: "The Admin Hub request could not be completed." }, 500);
  }
});
