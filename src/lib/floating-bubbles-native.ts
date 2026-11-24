import { Capacitor, registerPlugin } from "@capacitor/core";
import type { FloatingBubbleOptions } from "@/lib/floating-bubbles";

type NativeBubblesPlugin = {
  sync(
    options: FloatingBubbleOptions & { signedIn: boolean },
  ): Promise<{ overlayAllowed: boolean }>;
  requestPermission(): Promise<void>;
};

export const nativeBubbles = registerPlugin<NativeBubblesPlugin>("GilnetBubbles");

export async function requestAndroidBubblePermission() {
  if (Capacitor.getPlatform() !== "android") return;
  await nativeBubbles.requestPermission();
}
