import { Buffer } from "node:buffer";
import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "node:process";

type EmailData = {
  email_action_type: string;
  token?: string;
  token_hash?: string;
  token_new?: string;
  token_hash_new?: string;
  redirect_to?: string;
  site_url?: string;
};

type AuthEmailEvent = {
  user: {
    email?: string;
    new_email?: string;
    user_metadata?: {
      property_code?: string | null;
      initial_password?: string | null;
    };
  };
  email_data: EmailData;
};

type OutgoingEmail = {
  to: string;
  subject: string;
  text: string;
};

const MAX_HOOK_BODY_LENGTH = 64 * 1024;
const MAX_HOOK_AGE_SECONDS = 300;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOptionalStringFields(record: Record<string, unknown>, fields: string[]): boolean {
  return fields.every((field) => record[field] === undefined || typeof record[field] === "string");
}

function hasOptionalNullableStringFields(
  record: Record<string, unknown>,
  fields: string[],
): boolean {
  return fields.every(
    (field) =>
      record[field] === undefined || record[field] === null || typeof record[field] === "string",
  );
}

function isEmailAddress(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 254 &&
    !/[\r\n]/.test(value) &&
    /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value)
  );
}

function isAuthEmailEvent(value: unknown): value is AuthEmailEvent {
  if (!isRecord(value) || !isRecord(value["user"]) || !isRecord(value["email_data"])) {
    return false;
  }
  const userMetadata = value["user"]["user_metadata"];
  return (
    hasOptionalStringFields(value["user"], ["email", "new_email"]) &&
    (userMetadata === undefined ||
      (isRecord(userMetadata) &&
        hasOptionalNullableStringFields(userMetadata, ["property_code", "initial_password"]))) &&
    typeof value["email_data"]["email_action_type"] === "string" &&
    hasOptionalStringFields(value["email_data"], [
      "token",
      "token_hash",
      "token_new",
      "token_hash_new",
      "redirect_to",
      "site_url",
    ])
  );
}

function verifyHookSignature(body: string, headers: Headers, secret: string): boolean {
  const secretPrefix = "v1,whsec_";
  if (!secret.startsWith(secretPrefix)) return false;

  const webhookId = headers.get("webhook-id");
  const timestampText = headers.get("webhook-timestamp");
  const signatureHeader = headers.get("webhook-signature");
  if (!webhookId || !timestampText || !signatureHeader) return false;

  const timestamp = Number(timestampText);
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(timestamp) || Math.abs(nowSeconds - timestamp) > MAX_HOOK_AGE_SECONDS) {
    return false;
  }

  const secretBytes = Buffer.from(secret.slice(secretPrefix.length), "base64");
  if (!secretBytes.length) return false;

  const expected = createHmac("sha256", secretBytes)
    .update(`${webhookId}.${timestampText}.${body}`)
    .digest();
  return signatureHeader.split(/\s+/).some((entry) => {
    const [version, encodedSignature] = entry.split(",", 2);
    if (version !== "v1" || !encodedSignature) return false;
    const supplied = Buffer.from(encodedSignature, "base64");
    return supplied.length === expected.length && timingSafeEqual(supplied, expected);
  });
}

function verificationLink(
  tokenHash: string | undefined,
  emailActionType: string,
  emailData: EmailData,
  supabaseUrl: string,
) {
  if (!tokenHash) return null;
  const target = emailData.redirect_to || emailData.site_url;

  const link = new URL("/auth/v1/verify", supabaseUrl);
  link.searchParams.set("token", tokenHash);
  link.searchParams.set("type", emailActionType);
  link.searchParams.set("redirect_to", target || supabaseUrl);
  return link.toString();
}

function makeEmail(to: unknown, subject: string, lines: string[]): OutgoingEmail {
  if (!isEmailAddress(to)) throw new Error("Auth email recipient is missing or invalid.");
  return { to, subject, text: lines.join("\n\n") };
}

