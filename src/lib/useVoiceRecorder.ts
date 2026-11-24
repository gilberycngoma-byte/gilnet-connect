import { useCallback, useEffect, useRef, useState } from "react";

export type VoiceClip = { audio: string; duration: number; transcript: string };

type SR = {
  start: () => void;
  stop: () => void;
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
};

export function useVoiceRecorder() {
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [clip, setClip] = useState<VoiceClip | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rec = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const started = useRef(0);
  const cancelled = useRef(false);
  const timer = useRef<number | null>(null);
  const speech = useRef<SR | null>(null);
  const transcript = useRef("");
  const streamRef = useRef<MediaStream | null>(null);

  useEffect(
    () => () => {
      cancelled.current = true;
      if (timer.current) clearInterval(timer.current);
      try {
        speech.current?.stop();
      } catch {
        /* ignore */
      }
      if (rec.current?.state !== "inactive") rec.current?.stop();
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    },
    [],
  );

  const start = useCallback(async () => {
    setError(null);
    setClip(null);
    let stream: MediaStream | null = null;
    try {
      const acquiredStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: { ideal: 1 },
          sampleRate: { ideal: 48000 },
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      stream = acquiredStream;
      streamRef.current = acquiredStream;
      const mime = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm"].find((candidate) =>
        MediaRecorder.isTypeSupported(candidate),
      );
      const mr = new MediaRecorder(acquiredStream, {
        ...(mime ? { mimeType: mime } : {}),
        audioBitsPerSecond: 128_000,
      });
      chunks.current = [];
      cancelled.current = false;
      transcript.current = "";
      mr.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
      mr.onstop = () => {
        acquiredStream.getTracks().forEach((t) => t.stop());
        if (streamRef.current === acquiredStream) streamRef.current = null;
        const dur = Math.round((Date.now() - started.current) / 1000);
        if (cancelled.current || Date.now() - started.current < 1000) return;
        const blob = new Blob(chunks.current, {
          type: mr.mimeType || mime || chunks.current[0]?.type || "audio/webm",
        });
        if (blob.size === 0) {
          setError("The voice recording is empty. Please try again.");
          return;
        }
        const fr = new FileReader();
        fr.onload = () => {
          if (typeof fr.result === "string") {
            setClip({
              audio: fr.result,
              duration: Math.max(1, dur),
              transcript: transcript.current.trim(),
            });
          } else {
            setError("The voice recording could not be prepared. Please try again.");
          }
        };
        fr.onerror = () => setError("The voice recording could not be prepared. Please try again.");
        fr.readAsDataURL(blob);
      };
      rec.current = mr;
      started.current = Date.now();
      mr.start(250);
      setRecording(true);
      setSeconds(0);
      timer.current = window.setInterval(
        () => setSeconds(Math.floor((Date.now() - started.current) / 1000)),
        250,
      );

      const Ctor =
        (
          window as unknown as {
            SpeechRecognition?: new () => SR;
            webkitSpeechRecognition?: new () => SR;
          }
        ).SpeechRecognition ??
        (window as unknown as { webkitSpeechRecognition?: new () => SR }).webkitSpeechRecognition;
      if (Ctor) {
        const sr = new Ctor();
        sr.continuous = true;
        sr.interimResults = false;
        sr.lang = "en-US";
        sr.onresult = (e) => {
          transcript.current = Array.from(e.results)
            .map((r) => r[0]?.transcript ?? "")
            .join(" ");
        };
        try {
          sr.start();
          speech.current = sr;
        } catch {
          /* ignore */
        }
      }
    } catch {
      stream?.getTracks().forEach((track) => track.stop());
      if (streamRef.current === stream) streamRef.current = null;
      setError("Microphone not available. Please allow microphone access.");
    }
  }, []);

  const stop = useCallback((cancel = false) => {
    cancelled.current = cancel;
    if (timer.current) clearInterval(timer.current);
    try {
      speech.current?.stop();
    } catch {
      /* ignore */
    }
    // give speech recognition a moment to deliver the final result
    setTimeout(() => {
      if (rec.current && rec.current.state !== "inactive") rec.current.stop();
    }, 300);
    setRecording(false);
  }, []);

  return { recording, seconds, clip, setClip, error, start, stop };
}

export const fmtDur = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
