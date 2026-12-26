import { supabase } from "@/integrations/supabase/client";
import { hydrateLocalStorageFromIndexedDB, keys, read, remove, write, useStored } from "./db";
import { deptForRole, ROLES, type Property, type Role } from "./types";
import { parseAuthIdentifier } from "./auth-identifier";
import { authenticateWithPasskey } from "./passkeys";
export type Session = {
  property_code: string;
  user_email: string;
  user_name: string;
  role: Role;
  login_time: string;
  remember: boolean;
  token: string;
  staff_id?: string;
  shared_account_name?: string;
  frontdesk_operator_id?: string;
  frontdesk_operator_name?: string;
  department?: string;
  owner_id?: string | null;
  managed_property_id?: string | null;
  onboarding_completed?: boolean;
  onboarding_step?: number;
  temp_password_changed?: boolean;
};

export type Remembered = {
  property_code: string;
  email: string;
  name?: string;
  remember: true;
  mode?: LoginMode;
};
export type LoginMode = "staff" | "management";
export type AdminOAuthProvider = "github" | "google";
type PendingAdminOAuth = {
  provider: AdminOAuthProvider;
  propertyCode: string;
  remember: boolean;
};
const ADMIN_OAUTH_STATE_KEY = "gilnet_pending_admin_oauth";
const PENDING_ADMIN_SIGNUP_KEY = "gilnet_pending_admin_signup";
export const enc = (s: string) => s;
export const dec = (s: string) => s;
export const getUsers = (_code: string) => [];
export function isLoginModeAllowed(role: Role, mode: LoginMode) {
  const isManagement =
    role === "super_admin" ||
    role === "property_admin" ||
    role === "property_manager" ||
    role === "Admin" ||
    role === "Manager" ||
    role === "Supervisor";
  return mode === "management" ? isManagement : !isManagement;
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
async function authFunctionError(error: { message: string; context?: unknown }): Promise<Error> {
  if (error.context instanceof Response) {
    const body: unknown = await error.context
      .clone()
      .json()
      .catch(() => undefined);
    if (isRecord(body)) {
      if (body["locked"] === true && typeof body["retry_after_seconds"] === "number") {
        const minutes = Math.max(1, Math.ceil(body["retry_after_seconds"] / 60));
        const credential = body["credential"] === "PIN" ? "PIN" : "password";
        const unit = minutes === 1 ? "minute" : "minutes";
        const resetOption = credential === "PIN" ? "reset your PIN" : "reset your password";
        return new Error(
          `Too many incorrect ${credential} attempts. Try again in about ${minutes} ${unit}, contact GILNET Support, or ask your property admin to ${resetOption}.`,
        );
      }
      if (typeof body["error"] === "string") return new Error(body["error"]);
    }
  }
  return new Error(error.message);
}
function valid(s: Session | null): s is Session {
  return (
    !!s &&
    typeof s.property_code === "string" &&
    typeof s.user_email === "string" &&
    typeof s.user_name === "string" &&
    typeof s.login_time === "string" &&
    Number.isFinite(Date.parse(s.login_time)) &&
    typeof s.token === "string"
  );
}
export function getCurrentUser() {
  const s = read<Session | null>(keys.session, null);
  return valid(s) ? s : null;
}
export const isLoggedIn = () => !!getCurrentUser();
export function useSession() {
  const s = useStored<Session | null>(keys.session, null);
  return valid(s) ? s : null;
}
export const getRemembered = () => read<Remembered | null>(keys.remembered, null);
export const clearRemembered = () => remove(keys.remembered);
export function setRememberSession(on: boolean) {
  const s = getCurrentUser();
  if (s) write(keys.session, { ...s, remember: on });
}
export type QuickSwitchUser = {
  id: string;
  name: string;
  role: Role;
  email: string;
  property_code: string;
  mode: LoginMode;
};
export function getQuickSwitchUsers(propertyCode: string): QuickSwitchUser[] {
  const code = propertyCode.trim().toUpperCase();
  const users = read<unknown>(keys.quickUsers(code), []);
  if (!Array.isArray(users)) return [];
  return users.filter(
    (user): user is QuickSwitchUser =>
      isRecord(user) &&
      typeof user["id"] === "string" &&
      typeof user["name"] === "string" &&
      typeof user["email"] === "string" &&
      typeof user["property_code"] === "string" &&
      user["property_code"] === code &&
      typeof user["role"] === "string" &&
      ROLES.includes(user["role"] as Role) &&
      (user["mode"] === "staff" || user["mode"] === "management"),
  );
}
export function registerQuickSwitchUser(user: QuickSwitchUser) {
  const propertyCode = user.property_code.trim().toUpperCase();
  if (!propertyCode || !user.email.trim()) return;
  const users = getQuickSwitchUsers(propertyCode).filter((item) => item.id !== user.id);
  write(keys.quickUsers(propertyCode), [{ ...user, property_code: propertyCode }, ...users], false);
  write(keys.activeQuickUser(propertyCode), user.id, false);
}
export async function switchQuickUser(user: QuickSwitchUser) {
  const session = getCurrentUser();
  if (!session) throw new Error("Sign in first.");
  const target = getQuickSwitchUsers(session.property_code).find(
    (candidate) =>
      candidate.id === user.id &&
      candidate.email === user.email &&
      candidate.property_code === user.property_code,
  );
  if (!target) throw new Error("That account is not saved on this device. Sign in to add it.");
  await logout();
  write(
    keys.remembered,
    {
      property_code: target.property_code,
      email: target.email,
      remember: true,
      mode: target.mode,
    },
    false,
  );
}
export async function loadIdentity(remember = true, expectedCode?: string) {
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();
  if (error) throw new Error(`Could not verify the sign-in: ${error.message}`);
  if (!user) return null;
  const role = await supabase.from("user_roles").select("*").eq("user_id", user.id).maybeSingle();
  if (role.error) throw new Error(`Could not verify property access: ${role.error.message}`);
  if (!role.data) return null;
  if (!ROLES.includes(role.data.role as Role))
    throw new Error("This account has an unsupported role. Contact your property administrator.");
  const roleRow = role.data as unknown as {
    property_code: string;
    role: Role;
    owner_id?: string | null;
    managed_property_id?: string | null;
    onboarding_completed?: boolean;
    onboarding_step?: number;
    temp_password_changed?: boolean;
  };
  if (expectedCode && roleRow.property_code !== expectedCode.trim().toUpperCase())
    throw new Error("This account belongs to a different property.");
  const profile = await supabase.from("profiles").select("*").eq("id", user.id).single();
  const property = await supabase
    .from("properties")
    .select("*")
    .eq("code", roleRow.property_code)
    .single();
  if (property.data) write(keys.property(role.data.property_code), property.data, false);
  const previous = getCurrentUser();
  const metadata = user.user_metadata ?? {};
  const accountName = profile.data?.name ?? user.email ?? user.phone ?? "Staff";
  const keepFrontDeskOperator = previous?.token === user.id && previous.role === "Front Desk";
  const s: Session = {
    property_code: roleRow.property_code,
    user_email:
      typeof metadata["company_email"] === "string"
        ? metadata["company_email"]
        : (user.email ?? user.phone ?? ""),
    user_name: keepFrontDeskOperator
      ? (previous.frontdesk_operator_name ?? accountName)
      : accountName,
    role: roleRow.role,
    login_time: previous?.token === user.id ? previous.login_time : new Date().toISOString(),
    remember,
    token: user.id,
    staff_id: user.id,
    ...(roleRow.role === "Front Desk"
      ? {
          shared_account_name: accountName,
          ...(keepFrontDeskOperator && previous.frontdesk_operator_id
            ? {
                frontdesk_operator_id: previous.frontdesk_operator_id,
                frontdesk_operator_name: previous.frontdesk_operator_name,
              }
            : {}),
        }
      : {}),
    department:
      typeof metadata["department"] === "string"
        ? metadata["department"]
        : deptForRole(role.data.role),
    owner_id: typeof roleRow.owner_id === "string" ? roleRow.owner_id : null,
    managed_property_id:
      typeof roleRow.managed_property_id === "string" ? roleRow.managed_property_id : null,
    onboarding_completed:
      typeof roleRow.onboarding_completed === "boolean" ? roleRow.onboarding_completed : true,
    onboarding_step: typeof roleRow.onboarding_step === "number" ? roleRow.onboarding_step : 0,
    temp_password_changed:
      typeof roleRow.temp_password_changed === "boolean" ? roleRow.temp_password_changed : true,
  };
  write(keys.session, s, false);
  registerQuickSwitchUser({
    id: user.id,
    name: s.user_name,
    role: s.role,
    email: s.user_email,
    property_code: s.property_code,
    mode: isLoginModeAllowed(s.role, "management") ? "management" : "staff",
  });
  return s;
}
function getSessionStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage ?? null;
  } catch {
    return null;
  }
}

