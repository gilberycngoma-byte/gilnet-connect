export type GuestConsentStatus = "opted_in" | "opted_out";

export const CONSENT_PROMPT_SOURCE = "GILNET WhatsApp consent prompt";

export const CONSENT_PROMPT =
  "Would you like to receive future WhatsApp updates and offers from this property? Reply YES to opt in or NO to decline. Reply STOP at any time to opt out.";

export function classifyConsentReply(
  body: string,
  awaitingChoice: boolean,
): GuestConsentStatus | null {
  const normalized = body.trim().replace(/\s+/g, " ").toLowerCase();
  if (
    /^(stop|unsubscribe|cancel|end|quit|opt[ -]?out|remove me|no more messages)$/.test(
      normalized,
    ) ||
    /^(please )?(stop|unsubscribe)( (all|messages?|messaging( me)?|sending( me)?))?( please)?$/.test(
      normalized,
    ) ||
    /^(please )?(do not|don't) (send|message|contact)( me)?( any more)?( messages?)?( please)?$/.test(
      normalized,
    )
  ) {
    return "opted_out";
  }
  if (/^(start|subscribe)$/.test(normalized)) return "opted_in";
  if (!awaitingChoice) return null;
  if (/^(yes|y|i agree|agree)$/.test(normalized)) return "opted_in";
  if (/^(no|n|no thanks|not now|decline)$/.test(normalized)) return "opted_out";
  return null;
}
