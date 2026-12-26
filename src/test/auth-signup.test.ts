import { beforeEach, describe, expect, it, vi } from "vitest";

const { signUp, signInWithPassword, invoke, verifyOtp, setSession, getUser, signOut, from, rpc } =
  vi.hoisted(() => ({
    signUp: vi.fn(),
    signInWithPassword: vi.fn(),
    invoke: vi.fn(),
    verifyOtp: vi.fn(),
    setSession: vi.fn(),
    getUser: vi.fn(),
    signOut: vi.fn(),
    from: vi.fn(),
    rpc: vi.fn(),
  }));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { signUp, signInWithPassword, verifyOtp, setSession, getUser, signOut },
    functions: { invoke },
    from,
    rpc,
  },
}));

import {
  can,
  canEditNightAudit,
  canManageStock,
  canViewStockCheck,
  completeSetup,
  createAdmin,
  getPendingAdminSignup,
  getPendingPropertySetup,
  getRemembered,
  getQuickSwitchUsers,
  getCurrentUser,
  isLoginModeAllowed,
  login,
  loginWithStaffPin,
  registerQuickSwitchUser,
  switchQuickUser,
} from "@/lib/auth";
import { keys, write } from "@/lib/db";

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  signUp.mockReset();
  signInWithPassword.mockReset();
  invoke.mockReset();
  verifyOtp.mockReset();
  setSession.mockReset();
  getUser.mockReset();
  signOut.mockReset().mockResolvedValue({ error: null });
  from.mockReset();
  rpc.mockReset();
});

it("clears the authenticated session when the property code does not match", async () => {
  invoke.mockResolvedValue({
    data: { access_token: "access-token", refresh_token: "refresh-token" },
    error: null,
  });
  setSession.mockResolvedValue({ error: null });
  getUser.mockResolvedValue({
    data: { user: { id: "staff-user", email: "staff@example.com", user_metadata: {} } },
    error: null,
  });
  from.mockImplementation((table: string) => {
    const query = {
      select: () => query,
      eq: () => query,
      maybeSingle: async () => ({
        data: table === "user_roles" ? { property_code: "OTHER01", role: "Admin" } : null,
        error: null,
      }),
    };
    return query;
  });

  await expect(
    login("TEST001", "admin@example.com", "password", false, "management"),
  ).rejects.toThrow("This account belongs to a different property.");

  expect(signOut).toHaveBeenCalledWith({ scope: "local" });
  expect(getCurrentUser()).toBeNull();
});

it("limits stock management and gives Front Desk availability-only access", () => {
  expect(canManageStock({ role: "Admin" })).toBe(true);
  expect(canManageStock({ role: "Restaurant" })).toBe(true);
  expect(canManageStock({ role: "Manager" })).toBe(false);
  expect(canManageStock({ role: "staff", department: "Restaurant" })).toBe(true);
  expect(canViewStockCheck({ role: "Front Desk" })).toBe(true);
  expect(canViewStockCheck({ role: "staff", department: "Front Desk" })).toBe(true);
  expect(canManageStock({ role: "Front Desk" })).toBe(false);
  expect(canViewStockCheck({ role: "Housekeeping" })).toBe(false);
});

it("keeps quick-switch accounts local and excludes old unverified staff entries", () => {
  registerQuickSwitchUser({
    id: "staff-user",
    name: "Staff User",
    role: "Front Desk",
    email: "staff@example.com",
    property_code: "TEST",
    mode: "staff",
  });
  expect(getQuickSwitchUsers("TEST")).toMatchObject([
    { id: "staff-user", email: "staff@example.com", property_code: "TEST" },
  ]);

  write(keys.quickUsers("TEST"), [{ id: "other-staff", name: "Other", role: "Front Desk" }], false);
  expect(getQuickSwitchUsers("TEST")).toEqual([]);
});

