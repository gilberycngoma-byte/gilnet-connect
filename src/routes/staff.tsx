import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/gpm/AppShell";
import { AttendancePanel } from "@/components/gpm/AttendancePanel";
import { AttendanceNetworkSettings } from "@/components/gpm/AttendanceNetworkSettings";
import { AttendanceShiftSettings } from "@/components/gpm/AttendanceShiftSettings";
import { FrontDeskOperatorManagement } from "@/components/gpm/FrontDeskOperatorManagement";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useSession } from "@/lib/auth";
import { isValidEmail } from "@/lib/auth-identifier";
import { generateTemporaryStaffPin, manageStaff, resetStaffPin } from "@/lib/staff.functions";
import {
  STAFF_DEPARTMENTS,
  STAFF_ROLES,
  type StaffDepartment,
  type StaffRole,
  type User,
} from "@/lib/types";

export const Route = createFileRoute("/staff")({
  component: StaffPage,
});

export function StaffPage() {
  const session = useSession();
  const propertyCode = session?.property_code ?? "";
  const [staff, setStaff] = useState<User[]>([]);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [loginIdentifier, setLoginIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [pin, setPin] = useState("");
  const [role, setRole] = useState<StaffRole>("Maintenance");
  const [department, setDepartment] = useState<StaffDepartment>("Maintenance");
  const [shiftPattern, setShiftPattern] = useState<"Morning" | "Afternoon" | "Night">("Morning");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const isManagementRole = role === "Admin" || role === "Manager" || role === "Supervisor";
  const validCompanyEmail = isValidEmail(email);
  const validLoginEmail = isValidEmail(loginIdentifier);
  const validPin = /^\d{6}$/.test(pin);

  const refresh = useCallback(async () => {
    setError("");
    try {
      const users = await manageStaff({ data: { action: "list" } });
      setStaff(users as User[]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load staff.");
    }
  }, []);

  useEffect(() => {
    if (propertyCode) void refresh();
  }, [propertyCode, refresh]);

  const addStaff = async () => {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await manageStaff({
        data: {
          action: "create",
          name,
          email,
          ...(isManagementRole ? { loginIdentifier } : {}),
          ...(isManagementRole ? { password } : {}),
          ...(!isManagementRole ? { pin } : {}),
          role,
          department,
          shift_pattern: shiftPattern,
        },
      });
      setStatus(
        isManagementRole
          ? `Management account created. A six-digit confirmation email was requested for ${loginIdentifier}.`
          : `Staff account created. Temporary PIN: ${pin}. Give the staff member property code ${propertyCode}, their name, and this PIN directly. They must choose a new PIN at first sign-in.`,
      );
      setName("");
      setEmail("");
      setLoginIdentifier("");
      setPassword("");
      setPin("");
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create the staff account.");
    } finally {
      setBusy(false);
    }
  };

  const updateRole = async (member: User, nextRole: StaffRole) => {
    setError("");
    try {
      await manageStaff({ data: { action: "update", id: member.id, role: nextRole } });
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update the staff role.");
    }
  };

  const updateAssignment = async (
    member: User,
    patch: {
      department?: StaffDepartment;
      shift_pattern?: "Morning" | "Afternoon" | "Night";
    },
  ) => {
    setError("");
    try {
      await manageStaff({ data: { action: "update", id: member.id, ...patch } });
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update the staff assignment.");
    }
  };

  const deleteStaff = async (member: User) => {
    if (!window.confirm(`Delete ${member.name}'s staff account?`)) return;
    setError("");
    try {
      await manageStaff({ data: { action: "delete", id: member.id } });
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not delete the staff account.");
    }
  };

  const sendPasswordReset = async (member: User) => {
    setError("");
    setStatus("");
    try {
      await manageStaff({ data: { action: "send_password_reset", id: member.id } });
      setStatus(`A password reset email was requested for ${member.loginIdentifier}.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not send the password reset code.");
    }
  };

  const resetPin = async (member: User) => {
    setError("");
    setStatus("");
    try {
      const temporaryPin = await resetStaffPin(member.id);
      setStatus(
        `Temporary PIN for ${member.name}: ${temporaryPin}. Share it directly; they sign in with property code ${propertyCode} and their name, then choose a new PIN.`,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not reset the staff PIN.");
    }
  };

  return (
    <AppShell title="Staff & PIN Management" allow="users">
      <div className="mx-auto max-w-3xl space-y-5">
        <FrontDeskOperatorManagement propertyCode={propertyCode} />
        <section className="space-y-3 rounded-2xl border border-brand-border bg-card p-4">
          <div>
            <h2 className="font-bold">Add staff member</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Staff sign in with the property code, their name, and a temporary six-digit PIN. They
              must choose a private PIN on their first sign-in. Management accounts use email and
              password.
            </p>
          </div>
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              void addStaff();
            }}
          >
            <Input
              aria-label="Staff full name"
              placeholder="Staff full name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
            />
            <Input
              aria-label={isManagementRole ? "Company email" : "Staff email"}
              type="email"
              placeholder={isManagementRole ? "Company email" : "Staff email"}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              aria-invalid={!!email.trim() && !validCompanyEmail}
              required
            />
            {!!email.trim() && !validCompanyEmail && (
              <p className="text-sm text-destructive">Enter a valid company email address.</p>
            )}
            {isManagementRole && (
              <>
                <Input
                  aria-label="Management login email"
                  type="email"
                  placeholder="Management login email"
                  value={loginIdentifier}
                  onChange={(event) => setLoginIdentifier(event.target.value)}
                  aria-invalid={!!loginIdentifier.trim() && !validLoginEmail}
                  required
                />
                {!!loginIdentifier.trim() && !validLoginEmail && (
                  <p className="text-sm text-destructive">Enter a valid login email address.</p>
                )}
              </>
            )}
            {isManagementRole && (
              <Input
                aria-label="Initial password"
                type="password"
                autoComplete="new-password"
                placeholder="Initial password (at least 8 characters)"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
                minLength={8}
              />
            )}
            {!isManagementRole && (
              <div className="space-y-1">
                <label
                  htmlFor="temporary-staff-pin"
                  className="text-xs font-medium text-muted-foreground"
                >
                  Temporary six-digit PIN
                </label>
                <div className="flex gap-2">
                  <Input
                    id="temporary-staff-pin"
                    aria-label="Temporary six-digit PIN"
                    type="password"
                    inputMode="numeric"
                    autoComplete="new-password"
                    maxLength={6}
                    pattern="[0-9]{6}"
                    value={pin}
                    onChange={(event) => setPin(event.target.value.replace(/\D/g, "").slice(0, 6))}
                    required
                  />
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setPin(generateTemporaryStaffPin())}
                  >
                    Generate PIN
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Share this temporary PIN directly with the employee. It is shown only after
                  creation and must be changed at first sign-in.
                </p>
              </div>
            )}
            <div className="space-y-1">
              <p className="text-xs font-medium text-muted-foreground">Permission role</p>
              <Select
                value={role}
                onValueChange={(value) => {
                  const nextRole = value as StaffRole;
                  setRole(nextRole);
                  if (["Admin", "Manager", "Supervisor"].includes(nextRole)) setPin("");
                }}
              >
                <SelectTrigger aria-label="Permission role">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {STAFF_ROLES.filter(
                    (item) => item !== "Front Desk Supervisor" || session?.role === "Admin",
                  ).map((item) => (
                    <SelectItem key={item} value={item}>
                      {item}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <p className="text-xs font-medium text-muted-foreground">Department</p>
                <Select
                  value={department}
                  onValueChange={(value) => setDepartment(value as StaffDepartment)}
                >
                  <SelectTrigger aria-label="Staff department">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {STAFF_DEPARTMENTS.map((item) => (
                      <SelectItem key={item} value={item}>
                        {item}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <p className="text-xs font-medium text-muted-foreground">Assigned shift</p>
                <Select
                  value={shiftPattern}
                  onValueChange={(value) =>
                    setShiftPattern(value as "Morning" | "Afternoon" | "Night")
                  }
                >
                  <SelectTrigger aria-label="Staff shift">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="Morning">Morning</SelectItem>
                    <SelectItem value="Afternoon">Afternoon</SelectItem>
                    <SelectItem value="Night">Night</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <Button
              type="submit"
              disabled={
                busy ||
                !name.trim() ||
                !validCompanyEmail ||
                (!isManagementRole && !validPin) ||
                (isManagementRole && !validLoginEmail) ||
                (isManagementRole && password.length < 8)
              }
            >
              {busy ? "Creating…" : "Add staff"}
            </Button>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            {status && (
              <p role="status" className="text-sm text-primary">
                {status}
              </p>
            )}
          </form>
        </section>

        <Accordion type="single" collapsible>
          <AccordionItem
            value="property-staff"
            className="rounded-2xl border border-brand-border bg-card px-4"
          >
            <AccordionTrigger className="text-left">
              Property staff · {staff.length} records
            </AccordionTrigger>
            <AccordionContent>
              <section className="space-y-3 pb-4">
                {staff.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No staff members found.</p>
                ) : (
                  <ul className="divide-y">
                    {staff.map((member) => (
                      <li key={member.id} className="flex flex-wrap items-center gap-3 py-3">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold">{member.name}</p>
                          <p className="truncate text-xs text-muted-foreground">{member.email}</p>
                          <p className="truncate text-xs text-muted-foreground">
                            {member.loginIdentifier}
                          </p>
                          <p className="text-xs text-muted-foreground">{member.role}</p>
                          <p className="text-xs text-muted-foreground">
                            {member.department ?? "Department"} ·{" "}
                            {member.shift_pattern ?? "Morning"} shift
                          </p>
                        </div>
                        {!["Admin", "Manager", "Supervisor"].includes(member.role) && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            aria-label={`Reset PIN for ${member.name}`}
                            onClick={() => void resetPin(member)}
                          >
                            Reset PIN
                          </Button>
                        )}
                        {session?.role === "Admin" &&
                          ["Admin", "Manager", "Supervisor"].includes(member.role) &&
                          member.id !== session.token &&
                          (member.loginIdentifier?.includes("@") ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => void sendPasswordReset(member)}
                            >
                              Send password reset email
                            </Button>
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              Needs a management email
                            </span>
                          ))}
                        {member.role !== "Admin" && (
                          <>
                            {member.role === "Front Desk Supervisor" &&
                            session?.role !== "Admin" ? (
                              <span className="text-sm">{member.role}</span>
                            ) : (
                              <Select
                                value={member.role}
                                onValueChange={(value) =>
                                  void updateRole(member, value as StaffRole)
                                }
                              >
                                <SelectTrigger
                                  aria-label={`Role for ${member.name}`}
                                  className="w-40"
                                >
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  {STAFF_ROLES.filter(
                                    (item) =>
                                      item !== "Front Desk Supervisor" || session?.role === "Admin",
                                  ).map((item) => (
                                    <SelectItem key={item} value={item}>
                                      {item}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            )}
                            <Select
                              value={member.department ?? "Front Office"}
                              onValueChange={(value) =>
                                void updateAssignment(member, {
                                  department: value as StaffDepartment,
                                })
                              }
                            >
                              <SelectTrigger
                                aria-label={`Department for ${member.name}`}
                                className="w-44"
                              >
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {STAFF_DEPARTMENTS.map((item) => (
                                  <SelectItem key={item} value={item}>
                                    {item}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                            <Select
                              value={member.shift_pattern ?? "Morning"}
                              onValueChange={(value) =>
                                void updateAssignment(member, {
                                  shift_pattern: value as "Morning" | "Afternoon" | "Night",
                                })
                              }
                            >
                              <SelectTrigger
                                aria-label={`Shift for ${member.name}`}
                                className="w-36"
                              >
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="Morning">Morning</SelectItem>
                                <SelectItem value="Afternoon">Afternoon</SelectItem>
                                <SelectItem value="Night">Night</SelectItem>
                              </SelectContent>
                            </Select>
                            {(member.role !== "Front Desk Supervisor" ||
                              session?.role === "Admin") && (
                              <Button
                                type="button"
                                variant="destructive"
                                size="sm"
                                onClick={() => void deleteStaff(member)}
                              >
                                Delete
                              </Button>
                            )}
                          </>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </AccordionContent>
          </AccordionItem>
        </Accordion>
        <section className="space-y-3 rounded-2xl border border-brand-border bg-card p-4">
          <div>
            <h2 className="font-bold">Staff attendance log</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Registered property staff are listed each day, including staff who have not checked
              in.
            </p>
          </div>
          <AttendancePanel />
        </section>
        {(session?.role === "Admin" ||
          session?.role === "Manager" ||
          session?.role === "Supervisor") && <AttendanceShiftSettings />}
        {session?.role === "Admin" && <AttendanceNetworkSettings />}
      </div>
    </AppShell>
  );
}
