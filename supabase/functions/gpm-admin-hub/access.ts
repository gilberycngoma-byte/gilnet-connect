const technicalPermissions = {
  overview: "view_dashboard_properties_users",
  accounts: "view_dashboard_properties_users",
  properties: "view_dashboard_properties_users",
  set_account_status: "suspend_or_restore_users",
  billing: "manage_billing_and_payouts",
  save_subscription: "manage_billing_and_payouts",
  payout: "manage_billing_and_payouts",
  save_payout: "manage_billing_and_payouts",
} as const;

const superAdminOnly = new Set([
  "update_property",
  "set_access_role",
  "invites",
  "send_invite",
  "sync_invite_replies",
  "reply_to_invite",
  "announcements",
  "save_announcement",
  "delete_announcement",
  "content",
  "save_content",
  "backups",
  "backup_link",
  "audit_logs",
  "links",
  "save_link",
]);

export function getAdminHubAccessError(
  metadata: Record<string, unknown>,
  action: string,
): string | null {
  if (metadata["super_admin"] === true) return null;
  if (superAdminOnly.has(action)) {
    return "Super Admin access is required for this action.";
  }
  if (metadata["technical_admin"] !== true) {
    return "Admin Hub access is required.";
  }
  const requestedPermission = technicalPermissions[action as keyof typeof technicalPermissions];
  const permissions = metadata["technical_admin_permissions"];
  if (
    !requestedPermission ||
    !Array.isArray(permissions) ||
    !permissions.includes(requestedPermission)
  ) {
    return "Your Technical Admin permissions do not allow this action.";
  }
  return null;
}