function buildEmails(event: AuthEmailEvent, supabaseUrl: string): OutgoingEmail[] {
  const { email, new_email: newEmail } = event.user;
  const data = event.email_data;
  const code = typeof data.token === "string" ? data.token : "";
  const signupLink = verificationLink(data.token_hash, data.email_action_type, data, supabaseUrl);
  const linesForCode = (intro: string) => [
    intro,
    `Your GILNET verification code is: ${code}`,
    "This code expires in 10 minutes. If you did not request it, you can ignore this email.",
  ];
  const linesForLink = (intro: string, link: string | null) => {
    if (!link) throw new Error("Auth email link is missing.");
    return [
      intro,
      link,
      "This link expires in 10 minutes and can only be used once. If you did not request it, you can ignore this email.",
    ];
  };

  switch (data.email_action_type) {
    case "signup":
      if (!/^\d{6}$/.test(code)) throw new Error("Signup verification code is invalid.");
      return [
        makeEmail(email, "Confirm your GILNET account", [
          ...linesForCode("Confirm your email address to finish creating your GILNET account."),
          ...(signupLink ? [`Or confirm using this link: ${signupLink}`] : []),
        ]),
      ];
    case "invite":
      return [
        makeEmail(
          email,
          "You are invited to GILNET",
          linesForLink("Use this secure link to accept your GILNET invitation.", signupLink),
        ),
      ];
    case "magiclink":
      return [
        makeEmail(
          email,
          "Your GILNET sign-in link",
          linesForLink("Use this secure link to sign in to GILNET.", signupLink),
        ),
      ];
    case "recovery":
      if (event.user.user_metadata?.initial_password) {
        return [
          makeEmail(email, "Your GILNET account access", [
            ...(event.user.user_metadata.property_code
              ? [`Your property code is ${event.user.user_metadata.property_code}.`]
              : []),
            `Your sign-in email is ${email}.`,
            `Your generated password is ${event.user.user_metadata.initial_password}.`,
            "You may keep this password or change it in GILNET under Account > Edit Profile > Change Password.",
            "If you did not request this, you can safely ignore this email.",
          ]),
        ];
      }
      return [
        makeEmail(email, "Reset your GILNET password", [
          ...(event.user.user_metadata?.property_code
            ? [`Your property code is ${event.user.user_metadata.property_code}.`]
            : []),
          ...linesForLink(
            "We received a request to reset your GILNET password. Use this link to continue.",
            signupLink,
          ),
        ]),
      ];
    case "email":
      return [
        makeEmail(
          email,
          "Confirm your GILNET email address",
          linesForLink("Use this secure link to confirm your email address.", signupLink),
        ),
      ];
    case "reauthentication":
      if (!/^\d{6}$/.test(code)) throw new Error("Reauthentication code is invalid.");
      return [
        makeEmail(
          email,
          "Your GILNET verification code",
          linesForCode("Use this code to verify your identity."),
        ),
      ];
    case "email_change": {
      const emails: OutgoingEmail[] = [];
      const currentEmailLink = verificationLink(
        data.token_hash_new,
        "email_change",
        data,
        supabaseUrl,
      );
      const newEmailLink = verificationLink(data.token_hash, "email_change", data, supabaseUrl);

      if (data.token && data.token_hash_new) {
        emails.push(
          makeEmail(
            email,
            "Confirm your GILNET email change",
            linesForLink(
              "Use this link to confirm the email change requested for your GILNET account.",
              currentEmailLink,
            ),
          ),
        );
      }
      if (newEmail && (data.token_new || data.token) && (data.token_hash || data.token_hash_new)) {
        const newEmailTokenHash = data.token_hash ?? data.token_hash_new;
        const newEmailActionLink = verificationLink(
          newEmailTokenHash,
          "email_change",
          data,
          supabaseUrl,
        );
        emails.push(
          makeEmail(
            newEmail,
            "Confirm your new GILNET email address",
            linesForLink(
              "Use this link to confirm this address for your GILNET account.",
              newEmailActionLink,
            ),
          ),
        );
      }
      if (!emails.length) throw new Error("Email change verification details are missing.");
      return emails;
    }
    case "password_changed_notification":
      return [
        makeEmail(email, "Your GILNET password was changed", [
          "The password for your GILNET account was changed.",
          "If you did not make this change, contact GILNET support immediately.",
        ]),
      ];
    case "email_changed_notification":
      return [
        makeEmail(email, "Your GILNET email address was changed", [
          "The email address for your GILNET account was changed.",
          "If you did not make this change, contact GILNET support immediately.",
        ]),
      ];
    case "phone_changed_notification":
      return [
        makeEmail(email, "Your GILNET phone number was changed", [
          "The phone number for your GILNET account was changed.",
          "If you did not make this change, contact GILNET support immediately.",
        ]),
      ];
    case "identity_linked_notification":
      return [
        makeEmail(email, "A sign-in method was linked to GILNET", [
          "A new sign-in method was linked to your GILNET account.",
          "If you did not make this change, contact GILNET support immediately.",
        ]),
      ];
    case "identity_unlinked_notification":
      return [
        makeEmail(email, "A sign-in method was removed from GILNET", [
          "A sign-in method was removed from your GILNET account.",
          "If you did not make this change, contact GILNET support immediately.",
        ]),
      ];
    case "mfa_factor_enrolled_notification":
      return [
        makeEmail(email, "Multi-factor authentication enabled", [
          "A multi-factor authentication method was enabled for your GILNET account.",
          "If you did not make this change, contact GILNET support immediately.",
        ]),
      ];
    case "mfa_factor_unenrolled_notification":
      return [
        makeEmail(email, "Multi-factor authentication changed", [
          "A multi-factor authentication method was removed from your GILNET account.",
          "If you did not make this change, contact GILNET support immediately.",
        ]),
      ];
    default:
      throw new Error("Unsupported Supabase Auth email action.");
  }
}