it("signs out before selecting a remembered account and never swaps only the local role", async () => {
  const target = {
    id: "target-user",
    name: "Target User",
    role: "Front Desk" as const,
    email: "target@example.com",
    property_code: "TEST",
    mode: "staff" as const,
  };
  write(keys.session, {
    property_code: "TEST",
    user_email: "active@example.com",
    user_name: "Active User",
    role: "Admin",
    login_time: new Date().toISOString(),
    remember: true,
    token: "active-user",
    staff_id: "active-user",
  });
  registerQuickSwitchUser(target);

  await switchQuickUser(target);

  expect(signOut).toHaveBeenCalledWith({ scope: "local" });
  expect(getCurrentUser()).toBeNull();
  expect(getRemembered()).toEqual({
    property_code: "TEST",
    email: "target@example.com",
    remember: true,
    mode: "staff",
  });
});

const property = {
  name: "Test Property",
  address: "Test Address",
  phone: "555-0100",
};

const input = {
  code: "test001",
  name: "Test Admin",
  identifier: "admin@example.com",
  username: "admin",
  password: "test-password",
  property,
};

describe("createAdmin", () => {
  it("requires a property code before creating an Auth account", async () => {
    await expect(createAdmin({ ...input, code: "  " })).rejects.toThrow(
      "Enter a property code before creating the administrator account.",
    );
    expect(signUp).not.toHaveBeenCalled();
  });

  it("clears pending setup data when sign-up fails", async () => {
    signUp.mockResolvedValue({
      data: { session: null },
      error: new Error("Too many requests"),
    });

    await expect(createAdmin(input)).rejects.toThrow("Too many requests");
    expect(sessionStorage.getItem("gilnet_pending_setup")).toBeNull();
    expect(sessionStorage.getItem("gilnet_pending_code")).toBeNull();
    expect(sessionStorage.getItem("gilnet_pending_admin_signup")).toBeNull();
  });

  it("preserves pending setup when the confirmation email cannot be sent", async () => {
    signUp.mockResolvedValue({
      data: { session: null },
      error: new Error("Error sending confirmation email"),
    });

    await expect(createAdmin(input)).rejects.toThrow("Error sending confirmation email");
    expect(sessionStorage.getItem("gilnet_pending_setup")).toBe(JSON.stringify(property));
    expect(sessionStorage.getItem("gilnet_pending_code")).toBe("TEST001");
    expect(getPendingAdminSignup()).toEqual({
      email: "admin@example.com",
      emailDeliveryFailed: true,
    });
  });

  it("preserves setup data while email confirmation is pending", async () => {
    signUp.mockResolvedValue({
      data: { session: null },
      error: null,
    });

    await expect(createAdmin(input)).resolves.toEqual({ signedIn: false, confirmation: "email" });
    expect(sessionStorage.getItem("gilnet_pending_setup")).toBe(JSON.stringify(property));
    expect(sessionStorage.getItem("gilnet_pending_code")).toBe("TEST001");
    expect(getPendingAdminSignup()).toEqual({
      email: "admin@example.com",
      emailDeliveryFailed: false,
    });
  });

  it("restores pending property setup after confirmation", async () => {
    signUp.mockResolvedValue({
      data: { session: null },
      error: null,
    });
    await createAdmin(input);

    expect(getPendingPropertySetup()).toEqual({
      code: "TEST001",
      property,
    });
  });

  it("rejects phone-only administrator sign-up", async () => {
    signUp.mockResolvedValue({
      data: { session: null },
      error: null,
    });

    await expect(createAdmin({ ...input, identifier: "+260971234567" })).rejects.toThrow(
      "Administrator accounts must use an email address.",
    );
    expect(signUp).not.toHaveBeenCalled();
  });
});

