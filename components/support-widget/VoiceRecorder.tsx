import { useEffect, useRef, useState } from "react";
import { Loader2, Mic, Send, Square, Trash2 } from "lucide-react";
import styles from "./SupportWidget.module.css";

const MAX_RECORDING_MS = 60_000;
const MAX_AUDIO_BYTES = 10 * 1024 * 1024;

interface Props {
  disabled: boolean;
  onSend: (audio: Blob, clientMessageId: string) => Promise<boolean>;
}

export function VoiceRecorder({ disabled, onSend }: Props) {
  const [phase, setPhase] = useState<"idle" | "recording" | "ready" | "sending">("idle");
  const [elapsed, setElapsed] = useState(0);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const audio = useRef<Blob | null>(null);
  const clientId = useRef<string | null>(null);
  const preview = useRef<string | null>(null);
  const startedAt = useRef(0);
  const unmounted = useRef(false);

  useEffect(() => {
    unmounted.current = false;
    return () => {
      unmounted.current = true;
      if (recorder.current?.state === "recording") recorder.current.stop();
      stream.current?.getTracks().forEach((track) => track.stop());
      if (preview.current) URL.revokeObjectURL(preview.current);
    };
  }, []);

  useEffect(() => {
    if (phase !== "recording") return;
    const timer = window.setInterval(() => {
      const duration = Date.now() - startedAt.current;
      setElapsed(Math.floor(duration / 1000));
      if (duration >= MAX_RECORDING_MS && recorder.current?.state === "recording") recorder.current.stop();
    }, 250);
    return () => window.clearInterval(timer);
  }, [phase]);

  const clear = () => {
    if (preview.current) URL.revokeObjectURL(preview.current);
    preview.current = null;
    audio.current = null;
    clientId.current = null;
    setPreviewUrl(null);
    setPhase("idle");
    setElapsed(0);
    setError(null);
  };

  const start = async () => {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError("This browser cannot record voice messages.");
      return;
    }
    try {
      const microphone = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (unmounted.current) { microphone.getTracks().forEach((track) => track.stop()); return; }
      stream.current = microphone;
      const mimeType = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus"]
        .find((type) => MediaRecorder.isTypeSupported(type));
      const recording = new MediaRecorder(microphone, mimeType ? { mimeType } : undefined);
      const chunks: BlobPart[] = [];
      let failed = false;
      recording.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
      recording.onstop = () => {
        microphone.getTracks().forEach((track) => track.stop());
        stream.current = null;
        recorder.current = null;
        if (unmounted.current) return;
        if (failed) { setPhase("idle"); return; }
        const result = new Blob(chunks, { type: recording.mimeType || mimeType || "audio/webm" });
        if (!result.size || result.size > MAX_AUDIO_BYTES) {
          setError(result.size ? "Voice messages must be under 10 MB." : "No audio was recorded.");
          setPhase("idle");
          return;
        }
        audio.current = result;
        clientId.current = crypto.randomUUID();
        preview.current = URL.createObjectURL(result);
        setPreviewUrl(preview.current);
        setPhase("ready");
      };
      recording.onerror = () => {
        failed = true;
        setError("Recording failed. Please try again.");
        if (recording.state === "recording") recording.stop();
      };
      recorder.current = recording;
      startedAt.current = Date.now();
      setElapsed(0);
      recording.start();
      setPhase("recording");
    } catch {
      stream.current?.getTracks().forEach((track) => track.stop());
      stream.current = null;
      setError("Microphone access was denied or unavailable.");
    }
  };

  const send = async () => {
    if (!audio.current || !clientId.current || phase !== "ready") return;
    setPhase("sending");
    setError(null);
    try {
      if (await onSend(audio.current, clientId.current)) clear();
      else { setPhase("ready"); setError("Voice message not sent. Try again."); }
    } catch {
      setPhase("ready");
      setError("Voice message not sent. Try again.");
    }
  };

  return <div className={`${styles.voiceRecorder} ${phase !== "idle" ? styles.voiceRecorderActive : ""}`}>
    {phase === "idle" && <button type="button" className={styles.voiceButton} onClick={() => void start()} disabled={disabled} aria-label="Record voice message" title="Record voice message"><Mic size={19} /></button>}
    {phase === "recording" && <><span className={styles.voiceStatus}>Recording {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, "0")}</span><button type="button" className={styles.voiceButton} onClick={() => recorder.current?.stop()} aria-label="Stop recording"><Square size={16} /></button></>}
    {(phase === "ready" || phase === "sending") && previewUrl && <><audio src={previewUrl} controls preload="metadata" aria-label="Voice message preview" className={styles.voicePreview} /><button type="button" className={styles.voiceButton} onClick={() => void send()} disabled={disabled || phase === "sending"} aria-label="Send voice message">{phase === "sending" ? <Loader2 size={17} /> : <Send size={17} />}</button><button type="button" className={styles.voiceButton} onClick={clear} disabled={phase === "sending"} aria-label="Discard voice message"><Trash2 size={17} /></button></>}
    {error && <span className={styles.voiceError} role="alert">{error}</span>}
  </div>;
}
