import type { BookingAdminClient as AdminClient } from "./database.ts";
import { acknowledgeReservations, retrieveReservations } from "./booking-api.ts";
import { applyReservationEvent } from "./reservation-import.ts";
import type { BookingComReservationEvent } from "./ota.ts";

export type BookingComConnection = {
  property_code: string;
  external_property_id: string;
  enabled: boolean;
};
export type SyncSummary = {
  received: number;
  imported: number;
  updated: number;
  cancelled: number;
  unacknowledged: number;
  error: string | null;
};

function safeError(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 360) : "Booking.com sync failed.";
}

function addCounts(
  summary: SyncSummary,
  counts: { imported: number; updated: number; cancelled: number },
) {
  summary.imported += counts.imported;
  summary.updated += counts.updated;
  summary.cancelled += counts.cancelled;
}

async function syncQueue(
  client: AdminClient,
  connection: BookingComConnection,
  kind: "new" | "modified",
): Promise<SyncSummary> {
  const summary: SyncSummary = {
    received: 0,
    imported: 0,
    updated: 0,
    cancelled: 0,
    unacknowledged: 0,
    error: null,
  };
  let events: BookingComReservationEvent[];
  try {
    ({ events } = await retrieveReservations(client, connection.external_property_id, kind));
  } catch (error) {
    summary.error = safeError(error);
    return summary;
  }
  summary.received = events.length;

  const processed: BookingComReservationEvent[] = [];
  for (const event of events) {
    try {
      addCounts(summary, await applyReservationEvent(client, connection.property_code, event));
      processed.push(event);
    } catch (error) {
      summary.unacknowledged += 1;
      summary.error ??= safeError(error);
    }
  }

  if (processed.length) {
    try {
      await acknowledgeReservations(client, kind, processed);
    } catch (error) {
      summary.unacknowledged += processed.length;
      summary.error ??= safeError(error);
    }
  }
  return summary;
}

export async function syncBookingComConnection(
  client: AdminClient,
  connection: BookingComConnection,
): Promise<SyncSummary> {
  const summary: SyncSummary = {
    received: 0,
    imported: 0,
    updated: 0,
    cancelled: 0,
    unacknowledged: 0,
    error: null,
  };

  for (const kind of ["new", "modified"] as const) {
    const result = await syncQueue(client, connection, kind);
    summary.received += result.received;
    summary.imported += result.imported;
    summary.updated += result.updated;
    summary.cancelled += result.cancelled;
    summary.unacknowledged += result.unacknowledged;
    if (result.error) {
      summary.error = summary.error
        ? `${summary.error} ${kind} queue: ${result.error}`
        : `${kind === "new" ? "New reservations" : "Changed reservations"}: ${result.error}`;
    }
  }

  const updatedAt = new Date().toISOString();
  const update = {
    last_sync_at: updatedAt,
    last_error: summary.error?.slice(0, 400) ?? null,
    updated_at: updatedAt,
    ...(summary.error ? {} : { last_success_at: updatedAt }),
  };
  const { error } = await client
    .from("booking_com_connections")
    .update(update)
    .eq("property_code", connection.property_code);
  if (error) throw new Error("Booking.com connection status could not be updated.");
  return summary;
}