describe("property billing contact setup", () => {
  it("creates a property's billing contact separately from the admin login email", async () => {
    rpc.mockResolvedValue({ error: null });
    sessionStorage.setItem(
      "gilnet_pending_admin_signup",
      JSON.stringify({ email: "admin@example.com", emailDeliveryFailed: false }),
    );

    await completeSetup("test001", {
      ...property,
      billing_email: "billing@test-property.example",
      property_type: "Apartments",
    });

    expect(rpc).toHaveBeenCalledWith("gpm_setup_with_billing", {
      p_code: "test001",
      p_name: "Test Property",
      p_address: "Test Address",
      p_phone: "555-0100",
      p_billing_email: "billing@test-property.example",
      p_property_type: "Apartments",
    });
    expect(sessionStorage.getItem("gilnet_pending_admin_signup")).toBeNull();
  });

  it("defaults the property type for legacy setup data", async () => {
    rpc.mockResolvedValue({ error: null });

    await completeSetup("test001", {
      ...property,
      billing_email: "billing@test-property.example",
    });

    expect(rpc).toHaveBeenCalledWith(
      "gpm_setup_with_billing",
      expect.objectContaining({ p_property_type: "Hotel" }),
    );
  });

  it("preserves compatibility for previously saved setup data without a billing contact", async () => {
    rpc.mockResolvedValue({ error: null });

    await completeSetup("test001", property);

    expect(rpc).toHaveBeenCalledWith("gpm_setup", {
      p_code: "test001",
      p_name: "Test Property",
      p_address: "Test Address",
      p_phone: "555-0100",
    });
  });
});

