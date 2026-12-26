import type { ComponentType, ReactNode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  navigate,
  resetPasswordForEmail,
  isNativePlatform,
  getSession,
  getUser,
  exchangeCodeForSession,
  createAdmin,
  completeSetup,
  verifyOtp,
  getPendingAdminSignup,
  getPendingPropertySetup,
  isConfirmationEmailDeliveryError,
  updatePendingAdminSignupDeliveryFailure,
  resend,
  from,
  getCurrentUser,
  getRemembered,
  getPendingAdminOAuth,
  loginWithStaffPin,
} = vi.hoisted(() => ({
  navigate: vi.fn(),
  resetPasswordForEmail: vi.fn(),
  isNativePlatform: vi.fn(() => false),
  getSession: vi.fn(),
  getUser: vi.fn(),
  exchangeCodeForSession: vi.fn(),
  createAdmin: vi.fn(),
  completeSetup: vi.fn(),
  verifyOtp: vi.fn(),
  getPendingAdminSignup: vi.fn(),
  getPendingPropertySetup: vi.fn(),
  isConfirmationEmailDeliveryError: vi.fn(),
  updatePendingAdminSignupDeliveryFailure: vi.fn(),
  resend: vi.fn(),
  from: vi.fn(),
  getCurrentUser: vi.fn(),
  getRemembered: vi.fn(),
  getPendingAdminOAuth: vi.fn(),
  loginWithStaffPin: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => options,
  useNavigate: () => navigate,
  Link: ({
    to,
    children,
    ...props
  }: { to: string; children: ReactNode } & Record<string, unknown>) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@capacitor/app", () => ({
  App: {
    addListener: vi.fn(() => Promise.resolve({ remove: vi.fn() })),
    getLaunchUrl: vi.fn(() => Promise.resolve({ url: null })),
  },
}));

vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform },
}));

vi.mock("@/components/gpm/UserAgreement", () => ({
  UserAgreementGate: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("@/components/gpm/InstallApp", () => ({
  InstallAppButton: () => null,
}));

vi.mock("@/lib/electron", () => ({ getElectronBridge: () => null }));
vi.mock("@/lib/supabaseSync", () => ({
  synchronize: vi.fn(),
  resumeSync: vi.fn(),
}));
vi.mock("@/lib/migrate", () => ({ migrateLocalData: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  clearPendingAdminOAuth: vi.fn(),
  completeAdminOAuthLogin: vi.fn(),
  createAdmin,
  completeSetup,
  getCurrentUser,
  getPendingAdminSignup,
  getPendingPropertySetup,
  getPendingAdminOAuth,
  getRemembered,
  homeFor: vi.fn(() => "/dashboard"),
  isConfirmationEmailDeliveryError,
  login: vi.fn(),
  loginWithStaffPin,
  updatePendingAdminSignupDeliveryFailure,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      resetPasswordForEmail,
      getSession,
      getUser,
      exchangeCodeForSession,
      updateUser: vi.fn(),
      verifyOtp,
      resend,
    },
    from,
  },
}));

import { Route } from "@/routes/login";

const LoginPage = (Route as unknown as { component: ComponentType }).component;

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  navigate.mockReset();
  resetPasswordForEmail.mockReset().mockResolvedValue({ error: null });
  isNativePlatform.mockReset().mockReturnValue(false);
  getSession.mockReset();
  getUser.mockReset().mockResolvedValue({ data: { user: null }, error: null });
  exchangeCodeForSession.mockReset().mockResolvedValue({ error: null });
  from.mockReset();
  getCurrentUser.mockReset().mockReturnValue(null);
  getRemembered.mockReset().mockReturnValue(null);
  loginWithStaffPin.mockReset();
  getPendingAdminOAuth.mockReset().mockReturnValue(null);
  createAdmin.mockReset();
  completeSetup.mockReset();
  verifyOtp.mockReset().mockResolvedValue({ error: null });
  getPendingPropertySetup.mockReset().mockReturnValue(null);
  getPendingAdminSignup.mockReset().mockReturnValue(null);
  isConfirmationEmailDeliveryError
    .mockReset()
    .mockImplementation(
      (error: unknown) => error instanceof Error && /confirmation email/i.test(error.message),
    );
  resend.mockReset().mockResolvedValue({ error: null });
  updatePendingAdminSignupDeliveryFailure.mockReset();
  window.history.replaceState(null, "", "/login");
});

