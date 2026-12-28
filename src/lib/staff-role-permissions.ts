import { ROLES, STAFF_ROLES, type Role, type StaffRole } from "./types.ts";

type StaffRoleAction =
  "list" | "create" | "update" | "delete" | "reset_pin" | "send_password_reset";

export function isPermissionRole(value: unknown): value is Role {
  return typeof value === "string" && ROLES.some((role) => role === value);
}

export function isAssignableStaffRole(value: unknown): value is StaffRole {
  return typeof value === "string" && STAFF_ROLES.some((role) => role === value);
}

export function getStaffRolePermissionError({
  callerRole,
  action,
  assignedRole,
  currentRole,
}: {
  callerRole: string;
  action: StaffRoleAction;
  assignedRole?: string | undefined;
  currentRole?: string | undefined;
}): string | undefined {
  if (assignedRole === "Admin" && callerRole !== "Admin") {
    return "Only an administrator can assign the Admin role.";
  }
  if (assignedRole === "Front Desk Supervisor" && callerRole !== "Admin") {
    return "Only an administrator can assign the Front Desk Supervisor role.";
  }
  if (
    currentRole === "Front Desk Supervisor" &&
    callerRole !== "Admin" &&
    (action === "delete" || (action === "update" && assignedRole !== undefined))
  ) {
    return "Only an administrator can change the Front Desk Supervisor assignment.";
  }
  return undefined;
}
