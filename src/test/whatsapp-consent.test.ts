import { describe, expect, it } from "vitest";
import { classifyConsentReply } from "../../supabase/functions/_shared/whatsapp-consent";

describe("classifyConsentReply", () => {
  it("accepts explicit affirmative replies while waiting for a choice", () => {
    expect(classifyConsentReply(" YES ", true)).toBe("opted_in");
    expect(classifyConsentReply("I agree", true)).toBe("opted_in");
  });

  it("records declines only when the consent question is pending", () => {
    expect(classifyConsentReply("no thanks", true)).toBe("opted_out");
    expect(classifyConsentReply("no", false)).toBeNull();
  });

  it("always honors opt-out and explicit subscribe commands", () => {
    expect(classifyConsentReply("STOP", false)).toBe("opted_out");
    expect(classifyConsentReply("Please stop messaging me", false)).toBe("opted_out");
    expect(classifyConsentReply("subscribe", false)).toBe("opted_in");
  });

  it("does not interpret ordinary messages as consent", () => {
    expect(classifyConsentReply("I need to change my booking", true)).toBeNull();
    expect(classifyConsentReply("yes", false)).toBeNull();
  });
});
