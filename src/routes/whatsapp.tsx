import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { MessageCircle, RefreshCw, Send, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/gpm/AppShell";
import { ExpandableText } from "@/components/ui/expandable-text";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useSession } from "@/lib/auth";
import { APP_NAME } from "@/lib/version";
import {
  callWhatsApp,
  type WhatsAppConnection,
  type WhatsAppMessages,
  type WhatsAppMessage,
  type WhatsAppPreference,
} from "@/lib/whatsapp";

type SignupConfig = {
  appId: string;
  configId: string;
  graphApiVersion: string;
};

type SignupStatus = {
  connection: WhatsAppConnection | null;
  signup: SignupConfig;
};

type SignupAssets = { code: string; phoneNumberId: string; messagingAccountId: string };
type MetaLoginResponse = {
  authResponse?: { code?: string };
};

declare global {
  interface Window {
    FB?: {
      init: (options: {
        appId: string;
        autoLogAppEvents: boolean;
        xfbml: boolean;
        version: string;
      }) => void;
      login: (
        callback: (response: MetaLoginResponse) => void,
        options: {
          config_id: string;
          response_type: "code";
          override_default_response_type: boolean;
          extras: { version: string };
        },
      ) => void;
    };
    fbAsyncInit?: () => void;
  }
}

export const Route = createFileRoute("/whatsapp")({
  head: () => ({
    meta: [
      { title: `WhatsApp - ${APP_NAME}` },
      { name: "description", content: "Official WhatsApp Business companion for Front Desk." },
    ],
  }),
  component: WhatsAppPage,
});

