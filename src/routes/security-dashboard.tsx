import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock3,
  Database,
  LockKeyhole,
  RefreshCw,
  ShieldCheck,
  ShieldX,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";

type SecurityDashboardMetrics = {
  checked_at: string;
  rls: {
    total_tables: number;
    enabled_tables: number;
    disabled_tables: string[];
    tables: { name: string; enabled: boolean; forced: boolean }[];
  };
  backup: {
    tracking_available: boolean;
    latest: { property_code: string; created_at: string; status: string } | null;
    last_successful_at: string | null;
  };
  failed_logins: {
    tracking_available: boolean;
    window_minutes: number;
    count: number;
    active_password_locks: number;
  };
  rate_limits: { table_detected: boolean };
  uptime: {
    status: string;
    database: string;
    checked_at: string;
    historical_monitoring_configured: boolean;
  };
};

type AccessState = "checking" | "allowed" | "denied";

export const Route = createFileRoute("/security-dashboard")({
  component: SecurityDashboardPage,
});

function formatTime(value: string | null | undefined): string {
  if (!value) return "No successful backup recorded";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Timestamp unavailable" : date.toLocaleString();
}

function MetricCard({
  label,
  value,
  detail,
  icon: Icon,
}: {
  label: string;
  value: string;
  detail: string;
  icon: typeof Activity;
}) {
  return (
    <section className="rounded-2xl border bg-card p-5 shadow-sm">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold text-muted-foreground">{label}</h2>
          <p className="mt-2 text-2xl font-bold text-foreground">{value}</p>
        </div>
        <Icon className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
      </div>
      <p className="mt-3 text-sm text-muted-foreground">{detail}</p>
    </section>
  );
}