describe("staff password login", () => {
  it("uses the lockout-aware password endpoint without a PIN flow", async () => {
    invoke.mockResolvedValue({ data: null, error: new Error("Invalid email or password.") });

    await expect(
      login("TEST001", "staff@example.com", "strong-password", false, "staff"),
    ).rejects.toThrow("Invalid email or password.");
    expect(invoke).toHaveBeenCalledWith("password-login", {
      body: { email: "staff@example.com", password: "strong-password" },
    });

    expect(signInWithPassword).not.toHaveBeenCalled();
    expect(verifyOtp).not.toHaveBeenCalled();
  });

  it("explains the lockout and account recovery options", async () => {
    const error = Object.assign(new Error("The edge function returned an error."), {
      context: new Response(
        JSON.stringify({
          error: "Too many incorrect password attempts.",
          locked: true,
          retry_after_seconds: 900,
        }),
        { status: 429 },
      ),
    });
    invoke.mockResolvedValue({ data: null, error });

    await expect(
      login("TEST001", "admin@example.com", "wrong-password", false, "management"),
    ).rejects.toThrow(/15 minutes.*GILNET Support.*property admin/i);
  });

  it("stores the session returned by password sign-in", async () => {
    invoke.mockResolvedValue({
      data: { access_token: "access-token", refresh_token: "refresh-token" },
      error: null,
    });
    setSession.mockResolvedValue({ error: new Error("Session setup failed") });

    await expect(
      login("TEST001", "admin@example.com", "password", false, "management"),
    ).rejects.toThrow("Session setup failed");
    expect(setSession).toHaveBeenCalledWith({
      access_token: "access-token",
      refresh_token: "refresh-token",
    });
  });

  it("rejects phone identifiers for staff sign-in", async () => {
    await expect(login("TEST001", "+260971234567", "012345", false, "staff")).rejects.toThrow(
      "Staff accounts must sign in with an email address.",
    );
    expect(signInWithPassword).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("staff PIN login", () => {
  it("uses the name-and-property PIN endpoint and requests initial PIN setup when needed", async () => {
    invoke.mockResolvedValue({
      data: { pin_setup_required: true },
      error: null,
    });

    await expect(loginWithStaffPin("lus001", " Mary Phiri ", "123456", true)).resolves.toEqual({
      pinSetupRequired: true,
    });

    expect(invoke).toHaveBeenCalledWith("staff-pin-login", {
      body: {
        name: "Mary Phiri",
        property_code: "LUS001",
        pin: "123456",
      },
    });
    expect(verifyOtp).not.toHaveBeenCalled();
  });

  it("rejects malformed PINs before contacting the sign-in endpoint", async () => {
    await expect(loginWithStaffPin("LUS001", "Mary Phiri", "123", false)).rejects.toThrow(
      "PIN must be exactly 6 digits.",
    );
    expect(invoke).not.toHaveBeenCalled();
  });

  it("creates the staff session from a one-time token after successful PIN verification", async () => {
    invoke.mockResolvedValue({
      data: { token_hash: "one-time-token", pin_setup_required: false },
      error: null,
    });
    verifyOtp.mockResolvedValue({ error: null });
    getUser.mockResolvedValue({
      data: {
        user: {
          id: "staff-user",
          email: "mary@example.com",
          user_metadata: {},
        },
      },
      error: null,
    });
    from.mockImplementation((table: string) => {
      const result =
        table === "user_roles"
          ? { data: { property_code: "LUS001", role: "Housekeeping" }, error: null }
          : table === "profiles"
            ? { data: { name: "Mary Phiri" }, error: null }
            : { data: null, error: null };
      const query = {
        select: () => query,
        eq: () => query,
        maybeSingle: async () => result,
        single: async () => result,
      };
      return query;
    });

    await expect(loginWithStaffPin("LUS001", "Mary Phiri", "123456", true)).resolves.toMatchObject({
      pinSetupRequired: false,
      session: { role: "Housekeeping", user_name: "Mary Phiri" },
    });

    expect(verifyOtp).toHaveBeenCalledWith({
      token_hash: "one-time-token",
      type: "magiclink",
    });
    expect(getRemembered()).toMatchObject({
      property_code: "LUS001",
      email: "mary@example.com",
      name: "Mary Phiri",
      mode: "staff",
    });
  });
});

describe("sign-in mode roles", () => {
  it("keeps management and staff roles on their respective sign-in paths", () => {
    for (const role of ["Admin", "Manager", "Supervisor"] as const) {
      expect(isLoginModeAllowed(role, "management")).toBe(true);
      expect(isLoginModeAllowed(role, "staff")).toBe(false);
    }
    for (const role of [
      "Front Desk",
      "Front Desk Supervisor",
      "Housekeeping",
      "Maintenance",
      "Restaurant",
    ] as const) {
      expect(isLoginModeAllowed(role, "staff")).toBe(true);
      expect(isLoginModeAllowed(role, "management")).toBe(false);
    }
  });

  it("limits subscription access to the property Admin role", () => {
    expect(can("Admin", "billing")).toBe(true);
    expect(can("Manager", "billing")).toBe(true);
    expect(can("Supervisor", "billing")).toBe(true);
    expect(can("Front Desk", "billing")).toBe(false);
    expect(can("Housekeeping", "billing")).toBe(false);
  });

  it("allows Front Desk to access Night Audit without granting general billing access", () => {
    expect(can("Front Desk", "night_audit")).toBe(true);
    expect(can("Manager", "night_audit")).toBe(true);
    expect(can("Front Desk Supervisor", "night_audit")).toBe(true);
    expect(canEditNightAudit("Front Desk Supervisor")).toBe(true);
    expect(canEditNightAudit("Admin")).toBe(true);
    expect(canEditNightAudit("Manager")).toBe(true);
    expect(canEditNightAudit("Front Desk")).toBe(false);
    expect(can("Housekeeping", "night_audit")).toBe(false);
    expect(can("Front Desk", "billing")).toBe(false);
  });

  it("limits the Front Desk Supervisor to desk and room operations", () => {
    expect(can("Front Desk Supervisor", "checkin")).toBe(true);
    expect(can("Front Desk Supervisor", "room_clean")).toBe(true);
    expect(can("Front Desk Supervisor", "users")).toBe(false);
    expect(can("Front Desk Supervisor", "checkout_override")).toBe(false);
    expect(can("Front Desk Supervisor", "night_audit")).toBe(true);
    expect(can("Front Desk Supervisor", "billing")).toBe(false);
  });
});
