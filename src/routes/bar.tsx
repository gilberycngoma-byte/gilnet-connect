import { createFileRoute } from "@tanstack/react-router";
import { BarModule } from "@/components/gpm/PmsModules";

export const Route = createFileRoute("/bar")({
  component: BarModule,
});
