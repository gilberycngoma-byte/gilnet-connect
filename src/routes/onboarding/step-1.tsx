import { createFileRoute } from "@tanstack/react-router";
import { FirstPropertyOnboarding } from "@/components/gpm/RoleScreens";

export const Route = createFileRoute("/onboarding/step-1")({
  component: FirstPropertyOnboarding,
});
