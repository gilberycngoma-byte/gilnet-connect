import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { UserAgreementGate } from "@/components/gpm/UserAgreement";
import { USER_AGREEMENT_VERSION } from "@/lib/user-agreement";

vi.mock("@/lib/gpm-app-content", () => ({
  fetchGpmAppContent: vi.fn().mockResolvedValue(null),
}));

beforeEach(() => {
  localStorage.clear();
});

describe("first-launch user agreement gate", () => {
  it("blocks app use until the agreement is accepted and remembers acceptance", async () => {
    render(
      <UserAgreementGate>
        <div>Login form</div>
      </UserAgreementGate>,
    );

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.queryByText("Login form")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "I AGREE" }));

    expect(await screen.findByText("Login form")).toBeInTheDocument();
    expect(localStorage.getItem("gilnet_user_agreement_accepted")).toBe(USER_AGREEMENT_VERSION);
  });
});
