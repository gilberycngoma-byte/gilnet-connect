import { App } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { supabase } from "@/integrations/supabase/client";
import { keys, read, write } from "./db";
import type { Room } from "./types";

export type RoomLayout = {
  property_code: string;
  room_number: string;
  room_type: string;
  floor: string;
  display_order: number;
  revision: number;
  deleted: boolean;
  updated_at: string;
};

type RoomLayoutChange = {
  roomNumber: string;
  roomType: string;
  floor: string;
  displayOrder: number;
  expectedRevision: number;
  deleted: boolean;
};

type RoomLayoutOutbox = Record<string, RoomLayoutChange>;
const activeSyncs = new Map<string, Promise<void>>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRoomLayout(value: unknown): value is RoomLayout {
  return (
    isRecord(value) &&
    typeof value["property_code"] === "string" &&
    typeof value["room_number"] === "string" &&
    typeof value["room_type"] === "string" &&
    typeof value["floor"] === "string" &&
    typeof value["display_order"] === "number" &&
    Number.isSafeInteger(value["display_order"]) &&
    typeof value["revision"] === "number" &&
    Number.isSafeInteger(value["revision"]) &&
    typeof value["deleted"] === "boolean" &&
    typeof value["updated_at"] === "string"
  );
}

function roomKey(value: string) {
  return value.trim().toLocaleLowerCase();
}

async function invokeRoomLayout<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke<unknown>("gpm-room-layout", { body });
  if (error) {
    let message = error.message;
    if (error.context instanceof Response) {
      const payload: unknown = await error.context
        .clone()
        .json()
        .catch(() => null);
      if (isRecord(payload) && typeof payload["error"] === "string") {
        message = payload["error"];
      }
    }
    throw new Error(message);
  }
  if (data === null) throw new Error("The room-layout service returned an empty response.");
  return data as T;
}

export function queueRoomLayoutChange(
  propertyCode: string,
  room: Pick<Room, "number" | "type" | "floor" | "display_order">,
  deleted = false,
) {
  const code = propertyCode.trim().toUpperCase();
  const roomNumber = room.number.trim();
  const roomType = room.type.trim();
  const floor = room.floor?.trim() ?? "";
  if (!code || !roomNumber || !roomType || !floor) return;

  const cache = read<RoomLayout[]>(keys.roomLayoutCache(code), []);
  const cached = cache.find((layout) => roomKey(layout.room_number) === roomKey(roomNumber));
  const outbox = read<RoomLayoutOutbox>(keys.roomLayoutOutbox(code), {});
  const existing = outbox[roomKey(roomNumber)];
  outbox[roomKey(roomNumber)] = {
    roomNumber,
    roomType,
    floor,
    displayOrder:
      room.display_order ?? existing?.displayOrder ?? cached?.display_order ?? cache.length,
    expectedRevision: existing?.expectedRevision ?? cached?.revision ?? 0,
    deleted,
  };
  write(keys.roomLayoutOutbox(code), outbox, false);
}

export function mergeRoomLayoutCache(code: string, rooms: Room[]): Room[] {
  const layouts = read<RoomLayout[]>(keys.roomLayoutCache(code), []);
  const outbox = read<RoomLayoutOutbox>(keys.roomLayoutOutbox(code), {});
  if (!layouts.length && !Object.keys(outbox).length) return rooms;
  const layoutsByRoom = new Map(layouts.map((layout) => [roomKey(layout.room_number), layout]));
  const outboxByRoom = new Map(
    Object.entries(outbox).map(([key, change]) => [key, change] as const),
  );
  return rooms
    .flatMap((room) => {
      const key = roomKey(room.number);
      const layout = layoutsByRoom.get(key);
      const pending = outboxByRoom.get(key);
      if (pending?.deleted || layout?.deleted) return [];
      if (!layout && !pending) return [room];
      return [
        {
          ...room,
          type: pending?.roomType ?? layout?.room_type ?? room.type,
          floor: pending?.floor ?? layout?.floor ?? room.floor,
          display_order: pending?.displayOrder ?? layout?.display_order ?? room.display_order,
        },
      ];
    })
    .sort((left, right) => {
      const leftKey = roomKey(left.number);
      const rightKey = roomKey(right.number);
      const leftOrder =
        outboxByRoom.get(leftKey)?.displayOrder ??
        layoutsByRoom.get(leftKey)?.display_order ??
        left.display_order ??
        Number.MAX_SAFE_INTEGER;
      const rightOrder =
        outboxByRoom.get(rightKey)?.displayOrder ??
        layoutsByRoom.get(rightKey)?.display_order ??
        right.display_order ??
        Number.MAX_SAFE_INTEGER;
      return (
        leftOrder - rightOrder ||
        left.number.localeCompare(right.number, undefined, { numeric: true })
      );
    });
}

