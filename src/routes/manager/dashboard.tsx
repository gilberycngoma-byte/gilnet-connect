import { createFileRoute } from "@tanstack/react-router";
import { ManagerDashboard } from "@/components/gpm/RoleDashboards";

export const Route = createFileRoute("/manager/dashboard")({
  component: ManagerDashboard,
});
