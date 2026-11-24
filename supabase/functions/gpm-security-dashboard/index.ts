import { createClient } from "npm:@supabase/supabase-js@2";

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

function corsHeaders(origin: string | null): Headers {
  const headers = new Headers({
    "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    Vary: "Origin",
  });
  if (origin && isAllowedOrigin(origin)) headers.set("Access-Control-Allow-Origin", origin);
  return headers;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getAssuranceLevel(token: string): string | null {
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const decoded = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
    const claims: unknown = JSON.parse(decoded);
    return isRecord(claims) && typeof claims["aal"] === "string" ? claims["aal"] : null;
  } catch {
    return null;
  }
}

function jsonResponse(request: Request, body: unknown, status = 200): Response {
  const headers = corsHeaders(request.headers.get("origin"));
  headers.set("Content-Type", "application/json");
  headers.set("Cache-Control", "no-store");
  return new Response(JSON.stringify(body), { status, headers });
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

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(request, { error: "A valid JSON request body is required." }, 400);
  }
  if (!isRecord(body) || body["action"] !== "overview") {
    return jsonResponse(request, { error: "Invalid security dashboard request." }, 400);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    console.error("Security dashboard server credentials are not configured.");
    return jsonResponse(request, { error: "The security dashboard is not configured." }, 500);
  }

  try {
    const adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: authData, error: authError } = await adminClient.auth.getUser(token);
    if (authError || !authData.user) {
      return jsonResponse(
        request,
        { error: "Your session is invalid or has expired. Sign in again." },
        401,
      );
    }
    if (authData.user.app_metadata?.["super_admin"] !== true) {
      return jsonResponse(request, { error: "Super Admin access is required." }, 403);
    }
    if (getAssuranceLevel(token) !== "aal2") {
      return jsonResponse(request, { error: "Complete TOTP MFA to view security metrics." }, 403);
    }

    const { data, error } = await adminClient.rpc("gpm_security_dashboard_metrics");
    if (error) {
      console.error("Security dashboard metrics could not be loaded.", error);
      return jsonResponse(request, { error: "Security metrics could not be loaded." }, 500);
    }
    return jsonResponse(request, data);
  } catch (error) {
    console.error("Security dashboard request failed.", error);
    return jsonResponse(request, { error: "Security metrics could not be loaded." }, 500);
  }
});
