import { createFileRoute } from "@tanstack/react-router";
import { AdminHubPage } from "@/components/gpm/AdminHub";

export const Route = createFileRoute("/super-admin/properties")({
  component: AdminHubPage,
});
