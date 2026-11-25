import type { BookingAdminClient as AdminClient, BookingComJson } from "./database.ts";
import type { BookingComReservationEvent, BookingComRoomStay } from "./ota.ts";

type ReservationStatus =
  "Reserved" | "Confirmed Check-In" | "Cancelled" | "Checked-Out" | "No-Show";
type ReservationPayload = {
  [key: string]: BookingComJson | undefined;
  id: string;
  status: ReservationStatus;
  booking_com_reservation_id?: string;
  booking_com_room_index?: string;
  booking_com_event_hash?: string;
};
type OperationRow = { id: string; payload: ReservationPayload; revision: number };
type ImportCounts = { imported: number; updated: number; cancelled: number };

function isReservationStatus(value: unknown): value is ReservationStatus {
  return (
    value === "Reserved" ||
    value === "Confirmed Check-In" ||
    value === "Cancelled" ||
    value === "Checked-Out" ||
    value === "No-Show"
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function hash(value: unknown): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(value)),
  );
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function internalReservationId(hotelId: string, reservationId: string, roomIndex: string): string {
  return `bookingcom_${hotelId}_${reservationId}_${roomIndex}`;
}

async function rowsForEvent(
  client: AdminClient,
  propertyCode: string,
  event: BookingComReservationEvent,
): Promise<OperationRow[]> {
  const { data, error } = await client
    .from("operation_rows")
    .select("id,payload,revision")
    .eq("property_code", propertyCode)
    .eq("kind", "reservations")
    .eq("deleted", false)
    .filter("payload->>booking_com_hotel_id", "eq", event.hotelId)
    .filter("payload->>booking_com_reservation_id", "eq", event.reservationId);
  if (error) throw new Error("Existing Booking.com reservation records could not be loaded.");
  return (data ?? []).filter(
    (row: unknown): row is OperationRow =>
      isRecord(row) &&
      typeof row["id"] === "string" &&
      typeof row["revision"] === "number" &&
      isRecord(row["payload"]),
  );
}

async function rowById(
  client: AdminClient,
  propertyCode: string,
  id: string,
): Promise<OperationRow | null> {
  const { data, error } = await client
    .from("operation_rows")
    .select("id,payload,revision")
    .eq("property_code", propertyCode)
    .eq("kind", "reservations")
    .eq("id", id)
    .eq("deleted", false)
    .maybeSingle();
  if (error) throw new Error("Booking.com reservation could not be checked for duplicates.");
  if (
    !isRecord(data) ||
    typeof data["id"] !== "string" ||
    typeof data["revision"] !== "number" ||
    !isRecord(data["payload"])
  ) {
    return null;
  }
  return data as unknown as OperationRow;
}

async function saveRow(
  client: AdminClient,
  propertyCode: string,
  rowId: string,
  payload: ReservationPayload,
  previous: OperationRow | null,
): Promise<void> {
  const { error } = await client.from("operation_rows").upsert(
    {
      property_code: propertyCode,
      kind: "reservations",
      id: rowId,
      payload,
      revision: (previous?.revision ?? 0) + 1,
      deleted: false,
      receiver_type: "all",
      receiver_staff_id: null,
      is_private: false,
    },
    { onConflict: "property_code,kind,id" },
  );
  if (error) throw new Error("Booking.com reservation could not be saved to GILNET.");
}

function reservationNotes(room: BookingComRoomStay): string {
  const details = [
    "Imported from Booking.com. Verify payment status in Booking.com before collecting funds.",
    room.roomTypeId ? `Booking.com room type ID: ${room.roomTypeId}.` : "",
  ];
  return details.filter(Boolean).join(" ");
}

function validateRoomStay(room: BookingComRoomStay): void {
  if (room.currency !== "ZMW") {
    throw new Error(
      "The Booking.com property currency does not match GILNET's ZMW currency; reservation was not acknowledged.",
    );
  }
  if (room.checkOut <= room.checkIn) {
    throw new Error("Booking.com reservation has invalid stay dates.");
  }
}