describe("password recovery links", () => {
  it("shows the staff-name and PIN form without sample property or demo credentials", () => {
    render(<LoginPage />);

    expect(screen.getByLabelText("Property Code")).toHaveValue("");
    expect(screen.getByLabelText("Staff Name")).toBeInTheDocument();
    expect(screen.getByLabelText("6-Digit PIN")).toBeInTheDocument();
    expect(screen.queryByLabelText("Password")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign In" })).toBeInTheDocument();
    expect(screen.queryByText(/demo/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /demo/i })).not.toBeInTheDocument();
  });

  it("sends a link-only reset email and waits for the link before showing password fields", async () => {
    render(<LoginPage />);

    fireEvent.click(screen.getByRole("button", { name: "Management" }));
    fireEvent.change(screen.getByLabelText("Email address"), {
      target: { value: "staff@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Forgot password?" }));
    fireEvent.click(screen.getByRole("button", { name: "Send a password reset email" }));

    await waitFor(() => {
      expect(resetPasswordForEmail).toHaveBeenCalledWith("staff@example.com", {
        redirectTo: `${window.location.origin}/login?type=recovery`,
      });
    });
    expect(screen.getByText(/open the secure reset link/i)).toBeInTheDocument();
    expect(screen.queryByLabelText("New password")).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/recovery code/i)).not.toBeInTheDocument();
  });

  it("marks the native deep-link callback as password recovery", async () => {
    isNativePlatform.mockReturnValue(true);
    render(<LoginPage />);

    fireEvent.click(screen.getByRole("button", { name: "Management" }));
    fireEvent.change(screen.getByLabelText("Email address"), {
      target: { value: "staff@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Forgot password?" }));
    fireEvent.click(screen.getByRole("button", { name: "Send a password reset email" }));

    await waitFor(() => {
      expect(resetPasswordForEmail).toHaveBeenCalledWith("staff@example.com", {
        redirectTo: "gilnet://auth/callback?type=recovery",
      });
    });
  });

  it("requires a new PIN after verifying a temporary staff PIN", async () => {
    loginWithStaffPin.mockResolvedValueOnce({ pinSetupRequired: true });
    render(<LoginPage />);

    fireEvent.change(screen.getByLabelText("Property Code"), { target: { value: "LUS001" } });
    fireEvent.change(screen.getByLabelText("Staff Name"), { target: { value: "Mary Phiri" } });
    fireEvent.change(screen.getByLabelText("6-Digit PIN"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign In" }));

    await screen.findByLabelText("New 6-Digit PIN");
    expect(loginWithStaffPin).toHaveBeenCalledWith("LUS001", "Mary Phiri", "123456", true);
    expect(screen.getByLabelText("Confirm PIN")).toBeInTheDocument();
  });

  it("opens password fields after a recovery link restores the session", async () => {
    window.history.replaceState(null, "", "/login?type=recovery");
    getSession.mockResolvedValue({
      data: { session: { user: { id: "staff-id", email: "staff@example.com" } } },
      error: null,
    });
    const single = vi.fn().mockResolvedValue({
      data: { property_code: "TEST001", role: "Front Desk" },
      error: null,
    });
    from.mockReturnValue({
      select: () => ({
        eq: () => ({ single }),
      }),
    });

    render(<LoginPage />);

    await screen.findByLabelText("New password");
    expect(screen.queryByLabelText(/recovery code/i)).not.toBeInTheDocument();
    expect(screen.getByLabelText("Property Code")).toHaveValue("");
  });

  it("exchanges a recovery authorization code before loading the account", async () => {
    window.history.replaceState(null, "", "/login?type=recovery&code=reset-code");
    exchangeCodeForSession.mockResolvedValue({
      data: { session: { user: { id: "staff-id", email: "staff@example.com" } } },
      error: null,
    });
    getSession.mockResolvedValue({
      data: { session: { user: { id: "staff-id", email: "staff@example.com" } } },
      error: null,
    });
    const single = vi.fn().mockResolvedValue({
      data: { property_code: "TEST001", role: "Front Desk" },
      error: null,
    });
    from.mockReturnValue({
      select: () => ({
        eq: () => ({ single }),
      }),
    });

    render(<LoginPage />);

    await screen.findByLabelText("New password");
    expect(exchangeCodeForSession).toHaveBeenCalledWith("reset-code");
  });

  it("keeps the registration form available when Supabase email delivery fails", async () => {
    createAdmin.mockRejectedValue(new Error("Error sending confirmation email"));
    render(<LoginPage />);

    fireEvent.click(screen.getByRole("button", { name: "First time? Create Admin Account" }));
    fireEvent.change(screen.getByLabelText("Property Code"), { target: { value: "TEST001" } });
    fireEvent.change(screen.getByLabelText("Property Name"), {
      target: { value: "Test Lodge" },
    });
    fireEvent.change(screen.getByLabelText("Property billing email"), {
      target: { value: "billing@example.com" },
    });
    fireEvent.change(screen.getByLabelText("Your Name"), { target: { value: "Test Admin" } });
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "testadmin" } });
    fireEvent.change(screen.getByLabelText("Email address"), {
      target: { value: "admin@example.com" },
    });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "secure-password" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create Admin Account" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /separate from the property's billing email/i,
    );
    expect(screen.getByLabelText("Property Name")).toHaveValue("Test Lodge");
    expect(screen.queryByLabelText("Email confirmation code")).not.toBeInTheDocument();

    resend.mockResolvedValueOnce({ error: new Error("Error sending confirmation email") });
    fireEvent.click(screen.getByRole("button", { name: "Retry confirmation email" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/still cannot send/i));
    expect(updatePendingAdminSignupDeliveryFailure).toHaveBeenLastCalledWith(true);

    fireEvent.click(screen.getByRole("button", { name: "Retry confirmation email" }));
    await waitFor(() => {
      expect(resend).toHaveBeenLastCalledWith({ type: "signup", email: "admin@example.com" });
    });
    expect(updatePendingAdminSignupDeliveryFailure).toHaveBeenLastCalledWith(false);
    expect(await screen.findByLabelText("Email confirmation code")).toBeInTheDocument();
  });

  it("restores saved property details after returning to registration", async () => {
    getPendingPropertySetup.mockReturnValue({
      code: "TEST001",
      property: {
        name: "Restored Lodge",
        address: "Main Road",
        phone: "555-0100",
        billing_email: "billing@example.com",
        property_type: "Lodge",
      },
    });

    render(<LoginPage />);

    expect(await screen.findByRole("button", { name: "Create Admin Account" })).toBeInTheDocument();
    expect(screen.getByLabelText("Property Code")).toHaveValue("TEST001");
    expect(screen.getByLabelText("Property Name")).toHaveValue("Restored Lodge");
    expect(screen.getByLabelText("Property billing email")).toHaveValue("billing@example.com");
    expect(screen.getByLabelText("Your Name")).toHaveValue("");
  });

  it("restores a failed confirmation email so it can be retried after reload", async () => {
    getPendingPropertySetup.mockReturnValue({
      code: "TEST001",
      property: {
        name: "Restored Lodge",
        address: "Main Road",
        billing_email: "billing@example.com",
      },
    });
    getPendingAdminSignup.mockReturnValue({
      email: "admin@example.com",
      emailDeliveryFailed: true,
    });

    render(<LoginPage />);

    expect(await screen.findByLabelText("Email address")).toHaveValue("admin@example.com");
    expect(screen.getByRole("button", { name: "Retry confirmation email" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      /separate from the property's billing email/i,
    );
  });

  it("restores the confirmation-code step for an unverified signup", async () => {
    getPendingPropertySetup.mockReturnValue({
      code: "TEST001",
      property: {
        name: "Restored Lodge",
        address: "Main Road",
      },
    });
    getPendingAdminSignup.mockReturnValue({
      email: "admin@example.com",
      emailDeliveryFailed: false,
    });

    render(<LoginPage />);

    expect(await screen.findByLabelText("Email confirmation code")).toBeInTheDocument();
    expect(screen.getByText(/re-enter your password to finish setup/i)).toBeInTheDocument();
    expect(screen.getByLabelText("Email address")).toHaveValue("admin@example.com");
  });

  it("returns to editable property setup when setup fails after email verification", async () => {
    getPendingPropertySetup.mockReturnValue({
      code: "TEST001",
      property: {
        name: "Restored Lodge",
        address: "Main Road",
        billing_email: "billing@example.com",
        property_type: "Lodge",
      },
    });
    getPendingAdminSignup.mockReturnValue({
      email: "admin@example.com",
      emailDeliveryFailed: false,
    });
    completeSetup.mockRejectedValueOnce(new Error("Property code is already in use."));

    render(<LoginPage />);
    fireEvent.change(await screen.findByLabelText("Password"), {
      target: { value: "secure-password" },
    });
    fireEvent.change(screen.getByLabelText("Email confirmation code"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm email" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Property code is already in use.");
    expect(await screen.findByRole("button", { name: "Create Admin Account" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Email confirmation code")).not.toBeInTheDocument();
    expect(
      screen.getByText(/email is confirmed, but property setup did not finish/i),
    ).toBeInTheDocument();
  });
});