export function isConfirmationEmailDeliveryError(error: unknown) {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return (
    /confirmation email/i.test(message) &&
    /\b(?:send|sending|sent|deliver|delivery)\b/i.test(message)
  );
}

export function getPendingAdminSignup(): { email: string; emailDeliveryFailed: boolean } | null {
  const raw = getSessionStorage()?.getItem(PENDING_ADMIN_SIGNUP_KEY);
  if (!raw) return null;
  try {
    const pending = JSON.parse(raw) as Record<string, unknown>;
    if (typeof pending.email !== "string" || !pending.email.trim()) return null;
    return {
      email: pending.email,
      emailDeliveryFailed: pending.emailDeliveryFailed === true,
    };
  } catch {
    return null;
  }
}

export function updatePendingAdminSignupDeliveryFailure(emailDeliveryFailed: boolean) {
  const pending = getPendingAdminSignup();
  if (pending) savePendingAdminSignup(pending.email, emailDeliveryFailed);
}

function savePendingAdminSignup(email: string, emailDeliveryFailed: boolean) {
  getSessionStorage()?.setItem(
    PENDING_ADMIN_SIGNUP_KEY,
    JSON.stringify({ email, emailDeliveryFailed }),
  );
}

export function getPendingPropertySetup(): { code: string; property: Property } | null {
  const storage = getSessionStorage();
  if (!storage) return null;
  const code = storage.getItem("gilnet_pending_code")?.trim().toUpperCase();
  const rawProperty = storage.getItem("gilnet_pending_setup");
  if (!code || !rawProperty) return null;
  try {
    const property = JSON.parse(rawProperty) as Property;
    if (!property || typeof property.name !== "string" || typeof property.address !== "string") {
      return null;
    }
    return { code, property };
  } catch {
    return null;
  }
}

