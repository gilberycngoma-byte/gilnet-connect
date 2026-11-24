import { createFileRoute } from "@tanstack/react-router";
import { RoomsPricesOnboarding } from "@/components/gpm/RoleScreens";

export const Route = createFileRoute("/onboarding/step-3")({
  component: RoomsPricesOnboarding,
});
