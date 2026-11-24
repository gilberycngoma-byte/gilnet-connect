import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useVoiceRecorder } from "@/lib/useVoiceRecorder";

describe("voice message recording quality", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("requests clear mono microphone audio and records at high bitrate", async () => {
    const stopTrack = vi.fn();
    const stream = { getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream;
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia },
    });

    let recorderOptions: MediaRecorderOptions | undefined;
    class TestMediaRecorder {
      static isTypeSupported = vi.fn((type: string) => type === "audio/webm;codecs=opus");
      state: RecordingState = "inactive";
      mimeType = "audio/webm;codecs=opus";
      ondataavailable: ((event: BlobEvent) => void) | null = null;
      onstop: (() => void) | null = null;
      constructor(_stream: MediaStream, options?: MediaRecorderOptions) {
        recorderOptions = options;
      }
      start() {
        this.state = "recording";
      }
      stop() {
        this.state = "inactive";
      }
    }
    vi.stubGlobal("MediaRecorder", TestMediaRecorder);

    const { result } = renderHook(() => useVoiceRecorder());
    await act(async () => {
      await result.current.start();
    });

    expect(getUserMedia).toHaveBeenCalledWith({
      audio: {
        channelCount: { ideal: 1 },
        sampleRate: { ideal: 48000 },
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    expect(recorderOptions).toMatchObject({
      mimeType: "audio/webm;codecs=opus",
      audioBitsPerSecond: 128_000,
    });
  });
});
