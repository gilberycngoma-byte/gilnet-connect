import { createFileRoute } from "@tanstack/react-router";
import { MaintenanceModule } from "@/components/gpm/PmsModules";

export const Route = createFileRoute("/maintenance")({
  component: MaintenanceModule,
});
