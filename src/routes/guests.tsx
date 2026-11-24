import { createFileRoute } from "@tanstack/react-router";
import { GuestMemoryModule } from "@/components/gpm/PmsModules";

export const Route = createFileRoute("/guests")({
  component: GuestMemoryModule,
});
