import { createFileRoute } from "@tanstack/react-router";
import { NightAuditModule } from "@/components/gpm/PmsModules";

export const Route = createFileRoute("/night-audit")({
  component: NightAuditModule,
});
