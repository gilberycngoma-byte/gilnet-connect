import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Building2,
  Check,
  CircleDollarSign,
  Clock3,
  Database,
  FileText,
  Link2,
  LockKeyhole,
  Mail,
  Megaphone,
  RefreshCw,
  Search,
  Save,
  ShieldCheck,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/gpm/AppShell";
import { ExpandableText } from "@/components/ui/expandable-text";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";

type HubTab =
  | "overview"
  | "properties"
  | "accounts"
  | "invites"
  | "billing"
  | "payout"
  | "announcements"
  | "content"
  | "backups"
  | "audit_logs"
  | "links";
type AccessState = "checking" | "allowed" | "denied";
type PropertyRecord = {
  code: string;
  name: string;
  address: string;
  status: string;
  is_approved: boolean;
  plan: string;
  subscription_expiry: string | null;
  billing_email: string | null;
  owner: string | null;
  created_at: string;
};
type HubAccount = {
  id: string;
  email: string;
  name: string;
  property_code: string | null;
  property_role: string | null;
  access_role: "super_admin" | "technical_admin" | "user";
  created_at: string | null;
  last_sign_in_at: string | null;
  banned_until: string | null;
};
type InviteRecord = {
  id: string;
  recipient_email: string;
  subject: string;
  message_body: string;
  status: "sent" | "failed";
  error_message: string | null;
  created_at: string;
  provider_thread_id: string | null;
};
type InviteReply = {
  id: string;
  invite_id: string;
  direction: "incoming" | "outgoing";
  from_email: string;
  subject: string;
  body_text: string;
  created_at: string;
};
type PlanRecord = {
  id: string;
  name: string;
  price: number;
  currency: string;
  billing_interval: string;
  active: boolean;
};
type SubscriptionRecord = {
  property_code: string;
  plan_id: string;
  status: "pending_payment" | "active" | "cancelled";
  expires_on: string | null;
};
type AnnouncementRecord = {
  id: string;
  message: string;
  active: boolean;
  starts_at: string;
  ends_at: string | null;
  property_code: string | null;
  created_at: string;
};
type BackupRecord = {
  property_code: string;
  schedule: string | null;
  last_success_at: string | null;
  last_failure_at: string | null;
  last_error: string | null;
  latest_run_status: string | null;
  latest_run_at: string | null;
  latest_backup_path: string | null;
  latest_record_count: number | null;
  latest_error_message: string | null;
};
type AppContent = {
  about_text: string;
  agreement_text: string;
  agreement_effective_date: string;
  agreement_revision: number;
  updated_at: string;
};
type ExternalLink = { id: string; name: string; url: string; updated_at: string };
type AuditLogRecord = {
  id: string;
  source: "admin" | "property";
  action: string;
  summary: string;
  actor: string;
  role: string | null;
  property_code: string | null;
  property_name: string | null;
  room_number: string | null;
  amount: number | null;
  created_at: string;
};
type Overview = {
  total_properties: number;
  active_properties: number;
  pending_properties: number;
  suspended_properties: number;
  total_accounts: number;
  backup_properties: number;
};
type SubscriptionDraft = { planId: string; status: string; expiresOn: string };
type AnnouncementDraft = {
  message: string;
  propertyCode: string;
  startsAt: string;
  endsAt: string;
};

