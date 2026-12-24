import { describe, expect, it } from "vitest";
import { getErrorMessage } from "@/lib/error-message";

describe("getErrorMessage", () => {
  it("returns message fields from plain RPC error objects", () => {
    expect(getErrorMessage({ code: "PGRST202", message: "RPC missing" }, "Fallback")).toBe(
      "RPC missing",
    );
  });

  it("uses the fallback when the error has no usable message", () => {
    expect(getErrorMessage({ message: "  " }, "Fallback")).toBe("Fallback");
    expect(getErrorMessage(null, "Fallback")).toBe("Fallback");
  });
});
