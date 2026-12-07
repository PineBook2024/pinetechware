import React, { useEffect, useState } from "react";
import { LoaderCircle, Mic, MicOff, Phone, PhoneCall, PhoneOff, X } from "lucide-react";
import type { CallQualityLevel, IncomingCall, VisitorCallPhase } from "@/lib/support/types";
import styles from "./SupportWidget.module.css";

interface Props {
  call: IncomingCall;
  busy: boolean;
  phase: VisitorCallPhase;
  error: string | null;
  muted: boolean;
  playbackBlocked: boolean;
  quality: CallQualityLevel;
  speakerDevices: MediaDeviceInfo[];
  selectedSpeakerId: string;
  onAccept: (recordingConsent: boolean) => void;
  onReject: () => void;
  onEnd: () => void;
  onToggleMute: () => void;
  onResumeAudio: () => void;
  onSelectSpeaker: (deviceId: string) => void;
  bindRemoteAudio: (node: HTMLAudioElement | null) => void;
}

export function IncomingCallDialog({ call, busy, phase, error, muted, playbackBlocked, quality, speakerDevices, selectedSpeakerId, onAccept, onReject, onEnd, onToggleMute, onResumeAudio, onSelectSpeaker, bindRemoteAudio }: Props) {
  const [seconds, setSeconds] = useState(call.timeout_seconds ?? 30);
  const [duration, setDuration] = useState(0);
  const isRinging = phase === "ringing";
  const isOutgoing = call.direction === "visitor_to_agent";
  const department = typeof call.department === "string" ? call.department : call.department?.name;

  useEffect(() => {
    setSeconds(call.timeout_seconds ?? 30);
  }, [call.call_uuid, call.timeout_seconds]);

  useEffect(() => {
    if (!isRinging || seconds <= 0) return;
    const timer = window.setTimeout(() => setSeconds((value) => Math.max(0, value - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [isRinging, seconds]);

  useEffect(() => { if (isRinging && seconds === 0) onReject(); }, [isRinging, onReject, seconds]);

  useEffect(() => isRinging && !isOutgoing ? startRingtone() : undefined, [isRinging, isOutgoing, call.call_uuid]);

  useEffect(() => {
    if (phase !== "connected") { setDuration(0); return; }
    const timer = window.setInterval(() => setDuration((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [phase, call.call_uuid]);

  return <>
    <audio ref={bindRemoteAudio} autoPlay playsInline className={styles.remoteAudio} />
    {isRinging ? (
    <div className={styles.callOverlay}>
      <div className={`${styles.call} ${styles.ringingCall}`} role="dialog" aria-modal="true" aria-labelledby="support-call-title">
        <button type="button" className={styles.callClose} onClick={onReject} disabled={busy} aria-label={isOutgoing ? "Cancel call" : "Decline incoming call"}><X aria-hidden="true" /></button>
        <div className={`${styles.callIconWrap} ${styles.ringingIcon}`}><Phone aria-hidden="true" /></div>
        <span className={styles.callEyebrow}>{isOutgoing ? "Outgoing call" : "Incoming call"}</span>
        <h3 id="support-call-title">{isOutgoing ? "Calling an agent" : "Call ringing"}</h3>
        <p>{isOutgoing ? `Waiting for ${call.agent_name || "an agent"} to answer.` : `${call.agent_name || "A support agent"} is calling${department ? ` from ${department}` : ""}. Accept to start the call.`}</p>
        <span className={styles.callTimer}>00:{String(seconds).padStart(2, "0")} remaining</span>
        {call.recording_requested && !isOutgoing && (
          <p className={styles.consent} role="note">
            This call will be recorded for transcription and support quality. By accepting, you consent to the recording.
          </p>
        )}
        {error && <div className={styles.callError} role="alert">{error}</div>}
        <div className={`${styles.callActions} ${styles.ringingActions}`}>
          <button type="button" onClick={onReject} disabled={busy} className={styles.reject} aria-label={isOutgoing ? "Cancel call" : "Decline call"}>
            <span className={styles.callActionIcon}><PhoneOff aria-hidden="true" /></span>
            <span className={styles.callActionLabel}>{isOutgoing ? "Cancel" : "Decline"}</span>
          </button>
          {!isOutgoing && (
          <button type="button" onClick={() => onAccept(Boolean(call.recording_requested))} disabled={busy || seconds === 0} className={styles.accept} aria-label={call.recording_requested ? "Accept recorded call" : "Accept call"}>
            <span className={styles.callActionIcon}><Phone aria-hidden="true" /></span>
            <span className={styles.callActionLabel}>Accept</span>
          </button>
          )}
        </div>
      </div>
    </div>
    ) : (
    <div className={styles.call} role="dialog" aria-modal="true" aria-labelledby="support-call-title">
      <div className={`${styles.callIconWrap} ${phase === "connected" ? styles.callConnected : ""}`}>
        {phase === "accepting" || phase === "connecting" || phase === "reconnecting" || phase === "ending" ? <LoaderCircle className={styles.callSpinner} aria-hidden="true" /> : phase === "connected" ? <PhoneCall aria-hidden="true" /> : <Phone className={styles.callIcon} aria-hidden="true" />}
      </div>
      <h3 id="support-call-title">{phase === "connected" ? "Voice call connected" : phase === "accepting" ? "Accepting your call…" : phase === "connecting" ? "Connecting your call…" : phase === "reconnecting" ? "Restoring voice connection…" : phase === "ending" ? "Ending call…" : "Incoming support call"}</h3>
      <p>{phase === "connected" ? `Speaking with ${call.agent_name || "Support"}` : phase === "reconnecting" ? "Restoring the audio path…" : phase === "error" ? "The audio path was not established." : "Setting up secure audio…"}</p>
      {isRinging && <span className={styles.callTimer}>00:{String(seconds).padStart(2, "0")}</span>}
      {phase === "connected" && <div className={styles.callStatus}><span>{formatDuration(duration)}</span><span className={`${styles.quality} ${styles[`quality${capitalize(quality)}`]}`}>{quality === "unknown" ? "Checking quality" : `${capitalize(quality)} quality`}</span></div>}
      {call.recording_requested && isRinging && (
        <p className={styles.consent} role="note">
          This call will be recorded for transcription and support quality. By accepting, you consent to the recording.
        </p>
      )}
      {error && <div className={styles.callError} role="alert">{error}</div>}
      {playbackBlocked && <button type="button" onClick={onResumeAudio} className={styles.audioEnable}>Tap to hear agent</button>}
      {!isRinging && speakerDevices.length > 0 && supportsSpeakerSelection() && (
        <label className={styles.speaker}>Speaker<select value={selectedSpeakerId} onChange={(event) => onSelectSpeaker(event.target.value)}><option value="">System default</option>{speakerDevices.map((device, index) => <option key={device.deviceId} value={device.deviceId}>{device.label || `Speaker ${index + 1}`}</option>)}</select></label>
      )}
      {isOutgoing && phase === "accepted" ? (
        <div className={styles.callActions}>
          <button type="button" onClick={() => onAccept(Boolean(call.recording_requested))} disabled={busy} className={styles.accept}><Phone size={17} /> Join call</button>
          <button type="button" onClick={onEnd} disabled={busy} className={styles.reject}><PhoneOff size={17} /> End call</button>
        </div>
      ) : isRinging ? (
        <div className={styles.callActions}>
          <button type="button" onClick={() => onAccept(Boolean(call.recording_requested))} disabled={busy || seconds === 0} className={styles.accept}><Phone size={17} />{call.recording_requested ? "Accept recorded call" : "Accept"}</button>
          <button type="button" onClick={onReject} disabled={busy} className={styles.reject}><PhoneOff size={17} /> Decline</button>
        </div>
      ) : (
        <div className={styles.callActions}>
          <button type="button" onClick={onToggleMute} disabled={busy} className={styles.mute}>{muted ? <MicOff size={17} /> : <Mic size={17} />}{muted ? "Unmute" : "Mute"}</button>
          <button type="button" onClick={onEnd} disabled={busy} className={styles.reject}><PhoneOff size={17} /> End call</button>
        </div>
      )}
    </div>
    )}
  </>;
}

function formatDuration(totalSeconds: number) {
  return `${String(Math.floor(totalSeconds / 60)).padStart(2, "0")}:${String(totalSeconds % 60).padStart(2, "0")}`;
}

function capitalize(value: string) { return `${value.charAt(0).toUpperCase()}${value.slice(1)}`; }
function supportsSpeakerSelection() { return typeof HTMLMediaElement !== "undefined" && "setSinkId" in HTMLMediaElement.prototype; }

function startRingtone() {
  if (typeof window === "undefined" || typeof window.AudioContext === "undefined") return undefined;
  try {
    const context = new window.AudioContext();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = 440;
    gain.gain.value = 0.025;
    oscillator.connect(gain); gain.connect(context.destination); oscillator.start();
    let audible = true;
    const pulse = window.setInterval(() => { audible = !audible; gain.gain.setValueAtTime(audible ? 0.025 : 0, context.currentTime); }, 650);
    void context.resume().catch(() => undefined);
    return () => { window.clearInterval(pulse); try { oscillator.stop(); } catch { /* already stopped */ } void context.close().catch(() => undefined); };
  } catch { return undefined; }
}