async function upsertRoomStay(
  client: AdminClient,
  propertyCode: string,
  event: BookingComReservationEvent,
  room: BookingComRoomStay,
): Promise<"imported" | "updated" | "cancelled" | "unchanged"> {
  validateRoomStay(room);
  const id = internalReservationId(event.hotelId, event.reservationId, room.index);
  const existing = await rowById(client, propertyCode, id);
  if (
    existing &&
    (existing.payload["booking_com_hotel_id"] !== event.hotelId ||
      existing.payload["booking_com_reservation_id"] !== event.reservationId ||
      existing.payload["booking_com_room_index"] !== room.index)
  ) {
    throw new Error("Booking.com reservation ID conflicts with an existing GILNET record.");
  }
  if (existing && !isReservationStatus(existing.payload["status"])) {
    throw new Error("Existing GILNET reservation has an unsupported status.");
  }

  const cancelled = event.action === "cancelled";
  const eventHash = await hash({ action: event.action, room });
  if (existing?.payload["booking_com_event_hash"] === eventHash) return "unchanged";
  if (existing && existing.payload["status"] !== "Reserved") {
    throw new Error("A Front Desk-managed reservation changed; review it before acknowledging.");
  }
  if (existing && Number(existing.payload["amount_paid"] ?? 0) > 0) {
    const financialChange =
      Number(existing.payload["total_amount"] ?? 0) !== room.amount ||
      existing.payload["check_in_date"] !== room.checkIn ||
      existing.payload["check_out_date"] !== room.checkOut;
    if (cancelled || financialChange) {
      throw new Error(
        "A reservation with recorded payment changed; review it before acknowledging.",
      );
    }
  }

  const payload: ReservationPayload = existing
    ? {
        ...existing.payload,
        guest_name: room.guestName,
        check_in_date: room.checkIn,
        check_out_date: room.checkOut,
        num_guests: room.guestCount,
        total_amount: room.amount,
        booking_com_currency: room.currency,
        booking_com_room_type_id: room.roomTypeId,
        booking_com_event_hash: eventHash,
        status: cancelled ? "Cancelled" : existing.payload["status"],
        cancellation_reason: cancelled
          ? "Cancelled through Booking.com"
          : existing.payload["cancellation_reason"],
      }
    : {
        id,
        property_code: propertyCode,
        guest_name: room.guestName,
        room_number: null,
        preferred_room: null,
        check_in_date: room.checkIn,
        check_out_date: room.checkOut,
        check_out_time: "11:00",
        num_guests: room.guestCount,
        status: cancelled ? "Cancelled" : "Reserved",
        payment_status: "Verify payment on Booking.com",
        total_amount: room.amount,
        booking_com_currency: room.currency,
        payment_plan: "Pay Later",
        amount_paid: 0,
        payment_method: null,
        receipt_no: null,
        payment_due_date: null,
        payment_reason: "Check payment collection status in Booking.com before collecting funds.",
        confirmed_by: null,
        confirmed_at: null,
        cancellation_reason: cancelled ? "Cancelled through Booking.com" : null,
        noShowReason: null,
        noShowFee: null,
        noShowAt: null,
        created_at: new Date().toISOString(),
        booking_source: "Booking.com",
        phone: null,
        notes: reservationNotes(room),
        booking_com_hotel_id: event.hotelId,
        booking_com_reservation_id: event.reservationId,
        booking_com_room_index: room.index,
        booking_com_room_type_id: room.roomTypeId,
        booking_com_event_hash: eventHash,
      };

  await saveRow(client, propertyCode, id, payload, existing);
  if (cancelled) return "cancelled";
  return existing ? "updated" : "imported";
}

async function cancelRow(
  client: AdminClient,
  propertyCode: string,
  event: BookingComReservationEvent,
  existing: OperationRow,
): Promise<boolean> {
  if (existing.payload["status"] === "Cancelled") return false;
  if (
    existing.payload["status"] !== "Reserved" ||
    Number(existing.payload["amount_paid"] ?? 0) > 0
  ) {
    throw new Error(
      "A Front Desk-managed or paid reservation changed; review it before acknowledging.",
    );
  }
  const eventHash = await hash({
    action: "cancelled",
    roomIndex: existing.payload["booking_com_room_index"],
  });
  const payload: ReservationPayload = {
    ...existing.payload,
    status: "Cancelled",
    cancellation_reason: "Cancelled through Booking.com",
    booking_com_event_hash: eventHash,
  };
  await saveRow(client, propertyCode, existing.id, payload, existing);
  return true;
}

export async function applyReservationEvent(
  client: AdminClient,
  propertyCode: string,
  event: BookingComReservationEvent,
): Promise<ImportCounts> {
  const counts: ImportCounts = { imported: 0, updated: 0, cancelled: 0 };
  const existingRows = await rowsForEvent(client, propertyCode, event);

  if (event.action === "cancelled" && event.roomStays.length === 0) {
    for (const existing of existingRows) {
      if (await cancelRow(client, propertyCode, event, existing)) counts.cancelled += 1;
    }
    return counts;
  }

  const incomingIndexes = new Set(event.roomStays.map((room) => room.index));
  for (const room of event.roomStays) {
    const result = await upsertRoomStay(client, propertyCode, event, room);
    if (result === "imported") counts.imported += 1;
    else if (result === "updated") counts.updated += 1;
    else if (result === "cancelled") counts.cancelled += 1;
  }

  if ((event.action === "modified" || event.action === "cancelled") && existingRows.length > 0) {
    for (const existing of existingRows) {
      const roomIndex = existing.payload["booking_com_room_index"];
      if (typeof roomIndex === "string" && !incomingIndexes.has(roomIndex)) {
        if (await cancelRow(client, propertyCode, event, existing)) counts.cancelled += 1;
      }
    }
  }
  return counts;
}
