import { Buffer } from "node:buffer";
import { createHmac } from "node:crypto";
import handler from "../../netlify/functions/supabase-auth-email";

const hookSecret = `v1,whsec_${Buffer.from("unit-test-hook-secret").toString("base64")}`;
const hookSecretBytes = Buffer.from(hookSecret.slice("v1,whsec_".length), "base64");
const supabaseUrl = "https://qyawsbiipskhpstnemno.supabase.co";

function makeRequest(payload: unknown, timestamp = Math.floor(Date.now() / 1000)) {
  const body = JSON.stringify(payload);
  const id = "test-webhook-id";
  const signature = createHmac("sha256", hookSecretBytes)
    .update(`${id}.${timestamp}.${body}`)
    .digest("base64");
  return new Request("https://example.netlify.app/.netlify/functions/supabase-auth-email", {
    method: "POST",
    headers: {
      "webhook-id": id,
      "webhook-timestamp": String(timestamp),
      "webhook-signature": `v1,${signature}`,
    },
    body,
  });
}

function authPayload(
  emailActionType: string,
  emailData: Record<string, string>,
  user: Record<string, unknown> = { email: "manager@example.com" },
) {
  return {
    user,
    email_data: {
      email_action_type: emailActionType,
      site_url: "https://gilnet-gpm-connect.netlify.app",
      ...emailData,
    },
  };
}

function mockSuccessfulGmailSend() {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ access_token: "test-access-token" }), { status: 200 }),
    )
    .mockResolvedValue(new Response(JSON.stringify({ id: "sent-message" }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function decodedMime(fetchMock: ReturnType<typeof vi.fn>, index: number) {
  const request = fetchMock.mock.calls[index]?.[1] as RequestInit | undefined;
  const body = JSON.parse(String(request?.body)) as { raw: string };
  return Buffer.from(body.raw, "base64url").toString("utf8");
}

function decodedBody(fetchMock: ReturnType<typeof vi.fn>, index: number) {
  const encodedBody = decodedMime(fetchMock, index).split("\r\n\r\n")[1] ?? "";
  return Buffer.from(encodedBody.replace(/\r\n/g, ""), "base64").toString("utf8");
}

describe("Supabase Auth email Netlify function", () => {
  beforeEach(() => {
    vi.stubEnv("SUPABASE_AUTH_EMAIL_HOOK_SECRET", hookSecret);
    vi.stubEnv("SUPABASE_URL", supabaseUrl);
    vi.stubEnv("GMAIL_CLIENT_ID", "test-client-id");
    vi.stubEnv("GMAIL_CLIENT_SECRET", "test-client-secret");
    vi.stubEnv("GMAIL_REFRESH_TOKEN", "test-refresh-token");
    vi.stubEnv("GMAIL_SENDER_EMAIL", "sender@example.com");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("rejects invalid signatures without calling Gmail", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const request = makeRequest(authPayload("signup", { token: "123456" }));
    request.headers.set("webhook-signature", "v1,invalid");

    const response = await handler(request);

    expect(response.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends a six-digit signup code through Gmail", async () => {
    const fetchMock = mockSuccessfulGmailSend();

    const response = await handler(makeRequest(authPayload("signup", { token: "123456" })));

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const mime = decodedMime(fetchMock, 1);
    expect(mime).toContain("To: manager@example.com");
    expect(decodedBody(fetchMock, 1)).toContain("123456");
  });

  it("sends recovery links through Supabase's verification endpoint", async () => {
    const fetchMock = mockSuccessfulGmailSend();

    const response = await handler(
      makeRequest(
        authPayload("recovery", {
          token_hash: "one-time-hash",
          redirect_to: "https://gilnet-gpm-connect.netlify.app/login?mode=recovery",
        }),
      ),
    );

    expect(response.status).toBe(200);
    const body = decodedBody(fetchMock, 1);
    const linkText = body.split(/\r?\n/).find((line) => line.startsWith("https://"));
    expect(linkText).toBeDefined();
    const link = new URL(linkText ?? "");
    expect(link.pathname).toBe("/auth/v1/verify");
    expect(link.searchParams.get("token")).toBe("one-time-hash");
    expect(link.searchParams.get("type")).toBe("recovery");
    expect(link.searchParams.get("redirect_to")).toBe(
      "https://gilnet-gpm-connect.netlify.app/login?mode=recovery",
    );
  });

  it("preserves property and temporary-password details in staff recovery emails", async () => {
    const fetchMock = mockSuccessfulGmailSend();

    const response = await handler(
      makeRequest(
        authPayload(
          "recovery",
          { token_hash: "one-time-hash" },
          {
            email: "staff@example.com",
            user_metadata: {
              property_code: "GPM-100",
              initial_password: "temporary-password",
            },
          },
        ),
      ),
    );

    expect(response.status).toBe(200);
    const body = decodedBody(fetchMock, 1);
    expect(body).toContain("GPM-100");
    expect(body).toContain("temporary-password");
    expect(body).not.toContain("/auth/v1/verify");
  });

  it("sends secure email-change links to both addresses with their matching hashes", async () => {
    const fetchMock = mockSuccessfulGmailSend();

    const response = await handler(
      makeRequest(
        authPayload(
          "email_change",
          {
            token: "111111",
            token_hash_new: "current-address-hash",
            token_new: "222222",
            token_hash: "new-address-hash",
          },
          {
            email: "manager@example.com",
            new_email: "manager.new@example.com",
          },
        ),
      ),
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(decodedMime(fetchMock, 1)).toContain("To: manager@example.com");
    expect(decodedBody(fetchMock, 1)).toContain("current-address-hash");
    expect(decodedMime(fetchMock, 2)).toContain("To: manager.new@example.com");
    expect(decodedBody(fetchMock, 2)).toContain("new-address-hash");
  });

  it("returns an error when Gmail rejects delivery", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: "test-access-token" }), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response("forbidden", { status: 403 }));
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await handler(makeRequest(authPayload("signup", { token: "123456" })));

    expect(response.status).toBe(502);
  });
});