export function SecurityDashboardPage() {
  const [access, setAccess] = useState<AccessState>("checking");
  const [loading, setLoading] = useState(true);
  const [metrics, setMetrics] = useState<SecurityDashboardMetrics | null>(null);
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    let active = true;
    const loadMetrics = async () => {
      setLoading(true);
      setError("");
      try {
        const {
          data: { user },
          error: authError,
        } = await supabase.auth.getUser();
        if (authError) throw authError;
        if (!user || user.app_metadata["super_admin"] !== true) {
          if (active) {
            setAccess("denied");
            setMetrics(null);
          }
          return;
        }

        if (active) setAccess("allowed");
        const { data, error: metricsError } =
          await supabase.functions.invoke<SecurityDashboardMetrics>("gpm-security-dashboard", {
            body: { action: "overview" },
          });
        if (metricsError) throw metricsError;
        if (!data) throw new Error("The dashboard returned no metrics.");
        if (active) setMetrics(data);
      } catch (loadError) {
        console.error("Could not load Super Admin security metrics.", loadError);
        if (active) {
          setMetrics(null);
          setError("Security metrics could not be loaded. Check the connection and deployment.");
        }
      } finally {
        if (active) setLoading(false);
      }
    };

    void loadMetrics();
    return () => {
      active = false;
    };
  }, [refreshKey]);

  if (access === "checking" && loading) {
    return (
      <main className="grid min-h-screen place-items-center bg-background px-4">
        <p role="status" className="text-sm text-muted-foreground">
          Checking Super Admin access…
        </p>
      </main>
    );
  }

  if (access === "denied") {
    return (
      <main className="grid min-h-screen place-items-center bg-background px-4">
        <section className="max-w-md rounded-2xl border bg-card p-8 text-center shadow-sm">
          <ShieldX className="mx-auto h-10 w-10 text-destructive" aria-hidden="true" />
          <h1 className="mt-4 text-2xl font-bold">Security Dashboard</h1>
          <p role="alert" className="mt-2 text-sm text-muted-foreground">
            Access is restricted to authenticated GILNET Super Admins.
          </p>
          <a className="mt-6 inline-block text-sm font-semibold text-primary underline" href="/">
            Return to GILNET
          </a>
        </section>
      </main>
    );
  }

  const disabledTables = metrics?.rls.disabled_tables ?? [];
  const latestBackup = metrics?.backup.latest;
  const backupDetail = !metrics?.backup.tracking_available
    ? "Backup history is not available."
    : latestBackup
      ? `Latest run: ${latestBackup.status} · ${latestBackup.property_code} · ${formatTime(latestBackup.created_at)}`
      : "No backup runs are recorded.";

  return (
    <main className="min-h-screen bg-background px-4 py-6 text-foreground sm:px-6 lg:px-10">
      <div className="mx-auto max-w-7xl">
        <header className="mb-6 flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="flex items-center gap-2 text-sm font-semibold text-primary">
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              GILNET · Super Admin
            </p>
            <h1 className="mt-1 text-3xl font-bold">Security Dashboard</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Live control and service checks. Historical uptime and rate enforcement are reported
              only when configured.
            </p>
          </div>
          <button
            type="button"
            className="inline-flex min-h-11 items-center gap-2 rounded-xl border bg-card px-4 text-sm font-semibold hover:bg-accent disabled:opacity-50"
            disabled={loading}
            onClick={() => setRefreshKey((key) => key + 1)}
          >
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
            Refresh
          </button>
        </header>

        {error && (
          <div
            role="alert"
            className="mb-5 rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive"
          >
            {error}
          </div>
        )}

        {loading && !metrics ? (
          <div
            role="status"
            className="rounded-xl border bg-card p-6 text-sm text-muted-foreground"
          >
            Loading security metrics…
          </div>
        ) : metrics ? (
          <>
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
              <MetricCard
                label="RLS Status"
                value={`${metrics.rls.enabled_tables}/${metrics.rls.total_tables} tables enabled`}
                detail={
                  disabledTables.length
                    ? `${disabledTables.length} tables have RLS disabled.`
                    : "RLS is enabled on every public table reported."
                }
                icon={disabledTables.length ? AlertTriangle : ShieldCheck}
              />
              <MetricCard
                label="Last Backup"
                value={
                  metrics.backup.tracking_available
                    ? formatTime(metrics.backup.last_successful_at)
                    : "Unavailable"
                }
                detail={backupDetail}
                icon={Database}
              />
              <MetricCard
                label="Failed Logins"
                value={
                  metrics.failed_logins.tracking_available
                    ? String(metrics.failed_logins.count)
                    : "Unavailable"
                }
                detail={
                  metrics.failed_logins.tracking_available
                    ? `Tracked in the last ${metrics.failed_logins.window_minutes} minutes; ${metrics.failed_logins.active_password_locks} active password locks.`
                    : "Login attempt tracking is not available."
                }
                icon={LockKeyhole}
              />
              <MetricCard
                label="Rate Limits"
                value={metrics.rate_limits.table_detected ? "Table detected" : "Not configured"}
                detail="A table alone does not verify active request enforcement."
                icon={Activity}
              />
              <MetricCard
                label="Uptime / Live Health"
                value={
                  metrics.uptime.status === "ok" && metrics.uptime.database === "connected"
                    ? "Available"
                    : "Unhealthy"
                }
                detail={
                  metrics.uptime.historical_monitoring_configured
                    ? `Checked ${formatTime(metrics.uptime.checked_at)}.`
                    : `Point-in-time check at ${formatTime(metrics.uptime.checked_at)}; historical monitoring is not configured.`
                }
                icon={
                  metrics.uptime.status === "ok" && metrics.uptime.database === "connected"
                    ? CheckCircle2
                    : AlertTriangle
                }
              />
            </div>

            <section className="mt-6 rounded-2xl border bg-card p-5 shadow-sm">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-5 w-5 text-primary" aria-hidden="true" />
                <h2 className="text-lg font-bold">Public table RLS</h2>
              </div>
              {disabledTables.length > 0 && (
                <p className="mt-3 flex items-center gap-2 rounded-lg bg-destructive/5 p-3 text-sm font-medium text-destructive">
                  <ShieldX className="h-4 w-4 shrink-0" aria-hidden="true" />
                  RLS disabled: {disabledTables.join(", ")}
                </p>
              )}
              <ul className="mt-4 grid max-h-80 gap-2 overflow-auto sm:grid-cols-2 lg:grid-cols-3">
                {metrics.rls.tables.map((table) => (
                  <li
                    key={table.name}
                    className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-sm"
                  >
                    <code className="truncate">{table.name}</code>
                    <span
                      className={
                        table.enabled
                          ? "shrink-0 font-semibold text-emerald-700 dark:text-emerald-400"
                          : "shrink-0 font-semibold text-destructive"
                      }
                    >
                      {table.enabled ? "Enabled" : "Disabled"}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="mt-4 flex items-center gap-2 text-xs text-muted-foreground">
                <Clock3 className="h-3.5 w-3.5" aria-hidden="true" />
                Checked {formatTime(metrics.checked_at)}. This reports database flags; it does not
                test cross-property access policies.
              </p>
            </section>
          </>
        ) : (
          !error && (
            <div
              role="status"
              className="rounded-xl border bg-card p-6 text-sm text-muted-foreground"
            >
              No security metrics are available.
            </div>
          )
        )}
      </div>
    </main>
  );
}