export async function createAdmin(input: {
  code: string;
  name: string;
  identifier: string;
  username: string;
  password: string;
  property: Property;
}) {
  const code = input.code.trim().toUpperCase();
  if (!code) throw new Error("Enter a property code before creating the administrator account.");
  const storage = getSessionStorage();
  let adminEmail: string | null = null;
  if (storage) {
    storage.setItem("gilnet_pending_setup", JSON.stringify(input.property));
    storage.setItem("gilnet_pending_code", code);
    storage.removeItem(PENDING_ADMIN_SIGNUP_KEY);
  }
  try {
    const authIdentifier = parseAuthIdentifier(input.identifier);
    if (!("email" in authIdentifier))
      throw new Error("Administrator accounts must use an email address.");
    adminEmail = authIdentifier.email;
    const { data, error } = await supabase.auth.signUp({
      email: adminEmail,
      password: input.password,
      options: {
        data: { name: input.name, username: input.username },
      },
    });
    if (error) throw error;
    if (data.session) {
      storage?.removeItem(PENDING_ADMIN_SIGNUP_KEY);
    } else {
      savePendingAdminSignup(adminEmail, false);
    }
    return {
      signedIn: !!data.session,
      confirmation: data.session ? null : ("email" as const),
    };
  } catch (error) {
    if (isConfirmationEmailDeliveryError(error)) {
      if (adminEmail) savePendingAdminSignup(adminEmail, true);
    } else {
      storage?.removeItem("gilnet_pending_setup");
      storage?.removeItem("gilnet_pending_code");
      storage?.removeItem(PENDING_ADMIN_SIGNUP_KEY);
    }
    throw error;
  }
}
export async function completeSetup(code: string, property: Property) {
  const result = property.billing_email?.trim()
    ? await supabase.rpc("gpm_setup_with_billing", {
        p_code: code,
        p_name: property.name,
        p_address: property.address,
        p_phone: property.phone,
        p_billing_email: property.billing_email.trim(),
        p_property_type: property.property_type ?? "Hotel",
      })
    : await supabase.rpc("gpm_setup", {
        p_code: code,
        p_name: property.name,
        p_address: property.address,
        p_phone: property.phone,
      });
  if (result.error) throw result.error;
  const storage = getSessionStorage();
  if (storage) {
    storage.removeItem("gilnet_pending_setup");
    storage.removeItem("gilnet_pending_code");
    storage.removeItem(PENDING_ADMIN_SIGNUP_KEY);
  }
}
export async function login(
  code: string,
  identifier: string,
  password: string,
  remember: boolean,
  mode?: LoginMode,
) {
  const authIdentifier = parseAuthIdentifier(identifier);
  if (mode === "staff" && !("email" in authIdentifier))
    throw new Error("Staff accounts must sign in with an email address.");
  const { data, error } = await supabase.functions.invoke<{
    access_token: string;
    refresh_token: string;
  }>("password-login", {
    body: { ...authIdentifier, password },
  });
  if (error) throw await authFunctionError(error);
  if (typeof data?.access_token !== "string" || typeof data.refresh_token !== "string") {
    throw new Error("The password sign-in service returned an invalid session.");
  }
  const { error: sessionError } = await supabase.auth.setSession({
    access_token: data.access_token,
    refresh_token: data.refresh_token,
  });
  if (sessionError) throw sessionError;
  let s: Session | null;
  try {
    s = await loadIdentity(remember, code);
    const storage = getSessionStorage();
    const pending = storage?.getItem("gilnet_pending_setup");
    if (!s && pending && storage?.getItem("gilnet_pending_code") === code.toUpperCase()) {
      await completeSetup(code, JSON.parse(pending));
      s = await loadIdentity(remember, code);
    }
    if (!s)
      throw new Error(
        "Your account is not assigned to a property yet. Complete first-time setup or contact your administrator.",
      );
    if (mode && !isLoginModeAllowed(s.role, mode)) {
      throw new Error(
        mode === "staff"
          ? "This is a management account. Choose “Management.”"
          : "This is a staff account. Choose “Staff.”",
      );
    }
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Could not verify the account's property access.";
    try {
      await logout();
    } catch (signOutError) {
      const detail =
        signOutError instanceof Error ? signOutError.message : "unknown sign-out error";
      throw new Error(`${message} Sign-out cleanup also failed: ${detail}`);
    }
    throw error;
  }
  if (remember)
    write(
      keys.remembered,
      {
        property_code: code.toUpperCase(),
        email: identifier.trim(),
        remember: true,
        mode: mode ?? (isLoginModeAllowed(s.role, "management") ? "management" : "staff"),
      },
      false,
    );
  else clearRemembered();
  return s;
}

