import { createFileRoute } from "@tanstack/react-router";
import { FirstManagerOnboarding } from "@/components/gpm/RoleScreens";

export const Route = createFileRoute("/onboarding/step-2")({
  component: FirstManagerOnboarding,
});
