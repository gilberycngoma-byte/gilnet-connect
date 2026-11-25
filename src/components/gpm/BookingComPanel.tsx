import { useEffect, useState } from "react";
import { CheckCircle2, LoaderCircle, RefreshCw, Unplug } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  callBookingCom,
  type BookingComConnection,
  type BookingComSyncSummary,
} from "@/lib/booking-com";
import { useSession } from "@/lib/auth";

type StatusResponse = {
  connection: BookingComConnection | null;
  credentialsConfigured: boolean;
};

function isAdmin(role: string | undefined): boolean {
  return role === "Admin" || role === "property_admin";
}

function describeSummary(summary: BookingComSyncSummary): string {
  return `${summary.imported} imported, ${summary.updated} updated, ${summary.cancelled} cancelled.`;
}

export function BookingComPanel() {
  const session = useSession();
  const [connection, setConnection] = useState<BookingComConnection | null>(null);
  const [externalPropertyId, setExternalPropertyId] = useState("");
  const [credentialsConfigured, setCredentialsConfigured] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isAdmin(session?.role)) {
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    void callBookingCom<StatusResponse>({ action: "status" })
      .then((result) => {
        if (!active) return;
        setConnection(result.connection);
        setExternalPropertyId(result.connection?.external_property_id ?? "");
        setCredentialsConfigured(result.credentialsConfigured);
        setError(null);
      })
      .catch((reason: unknown) => {
        if (active)
          setError(reason instanceof Error ? reason.message : "Could not load Booking.com.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [session?.property_code, session?.role]);

  if (!isAdmin(session?.role)) return null;

  const connect = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await callBookingCom<{ connection: BookingComConnection }>({
        action: "configure",
        externalPropertyId,
      });
      setConnection(result.connection);
      toast.success("Booking.com reservations are connected to GILNET.");
    } catch (reason) {
      const message =
        reason instanceof Error ? reason.message : "Booking.com could not be connected.";
      setError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  };

  const syncNow = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await callBookingCom<{ summary: BookingComSyncSummary }>({
        action: "sync_now",
      });
      setConnection((current) =>
        current ? { ...current, last_sync_at: new Date().toISOString() } : current,
      );
      if (result.summary.error) {
        setError(result.summary.error);
        toast.error(
          `Sync finished with reservations needing review. ${describeSummary(result.summary)}`,
        );
      } else {
        toast.success(`Booking.com sync complete. ${describeSummary(result.summary)}`);
      }
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "Booking.com sync failed.";
      setError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await callBookingCom<{ connection: BookingComConnection | null }>({
        action: "disable",
      });
      setConnection(result.connection);
      toast.success("Automatic Booking.com imports are paused. Existing reservations were kept.");
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "Booking.com could not be paused.";
      setError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className="mb-6 rounded-2xl border bg-card p-5 shadow-sm"
      aria-labelledby="booking-com-title"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h2 id="booking-com-title" className="text-lg font-semibold">
              Booking.com reservations
            </h2>
            {connection?.enabled && (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-medium text-emerald-800">
                <CheckCircle2 className="h-3.5 w-3.5" /> Connected
              </span>
            )}
          </div>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
            Official Booking.com Connectivity API import. New, changed, and cancelled reservations
            appear in this list. GILNET does not change rates, availability, or your existing
            provider.
          </p>
        </div>
        {loading && <LoaderCircle className="h-5 w-5 animate-spin text-muted-foreground" />}
      </div>

      {!loading && (
        <div className="mt-4">
          {!credentialsConfigured && (
            <p className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
              Add <code>BOOKING_COM_CLIENT_ID</code> and <code>BOOKING_COM_CLIENT_SECRET</code> as
              Supabase Edge Function secrets before connecting. Do not enter credentials in this
              page.
            </p>
          )}
          {connection?.enabled ? (
            <div className="flex flex-wrap items-center gap-3">
              <p className="mr-auto text-sm">
                Booking.com property ID:{" "}
                <span className="font-medium">{connection.external_property_id}</span>
                {connection.last_sync_at && (
                  <span className="ml-3 text-muted-foreground">
                    Last sync {new Date(connection.last_sync_at).toLocaleString()}
                  </span>
                )}
              </p>
              <Button variant="outline" onClick={syncNow} disabled={busy}>
                {busy ? (
                  <LoaderCircle className="h-4 w-4 animate-spin" />
                ) : (
                  <RefreshCw className="h-4 w-4" />
                )}
                Sync now
              </Button>
              <Button variant="outline" onClick={disconnect} disabled={busy}>
                <Unplug className="h-4 w-4" />
                Pause imports
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-end gap-3">
              <label className="grid min-w-56 flex-1 gap-1.5 text-sm font-medium">
                Booking.com property ID
                <Input
                  inputMode="numeric"
                  pattern="[0-9]*"
                  value={externalPropertyId}
                  onChange={(event) => setExternalPropertyId(event.target.value)}
                  placeholder="Numeric property ID"
                  maxLength={20}
                />
              </label>
              <Button
                onClick={connect}
                disabled={busy || !credentialsConfigured || !/^\d{1,20}$/.test(externalPropertyId)}
              >
                {busy && <LoaderCircle className="h-4 w-4 animate-spin" />}
                Connect Booking.com
              </Button>
            </div>
          )}
          <p className="mt-3 text-xs text-muted-foreground">
            The importer stores guest name, stay dates, guest count, and ZMW total only. Payment
            status must be checked in Booking.com before collecting money. Reservations that
            conflict with Front Desk check-in or recorded payments are held for review and not
            acknowledged.
          </p>
          {error && (
            <p
              className="mt-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
              role="status"
            >
              {error}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
