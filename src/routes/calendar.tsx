import { createFileRoute } from "@tanstack/react-router";
import { CalendarModule } from "@/components/gpm/PmsModules";

export const Route = createFileRoute("/calendar")({
  component: CalendarModule,
});