export async function loginWithStaffPin(
  propertyCode: string,
  staffName: string,
  pin: string,
  remember: boolean,
  newPin?: string,
): Promise<{ pinSetupRequired: true } | { pinSetupRequired: false; session: Session }> {
  const normalizedCode = propertyCode.trim().toUpperCase();
  const normalizedName = staffName.trim();
  if (!normalizedCode) throw new Error("Enter your property code.");
  if (!normalizedName) throw new Error("Enter your staff name.");
  if (!/^\d{6}$/.test(pin)) throw new Error("PIN must be exactly 6 digits.");
  if (newPin !== undefined && !/^\d{6}$/.test(newPin)) {
    throw new Error("Your new PIN must be exactly 6 digits.");
  }

  const { data, error } = await supabase.functions.invoke<{
    token_hash?: unknown;
    pin_setup_required?: unknown;
  }>("staff-pin-login", {
    body: {
      name: normalizedName,
      property_code: normalizedCode,
      pin,
      ...(newPin ? { new_pin: newPin } : {}),
    },
  });
  if (error) throw await authFunctionError(error);
  if (data?.pin_setup_required === true) return { pinSetupRequired: true };
  if (typeof data?.token_hash !== "string" || data.pin_setup_required !== false) {
    throw new Error("The staff PIN sign-in service returned an invalid response.");
  }

  const { error: verifyError } = await supabase.auth.verifyOtp({
    token_hash: data.token_hash,
    type: "magiclink",
  });
  if (verifyError) throw verifyError;

  let session: Session | null;
  try {
    session = await loadIdentity(remember, normalizedCode);
  } catch (cause) {
    await logout();
    throw cause;
  }
  if (!session) {
    await logout();
    throw new Error("Your staff account is not assigned to this property.");
  }
  if (!isLoginModeAllowed(session.role, "staff")) {
    await logout();
    throw new Error("This is a management account. Choose “Management.”");
  }

  if (remember) {
    write(
      keys.remembered,
      {
        property_code: normalizedCode,
        email: session.user_email,
        name: session.user_name,
        remember: true,
        mode: "staff",
      },
      false,
    );
  } else {
    clearRemembered();
  }
  return { pinSetupRequired: false, session };
}

