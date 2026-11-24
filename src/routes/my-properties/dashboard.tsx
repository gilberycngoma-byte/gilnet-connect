import { createFileRoute } from "@tanstack/react-router";
import { PropertyAdminDashboard } from "@/components/gpm/RoleDashboards";

export const Route = createFileRoute("/my-properties/dashboard")({
  validateSearch: (search: Record<string, unknown>) => ({
    onboarding: typeof search.onboarding === "string" ? search.onboarding : undefined,
  }),
  component: PropertyAdminDashboard,
});
