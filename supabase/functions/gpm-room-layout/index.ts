import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const createRoomRoles = ["Admin", "Front Desk"];
const manageRoomRoles = [
  "Admin",
  "Manager",
  "Supervisor",
  "super_admin",
  "property_admin",
  "property_manager",
];

type RoomLayout = {
  property_code: string;
  room_number: string;
  room_type: string;
  floor: string;
  display_order: number;
  revision: number;
  deleted: boolean;
  updated_at: string;
};

type Input =
  | { action: "list"; propertyCode: string }
  | {
      action: "upsert" | "delete";
      propertyCode: string;
      roomNumber: string;
      roomType: string;
      floor: string;
      displayOrder: number;
      expectedRevision: number;
    };

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseInput(value: unknown): Input | null {
  if (!isRecord(value)) return null;
  const action = value["action"];
  const propertyCode = value["propertyCode"];
  if (
    typeof propertyCode !== "string" ||
    !/^[A-Z0-9 _-]{1,32}$/i.test(propertyCode.trim()) ||
    (action !== "list" && action !== "upsert" && action !== "delete")
  ) {
    return null;
  }
  if (action === "list") return { action, propertyCode: propertyCode.trim().toUpperCase() };

  const roomNumber = value["roomNumber"];
  const roomType = value["roomType"];
  const floor = value["floor"];
  const displayOrder = value["displayOrder"];
  const expectedRevision = value["expectedRevision"];
  if (
    typeof roomNumber !== "string" ||
    roomNumber.trim().length < 1 ||
    roomNumber.trim().length > 32 ||
    typeof roomType !== "string" ||
    roomType.trim().length < 1 ||
    roomType.trim().length > 80 ||
    typeof floor !== "string" ||
    floor.trim().length < 1 ||
    floor.trim().length > 40 ||
    typeof displayOrder !== "number" ||
    !Number.isSafeInteger(displayOrder) ||
    displayOrder < 0 ||
    typeof expectedRevision !== "number" ||
    !Number.isSafeInteger(expectedRevision) ||
    expectedRevision < 0
  ) {
    return null;
  }
  return {
    action,
    propertyCode: propertyCode.trim().toUpperCase(),
    roomNumber: roomNumber.trim(),
    roomType: roomType.trim(),
    floor: floor.trim(),
    displayOrder,
    expectedRevision,
  };
}