export async function loginWithPasskey(code: string, remember: boolean, mode: LoginMode) {
  if (!code.trim()) throw new Error("Enter your property code.");
  const tokenHash = await authenticateWithPasskey();
  const { error } = await supabase.auth.verifyOtp({
    token_hash: tokenHash,
    type: "magiclink",
  });
  if (error) throw error;

  let session: Session | null;
  try {
    session = await loadIdentity(remember, code);
  } catch (error) {
    await logout();
    throw error;
  }
  if (!session) {
    await logout();
    throw new Error("Your account is not assigned to a property yet. Contact your administrator.");
  }
  if (!isLoginModeAllowed(session.role, mode)) {
    await logout();
    throw new Error(
      mode === "staff"
        ? "This is a management account. Choose “Management.”"
        : "This is a staff account. Choose “Staff.”",
    );
  }

  if (remember) {
    write(
      keys.remembered,
      {
        property_code: code.toUpperCase(),
        email: session.user_email,
        remember: true,
        mode,
      },
      false,
    );
  } else {
    clearRemembered();
  }
  return session;
}

export async function logout() {
  remove(keys.session);
  const { error } = await supabase.auth.signOut({ scope: "local" });
  if (error) throw error;
}
function adminOAuthStorage(): Storage {
  const storage = getSessionStorage();
  if (!storage)
    throw new Error(
      "This browser cannot securely keep the sign-in state. Enable session storage and try again.",
    );
  return storage;
}
function isPendingAdminOAuth(value: unknown): value is PendingAdminOAuth {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const state = value as Record<string, unknown>;
  return (
    (state["provider"] === "github" || state["provider"] === "google") &&
    typeof state["propertyCode"] === "string" &&
    typeof state["remember"] === "boolean"
  );
}
export async function beginAdminOAuth(
  provider: AdminOAuthProvider,
  propertyCode: string,
  remember: boolean,
  redirectTo: string,
) {
  const code = propertyCode.trim().toUpperCase();
  if (!code) throw new Error("Enter your property code before using GitHub or Google sign-in.");
  const storage = adminOAuthStorage();
  storage.setItem(
    ADMIN_OAUTH_STATE_KEY,
    JSON.stringify({ provider, propertyCode: code, remember }),
  );
  try {
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider,
      options: {
        redirectTo,
        skipBrowserRedirect: true,
        ...(provider === "google" ? { queryParams: { prompt: "select_account" } } : {}),
      },
    });
    if (error) throw error;
    if (!data.url)
      throw new Error("Supabase did not return a sign-in URL. Check the provider configuration.");
    return data.url;
  } catch (error) {
    storage.removeItem(ADMIN_OAUTH_STATE_KEY);
    throw error;
  }
}
export function getPendingAdminOAuth(): PendingAdminOAuth | null {
  const storage = getSessionStorage();
  if (!storage) return null;
  const raw = storage.getItem(ADMIN_OAUTH_STATE_KEY);
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (isPendingAdminOAuth(value)) {
      const state = value;
      return { ...state, propertyCode: state.propertyCode.trim().toUpperCase() };
    }
  } catch {
    storage.removeItem(ADMIN_OAUTH_STATE_KEY);
    throw new Error("The saved sign-in state is invalid. Start again from the login screen.");
  }
  storage.removeItem(ADMIN_OAUTH_STATE_KEY);
  throw new Error("The saved sign-in state is invalid. Start again from the login screen.");
}
export function hasPendingAdminOAuth() {
  return Boolean(getSessionStorage()?.getItem(ADMIN_OAUTH_STATE_KEY));
}
export function clearPendingAdminOAuth() {
  getSessionStorage()?.removeItem(ADMIN_OAUTH_STATE_KEY);
}
export async function completeAdminOAuthLogin(): Promise<Session> {
  const pending = getPendingAdminOAuth();
  if (!pending)
    throw new Error(
      "No pending GitHub or Google sign-in was found. Start again from the login screen.",
    );
  try {
    const session = await loadIdentity(pending.remember, pending.propertyCode);
    if (!session) {
      throw new Error(
        "This provider account is not assigned to a GILNET property. Ask the administrator to link your existing Admin account.",
      );
    }
    if (session.role !== "Admin") {
      throw new Error("GitHub and Google sign-in are limited to an existing GILNET Admin account.");
    }
    if (pending.remember) {
      write(
        keys.remembered,
        {
          property_code: pending.propertyCode,
          email: session.user_email,
          remember: true,
          mode: "management",
        },
        false,
      );
    } else {
      clearRemembered();
    }
    return session;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not verify the Admin account.";
    try {
      await logout();
    } catch (signOutError) {
      const detail =
        signOutError instanceof Error ? signOutError.message : "unknown sign-out error";
      throw new Error(`${message} Also could not clear the provider session: ${detail}`);
    }
    throw error;
  } finally {
    clearPendingAdminOAuth();
  }
}
export async function initializeAuth() {
  await hydrateLocalStorageFromIndexedDB();
  const cachedSession = read<Session | null>(keys.session, null);
  if (
    cachedSession?.token === "demo-super-admin" ||
    cachedSession?.token === "demo-property-admin" ||
    (typeof cachedSession?.user_email === "string" &&
      cachedSession.user_email.endsWith("@gilnet.local"))
  ) {
    remove(keys.session);
  }
  // Retire reversible device accounts without touching operational records.
  if (typeof localStorage !== "undefined") {
    localStorage.removeItem("gilnet_demo_mode");
    localStorage.removeItem("gilnet_demo_role");
    for (const k of Object.keys(localStorage))
      if (
        k.startsWith("gilnet_users_") ||
        k === "gilnet_session" ||
        k === "gilnet_remembered_login_device"
      )
        localStorage.removeItem(k);
  }
  const s = read<Session | null>(keys.session, null);
  if (valid(s) && typeof navigator !== "undefined" && !navigator.onLine) return;
  if (s && !valid(s)) {
    await logout();
    return;
  }
  await loadIdentity(s?.remember ?? true);
}
export type Action =
  | "frontdesk"
  | "checkin"
  | "cancel"
  | "noshow"
  | "undo_noshow"
  | "checkout"
  | "checkout_override"
  | "service"
  | "notice_manage"
  | "reservation_add"
  | "rooms"
  | "housekeeping"
  | "room_clean"
  | "out_of_order"
  | "restaurant"
  | "sale_edit"
  | "sale_price_edit"
  | "menu_manage"
  | "reports"
  | "updates"
  | "billing"
  | "users"
  | "profile_edit"
  | "password"
  | "room_admin"
  | "room_add"
  | "night_audit"
  | "stock_check";

