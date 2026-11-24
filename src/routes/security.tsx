import { createFileRoute } from "@tanstack/react-router";
import { SecurityModule } from "@/components/gpm/PmsModules";

export const Route = createFileRoute("/security")({
  component: SecurityModule,
});