function parseRoomLayout(value: unknown): RoomLayout | null {
  if (
    !isRecord(value) ||
    typeof value["property_code"] !== "string" ||
    typeof value["room_number"] !== "string" ||
    typeof value["room_type"] !== "string" ||
    typeof value["floor"] !== "string" ||
    typeof value["display_order"] !== "number" ||
    !Number.isSafeInteger(value["display_order"]) ||
    typeof value["revision"] !== "number" ||
    !Number.isSafeInteger(value["revision"]) ||
    typeof value["deleted"] !== "boolean" ||
    typeof value["updated_at"] !== "string"
  ) {
    return null;
  }
  return {
    property_code: value["property_code"],
    room_number: value["room_number"],
    room_type: value["room_type"],
    floor: value["floor"],
    display_order: value["display_order"],
    revision: value["revision"],
    deleted: value["deleted"],
    updated_at: value["updated_at"],
  };
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") return response({ error: "Method not allowed." }, 405);

  const token = request.headers.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return response({ error: "Sign in to continue." }, 401);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return response({ error: "A valid JSON request body is required." }, 400);
  }
  const input = parseInput(body);
  if (!input) return response({ error: "Invalid room-layout request." }, 400);

  const mainUrl = Deno.env.get("SUPABASE_URL");
  const mainServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const layoutUrl = Deno.env.get("ROOM_LAYOUT_SUPABASE_URL");
  const layoutServiceKey = Deno.env.get("ROOM_LAYOUT_SUPABASE_SERVICE_ROLE_KEY");
  if (!mainUrl || !mainServiceKey || !layoutUrl || !layoutServiceKey) {
    console.error("Main or room-layout server credentials are not configured.");
    return response({ error: "The room-layout service is not configured." }, 503);
  }

  try {
    const mainClient = createClient(mainUrl, mainServiceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: authData, error: authError } = await mainClient.auth.getUser(token);
    if (authError || !authData.user) {
      return response({ error: "Your session is invalid or has expired. Sign in again." }, 401);
    }

    const { data: role, error: roleError } = await mainClient
      .from("user_roles")
      .select("property_code,role")
      .eq("user_id", authData.user.id)
      .maybeSingle();
    if (roleError) {
      console.error("Room-layout property access lookup failed.", roleError);
      return response({ error: "Your property access could not be verified." }, 500);
    }
    if (!role || role.property_code !== input.propertyCode) {
      return response({ error: "This account cannot access that property's room layout." }, 403);
    }
    if (
      input.action !== "list" &&
      !(input.action === "upsert"
        ? createRoomRoles.includes(role.role) || manageRoomRoles.includes(role.role)
        : manageRoomRoles.includes(role.role))
    ) {
      return response({ error: "Your GILNET role cannot change room-layout details." }, 403);
    }

    const layoutClient = createClient(layoutUrl, layoutServiceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    if (input.action === "list") {
      let { data: layouts, error: layoutError } = await layoutClient
        .from("room_layouts")
        .select("property_code,room_number,room_type,floor,display_order,revision,deleted,updated_at")
        .eq("property_code", input.propertyCode)
        .order("display_order")
        .order("room_number_key");
      if (layoutError) {
        console.error("Room-layout project read failed.", layoutError);
        return response({ error: "Room layouts could not be loaded from the second project." }, 502);
      }

      if (layouts.length === 0) {
        const { data: legacyRooms, error: legacyError } = await mainClient
          .from("operation_rows")
          .select("id,payload")
          .eq("property_code", input.propertyCode)
          .eq("kind", "rooms")
          .eq("deleted", false)
          .order("id");
        if (legacyError) {
          console.error("Legacy room-layout import failed.", legacyError);
          return response({ error: "Existing room layouts could not be imported." }, 500);
        }

        const seedRows = (legacyRooms ?? [])
          .filter(
            (row) =>
              isRecord(row.payload) &&
              typeof row.payload["number"] === "string" &&
              typeof row.payload["type"] === "string" &&
              typeof row.payload["floor"] === "string" &&
              row.payload["type"].trim().length > 0 &&
              row.payload["floor"].trim().length > 0,
          )
          .map((row, index) => {
            const payload = row.payload as Record<string, unknown>;
            return {
              property_code: input.propertyCode,
              room_number: String(payload["number"]).trim(),
              room_type: String(payload["type"]).trim(),
              floor: String(payload["floor"]).trim(),
              display_order: index,
              updated_by: authData.user.id,
            };
          });
        if (seedRows.length) {
          const { error: seedError } = await layoutClient
            .from("room_layouts")
            .upsert(seedRows, {
              onConflict: "property_code,room_number_key",
              ignoreDuplicates: true,
            });
          if (seedError) {
            console.error("Legacy room layouts could not be seeded.", seedError);
            return response({ error: "Existing room layouts could not be imported." }, 502);
          }
          const seeded = await layoutClient
            .from("room_layouts")
            .select(
              "property_code,room_number,room_type,floor,display_order,revision,deleted,updated_at",
            )
            .eq("property_code", input.propertyCode)
            .order("display_order")
            .order("room_number_key");
          if (seeded.error) {
            console.error("Imported room layouts could not be reloaded.", seeded.error);
            return response({ error: "Imported room layouts could not be loaded." }, 502);
          }
          layouts = seeded.data;
        }
      }

      const validated = layouts.map(parseRoomLayout);
      if (validated.some((layout) => layout === null)) {
        console.error("The room-layout project returned malformed records.");
        return response({ error: "The second project returned invalid room-layout data." }, 502);
      }
      return response({ layouts: validated });
    }

    const { data: mutated, error: mutateError } = await layoutClient.rpc(
      "gpm_room_layout_mutate",
      {
        target_property_code: input.propertyCode,
        target_room_number: input.roomNumber,
        target_room_type: input.roomType,
        target_floor: input.floor,
        target_display_order: input.displayOrder,
        expected_revision: input.expectedRevision,
        mark_deleted: input.action === "delete",
        actor_user_id: authData.user.id,
      },
    );
    if (mutateError) {
      const conflict = mutateError.message.includes("Conflict:");
      if (!conflict) console.error("Room-layout write failed.", mutateError);
      return response(
        { error: conflict ? "Room layout changed on another device. Refresh and retry." : "Room layout could not be saved." },
        conflict ? 409 : 502,
      );
    }
    const saved = parseRoomLayout(mutated);
    if (!saved) {
      console.error("Room-layout mutation returned a malformed record.");
      return response({ error: "The room-layout project returned an invalid save result." }, 502);
    }
    return response({ layout: saved });
  } catch (error) {
    console.error("GPM room-layout bridge failed unexpectedly.", error);
    return response({ error: "The room-layout service encountered an unexpected error." }, 500);
  }
});
