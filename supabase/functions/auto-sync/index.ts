import { createClient } from "npm:@supabase/supabase-js@2";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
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

Deno.serve(async (request) => {
  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405);

  const expectedSecret = Deno.env.get("GPM_AUTO_SYNC_CRON_SECRET");
  if (!expectedSecret) {
    console.error("GPM_AUTO_SYNC_CRON_SECRET is not configured.");
    return jsonResponse({ error: "Room auto-sync is not configured." }, 500);
  }

  const presentedSecret = request.headers.get("x-gpm-auto-sync-secret") ?? "";
  if (!constantTimeEqual(presentedSecret, expectedSecret)) {
    return jsonResponse({ error: "Unauthorized." }, 401);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    console.error("Supabase URL or server-side service-role key is not configured.");
    return jsonResponse({ error: "Room auto-sync is not configured." }, 500);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: createdCount, error } = await supabase.rpc(
    "gpm_sync_dirty_room_housekeeping_tasks",
  );

  if (error) {
    console.error("Could not reconcile housekeeping tasks for dirty rooms.", error);
    return jsonResponse({ error: "Room auto-sync failed." }, 500);
  }

  return jsonResponse({ created: createdCount ?? 0 });
});