const MANAGERS: Role[] = [
  "super_admin",
  "property_admin",
  "property_manager",
  "Admin",
  "Manager",
  "Supervisor",
];
export function canEditNightAudit(role?: Role) {
  return !!role && (MANAGERS.includes(role) || role === "Front Desk Supervisor");
}
const DESK: Role[] = [...MANAGERS, "Front Desk", "Front Desk Supervisor", "staff"];
const RULES: Record<Action, Role[]> = {
  frontdesk: DESK,
  checkin: DESK,
  cancel: DESK,
  noshow: DESK,
  checkout: DESK,
  checkout_override: [
    "Admin",
    "Manager",
    "Front Desk",
    "super_admin",
    "property_admin",
    "property_manager",
  ],
  service: DESK,
  notice_manage: DESK,
  reservation_add: DESK,
  reports: DESK,
  undo_noshow: MANAGERS,
  sale_edit: MANAGERS,
  sale_price_edit: [...MANAGERS, "Front Desk", "Front Desk Supervisor", "Restaurant"],
  updates: MANAGERS,
  billing: MANAGERS,
  night_audit: [...MANAGERS, "Front Desk", "Front Desk Supervisor"],
  users: MANAGERS,
  profile_edit: MANAGERS,
  password: MANAGERS,
  rooms: [...DESK, "Housekeeping", "Maintenance"],
  housekeeping: [...DESK, "Housekeeping"],
  room_clean: [...DESK, "Housekeeping", "Maintenance"],
  out_of_order: [...DESK, "Maintenance"],
  restaurant: [...DESK, "Restaurant"],
  menu_manage: ["property_admin", "Admin", "Restaurant"],
  stock_check: ["property_admin", "Admin", "Restaurant", "Front Desk"],
  room_admin: MANAGERS,
  room_add: ["Admin", "Front Desk"],
};

