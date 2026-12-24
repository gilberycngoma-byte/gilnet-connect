import { describe, expect, it } from "vitest";
import { getAdminHubAccessError } from "../../supabase/functions/gpm-admin-hub/access";

describe("Admin Hub server access", () => {
  it("allows Super Admins to perform privileged actions", () => {
    expect(getAdminHubAccessError({ super_admin: true }, "set_access_role")).toBeNull();
    expect(getAdminHubAccessError({ super_admin: true }, "audit_logs")).toBeNull();
  });

  it("limits Technical Admins to their granted capabilities", () => {
    const metadata = {
      technical_admin: true,
      technical_admin_permissions: ["manage_billing_and_payouts"],
    };

    expect(getAdminHubAccessError(metadata, "save_subscription")).toBeNull();
    expect(getAdminHubAccessError(metadata, "set_access_role")).toContain("Super Admin");
    expect(getAdminHubAccessError(metadata, "save_content")).toContain("Super Admin");
    expect(getAdminHubAccessError(metadata, "audit_logs")).toContain("Super Admin");
  });

  it("rejects unknown actions even when a Technical Admin has permissions", () => {
    expect(
      getAdminHubAccessError(
        { technical_admin: true, technical_admin_permissions: ["view_dashboard_properties_users"] },
        "unknown_action",
      ),
    ).toContain("permissions");
  });
});