async function loadLayouts(propertyCode: string): Promise<RoomLayout[]> {
  const result = await invokeRoomLayout<{ layouts: unknown }>({
    action: "list",
    propertyCode,
  });
  if (!isRecord(result) || !Array.isArray(result["layouts"])) {
    throw new Error("The room-layout service returned an invalid layout list.");
  }
  if (!result["layouts"].every(isRoomLayout)) {
    throw new Error("The room-layout service returned invalid room-layout records.");
  }
  return result["layouts"];
}

async function pushChange(propertyCode: string, change: RoomLayoutChange): Promise<RoomLayout> {
  const result = await invokeRoomLayout<{ layout: unknown }>({
    action: change.deleted ? "delete" : "upsert",
    propertyCode,
    roomNumber: change.roomNumber,
    roomType: change.roomType,
    floor: change.floor,
    displayOrder: change.displayOrder,
    expectedRevision: change.expectedRevision,
  });
  if (!isRecord(result) || !isRoomLayout(result["layout"])) {
    throw new Error("The room-layout service returned an invalid save result.");
  }
  return result["layout"];
}

async function syncRoomLayoutsOnce(code: string) {
  let layouts = await loadLayouts(code);
  const outbox = read<RoomLayoutOutbox>(keys.roomLayoutOutbox(code), {});

  for (const [key, change] of Object.entries(outbox)) {
    const saved = await pushChange(code, change);
    const currentOutbox = read<RoomLayoutOutbox>(keys.roomLayoutOutbox(code), {});
    if (JSON.stringify(currentOutbox[key]) === JSON.stringify(change)) {
      delete currentOutbox[key];
      write(keys.roomLayoutOutbox(code), currentOutbox, false);
    }
    const currentLayouts = read<RoomLayout[]>(keys.roomLayoutCache(code), []);
    write(
      keys.roomLayoutCache(code),
      [...currentLayouts.filter((item) => roomKey(item.room_number) !== key), saved],
      false,
    );
  }

  layouts = await loadLayouts(code);
  const present = new Set(layouts.map((layout) => roomKey(layout.room_number)));
  const localRooms = read<Room[]>(keys.rooms(code), []);
  let queuedLegacyRoom = false;
  for (let index = 0; index < localRooms.length; index += 1) {
    const room = localRooms[index];
    if (!room || present.has(roomKey(room.number))) continue;
    queueRoomLayoutChange(code, {
      number: room.number,
      type: room.type,
      floor: room.floor,
      display_order: room.display_order ?? index,
    });
    queuedLegacyRoom = true;
  }
  if (queuedLegacyRoom) {
    const legacyOutbox = read<RoomLayoutOutbox>(keys.roomLayoutOutbox(code), {});
    for (const [key, change] of Object.entries(legacyOutbox)) {
      if (present.has(key)) continue;
      const saved = await pushChange(code, change);
      layouts = [...layouts.filter((layout) => roomKey(layout.room_number) !== key), saved];
      delete legacyOutbox[key];
      write(keys.roomLayoutOutbox(code), legacyOutbox, false);
    }
    layouts = await loadLayouts(code);
  }

  write(keys.roomLayoutCache(code), layouts, false);
  const currentRooms = read<Room[]>(keys.rooms(code), []);
  const mergedRooms = mergeRoomLayoutCache(code, currentRooms);
  if (JSON.stringify(currentRooms) !== JSON.stringify(mergedRooms)) {
    write(keys.rooms(code), mergedRooms, false);
  }
  write(keys.roomLayoutError(code), "", false);
}

export function syncRoomLayouts(propertyCode: string): Promise<void> {
  const code = propertyCode.trim().toUpperCase();
  const active = activeSyncs.get(code);
  if (active) return active;

  const sync = syncRoomLayoutsOnce(code)
    .catch((error: unknown) => {
      const message =
        error instanceof Error ? error.message : "The room layout could not be synchronized.";
      write(keys.roomLayoutError(code), message, false);
      throw error;
    })
    .finally(() => activeSyncs.delete(code));
  activeSyncs.set(code, sync);
  return sync;
}

export function startRoomLayoutSync(propertyCode: string): () => void {
  const code = propertyCode.trim().toUpperCase();
  let stopped = false;
  const run = () => {
    if (stopped || !navigator.onLine) return;
    void syncRoomLayouts(code).catch((error: unknown) => {
      console.error("GPM room-layout synchronization failed.", error);
    });
  };
  const onVisible = () => {
    if (document.visibilityState === "visible") run();
  };
  window.addEventListener("online", run);
  window.addEventListener("focus", run);
  document.addEventListener("visibilitychange", onVisible);
  const interval = window.setInterval(run, 60_000);
  const appStateListener = Capacitor.isNativePlatform()
    ? App.addListener("appStateChange", ({ isActive }) => {
        if (isActive) run();
      })
    : Promise.resolve(null);
  void appStateListener.catch((error: unknown) => {
    if (!stopped) console.error("Could not monitor GPM app state for room-layout sync.", error);
  });
  run();

  return () => {
    stopped = true;
    window.removeEventListener("online", run);
    window.removeEventListener("focus", run);
    document.removeEventListener("visibilitychange", onVisible);
    window.clearInterval(interval);
    void appStateListener.then((listener) => listener?.remove());
  };
}
