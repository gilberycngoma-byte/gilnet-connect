import { createFileRoute } from "@tanstack/react-router";
import { SuperAdminPropertyApprovals } from "@/components/gpm/RoleDashboards";

export const Route = createFileRoute("/super-admin/properties")({
  component: SuperAdminPropertyApprovals,
});