/** First page a role should land on. */
export function homeFor(
  role?: Role,
):
  | "/dashboard"
  | "/my-properties/dashboard"
  | "/manager/dashboard"
  | "/super-admin/properties"
  | "/restaurant"
  | "/housekeeping"
  | "/messages" {
  if (role === "super_admin") return "/super-admin/properties";
  if (role === "property_admin") return "/my-properties/dashboard";
  if (role === "Admin") return "/my-properties/dashboard";
  if (role === "property_manager") return "/manager/dashboard";
  if (role === "staff") return "/messages";
  if (role === "Restaurant") return "/restaurant";
  if (role === "Housekeeping") return "/housekeeping";
  return role ? "/dashboard" : "/messages";
}

/** Client-side visibility only; the database re-checks every change. */
export function can(role: Role | undefined, action: Action): boolean {
  return !!role && RULES[action].includes(role);
}

export function canManageStock(
  session: Pick<Session, "role" | "department"> | null | undefined,
): boolean {
  return (
    can(session?.role, "menu_manage") ||
    (session?.role === "staff" && session.department === "Restaurant")
  );
}

export function canViewStockCheck(
  session: Pick<Session, "role" | "department"> | null | undefined,
): boolean {
  return (
    can(session?.role, "stock_check") ||
    (session?.role === "staff" &&
      (session.department === "Restaurant" || session.department === "Front Desk"))
  );
}