const TABS: { id: HubTab; label: string; icon: typeof Building2 }[] = [
  { id: "overview", label: "Overview", icon: Activity },
  { id: "properties", label: "Properties", icon: Building2 },
  { id: "accounts", label: "Accounts", icon: Users },
  { id: "invites", label: "Invitations", icon: Mail },
  { id: "billing", label: "Subscriptions", icon: CircleDollarSign },
  { id: "payout", label: "Payout", icon: Wallet },
  { id: "announcements", label: "Announcements", icon: Megaphone },
  { id: "content", label: "App content", icon: FileText },
  { id: "backups", label: "Backups", icon: Database },
  { id: "audit_logs", label: "Audit Logs", icon: Activity },
  { id: "links", label: "Links", icon: Link2 },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isProperty(value: unknown): value is PropertyRecord {
  return (
    isRecord(value) &&
    isString(value["code"]) &&
    isString(value["name"]) &&
    isString(value["address"]) &&
    isString(value["status"]) &&
    typeof value["is_approved"] === "boolean" &&
    isString(value["plan"]) &&
    (value["subscription_expiry"] === null || isString(value["subscription_expiry"])) &&
    (value["billing_email"] === null || isString(value["billing_email"])) &&
    (value["owner"] === null || isString(value["owner"])) &&
    isString(value["created_at"])
  );
}

function isHubAccount(value: unknown): value is HubAccount {
  return (
    isRecord(value) &&
    isString(value["id"]) &&
    isString(value["email"]) &&
    isString(value["name"]) &&
    (value["property_code"] === null || isString(value["property_code"])) &&
    (value["property_role"] === null || isString(value["property_role"])) &&
    ["super_admin", "technical_admin", "user"].includes(String(value["access_role"])) &&
    (value["created_at"] === null || isString(value["created_at"])) &&
    (value["last_sign_in_at"] === null || isString(value["last_sign_in_at"])) &&
    (value["banned_until"] === null || isString(value["banned_until"]))
  );
}

function isInvite(value: unknown): value is InviteRecord {
  return (
    isRecord(value) &&
    isString(value["id"]) &&
    isString(value["recipient_email"]) &&
    isString(value["subject"]) &&
    isString(value["message_body"]) &&
    (value["status"] === "sent" || value["status"] === "failed") &&
    (value["error_message"] === null || isString(value["error_message"])) &&
    isString(value["created_at"]) &&
    (value["provider_thread_id"] === null || isString(value["provider_thread_id"]))
  );
}

function isReply(value: unknown): value is InviteReply {
  return (
    isRecord(value) &&
    isString(value["id"]) &&
    isString(value["invite_id"]) &&
    (value["direction"] === "incoming" || value["direction"] === "outgoing") &&
    isString(value["from_email"]) &&
    isString(value["subject"]) &&
    isString(value["body_text"]) &&
    isString(value["created_at"])
  );
}

function isPlan(value: unknown): value is PlanRecord {
  return (
    isRecord(value) &&
    isString(value["id"]) &&
    isString(value["name"]) &&
    typeof value["price"] === "number" &&
    isString(value["currency"]) &&
    isString(value["billing_interval"]) &&
    typeof value["active"] === "boolean"
  );
}

function isSubscription(value: unknown): value is SubscriptionRecord {
  return (
    isRecord(value) &&
    isString(value["property_code"]) &&
    isString(value["plan_id"]) &&
    ["pending_payment", "active", "cancelled"].includes(String(value["status"])) &&
    (value["expires_on"] === null || isString(value["expires_on"]))
  );
}

function isAnnouncement(value: unknown): value is AnnouncementRecord {
  return (
    isRecord(value) &&
    isString(value["id"]) &&
    isString(value["message"]) &&
    typeof value["active"] === "boolean" &&
    isString(value["starts_at"]) &&
    (value["ends_at"] === null || isString(value["ends_at"])) &&
    (value["property_code"] === null || isString(value["property_code"])) &&
    isString(value["created_at"])
  );
}

function isBackup(value: unknown): value is BackupRecord {
  return (
    isRecord(value) &&
    isString(value["property_code"]) &&
    (value["schedule"] === null || isString(value["schedule"])) &&
    (value["last_success_at"] === null || isString(value["last_success_at"])) &&
    (value["last_failure_at"] === null || isString(value["last_failure_at"])) &&
    (value["last_error"] === null || isString(value["last_error"])) &&
    (value["latest_run_status"] === null || isString(value["latest_run_status"])) &&
    (value["latest_run_at"] === null || isString(value["latest_run_at"])) &&
    (value["latest_backup_path"] === null || isString(value["latest_backup_path"])) &&
    (value["latest_record_count"] === null || typeof value["latest_record_count"] === "number") &&
    (value["latest_error_message"] === null || isString(value["latest_error_message"]))
  );
}

function isAppContent(value: unknown): value is AppContent {
  return (
    isRecord(value) &&
    isString(value["about_text"]) &&
    isString(value["agreement_text"]) &&
    isString(value["agreement_effective_date"]) &&
    typeof value["agreement_revision"] === "number" &&
    isString(value["updated_at"])
  );
}

function isExternalLink(value: unknown): value is ExternalLink {
  return (
    isRecord(value) &&
    isString(value["id"]) &&
    isString(value["name"]) &&
    isString(value["url"]) &&
    isString(value["updated_at"])
  );
}

function isAuditLog(value: unknown): value is AuditLogRecord {
  return (
    isRecord(value) &&
    isString(value["id"]) &&
    (value["source"] === "admin" || value["source"] === "property") &&
    isString(value["action"]) &&
    isString(value["summary"]) &&
    isString(value["actor"]) &&
    (value["role"] === null || isString(value["role"])) &&
    (value["property_code"] === null || isString(value["property_code"])) &&
    (value["property_name"] === null || isString(value["property_name"])) &&
    (value["room_number"] === null || isString(value["room_number"])) &&
    (value["amount"] === null || typeof value["amount"] === "number") &&
    isString(value["created_at"])
  );
}

function listFrom<T>(
  response: Record<string, unknown>,
  key: string,
  guard: (value: unknown) => value is T,
): T[] {
  const value = response[key];
  if (!Array.isArray(value) || !value.every(guard)) {
    throw new Error(`The Admin Hub returned invalid ${key.replaceAll("_", " ")} data.`);
  }
  return value;
}

async function callAdminHub(
  action: string,
  values: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const { data, error } = await supabase.functions.invoke<unknown>("gpm-admin-hub", {
    body: { action, ...values },
  });
  if (error) {
    let message = error.message;
    if (error.context instanceof Response) {
      const body: unknown = await error.context
        .clone()
        .json()
        .catch(() => undefined);
      if (isRecord(body) && isString(body["error"])) message = body["error"];
    }
    throw new Error(message);
  }
  if (!isRecord(data)) throw new Error("The Admin Hub returned an invalid response.");
  return data;
}

function formatDate(value: string | null | undefined): string {
  if (!value) return "Not recorded";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Date unavailable" : date.toLocaleString();
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "The Admin Hub request failed.";
}

function Card({
  label,
  value,
  icon: Icon,
}: {
  label: string;
  value: number | string;
  icon: typeof Building2;
}) {
  return (
    <section className="rounded-2xl border border-brand-border bg-card p-5">
      <Icon className="h-5 w-5 text-primary" aria-hidden="true" />
      <p className="mt-4 text-sm text-muted-foreground">{label}</p>
      <p className="mt-1 text-3xl font-extrabold">{value}</p>
    </section>
  );
}

export function AdminHubPage() {
  const [access, setAccess] = useState<AccessState>("checking");
  const [isSuperAdmin, setIsSuperAdmin] = useState(false);
  const [technicalPermissions, setTechnicalPermissions] = useState<string[]>([]);
  const [tab, setTab] = useState<HubTab>("overview");
  const [loading, setLoading] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [properties, setProperties] = useState<PropertyRecord[]>([]);
  const [accounts, setAccounts] = useState<HubAccount[]>([]);
  const [invites, setInvites] = useState<InviteRecord[]>([]);
  const [replies, setReplies] = useState<InviteReply[]>([]);
  const [plans, setPlans] = useState<PlanRecord[]>([]);
  const [subscriptions, setSubscriptions] = useState<SubscriptionRecord[]>([]);
  const [payoutEmail, setPayoutEmail] = useState("");
  const [announcements, setAnnouncements] = useState<AnnouncementRecord[]>([]);
  const [content, setContent] = useState<AppContent | null>(null);
  const [backups, setBackups] = useState<BackupRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [auditConnection, setAuditConnection] = useState<"connecting" | "live" | "offline">(
    "connecting",
  );
  const [auditSearch, setAuditSearch] = useState("");
  const [links, setLinks] = useState<ExternalLink[]>([]);
  const [roleDrafts, setRoleDrafts] = useState<Record<string, string>>({});
  const [subscriptionDrafts, setSubscriptionDrafts] = useState<Record<string, SubscriptionDraft>>(
    {},
  );
  const [announcementDraft, setAnnouncementDraft] = useState<AnnouncementDraft>({
    message: "",
    propertyCode: "",
    startsAt: "",
    endsAt: "",
  });
  const [inviteDraft, setInviteDraft] = useState({ email: "", subject: "", body: "" });
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [linkDraft, setLinkDraft] = useState({ name: "", url: "" });
  const [contentDraft, setContentDraft] = useState<AppContent | null>(null);
  const visibleTabs = useMemo(
    () =>
      TABS.filter((item) => {
        if (isSuperAdmin) return true;
        if (item.id === "overview" || item.id === "properties" || item.id === "accounts") {
          return technicalPermissions.includes("view_dashboard_properties_users");
        }
        if (item.id === "billing" || item.id === "payout") {
          return technicalPermissions.includes("manage_billing_and_payouts");
        }
        return false;
      }),
    [isSuperAdmin, technicalPermissions],
  );
  const filteredAuditLogs = useMemo(() => {
    const query = auditSearch.trim().toLocaleLowerCase();
    if (!query) return auditLogs;
    return auditLogs.filter((log) =>
      [log.actor, log.summary, log.role, log.property_code, log.property_name, log.room_number]
        .filter(Boolean)
        .join(" ")
        .toLocaleLowerCase()
        .includes(query),
    );
  }, [auditLogs, auditSearch]);

  useEffect(() => {
    let active = true;
    void supabase.auth
      .getUser()
      .then(({ data, error: authError }) => {
        if (!active) return;
        if (authError || !data.user) {
          setAccess("denied");
          return;
        }
        const metadata = data.user.app_metadata;
        const superAdmin = metadata["super_admin"] === true;
        const technicalAdmin = metadata["technical_admin"] === true;
        const permissions = Array.isArray(metadata["technical_admin_permissions"])
          ? metadata["technical_admin_permissions"].filter(isString)
          : [];
        setIsSuperAdmin(superAdmin);
        setTechnicalPermissions(permissions);
        setAccess(superAdmin || technicalAdmin ? "allowed" : "denied");
      })
      .catch((authError: unknown) => {
        console.error("Could not verify Admin Hub access.", authError);
        if (active) {
          setAccess("denied");
          setError("Your Admin Hub access could not be verified. Sign in again.");
        }
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (access !== "allowed") return;
    if (!visibleTabs.some((item) => item.id === tab)) {
      setTab(visibleTabs[0]?.id ?? "overview");
      return;
    }
    let active = true;
    setLoading(true);
    setError("");
    void (async () => {
      try {
        const response = await callAdminHub(tab);
        if (!active) return;
        if (tab === "overview") {
          const value = response["overview"];
          if (
            !isRecord(value) ||
            typeof value["total_properties"] !== "number" ||
            typeof value["active_properties"] !== "number" ||
            typeof value["pending_properties"] !== "number" ||
            typeof value["suspended_properties"] !== "number" ||
            typeof value["total_accounts"] !== "number" ||
            typeof value["backup_properties"] !== "number"
          )
            throw new Error("The Admin Hub returned invalid overview data.");
          setOverview({
            total_properties: value["total_properties"],
            active_properties: value["active_properties"],
            pending_properties: value["pending_properties"],
            suspended_properties: value["suspended_properties"],
            total_accounts: value["total_accounts"],
            backup_properties: value["backup_properties"],
          });
        } else if (tab === "properties") {
          setProperties(listFrom(response, "properties", isProperty));
        } else if (tab === "accounts") {
          setAccounts(listFrom(response, "accounts", isHubAccount));
        } else if (tab === "invites") {
          setInvites(listFrom(response, "invites", isInvite));
          setReplies(listFrom(response, "replies", isReply));
        } else if (tab === "billing") {
          const receivedPlans = listFrom(response, "plans", isPlan);
          setPlans(receivedPlans);
          setSubscriptions(listFrom(response, "subscriptions", isSubscription));
          setProperties(listFrom(response, "properties", isProperty));
        } else if (tab === "payout") {
          const value = response["payout"];
          if (value !== null && (!isRecord(value) || !isString(value["account_identifier"]))) {
            throw new Error("The Admin Hub returned invalid payout account data.");
          }
          setPayoutEmail(isRecord(value) ? String(value["account_identifier"]) : "");
        } else if (tab === "announcements") {
          setAnnouncements(listFrom(response, "announcements", isAnnouncement));
          setProperties(listFrom(response, "properties", isProperty));
        } else if (tab === "content") {
          const value = response["content"];
          if (value !== null && !isAppContent(value)) {
            throw new Error("The Admin Hub returned invalid app content.");
          }
          setContent(isAppContent(value) ? value : null);
          setContentDraft(isAppContent(value) ? value : null);
        } else if (tab === "backups") {
          setBackups(listFrom(response, "backups", isBackup));
        } else if (tab === "audit_logs") {
          setAuditLogs(listFrom(response, "logs", isAuditLog));
        } else if (tab === "links") {
          setLinks(listFrom(response, "links", isExternalLink));
        }
      } catch (loadError) {
        console.error(`Could not load Admin Hub ${tab}.`, loadError);
        if (active) setError(getErrorMessage(loadError));
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [access, refreshKey, tab, visibleTabs]);

  useEffect(() => {
    if (access !== "allowed" || !isSuperAdmin || tab !== "audit_logs") return;
    let active = true;
    setAuditConnection("connecting");
    const refreshAuditLogs = () => {
      if (active) setRefreshKey((key) => key + 1);
    };
    const channel = supabase
      .channel("admin-hub-live-audit-logs")
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "activity_logs" },
        refreshAuditLogs,
      )
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "admin_hub_audit_logs" },
        refreshAuditLogs,
      )
      .subscribe((state) => {
        if (!active) return;
        if (state === "SUBSCRIBED") setAuditConnection("live");
        else if (state === "CHANNEL_ERROR" || state === "TIMED_OUT" || state === "CLOSED") {
          setAuditConnection("offline");
        }
      });
    const retryInterval = window.setInterval(refreshAuditLogs, 30_000);
    return () => {
      active = false;
      window.clearInterval(retryInterval);
      void supabase.removeChannel(channel);
    };
  }, [access, isSuperAdmin, tab]);

  async function mutate(action: string, values: Record<string, unknown> = {}) {
    setWorking(true);
    setError("");
    try {
      const response = await callAdminHub(action, values);
      if (isString(response["warning"])) {
        setError(response["warning"]);
        toast.warning(response["warning"]);
      } else if (action === "sync_invite_replies") {
        const saved = typeof response["saved"] === "number" ? response["saved"] : 0;
        toast.success(`Synced ${saved} new invitation ${saved === 1 ? "reply" : "replies"}.`);
      } else {
        toast.success(action === "send_invite" ? "Company invitation sent." : "Admin Hub updated.");
      }
      setRefreshKey((key) => key + 1);
      return response;
    } catch (mutationError) {
      console.error(`Admin Hub action ${action} failed.`, mutationError);
      setError(getErrorMessage(mutationError));
      return null;
    } finally {
      setWorking(false);
    }
  }

  if (access === "checking") {
    return (
      <AppShell title="Admin Hub">
        <p role="status" className="rounded-2xl border bg-card p-6 text-sm text-muted-foreground">
          Verifying Admin Hub access…
        </p>
      </AppShell>
    );
  }
  if (access === "denied") {
    return (
      <AppShell title="Access denied">
        <section className="mx-auto max-w-lg rounded-2xl border bg-card p-8 text-center">
          <ShieldCheck className="mx-auto h-10 w-10 text-destructive" aria-hidden="true" />
          <h1 className="mt-4 text-2xl font-bold">Admin Hub access required</h1>
          <p role="alert" className="mt-2 text-sm text-muted-foreground">
            Sign in with an authorized GILNET Super Admin or Technical Admin account.
          </p>
        </section>
      </AppShell>
    );
  }

  return (
    <AppShell title="GILNET Admin Hub" hidePageHeading>
      <div className="mb-5 overflow-hidden rounded-[28px] bg-[#081b33] px-5 py-6 text-white sm:px-7">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.18em] text-cyan-300">
              GILNET · {isSuperAdmin ? "Super Admin" : "Technical Admin"}
            </p>
            <h1 className="mt-2 text-3xl font-extrabold">Admin Hub</h1>
            <p className="mt-2 max-w-2xl text-sm text-slate-300">
              Manage the property network, administrator access, subscriptions, content and service
              health.
            </p>
          </div>
          <Button
            variant="outline"
            className="border-white/20 bg-white/10 text-white hover:bg-white/20"
            disabled={loading || working}
            onClick={() => setRefreshKey((key) => key + 1)}
          >
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </div>
      </div>

      <div className="mb-5 flex gap-2 overflow-x-auto pb-2" role="tablist" aria-label="Admin Hub">
        {visibleTabs.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={`inline-flex shrink-0 items-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-semibold ${
              tab === id
                ? "border-primary bg-primary text-primary-foreground"
                : "border-brand-border bg-card hover:bg-accent"
            }`}
            onClick={() => setTab(id)}
          >
            <Icon className="h-4 w-4" aria-hidden="true" />
            {label}
          </button>
        ))}
      </div>

      {error && (
        <p
          role="alert"
          className="mb-4 rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive"
        >
          {error}
        </p>
      )}
      {loading && (
        <p role="status" className="mb-4 text-sm text-muted-foreground">
          Loading {TABS.find((item) => item.id === tab)?.label.toLowerCase()}…
        </p>
      )}
      {!visibleTabs.length && (
        <p role="status" className="rounded-2xl border bg-card p-6 text-sm text-muted-foreground">
          No Admin Hub sections are enabled for this account.
        </p>
      )}
      {tab === "overview" && overview && (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <Card label="Total properties" value={overview.total_properties} icon={Building2} />
          <Card label="Active properties" value={overview.active_properties} icon={Check} />
          <Card label="Pending approvals" value={overview.pending_properties} icon={Clock3} />
          <Card
            label="Suspended properties"
            value={overview.suspended_properties}
            icon={AlertTriangle}
          />
          <Card label="User accounts" value={overview.total_accounts} icon={Users} />
          <Card
            label="Properties with backup records"
            value={overview.backup_properties}
            icon={Database}
          />
          <section className="rounded-2xl border border-brand-border bg-card p-5 sm:col-span-2 xl:col-span-3">
            <h2 className="font-bold">Management shortcuts</h2>
            <div className="mt-4 flex flex-wrap gap-3">
              <Button variant="outline" onClick={() => setTab("properties")}>
                Review properties
              </Button>
              <Button variant="outline" onClick={() => setTab("accounts")}>
                Manage access
              </Button>
              <Button
                variant="outline"
                onClick={() => window.location.assign("/security-dashboard")}
              >
                <LockKeyhole className="h-4 w-4" /> Security dashboard
              </Button>
            </div>
          </section>
        </div>
      )}

      {tab === "properties" && (
        <div className="space-y-3">
          {properties.map((property) => (
            <section
              key={property.code}
              className="rounded-2xl border border-brand-border bg-card p-5"
            >
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-lg font-bold">{property.name}</h2>
                    <span className="rounded-full bg-muted px-3 py-1 text-xs font-semibold">
                      {property.status}
                    </span>
                    {!property.is_approved && property.status !== "rejected" && (
                      <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-900">
                        Approval needed
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {property.code} · {property.address}
                  </p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {property.billing_email || "No billing email"} · {property.plan} plan
                  </p>
                </div>
                {isSuperAdmin && (
                  <div className="flex flex-wrap gap-2">
                    {!property.is_approved && property.status !== "rejected" && (
                      <>
                        <Button
                          disabled={working}
                          onClick={() =>
                            void mutate("update_property", {
                              property_code: property.code,
                              property_action: "approve",
                            })
                          }
                        >
                          Approve
                        </Button>
                        <Button
                          variant="destructive"
                          disabled={working}
                          onClick={() =>
                            void mutate("update_property", {
                              property_code: property.code,
                              property_action: "reject",
                            })
                          }
                        >
                          Reject
                        </Button>
                      </>
                    )}
                    {property.status === "suspended" ? (
                      <Button
                        variant="outline"
                        disabled={working}
                        onClick={() =>
                          void mutate("update_property", {
                            property_code: property.code,
                            property_action: "restore",
                          })
                        }
                      >
                        Restore
                      </Button>
                    ) : (
                      property.is_approved && (
                        <Button
                          variant="outline"
                          disabled={working}
                          onClick={() =>
                            void mutate("update_property", {
                              property_code: property.code,
                              property_action: "suspend",
                            })
                          }
                        >
                          Suspend
                        </Button>
                      )
                    )}
                  </div>
                )}
              </div>
            </section>
          ))}
          {!loading && properties.length === 0 && !error && (
            <p className="rounded-2xl border bg-card p-8 text-center text-sm text-muted-foreground">
              No property records found.
            </p>
          )}
        </div>
      )}

      {tab === "accounts" && (
        <div className="space-y-3">
          {isSuperAdmin && (
            <p className="rounded-xl border bg-card p-4 text-sm text-muted-foreground">
              Changing Super Admin or Technical Admin access requires an authenticated TOTP MFA
              session. The last Super Admin cannot be removed.
            </p>
          )}
          {accounts.map((account) => {
            const suspended =
              account.banned_until !== null &&
              new Date(account.banned_until).getTime() > Date.now();
            return (
              <section
                key={account.id}
                className="rounded-2xl border border-brand-border bg-card p-5"
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0">
                    <h2 className="truncate font-bold">
                      {account.name || account.email || account.id}
                    </h2>
                    <p className="mt-1 truncate text-sm text-muted-foreground">
                      {account.email} · {account.property_role || "No property role"} ·{" "}
                      {account.property_code || "No property"}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Last sign in: {formatDate(account.last_sign_in_at)}
                    </p>
                  </div>
                  <span
                    className={`rounded-full px-3 py-1 text-xs font-bold ${
                      suspended ? "bg-red-100 text-red-800" : "bg-emerald-100 text-emerald-800"
                    }`}
                  >
                    {suspended ? "Suspended" : account.access_role.replace("_", " ")}
                  </span>
                </div>
                <div className="mt-4 flex flex-wrap items-end gap-3 border-t pt-4">
                  {isSuperAdmin && (
                    <label className="grid gap-1 text-xs font-semibold">
                      Admin Hub access
                      <select
                        className="h-10 rounded-lg border bg-background px-3 text-sm"
                        value={roleDrafts[account.id] ?? account.access_role}
                        onChange={(event) =>
                          setRoleDrafts((drafts) => ({
                            ...drafts,
                            [account.id]: event.currentTarget.value,
                          }))
                        }
                      >
                        <option value="user">User</option>
                        <option value="technical_admin">Technical Admin</option>
                        <option value="super_admin">Super Admin</option>
                      </select>
                    </label>
                  )}
                  {isSuperAdmin &&
                    roleDrafts[account.id] &&
                    roleDrafts[account.id] !== account.access_role && (
                      <Button
                        disabled={working}
                        onClick={() =>
                          void mutate("set_access_role", {
                            user_id: account.id,
                            access_role: roleDrafts[account.id],
                          })
                        }
                      >
                        Save access
                      </Button>
                    )}
                  {(isSuperAdmin || technicalPermissions.includes("suspend_or_restore_users")) && (
                    <Button
                      variant={suspended ? "outline" : "destructive"}
                      disabled={working}
                      onClick={() =>
                        void mutate("set_account_status", {
                          user_id: account.id,
                          account_status: suspended ? "active" : "suspended",
                        })
                      }
                    >
                      {suspended ? "Restore account" : "Suspend account"}
                    </Button>
                  )}
                </div>
              </section>
            );
          })}
          {!loading && accounts.length === 0 && !error && (
            <p className="rounded-2xl border bg-card p-8 text-center text-sm text-muted-foreground">
              No accounts found.
            </p>
          )}
        </div>
      )}

      {tab === "invites" && isSuperAdmin && (
        <div className="grid gap-5 xl:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
          <section className="rounded-2xl border border-brand-border bg-card p-5">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-lg font-bold">Send company invitation</h2>
              <Button
                variant="outline"
                disabled={working}
                onClick={() => void mutate("sync_invite_replies")}
              >
                <RefreshCw className="h-4 w-4" /> Sync replies
              </Button>
            </div>
            <p className="mt-2 text-sm text-muted-foreground">
              Email sending uses the Gmail credentials configured on the Supabase function.
            </p>
            <form
              className="mt-4 space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                void mutate("send_invite", {
                  recipient_email: inviteDraft.email,
                  subject: inviteDraft.subject,
                  message_body: inviteDraft.body,
                }).then((response) => {
                  if (response) setInviteDraft({ email: "", subject: "", body: "" });
                });
              }}
            >
              <Label htmlFor="invite-email">Recipient email</Label>
              <Input
                id="invite-email"
                type="email"
                required
                value={inviteDraft.email}
                onChange={(event) =>
                  setInviteDraft((draft) => ({ ...draft, email: event.currentTarget.value }))
                }
              />
              <Label htmlFor="invite-subject">Subject</Label>
              <Input
                id="invite-subject"
                required
                maxLength={200}
                value={inviteDraft.subject}
                onChange={(event) =>
                  setInviteDraft((draft) => ({ ...draft, subject: event.currentTarget.value }))
                }
              />
              <Label htmlFor="invite-body">Message</Label>
              <textarea
                id="invite-body"
                required
                maxLength={10000}
                rows={7}
                className="w-full rounded-lg border bg-background p-3 text-sm"
                value={inviteDraft.body}
                onChange={(event) =>
                  setInviteDraft((draft) => ({ ...draft, body: event.currentTarget.value }))
                }
              />
              <Button type="submit" disabled={working}>
                <Mail className="h-4 w-4" /> Send invitation
              </Button>
            </form>
          </section>
          <div className="space-y-3">
            {invites.map((invite) => {
              const threadReplies = replies.filter((reply) => reply.invite_id === invite.id);
              return (
                <section
                  key={invite.id}
                  className="rounded-2xl border border-brand-border bg-card p-5"
                >
                  <div className="flex flex-wrap justify-between gap-2">
                    <div>
                      <h3 className="font-bold">{invite.recipient_email}</h3>
                      <p className="text-sm text-muted-foreground">
                        {invite.subject} · {formatDate(invite.created_at)}
                      </p>
                    </div>
                    <span
                      className={`h-fit rounded-full px-3 py-1 text-xs font-bold ${
                        invite.status === "sent"
                          ? "bg-emerald-100 text-emerald-800"
                          : "bg-red-100 text-red-800"
                      }`}
                    >
                      {invite.status}
                    </span>
                  </div>
                  {invite.error_message && (
                    <p className="mt-2 text-sm text-destructive">{invite.error_message}</p>
                  )}
                  <div className="mt-4 space-y-2 border-t pt-3">
                    {threadReplies.map((reply) => (
                      <article key={reply.id} className="rounded-xl bg-muted/60 p-3">
                        <p className="text-xs font-semibold">
                          {reply.direction === "incoming" ? "Reply from" : "Sent"}{" "}
                          {reply.from_email}
                          {" · "}
                          {formatDate(reply.created_at)}
                        </p>
                        <ExpandableText text={reply.body_text} className="mt-2 text-sm" />
                      </article>
                    ))}
                  </div>
                  {invite.provider_thread_id && (
                    <form
                      className="mt-3 flex flex-wrap gap-2"
                      onSubmit={(event) => {
                        event.preventDefault();
                        const body = replyDrafts[invite.id] ?? "";
                        void mutate("reply_to_invite", {
                          invite_id: invite.id,
                          message_body: body,
                        }).then((response) => {
                          if (response)
                            setReplyDrafts((drafts) => ({ ...drafts, [invite.id]: "" }));
                        });
                      }}
                    >
                      <textarea
                        aria-label={`Reply to ${invite.recipient_email}`}
                        required
                        maxLength={20000}
                        rows={2}
                        className="min-w-[220px] flex-1 rounded-lg border bg-background p-3 text-sm"
                        value={replyDrafts[invite.id] ?? ""}
                        onChange={(event) =>
                          setReplyDrafts((drafts) => ({
                            ...drafts,
                            [invite.id]: event.currentTarget.value,
                          }))
                        }
                      />
                      <Button type="submit" disabled={working}>
                        Reply
                      </Button>
                    </form>
                  )}
                </section>
              );
            })}
            {!loading && invites.length === 0 && !error && (
              <p className="rounded-2xl border bg-card p-8 text-center text-sm text-muted-foreground">
                No invitations have been sent.
              </p>
            )}
          </div>
        </div>
      )}

      {tab === "billing" && (
        <div className="space-y-4">
          <p className="rounded-xl border bg-card p-4 text-sm text-muted-foreground">
            Subscription status and expiry are administrative records. This screen does not charge
            properties or process payments.
          </p>
          {properties.map((property) => {
            const subscription = subscriptions.find((item) => item.property_code === property.code);
            const draft = subscriptionDrafts[property.code] ?? {
              planId: subscription?.plan_id ?? plans.find((plan) => plan.active)?.id ?? "",
              status: subscription?.status ?? "pending_payment",
              expiresOn: subscription?.expires_on ?? property.subscription_expiry ?? "",
            };
            return (
              <section
                key={property.code}
                className="rounded-2xl border border-brand-border bg-card p-5"
              >
                <h2 className="font-bold">{property.name}</h2>
                <p className="text-sm text-muted-foreground">
                  {property.code} · {property.billing_email || "No billing contact"}
                </p>
                <div className="mt-4 flex flex-wrap items-end gap-3">
                  <label className="grid gap-1 text-xs font-semibold">
                    Plan
                    <select
                      className="h-10 rounded-lg border bg-background px-3 text-sm"
                      value={draft.planId}
                      onChange={(event) =>
                        setSubscriptionDrafts((drafts) => ({
                          ...drafts,
                          [property.code]: { ...draft, planId: event.currentTarget.value },
                        }))
                      }
                    >
                      {plans
                        .filter((plan) => plan.active)
                        .map((plan) => (
                          <option key={plan.id} value={plan.id}>
                            {plan.name} · {plan.currency} {plan.price} / {plan.billing_interval}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label className="grid gap-1 text-xs font-semibold">
                    Status
                    <select
                      className="h-10 rounded-lg border bg-background px-3 text-sm"
                      value={draft.status}
                      onChange={(event) =>
                        setSubscriptionDrafts((drafts) => ({
                          ...drafts,
                          [property.code]: { ...draft, status: event.currentTarget.value },
                        }))
                      }
                    >
                      <option value="pending_payment">Pending payment</option>
                      <option value="active">Active</option>
                      <option value="cancelled">Cancelled</option>
                    </select>
                  </label>
                  <label className="grid gap-1 text-xs font-semibold">
                    Expiry date
                    <Input
                      type="date"
                      value={draft.expiresOn}
                      onChange={(event) =>
                        setSubscriptionDrafts((drafts) => ({
                          ...drafts,
                          [property.code]: { ...draft, expiresOn: event.currentTarget.value },
                        }))
                      }
                    />
                  </label>
                  <Button
                    disabled={working || !draft.planId}
                    onClick={() =>
                      void mutate("save_subscription", {
                        property_code: property.code,
                        plan_id: draft.planId,
                        status: draft.status,
                        expires_on: draft.expiresOn || null,
                      })
                    }
                  >
                    <Save className="h-4 w-4" /> Save subscription
                  </Button>
                </div>
              </section>
            );
          })}
          <section className="rounded-2xl border border-brand-border bg-card p-5">
            <h2 className="font-bold">Available plans</h2>
            <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {plans.map((plan) => (
                <p key={plan.id} className="rounded-xl bg-muted/50 p-3 text-sm">
                  <strong>{plan.name}</strong> · {plan.currency} {plan.price} /{" "}
                  {plan.billing_interval}
                  {!plan.active && <span className="ml-2 text-muted-foreground">(inactive)</span>}
                </p>
              ))}
            </div>
          </section>
        </div>
      )}

      {tab === "payout" && (
        <section className="max-w-2xl rounded-2xl border border-brand-border bg-card p-5">
          <h2 className="text-lg font-bold">Payout account</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            Update the PayPal account identifier used for payouts. No payment is initiated here.
          </p>
          <form
            className="mt-4 space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              void mutate("save_payout", { account_identifier: payoutEmail });
            }}
          >
            <Label htmlFor="payout-email">PayPal email</Label>
            <Input
              id="payout-email"
              type="email"
              required
              maxLength={254}
              value={payoutEmail}
              onChange={(event) => setPayoutEmail(event.currentTarget.value)}
            />
            <Button type="submit" disabled={working}>
              <Save className="h-4 w-4" /> Save payout account
            </Button>
          </form>
        </section>
      )}

      {tab === "announcements" && isSuperAdmin && (
        <div className="grid gap-5 xl:grid-cols-[minmax(0,0.75fr)_minmax(0,1.25fr)]">
          <section className="rounded-2xl border border-brand-border bg-card p-5">
            <h2 className="text-lg font-bold">Publish ticker announcement</h2>
            <form
              className="mt-4 space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                void mutate("save_announcement", {
                  message: announcementDraft.message,
                  property_code: announcementDraft.propertyCode || null,
                  starts_at: announcementDraft.startsAt || new Date().toISOString(),
                  ends_at: announcementDraft.endsAt || null,
                  active: true,
                }).then((response) => {
                  if (response)
                    setAnnouncementDraft({
                      message: "",
                      propertyCode: "",
                      startsAt: "",
                      endsAt: "",
                    });
                });
              }}
            >
              <Label htmlFor="announcement-message">Message</Label>
              <textarea
                id="announcement-message"
                required
                maxLength={500}
                rows={4}
                className="w-full rounded-lg border bg-background p-3 text-sm"
                value={announcementDraft.message}
                onChange={(event) =>
                  setAnnouncementDraft((draft) => ({
                    ...draft,
                    message: event.currentTarget.value,
                  }))
                }
              />
              <Label htmlFor="announcement-property">Audience</Label>
              <select
                id="announcement-property"
                className="h-10 w-full rounded-lg border bg-background px-3 text-sm"
                value={announcementDraft.propertyCode}
                onChange={(event) =>
                  setAnnouncementDraft((draft) => ({
                    ...draft,
                    propertyCode: event.currentTarget.value,
                  }))
                }
              >
                <option value="">All properties</option>
                {properties.map((property) => (
                  <option key={property.code} value={property.code}>
                    {property.name} ({property.code})
                  </option>
                ))}
              </select>
              <Label htmlFor="announcement-start">Starts</Label>
              <Input
                id="announcement-start"
                type="datetime-local"
                value={announcementDraft.startsAt}
                onChange={(event) =>
                  setAnnouncementDraft((draft) => ({
                    ...draft,
                    startsAt: event.currentTarget.value,
                  }))
                }
              />
              <Label htmlFor="announcement-end">Ends (optional)</Label>
              <Input
                id="announcement-end"
                type="datetime-local"
                value={announcementDraft.endsAt}
                onChange={(event) =>
                  setAnnouncementDraft((draft) => ({ ...draft, endsAt: event.currentTarget.value }))
                }
              />
              <Button type="submit" disabled={working}>
                <Megaphone className="h-4 w-4" /> Publish
              </Button>
            </form>
          </section>
          <div className="space-y-3">
            {announcements.map((announcement) => (
              <section
                key={announcement.id}
                className="rounded-2xl border border-brand-border bg-card p-5"
              >
                <ExpandableText text={announcement.message} className="font-semibold" />
                <p className="mt-2 text-sm text-muted-foreground">
                  {announcement.property_code || "All properties"} ·{" "}
                  {announcement.active ? "Active" : "Inactive"}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {formatDate(announcement.starts_at)} – {formatDate(announcement.ends_at)}
                </p>
                {announcement.active && (
                  <Button
                    className="mt-3"
                    variant="outline"
                    disabled={working}
                    onClick={() => void mutate("delete_announcement", { id: announcement.id })}
                  >
                    <X className="h-4 w-4" /> Deactivate
                  </Button>
                )}
              </section>
            ))}
            {!loading && announcements.length === 0 && !error && (
              <p className="rounded-2xl border bg-card p-8 text-center text-sm text-muted-foreground">
                No announcements have been created.
              </p>
            )}
          </div>
        </div>
      )}

      {tab === "content" && isSuperAdmin && contentDraft && (
        <section className="rounded-2xl border border-brand-border bg-card p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-lg font-bold">About and User Agreement</h2>
              <p className="text-sm text-muted-foreground">
                Agreement revision {content?.agreement_revision ?? "—"} · changes to agreement text
                or date increment the revision.
              </p>
            </div>
          </div>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void mutate("save_content", {
                about_text: contentDraft.about_text,
                agreement_text: contentDraft.agreement_text,
                agreement_effective_date: contentDraft.agreement_effective_date,
              });
            }}
          >
            <div className="space-y-2">
              <Label htmlFor="about-text">About GILNET</Label>
              <textarea
                id="about-text"
                required
                maxLength={10000}
                rows={8}
                className="w-full rounded-lg border bg-background p-3 text-sm"
                value={contentDraft.about_text}
                onChange={(event) =>
                  setContentDraft({
                    ...contentDraft,
                    about_text: event.currentTarget.value,
                  })
                }
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="agreement-date">Agreement effective date</Label>
              <Input
                id="agreement-date"
                required
                maxLength={80}
                value={contentDraft.agreement_effective_date}
                onChange={(event) =>
                  setContentDraft({
                    ...contentDraft,
                    agreement_effective_date: event.currentTarget.value,
                  })
                }
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="agreement-text">User Agreement</Label>
              <textarea
                id="agreement-text"
                required
                maxLength={30000}
                rows={18}
                className="w-full rounded-lg border bg-background p-3 text-sm"
                value={contentDraft.agreement_text}
                onChange={(event) =>
                  setContentDraft({
                    ...contentDraft,
                    agreement_text: event.currentTarget.value,
                  })
                }
              />
            </div>
            <Button type="submit" disabled={working}>
              <Save className="h-4 w-4" /> Save app content
            </Button>
          </form>
        </section>
      )}
      {tab === "content" && isSuperAdmin && !contentDraft && !loading && !error && (
        <p className="rounded-2xl border bg-card p-8 text-center text-sm text-muted-foreground">
          App content has not been configured. Apply the Admin Hub content migration first.
        </p>
      )}

      {tab === "backups" && isSuperAdmin && (
        <div className="space-y-3">
          {backups.map((backup) => (
            <section
              key={backup.property_code}
              className="rounded-2xl border border-brand-border bg-card p-5"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="font-bold">{backup.property_code}</h2>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Schedule: {backup.schedule ?? "Not configured"} · Latest run:{" "}
                    {backup.latest_run_status ?? "None"}
                  </p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Last success: {formatDate(backup.last_success_at)} ·{" "}
                    {backup.latest_record_count ?? "—"} records
                  </p>
                  {backup.latest_error_message && (
                    <p className="mt-2 text-sm text-destructive">{backup.latest_error_message}</p>
                  )}
                </div>
                {backup.latest_backup_path && (
                  <Button
                    variant="outline"
                    disabled={working}
                    onClick={async () => {
                      const response = await mutate("backup_link", {
                        property_code: backup.property_code,
                        backup_path: backup.latest_backup_path,
                      });
                      if (response && isString(response["url"]))
                        window.location.assign(response["url"]);
                    }}
                  >
                    <ArrowUpRight className="h-4 w-4" /> Open latest backup
                  </Button>
                )}
              </div>
            </section>
          ))}
          {!loading && backups.length === 0 && !error && (
            <p className="rounded-2xl border bg-card p-8 text-center text-sm text-muted-foreground">
              No backup records found.
            </p>
          )}
        </div>
      )}

      {tab === "audit_logs" && isSuperAdmin && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-xl font-bold">Audit Logs</h2>
                <span
                  className={`rounded-full px-2.5 py-1 text-[11px] font-bold uppercase ${
                    auditConnection === "live"
                      ? "bg-emerald-100 text-emerald-800"
                      : auditConnection === "connecting"
                        ? "bg-amber-100 text-amber-900"
                        : "bg-muted text-muted-foreground"
                  }`}
                >
                  {auditConnection === "live"
                    ? "Live"
                    : auditConnection === "connecting"
                      ? "Connecting"
                      : "Offline"}
                </span>
              </div>
              <p className="mt-1 text-sm text-muted-foreground">
                Live administrative actions and property activity from the connected GILNET
                workspace.
              </p>
            </div>
            <Button
              variant="outline"
              disabled={loading}
              onClick={() => setRefreshKey((key) => key + 1)}
            >
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
              Refresh logs
            </Button>
          </div>
          <label className="relative block max-w-lg">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              type="search"
              aria-label="Search audit logs by user"
              placeholder="Search users, actions, or properties…"
              className="pl-9"
              value={auditSearch}
              onChange={(event) => setAuditSearch(event.currentTarget.value)}
            />
          </label>
          <p className="text-sm text-muted-foreground">
            Admin Hub changes and property activity appear here as they happen.
          </p>
          <div className="space-y-2">
            {filteredAuditLogs.map((log) => (
              <article
                key={log.id}
                className="flex gap-3 rounded-2xl border border-brand-border bg-card p-4"
              >
                <span
                  className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${
                    log.source === "admin" ? "bg-blue-500" : "bg-emerald-600"
                  }`}
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <p className="font-medium">{log.summary}</p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {[log.actor, log.role, log.property_name ?? log.property_code]
                      .filter(Boolean)
                      .join(" · ")}
                    {log.room_number ? ` · Room ${log.room_number}` : ""}
                    {log.amount !== null ? ` · Amount ${log.amount.toLocaleString()}` : ""}
                    {` · ${formatDate(log.created_at)}`}
                  </p>
                </div>
              </article>
            ))}
            {!loading && filteredAuditLogs.length === 0 && !error && (
              <p className="rounded-2xl border bg-card p-8 text-center text-sm text-muted-foreground">
                {auditSearch.trim()
                  ? "No audit entries match your search."
                  : "No audit activity has been recorded yet."}
              </p>
            )}
          </div>
        </section>
      )}

      {tab === "links" && isSuperAdmin && (
        <div className="grid gap-5 xl:grid-cols-[minmax(0,0.75fr)_minmax(0,1.25fr)]">
          <section className="rounded-2xl border border-brand-border bg-card p-5">
            <h2 className="text-lg font-bold">Add external account link</h2>
            <form
              className="mt-4 space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                void mutate("save_link", linkDraft).then((response) => {
                  if (response) setLinkDraft({ name: "", url: "" });
                });
              }}
            >
              <Label htmlFor="link-name">Name</Label>
              <Input
                id="link-name"
                required
                maxLength={80}
                value={linkDraft.name}
                onChange={(event) =>
                  setLinkDraft((draft) => ({ ...draft, name: event.currentTarget.value }))
                }
              />
              <Label htmlFor="link-url">HTTPS URL</Label>
              <Input
                id="link-url"
                type="url"
                required
                maxLength={2048}
                value={linkDraft.url}
                onChange={(event) =>
                  setLinkDraft((draft) => ({ ...draft, url: event.currentTarget.value }))
                }
              />
              <Button type="submit" disabled={working}>
                <Save className="h-4 w-4" /> Save link
              </Button>
            </form>
          </section>
          <div className="space-y-3">
            {links.map((link) => (
              <a
                key={link.id}
                href={link.url}
                target="_blank"
                rel="noreferrer"
                className="flex items-center justify-between gap-3 rounded-2xl border border-brand-border bg-card p-5 hover:bg-accent"
              >
                <span>
                  <strong>{link.name}</strong>
                  <span className="mt-1 block break-all text-sm text-muted-foreground">
                    {link.url}
                  </span>
                </span>
                <ArrowUpRight className="h-4 w-4 shrink-0" aria-hidden="true" />
              </a>
            ))}
          </div>
        </div>
      )}
    </AppShell>
  );
}
