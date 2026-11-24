import { createFileRoute } from "@tanstack/react-router";
import { ChannelManagerModule } from "@/components/gpm/PmsModules";

export const Route = createFileRoute("/channel-manager")({
  component: ChannelManagerModule,
});