type Conversation = {
  phone: string;
  name: string;
  messages: WhatsAppMessage[];
  latest: WhatsAppMessage;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function launchEmbeddedSignup(config: SignupConfig): Promise<SignupAssets> {
  if (!window.FB)
    return Promise.reject(new Error("Meta signup is still loading. Try again shortly."));

  return new Promise((resolve, reject) => {
    let code = "";
    let phoneNumberId = "";
    let messagingAccountId = "";
    let completed = false;
    const finish = () => {
      if (code && phoneNumberId && messagingAccountId && !completed) {
        completed = true;
        cleanup();
        resolve({ code, phoneNumberId, messagingAccountId });
      }
    };
    const timeout = window.setTimeout(() => {
      if (!completed) {
        completed = true;
        cleanup();
        reject(new Error("WhatsApp setup timed out or was not completed in Meta."));
      }
    }, 180000);
    const cleanup = () => {
      window.clearTimeout(timeout);
      window.removeEventListener("message", onMessage);
    };
    const onMessage = (event: MessageEvent) => {
      try {
        const hostname = new URL(event.origin).hostname;
        if (hostname !== "facebook.com" && !hostname.endsWith(".facebook.com")) return;
        const payload: unknown =
          typeof event.data === "string" ? JSON.parse(event.data) : event.data;
        if (!isRecord(payload) || payload["type"] !== "WA_EMBEDDED_SIGNUP") return;
        if (payload["event"] === "CANCEL" || payload["event"] === "ERROR") {
          completed = true;
          cleanup();
          reject(new Error("WhatsApp setup was cancelled in Meta."));
          return;
        }
        if (payload["event"] !== "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING") return;
        const data = isRecord(payload["data"]) ? payload["data"] : {};
        if (typeof data["phone_number_id"] === "string") phoneNumberId = data["phone_number_id"];
        const accountIds = Array.isArray(data["messaging_account_ids"])
          ? data["messaging_account_ids"]
          : [];
        if (typeof accountIds[0] === "string") messagingAccountId = accountIds[0];
        finish();
      } catch {
        // The Meta SDK can post non-JSON messages; ignore unrelated events.
      }
    };

    window.addEventListener("message", onMessage);
    window.FB!.login(
      (response) => {
        const returnedCode = response.authResponse?.code;
        if (!returnedCode) {
          if (!completed) {
            completed = true;
            cleanup();
            reject(
              new Error("Meta did not return an authorization code. No number was connected."),
            );
          }
          return;
        }
        code = returnedCode;
        finish();
      },
      {
        config_id: config.configId,
        response_type: "code",
        override_default_response_type: true,
        extras: { version: "v5" },
      },
    );
  });
}

function WhatsAppPage() {
  const session = useSession();
  const role = session?.role;
  const isFrontDesk = role === "Front Desk";
  const isAdmin = role === "Admin" || role === "property_admin";
  const [connection, setConnection] = useState<WhatsAppConnection | null>(null);
  const [signup, setSignup] = useState<SignupConfig>({
    appId: "",
    configId: "",
    graphApiVersion: "",
  });
  const [messages, setMessages] = useState<WhatsAppMessage[]>([]);
  const [preferences, setPreferences] = useState<WhatsAppPreference[]>([]);
  const [selectedPhone, setSelectedPhone] = useState("");
  const [message, setMessage] = useState("");
  const [mode, setMode] = useState<"reply" | "template">("reply");
  const [templateName, setTemplateName] = useState("");
  const [languageCode, setLanguageCode] = useState("en");
  const [templateParameters, setTemplateParameters] = useState("");
  const [consentSource, setConsentSource] = useState("");
  const [consentConfirmed, setConsentConfirmed] = useState(false);
  const [sdkReady, setSdkReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const loadInbox = useCallback(async () => {
    const data = await callWhatsApp<WhatsAppMessages>({ action: "messages" });
    setMessages(data.messages);
    setPreferences(data.preferences);
    setSelectedPhone((current) => current || data.messages[0]?.guest_phone || "");
  }, []);

  const loadStatus = useCallback(async () => {
    const data = await callWhatsApp<SignupStatus>({ action: "status" });
    setConnection(data.connection);
    setSignup(data.signup);
  }, []);

  useEffect(() => {
    if (!isAdmin && !isFrontDesk) {
      setLoading(false);
      return;
    }
    let active = true;
    const refresh = async () => {
      try {
        const [status, inbox] = await Promise.all([
          callWhatsApp<SignupStatus>({ action: "status" }),
          isFrontDesk
            ? callWhatsApp<WhatsAppMessages>({ action: "messages" })
            : Promise.resolve(null),
        ]);
        if (!active) return;
        setConnection(status.connection);
        setSignup(status.signup);
        if (inbox) {
          setMessages(inbox.messages);
          setPreferences(inbox.preferences);
          setSelectedPhone((current) => current || inbox.messages[0]?.guest_phone || "");
        }
      } catch (error) {
        if (active)
          toast.error(error instanceof Error ? error.message : "Could not load WhatsApp.");
      } finally {
        if (active) setLoading(false);
      }
    };
    void refresh();
    const timer = isFrontDesk ? window.setInterval(() => void refresh(), 15000) : undefined;
    return () => {
      active = false;
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [isAdmin, isFrontDesk]);

  useEffect(() => {
    if (!isAdmin || !signup.appId || !signup.graphApiVersion) return;
    let active = true;
    const initSdk = () => {
      if (!active || !window.FB) return;
      window.FB.init({
        appId: signup.appId,
        autoLogAppEvents: true,
        xfbml: false,
        version: signup.graphApiVersion,
      });
      setSdkReady(true);
    };
    window.fbAsyncInit = initSdk;
    const existing = document.getElementById("facebook-jssdk") as HTMLScriptElement | null;
    if (existing) {
      if (window.FB) initSdk();
      else existing.addEventListener("load", initSdk, { once: true });
      return () => {
        active = false;
        existing.removeEventListener("load", initSdk);
      };
    }
    const script = document.createElement("script");
    script.id = "facebook-jssdk";
    script.src = "https://connect.facebook.net/en_US/sdk.js";
    script.async = true;
    script.defer = true;
    script.addEventListener("load", initSdk, { once: true });
    script.onerror = () => toast.error("Meta's signup SDK could not be loaded.");
    document.head.appendChild(script);
    return () => {
      active = false;
      script.removeEventListener("load", initSdk);
    };
  }, [isAdmin, signup.appId, signup.graphApiVersion]);

  const conversations = useMemo(() => {
    const grouped = new Map<string, WhatsAppMessage[]>();
    for (const item of messages) {
      const items = grouped.get(item.guest_phone) ?? [];
      items.push(item);
      grouped.set(item.guest_phone, items);
    }
    return Array.from(grouped, ([phone, items]) => {
      const latest = items[0]!;
      return {
        phone,
        name: latest.guest_name || phone,
        messages: [...items].reverse(),
        latest,
      };
    });
  }, [messages]);
  const conversation = conversations.find((item) => item.phone === selectedPhone) ?? null;
  const preference = preferences.find((item) => item.guest_phone === selectedPhone) ?? null;
  const lastInbound = conversation?.messages.find((item) => item.direction === "inbound");
  const inServiceWindow =
    !!lastInbound && Date.now() - Date.parse(lastInbound.created_at) < 24 * 60 * 60 * 1000;
  const webhookUrl = `${import.meta.env["VITE_SUPABASE_URL"]?.replace(/\/+$/, "") ?? ""}/functions/v1/gpm-whatsapp`;
  const embeddedSignupAvailable = !!(signup.appId && signup.configId && signup.graphApiVersion);
  const secureSignupOrigin = typeof window !== "undefined" && window.location.protocol === "https:";

  const refresh = async () => {
    setBusy(true);
    try {
      if (isAdmin) await loadStatus();
      if (isFrontDesk) await loadInbox();
      toast.success("WhatsApp refreshed.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not refresh WhatsApp.");
    } finally {
      setBusy(false);
    }
  };

  const connectNumber = async () => {
    if (!consentConfirmed || !embeddedSignupAvailable) return;
    if (!secureSignupOrigin) {
      toast.error("For safety, connect the number from GILNET's approved HTTPS web address.");
      return;
    }
    setBusy(true);
    try {
      const assets = await launchEmbeddedSignup(signup);
      const result = await callWhatsApp<{ connection: WhatsAppConnection }>({
        action: "complete_signup",
        ...assets,
      });
      setConnection(result.connection);
      setConsentConfirmed(false);
      toast.success("WhatsApp Business app number connected through Meta Coexistence.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not connect WhatsApp.");
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    if (
      !window.confirm(
        "Remove GILNET's WhatsApp connection? This does not disconnect the number from Meta. To fully offboard, use WhatsApp Business App > Settings > Account > Business Platform > Disconnect Account.",
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      await callWhatsApp<{ ok: boolean }>({ action: "disconnect" });
      setConnection(null);
      toast.success("GILNET's saved connection was removed.");
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Could not remove the GILNET connection.",
      );
    } finally {
      setBusy(false);
    }
  };

  const recordConsent = async (status: "opted_in" | "opted_out") => {
    if (!selectedPhone) return;
    setBusy(true);
    try {
      await callWhatsApp<{ ok: boolean }>({
        action: "consent",
        phone: selectedPhone,
        status,
        source: status === "opted_in" ? consentSource : "",
      });
      setConsentSource("");
      await loadInbox();
      toast.success(status === "opted_in" ? "Guest opt-in recorded." : "Guest opt-out recorded.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update guest consent.");
    } finally {
      setBusy(false);
    }
  };

  const sendMessage = async () => {
    if (!selectedPhone) return;
    setBusy(true);
    try {
      await callWhatsApp<{ ok: boolean }>({
        action: "send",
        phone: selectedPhone,
        mode,
        ...(mode === "reply"
          ? { message }
          : {
              templateName,
              languageCode,
              parameters: templateParameters
                .split("\n")
                .map((value) => value.trim())
                .filter(Boolean),
            }),
      });
      setMessage("");
      setTemplateParameters("");
      await loadInbox();
      toast.success("WhatsApp message sent.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not send WhatsApp message.");
    } finally {
      setBusy(false);
    }
  };

  if (!isAdmin && !isFrontDesk) {
    return (
      <AppShell title="WhatsApp">
        <p className="rounded-xl border bg-card p-5 text-sm text-muted-foreground">
          Only the property Admin can set up WhatsApp and Front Desk staff can use its inbox.
        </p>
      </AppShell>
    );
  }

  return (
    <AppShell title="WhatsApp">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">WhatsApp Business</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Official Meta Coexistence for this property&apos;s existing WhatsApp Business number.
          </p>
        </div>
        {(isFrontDesk || isAdmin) && (
          <Button variant="outline" onClick={() => void refresh()} disabled={busy}>
            <RefreshCw className="mr-2 h-4 w-4" /> Refresh
          </Button>
        )}
      </div>

      <section className="mb-5 rounded-2xl border bg-card p-4">
        <div className="flex items-center gap-2 font-semibold">
          <ShieldCheck className="h-5 w-5 text-primary" />
          {connection?.enabled ? "Connected through Meta Coexistence" : "Not connected"}
        </div>
        {connection?.enabled ? (
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <span>{connection.display_phone}</span>
            {connection.verified_name && <span>· {connection.verified_name}</span>}
            <span>· Existing WhatsApp Business app remains connected</span>
            {connection.safe_mode ? (
              <span>· Meta safe-send mode active</span>
            ) : (
              <span className="font-medium text-destructive">· Safe-send mode blocked</span>
            )}
            {isAdmin && (
              <Button
                variant="ghost"
                size="sm"
                className="ml-auto text-destructive"
                onClick={() => void disconnect()}
                disabled={busy}
              >
                Remove GILNET connection
              </Button>
            )}
          </div>
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">
            {isAdmin
              ? "A property Admin can securely link this property's number using Meta's official Embedded Signup."
              : "Ask the property Admin to complete the WhatsApp setup."}
          </p>
        )}
      </section>

      {isAdmin && (
        <section className="mb-5 rounded-2xl border bg-card p-4">
          <h2 className="font-semibold">
            {connection ? "WhatsApp setup" : "Connect existing number"}
          </h2>
          <p className="mt-2 text-sm text-muted-foreground">
            GILNET uses Meta Embedded Signup for WhatsApp Business App coexistence. It never asks
            you to paste an access token, scan a WhatsApp Web QR code, or register/migrate the
            number manually.
          </p>
          {!embeddedSignupAvailable ? (
            <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
              Meta Embedded Signup is not configured for this GILNET deployment. Contact GILNET
              support; do not enter credentials or migrate the number manually.
            </p>
          ) : (
            <>
              {!secureSignupOrigin && (
                <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
                  Meta requires an approved HTTPS domain for Embedded Signup. Open GILNET&apos;s
                  approved HTTPS web app to set up or reconnect this number.
                </p>
              )}
              <div className="mt-4 rounded-lg bg-muted/50 p-3 text-sm">
                <p className="font-medium">Before you continue</p>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
                  <li>
                    The number must be eligible for Meta&apos;s coexistence flow and remain active
                    in WhatsApp Business App.
                  </li>
                  <li>
                    Meta may unlink existing companion devices during onboarding; WhatsApp for
                    Windows, groups, and broadcasts are not mirrored to GILNET.
                  </li>
                  <li>
                    GILNET will not import old chats. It will show new guest messages and supported
                    message echoes after setup.
                  </li>
                  <li>
                    Meta may charge for messages sent through GILNET. The WhatsApp Business App
                    remains subject to its own terms.
                  </li>
                </ul>
              </div>
              {!connection?.enabled && (
                <>
                  <label className="mt-4 flex items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={consentConfirmed}
                      onChange={(event) => setConsentConfirmed(event.target.checked)}
                    />
                    <span>
                      I understand these coexistence effects and want to continue. Meta will show
                      its own authorization and number verification steps.
                    </span>
                  </label>
                  <Button
                    className="mt-4"
                    onClick={() => void connectNumber()}
                    disabled={busy || !sdkReady || !secureSignupOrigin || !consentConfirmed}
                  >
                    {connection ? "Reconnect using Meta" : "Connect with Meta"}
                  </Button>
                </>
              )}
            </>
          )}
          <div className="mt-5 rounded-xl border p-3 text-sm">
            <p className="font-medium">Required Meta webhook callback</p>
            <code className="mt-1 block break-all text-xs">{webhookUrl}</code>
            <p className="mt-2 text-xs text-muted-foreground">
              Meta must subscribe to messages, account_update, smb_message_echoes, history, and
              smb_app_state_sync. GILNET verifies webhook signatures; historical chat/contact sync
              is intentionally not requested.
            </p>
          </div>
        </section>
      )}

      {isFrontDesk && (
        <div className="grid min-h-[32rem] overflow-hidden rounded-2xl border bg-card md:grid-cols-[18rem_1fr]">
          <aside className="border-b p-3 md:border-b-0 md:border-r">
            <div className="mb-2 flex items-center gap-2 px-2 text-sm font-semibold">
              <MessageCircle className="h-4 w-4" /> Guest conversations
            </div>
            {loading ? (
              <p className="p-3 text-sm text-muted-foreground">Loading conversations…</p>
            ) : conversations.length === 0 ? (
              <p className="p-3 text-sm text-muted-foreground">
                New guest messages and supported WhatsApp Business App replies appear here after
                setup.
              </p>
            ) : (
              <div className="max-h-[28rem] space-y-1 overflow-y-auto">
                {conversations.map((item) => (
                  <button
                    type="button"
                    key={item.phone}
                    onClick={() => {
                      setSelectedPhone(item.phone);
                      setMode("reply");
                    }}
                    className={`w-full rounded-xl p-3 text-left hover:bg-muted ${selectedPhone === item.phone ? "bg-muted" : ""}`}
                  >
                    <span className="block truncate text-sm font-semibold">{item.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {item.latest.body}
                    </span>
                    <span className="mt-1 block text-[10px] text-muted-foreground">
                      {new Date(item.latest.created_at).toLocaleString()}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </aside>

          <section className="flex min-h-[28rem] min-w-0 flex-col">
            {conversation ? (
              <>
                <header className="border-b p-4">
                  <p className="font-semibold">{conversation.name}</p>
                  <p className="text-xs text-muted-foreground">{conversation.phone}</p>
                  <p className="mt-2 text-xs">
                    {preference?.status === "opted_out" ? (
                      <span className="font-medium text-destructive">
                        Guest opted out — messaging blocked
                      </span>
                    ) : inServiceWindow ? (
                      <span className="text-emerald-700">24-hour customer-service window open</span>
                    ) : (
                      <span className="text-muted-foreground">
                        24-hour window closed — use an approved template
                      </span>
                    )}
                    {preference?.status === "opted_in" && (
                      <span className="ml-2 text-emerald-700">· Guest opt-in recorded</span>
                    )}
                    {preference?.status === "pending" && (
                      <span className="ml-2 text-amber-700">
                        · Consent request sent; awaiting guest choice
                      </span>
                    )}
                  </p>
                  <div className="mt-3 flex flex-wrap items-end gap-2">
                    <div className="min-w-52 flex-1 space-y-1">
                      <Label htmlFor="wa-consent-source" className="text-xs">
                        Consent source (required to opt in)
                      </Label>
                      <Input
                        id="wa-consent-source"
                        value={consentSource}
                        onChange={(event) => setConsentSource(event.target.value)}
                        placeholder="e.g. Guest signed form, 25 Nov 2026"
                      />
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy || consentSource.trim().length < 5}
                      onClick={() => void recordConsent("opted_in")}
                    >
                      Record opt-in
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-destructive"
                      disabled={busy}
                      onClick={() => void recordConsent("opted_out")}
                    >
                      Record opt-out
                    </Button>
                  </div>
                </header>
                <div className="flex-1 space-y-3 overflow-y-auto p-4">
                  {conversation.messages.map((item) => (
                    <div
                      key={item.provider_message_id}
                      className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm ${item.direction === "outbound" ? "ml-auto bg-primary text-primary-foreground" : "bg-muted"}`}
                    >
                      <ExpandableText text={item.body} />
                      <p className="mt-1 text-right text-[10px] opacity-70">
                        {new Date(item.created_at).toLocaleTimeString()} · {item.status}
                      </p>
                    </div>
                  ))}
                </div>
                <div className="border-t p-3">
                  <div className="mb-2 flex gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant={mode === "reply" ? "default" : "outline"}
                      onClick={() => setMode("reply")}
                    >
                      Reply in 24-hour window
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={mode === "template" ? "default" : "outline"}
                      onClick={() => setMode("template")}
                    >
                      Approved template
                    </Button>
                  </div>
                  {mode === "reply" ? (
                    <Textarea
                      value={message}
                      onChange={(event) => setMessage(event.target.value)}
                      placeholder="Reply to the guest…"
                      maxLength={4096}
                      disabled={
                        !connection?.enabled ||
                        !inServiceWindow ||
                        preference?.status === "opted_out"
                      }
                      rows={3}
                    />
                  ) : (
                    <div className="grid gap-2 sm:grid-cols-2">
                      <Input
                        value={templateName}
                        onChange={(event) => setTemplateName(event.target.value)}
                        placeholder="Approved template name"
                      />
                      <Input
                        value={languageCode}
                        onChange={(event) => setLanguageCode(event.target.value)}
                        placeholder="Language code, e.g. en"
                      />
                      <Textarea
                        className="sm:col-span-2"
                        value={templateParameters}
                        onChange={(event) => setTemplateParameters(event.target.value)}
                        placeholder="Template body parameters, one value per line (leave blank if none)"
                        rows={2}
                      />
                      <p className="text-xs text-muted-foreground sm:col-span-2">
                        Only use a template approved for this WhatsApp Business Account. GILNET
                        requires a recorded guest opt-in before sending it.
                      </p>
                    </div>
                  )}
                  <div className="mt-2 flex justify-end">
                    <Button
                      onClick={() => void sendMessage()}
                      disabled={
                        busy ||
                        !connection?.enabled ||
                        preference?.status === "opted_out" ||
                        (mode === "reply" && (!inServiceWindow || !message.trim())) ||
                        (mode === "template" &&
                          (!templateName.trim() || preference?.status !== "opted_in"))
                      }
                    >
                      <Send className="mr-2 h-4 w-4" /> Send
                    </Button>
                  </div>
                </div>
              </>
            ) : (
              <div className="grid flex-1 place-items-center p-8 text-center text-sm text-muted-foreground">
                Select a guest conversation to view messages or reply.
              </div>
            )}
          </section>
        </div>
      )}
    </AppShell>
  );
}
