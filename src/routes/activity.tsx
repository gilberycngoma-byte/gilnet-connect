import { createFileRoute } from "@tanstack/react-router";
import { ActivityModule } from "@/components/gpm/PmsModules";

export const Route = createFileRoute("/activity")({
  component: ActivityModule,
});