function encodeHeader(value: string) {
  return `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

function encodeMessage(email: OutgoingEmail, sender: string, senderName: string) {
  if (!isEmailAddress(sender) || /[\r\n]/.test(senderName)) {
    throw new Error("Gmail sender configuration is invalid.");
  }
  const body = Buffer.from(email.text, "utf8")
    .toString("base64")
    .match(/.{1,76}/g)
    ?.join("\r\n");
  if (!body) throw new Error("Auth email body is empty.");
  const mime = [
    `From: ${encodeHeader(senderName)} <${sender}>`,
    `To: ${email.to}`,
    `Subject: ${encodeHeader(email.subject)}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    body,
  ].join("\r\n");
  return Buffer.from(mime, "utf8").toString("base64url");
}

async function getGmailAccessToken(clientId: string, clientSecret: string, refreshToken: string) {
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });
  if (!response.ok) {
    console.error("GILNET Auth email OAuth refresh failed.", { status: response.status });
    throw new Error("Gmail authorization failed.");
  }

  const result: unknown = await response.json();
  if (!isRecord(result) || typeof result["access_token"] !== "string") {
    throw new Error("Gmail did not return an access token.");
  }
  return result["access_token"];
}

async function sendGmailMessage(accessToken: string, raw: string) {
  const response = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ raw }),
  });
  if (!response.ok) {
    console.error("GILNET Auth email send failed.", { status: response.status });
    throw new Error("Gmail could not send the authentication email.");
  }
}

export default async function handler(request: Request): Promise<Response> {
  if (request.method !== "POST") {
    return new Response("Method not allowed.", {
      status: 405,
      headers: { Allow: "POST", "Cache-Control": "no-store" },
    });
  }

  const hookSecret = env["SUPABASE_AUTH_EMAIL_HOOK_SECRET"];
  const supabaseUrl = env["SUPABASE_URL"];
  const clientId = env["GMAIL_CLIENT_ID"];
  const clientSecret = env["GMAIL_CLIENT_SECRET"];
  const refreshToken = env["GMAIL_REFRESH_TOKEN"];
  const sender = env["GMAIL_SENDER_EMAIL"];
  const senderName = env["GMAIL_SENDER_NAME"] ?? "GILNET GPM";
  if (!hookSecret || !supabaseUrl || !clientId || !clientSecret || !refreshToken || !sender) {
    return new Response("Authentication email service is not configured.", {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }

  let projectUrl: URL;
  try {
    projectUrl = new URL(supabaseUrl);
    if (projectUrl.protocol !== "https:") throw new Error("HTTPS is required.");
  } catch {
    return new Response("Authentication email service is not configured.", {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }

  try {
    const body = await request.text();
    if (!body || body.length > MAX_HOOK_BODY_LENGTH) {
      return new Response("Invalid hook payload.", {
        status: 400,
        headers: { "Cache-Control": "no-store" },
      });
    }
    if (!verifyHookSignature(body, request.headers, hookSecret)) {
      return new Response("Invalid hook signature.", {
        status: 401,
        headers: { "Cache-Control": "no-store" },
      });
    }

    let payload: unknown;
    try {
      payload = JSON.parse(body);
    } catch {
      return new Response("Invalid hook payload.", {
        status: 400,
        headers: { "Cache-Control": "no-store" },
      });
    }
    if (!isAuthEmailEvent(payload)) {
      return new Response("Invalid hook payload.", {
        status: 400,
        headers: { "Cache-Control": "no-store" },
      });
    }

    let emails: OutgoingEmail[];
    try {
      emails = buildEmails(payload, projectUrl.toString());
    } catch {
      return new Response("Unsupported or incomplete Auth email action.", {
        status: 400,
        headers: { "Cache-Control": "no-store" },
      });
    }

    const accessToken = await getGmailAccessToken(clientId, clientSecret, refreshToken);
    const sends = await Promise.allSettled(
      emails.map((email) =>
        sendGmailMessage(accessToken, encodeMessage(email, sender, senderName)),
      ),
    );
    if (sends.some((result) => result.status === "rejected")) {
      throw new Error("Gmail could not send every authentication email.");
    }

    return new Response(null, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    console.error("GILNET Auth email hook failed.", {
      error: error instanceof Error ? error.name : "Unknown error",
    });
    return new Response("Authentication email delivery failed.", {
      status: 502,
      headers: { "Cache-Control": "no-store" },
    });
  }
}
