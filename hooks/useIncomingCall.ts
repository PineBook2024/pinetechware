import { useCallback, useEffect, useRef, useState } from "react";
import { SupportApiError, type SupportApi } from "@/lib/support/api";
import type { AcceptedCall, CallQualityLevel, CallSignalEvent, CallSignalType, IncomingCall, VisitorCallPhase } from "@/lib/support/types";

interface QualityMetrics {
  rtt_ms?: number;
  jitter_ms?: number;
  packet_loss_percent?: number;
  available_outgoing_bitrate_kbps?: number;
  route: "direct" | "stun" | "turn" | "unknown";
  protocol: "udp" | "tcp" | "tls" | "unknown";
  ice_restart_count: number;
}

// Accept is a state-changing request and the local Laravel development server
// can legitimately take several seconds while other widget/portal polling
// requests are in flight.  A short timeout is dangerous here: the browser can
// abandon the response after the backend has committed the call, leaving the
// visitor in an error state while the agent still renders the stale ringing
// state. Keep each idempotent attempt long enough to receive the committed
// response; the retry below still recovers a genuinely lost response.
const CALL_ACCEPT_TIMEOUT_MS = 15_000;
const CALL_SIGNAL_TIMEOUT_MS = 10_000;

export function useIncomingCall(api: SupportApi | null, sessionUuid: string | null, enabled: boolean) {
  const [incomingCall, setIncomingCall] = useState<IncomingCall | null>(null);
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState<VisitorCallPhase>("ringing");
  const [error, setError] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const [playbackBlocked, setPlaybackBlocked] = useState(false);
  const [quality, setQuality] = useState<CallQualityLevel>("unknown");
  const [speakerDevices, setSpeakerDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedSpeakerId, setSelectedSpeakerId] = useState("");
  const incomingCallRef = useRef<IncomingCall | null>(null);
  const phaseRef = useRef<VisitorCallPhase>("ringing");
  const peerRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const preparedMicrophoneRef = useRef<MediaStream | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const activeCallUuidRef = useRef<string | null>(null);
  const queuedSignalsRef = useRef<CallSignalEvent[]>([]);
  const seenSignalIdsRef = useRef(new Set<number>());
  const queuedCandidatesRef = useRef<RTCIceCandidateInit[]>([]);
  const pendingLocalCandidatesRef = useRef<RTCIceCandidateInit[]>([]);
  const answerPublishedRef = useRef(false);
  const sendingLocalCandidatesRef = useRef(false);
  const candidateRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const negotiationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const connectionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recoveryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const qualityTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const handledOffersRef = useRef(new Set<string>());
  const offerQueueRef = useRef<Promise<void>>(Promise.resolve());
  const latestOfferGenerationRef = useRef(0);
  const handledRingingCallsRef = useRef(new Set<string>());
  const callActionRef = useRef<"accepting" | "rejecting" | null>(null);
  const iceRestartCountRef = useRef(0);
  const disposedRef = useRef(false);
  const preserveFailureRef = useRef(false);
  const requestRecoveryRef = useRef<() => void>(() => undefined);
  const negotiationRef = useRef({ offerReceived: false, answerSent: false, localCandidates: 0, remoteCandidates: 0 });
  incomingCallRef.current = incomingCall;
  phaseRef.current = phase;

  const cleanupMedia = useCallback(() => {
    const peer = peerRef.current;
    if (peer) {
      peer.onicecandidate = null;
      peer.ontrack = null;
      peer.onconnectionstatechange = null;
      peer.oniceconnectionstatechange = null;
      peer.onicegatheringstatechange = null;
      peer.onsignalingstatechange = null;
      peer.close();
    }
    peerRef.current = null;
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
    preparedMicrophoneRef.current?.getTracks().forEach((track) => track.stop());
    preparedMicrophoneRef.current = null;
    remoteStreamRef.current?.getTracks().forEach((track) => track.stop());
    localStreamRef.current = null;
    remoteStreamRef.current = null;
    if (remoteAudioRef.current) remoteAudioRef.current.srcObject = null;
    queuedSignalsRef.current = [];
    seenSignalIdsRef.current.clear();
    queuedCandidatesRef.current = [];
    pendingLocalCandidatesRef.current = [];
    answerPublishedRef.current = false;
    sendingLocalCandidatesRef.current = false;
    if (candidateRetryTimerRef.current) clearTimeout(candidateRetryTimerRef.current);
    candidateRetryTimerRef.current = null;
    if (negotiationTimerRef.current) clearTimeout(negotiationTimerRef.current);
    negotiationTimerRef.current = null;
    if (connectionTimerRef.current) clearTimeout(connectionTimerRef.current);
    connectionTimerRef.current = null;
    if (recoveryTimerRef.current) clearTimeout(recoveryTimerRef.current);
    recoveryTimerRef.current = null;
    if (qualityTimerRef.current) clearInterval(qualityTimerRef.current);
    qualityTimerRef.current = null;
    activeCallUuidRef.current = null;
    negotiationRef.current = { offerReceived: false, answerSent: false, localCandidates: 0, remoteCandidates: 0 };
    handledOffersRef.current.clear();
    offerQueueRef.current = Promise.resolve();
    latestOfferGenerationRef.current = 0;
    iceRestartCountRef.current = 0;
    requestRecoveryRef.current = () => undefined;
    setMuted(false);
    setPlaybackBlocked(false);
    setQuality("unknown");
  }, []);

  const receiveIncomingCall = useCallback((call: IncomingCall | null) => {
    if (!call) {
      cleanupMedia();
      if (preserveFailureRef.current) return;
      setIncomingCall(null);
      setError(null);
      setPhase("ended");
      return;
    }
    // Realtime delivery and /calls/current reconciliation can repeat the ringing
    // payload while accept/reject is still being processed by the backend. Never
    // let that stale payload reopen the modal or move a connecting call backwards.
    if (handledRingingCallsRef.current.has(call.call_uuid)) return;
    if (call.call_uuid === incomingCallRef.current?.call_uuid && phaseRef.current === "ringing") return;
    if (call.call_uuid === activeCallUuidRef.current && peerRef.current) return;
    setIncomingCall(call);
    preserveFailureRef.current = false;
    activeCallUuidRef.current = call.call_uuid;
    setError(null);
    setPhase("ringing");
  }, [cleanupMedia]);

  const refresh = useCallback(async () => {
    if (!api || !sessionUuid || !enabled) return;
    let call: IncomingCall | null;
    try {
      call = await api.request<IncomingCall | null>(`/api/calls/current?session_uuid=${encodeURIComponent(sessionUuid)}`, { retries: 0 });
    } catch {
      return;
    }
    if (call?.status === "ringing") receiveIncomingCall(call);
    else if (!call && incomingCallRef.current?.direction !== "visitor_to_agent" && incomingCallRef.current && phaseRef.current === "ringing" && !callActionRef.current) receiveIncomingCall(null);
    if (!incomingCallRef.current) {
      try {
        const outgoing = await api.request<IncomingCall | null>(`/api/calls/outgoing?session_uuid=${encodeURIComponent(sessionUuid)}`, { retries: 0 });
        if (outgoing && ["ringing", "active"].includes(outgoing.status ?? "")) {
          receiveIncomingCall({ ...outgoing, timeout_seconds: 45 });
        }
      } catch { /* An incoming call can still arrive through Reverb. */ }
    }
  }, [api, enabled, receiveIncomingCall, sessionUuid]);

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    if (!api || !sessionUuid || !enabled || !["ringing", "ended", "rejected", "error"].includes(phase)) return;
    // Reverb delivers incoming calls immediately. This narrow fallback also
    // catches a second call if its event is missed after ending the first one.
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [api, enabled, phase, refresh, sessionUuid]);

  useEffect(() => {
    if (!enabled) return;
    const recover = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", recover);
    window.addEventListener("online", recover);
    window.addEventListener("focus", recover);
    return () => {
      document.removeEventListener("visibilitychange", recover);
      window.removeEventListener("online", recover);
      window.removeEventListener("focus", recover);
    };
  }, [enabled, refresh]);

  const reject = useCallback(async () => {
    if (!api || !sessionUuid || !incomingCall || busy || callActionRef.current) return;
    const rejectedCall = incomingCall;
    callActionRef.current = "rejecting";
    handledRingingCallsRef.current.add(rejectedCall.call_uuid);
    setBusy(true);
    // Declining is optimistic: dismiss locally before waiting on a slow network.
    // Repeated ringing events for this UUID are ignored by receiveIncomingCall.
    receiveIncomingCall(null);
    setPhase("rejected");
    try {
      await api.request(`/api/calls/${encodeURIComponent(rejectedCall.call_uuid)}/reject`, { method: "POST", body: { session_uuid: sessionUuid }, retries: 0 });
    } catch {
      callDebug("reject_failed", rejectedCall.call_uuid);
    } finally {
      callActionRef.current = null;
      setBusy(false);
    }
  }, [api, busy, incomingCall, receiveIncomingCall, sessionUuid]);

  const sendSignal = useCallback(async (callUuid: string, type: CallSignalType, payload: Record<string, unknown>) => {
    if (!api || !sessionUuid) return;
    await api.request(`/api/calls/${encodeURIComponent(callUuid)}/signal`, {
      method: "POST",
      body: { session_uuid: sessionUuid, type, payload },
      retries: 1,
      timeoutMs: CALL_SIGNAL_TIMEOUT_MS,
    });
    callDebug("signal_sent", callUuid, { type });
  }, [api, sessionUuid]);

  const flushLocalCandidates = useCallback((callUuid: string) => {
    if (!answerPublishedRef.current || sendingLocalCandidatesRef.current || candidateRetryTimerRef.current) return;
    sendingLocalCandidatesRef.current = true;
    let retryNeeded = false;
    void (async () => {
      while (answerPublishedRef.current && activeCallUuidRef.current === callUuid && pendingLocalCandidatesRef.current.length) {
        const candidate = pendingLocalCandidatesRef.current[0];
        await sendSignal(callUuid, "candidate", candidate as Record<string, unknown>);
        // An ICE restart may have replaced the queue while this POST was in flight.
        if (pendingLocalCandidatesRef.current[0] === candidate) pendingLocalCandidatesRef.current.shift();
      }
    })().catch(() => {
      // A busy API can time out after accepting a POST. Keep the candidate and
      // retry it instead of silently leaving the other peer with no ICE route.
      retryNeeded = true;
      if (activeCallUuidRef.current === callUuid) {
        candidateRetryTimerRef.current = setTimeout(() => {
          candidateRetryTimerRef.current = null;
          flushLocalCandidates(callUuid);
        }, 1_000);
      }
    })
      .finally(() => {
        sendingLocalCandidatesRef.current = false;
        if (!retryNeeded && answerPublishedRef.current && pendingLocalCandidatesRef.current.length) flushLocalCandidates(callUuid);
      });
  }, [sendSignal]);

  const sendEvent = useCallback(async (callUuid: string, eventType: "muted" | "unmuted" | "failed" | "quality", details: { reason?: string; metrics?: QualityMetrics } = {}) => {
    if (!api || !sessionUuid) return;
    await api.request(`/api/calls/${encodeURIComponent(callUuid)}/events`, {
      method: "POST", body: { session_uuid: sessionUuid, event_type: eventType, ...details }, retries: 0,
    });
  }, [api, sessionUuid]);

  const applySignal = useCallback(async (signal: CallSignalEvent) => {
    if (signal.from !== "agent" || signal.call_uuid !== activeCallUuidRef.current || disposedRef.current) return;
    callDebug("signal_received", signal.call_uuid, { type: signal.type });
    if (signal.type === "bye") {
      receiveIncomingCall(null);
      return;
    }
    const peer = peerRef.current;
    if (!peer) { queuedSignalsRef.current.push(signal); return; }
    if (signal.type === "candidate" || signal.type === "ice_candidate") {
      const nestedCandidate = signal.payload.candidate;
      const raw = (nestedCandidate && typeof nestedCandidate === "object" ? nestedCandidate : signal.payload) as RTCIceCandidateInit;
      if (!raw?.candidate) return;
      negotiationRef.current.remoteCandidates += 1;
      if (!peer.remoteDescription) {
        queuedCandidatesRef.current.push(raw);
        callDebug("candidate_queued", signal.call_uuid, { side: "visitor" });
      } else await addCandidate(peer, raw, signal.call_uuid);
      return;
    }
    const nestedDescription = signal.payload.description;
    const hasRemoteDescription = typeof signal.payload.sdp === "string" || (nestedDescription !== null && typeof nestedDescription === "object" && typeof (nestedDescription as Record<string, unknown>).sdp === "string");
    if (signal.type === "offer" || (signal.type === "renegotiate" && hasRemoteDescription)) {
      const descriptionPayload = nestedDescription && typeof nestedDescription === "object" ? nestedDescription as Record<string, unknown> : signal.payload;
      const description = normalizeDescription({ type: "offer", sdp: String(descriptionPayload.sdp ?? "") });
      if (!description.sdp) return;
      const negotiationId = typeof signal.payload.negotiation_id === "string" && signal.payload.negotiation_id
        ? signal.payload.negotiation_id
        : null;
      const rawGeneration = signal.payload.negotiation_generation;
      const generation = typeof rawGeneration === "number" && Number.isInteger(rawGeneration) && rawGeneration > 0 ? rawGeneration : null;
      if (!negotiationId || generation === null) {
        callDebug("offer_metadata_missing", signal.call_uuid);
        setPhase("reconnecting");
        setError("The agent sent an incomplete WebRTC offer. Requesting a fresh offer…");
        await Promise.allSettled([
          sendSignal(signal.call_uuid, "restart_requested", { reason: "offer_metadata_missing" }),
          sendSignal(signal.call_uuid, "ready", {}),
        ]);
        return;
      }
      const task = offerQueueRef.current.then(async () => {
        const currentPeer = peerRef.current;
        if (!currentPeer || currentPeer !== peer || disposedRef.current || signal.call_uuid !== activeCallUuidRef.current) return;
        if (handledOffersRef.current.has(negotiationId)) {
          callDebug("duplicate_offer_ignored", signal.call_uuid, { negotiationId });
          return;
        }
        if (generation <= latestOfferGenerationRef.current) {
          callDebug("stale_offer_ignored", signal.call_uuid, { generation, latestGeneration: latestOfferGenerationRef.current });
          return;
        }
        handledOffersRef.current.add(negotiationId);
        answerPublishedRef.current = false;
        pendingLocalCandidatesRef.current = [];
        if (currentPeer.signalingState !== "stable") {
          try {
            if (currentPeer.signalingState === "have-remote-offer") await currentPeer.setRemoteDescription({ type: "rollback" });
            else await currentPeer.setLocalDescription({ type: "rollback" });
          }
          catch (rollbackError) {
            callDebug("offer_rollback_unsupported", signal.call_uuid, { name: rollbackError instanceof Error ? rollbackError.name : "unknown" });
            if ((currentPeer.signalingState as RTCSignalingState) !== "stable") throw rollbackError;
          }
        }
        await currentPeer.setRemoteDescription(description);
        // An earlier no-offer watchdog must not launch another ICE restart while
        // this offer is being answered (or while its answer POST is queued).
        if (recoveryTimerRef.current) clearTimeout(recoveryTimerRef.current);
        recoveryTimerRef.current = null;
        if (connectionTimerRef.current) clearTimeout(connectionTimerRef.current);
        connectionTimerRef.current = null;
        latestOfferGenerationRef.current = generation;
        negotiationRef.current.offerReceived = true;
        callDebug("remote_offer_set", signal.call_uuid, { signalingState: currentPeer.signalingState, negotiationId, generation });
        for (const candidate of queuedCandidatesRef.current.splice(0)) await addCandidate(currentPeer, candidate, signal.call_uuid);
        const answer = tuneOpusForVoice(await currentPeer.createAnswer());
        await currentPeer.setLocalDescription(answer);
        callDebug("local_answer_set", signal.call_uuid, { signalingState: currentPeer.signalingState, negotiationId, generation });
        const answerPayload = {
          type: currentPeer.localDescription?.type ?? answer.type,
          sdp: currentPeer.localDescription?.sdp ?? answer.sdp ?? "",
          negotiation_id: negotiationId,
          negotiation_generation: generation,
        };
        // Once setLocalDescription succeeds, the answer exists and sending it is
        // idempotent because the agent de-duplicates by negotiation_id. Retry an
        // uncertain network timeout once; either request may already have been
        // relayed by Reverb even when its HTTP response was lost.
        negotiationRef.current.answerSent = true;
        // Start the answer request before trickling candidates, but do not wait
        // for its HTTP response. A slow response can hold candidates for ten
        // seconds even after the backend has persisted the answer. The agent
        // already queues candidates that arrive before the remote description.
        const answerRequest = sendSignal(signal.call_uuid, "answer", answerPayload);
        answerPublishedRef.current = true;
        flushLocalCandidates(signal.call_uuid);
        try {
          await answerRequest;
        } catch (answerError) {
          if (!(answerError instanceof SupportApiError) || answerError.status !== 0) {
            negotiationRef.current.answerSent = false;
            answerPublishedRef.current = false;
            throw answerError;
          }
          callDebug("answer_delivery_uncertain", signal.call_uuid, { negotiationId, generation });
          try {
            await sendSignal(signal.call_uuid, "answer", answerPayload);
          } catch (retryError) {
            negotiationRef.current.answerSent = false;
            answerPublishedRef.current = false;
            throw retryError;
          }
        }
        if (recoveryTimerRef.current) clearTimeout(recoveryTimerRef.current);
        recoveryTimerRef.current = null;
        if (negotiationTimerRef.current) clearTimeout(negotiationTimerRef.current);
        negotiationTimerRef.current = null;
        if (connectionTimerRef.current) clearTimeout(connectionTimerRef.current);
        connectionTimerRef.current = setTimeout(() => {
          if (peerRef.current === currentPeer && currentPeer.connectionState !== "connected") requestRecoveryRef.current();
        }, 15_000);
        setError(null);
      });
      offerQueueRef.current = task.catch(() => undefined);
      try { await task; }
      catch (offerError) {
        if (negotiationId) handledOffersRef.current.delete(negotiationId);
        callDebug("offer_processing_failed", signal.call_uuid, { name: offerError instanceof Error ? offerError.name : "unknown" });
        setPhase("reconnecting");
        setError("The call offer could not be answered. Requesting a fresh offer…");
        await Promise.allSettled([
          sendSignal(signal.call_uuid, "restart_requested", { reason: "answer_not_sent" }),
          sendSignal(signal.call_uuid, "ready", {}),
        ]);
      }
      return;
    }
  }, [flushLocalCandidates, receiveIncomingCall, sendEvent, sendSignal]);

  const receiveSignal = useCallback(async (signal: CallSignalEvent) => {
    const signalId = Number(signal.signal_id);
    if (Number.isInteger(signalId) && signalId > 0) {
      if (seenSignalIdsRef.current.has(signalId)) return;
      seenSignalIdsRef.current.add(signalId);
    }
    await applySignal(signal);
  }, [applySignal]);

  const accept = useCallback(async (recordingConsent: boolean, realtimeReady = true) => {
    if (!api || !sessionUuid || !incomingCall || busy || callActionRef.current) return;
    if (!realtimeReady) {
      setError("The secure call channel is not connected yet. Please wait a moment and try again.");
      return;
    }
    if (incomingCall.recording_requested && !recordingConsent) {
      setError("Please consent to recording before accepting this call.");
      return;
    }
    callActionRef.current = "accepting";
    handledRingingCallsRef.current.add(incomingCall.call_uuid);
    setBusy(true);
    setError(null);
    setPhase("accepting");
    activeCallUuidRef.current = incomingCall.call_uuid;
    disposedRef.current = false;
    handledOffersRef.current.clear();
    seenSignalIdsRef.current.clear();
    offerQueueRef.current = Promise.resolve();
    latestOfferGenerationRef.current = 0;
    iceRestartCountRef.current = 0;
    negotiationRef.current = { offerReceived: false, answerSent: false, localCandidates: 0, remoteCandidates: 0 };
    // Start getUserMedia synchronously from the Accept click. This preserves
    // browser user activation and runs permission/device startup in parallel
    // with the backend accept request instead of adding both latencies.
    const microphonePromise = (async () => {
      if (typeof RTCPeerConnection === "undefined") throw new Error("webrtc-unavailable");
      if (window.isSecureContext === false) throw new Error("insecure-context");
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("media-unavailable");
      return preparedMicrophoneRef.current ?? getMicrophone();
    })().then(
      (stream) => ({ stream, error: null as unknown }),
      (error: unknown) => ({ stream: null, error }),
    );
    let failureStage: "accept" | "microphone" | "peer_setup" | "signaling" = "accept";
    const acceptStartedAt = performance.now();
    try {
      const outbound = incomingCall.direction === "visitor_to_agent";
      const acceptPath = outbound
        ? `/api/calls/${encodeURIComponent(incomingCall.call_uuid)}/media?session_uuid=${encodeURIComponent(sessionUuid)}`
        : `/api/calls/${encodeURIComponent(incomingCall.call_uuid)}/accept`;
      const acceptOptions = outbound
        ? { retries: 0, timeoutMs: CALL_ACCEPT_TIMEOUT_MS }
        : { method: "POST", body: { session_uuid: sessionUuid, recording_consent: recordingConsent }, retries: 0, timeoutMs: CALL_ACCEPT_TIMEOUT_MS };
      // The backend endpoint is idempotent. If the first response is lost while
      // the browser's realtime connection transitions, recover the already
      // accepted room instead of waiting for the 45-second ringing timeout.
      const acceptPromise = api.request<AcceptedCall>(acceptPath, acceptOptions).catch((acceptError: unknown) => {
        if (!(acceptError instanceof SupportApiError) || acceptError.status !== 0) throw acceptError;
        return api.request<AcceptedCall>(acceptPath, acceptOptions);
      });
      // Awaiting the backend first keeps a rejected/expired call authoritative,
      // while microphone startup has already been running in parallel.
      const accepted = await acceptPromise;
      callDebug("accept_succeeded", incomingCall.call_uuid, {
        durationMs: Math.round(performance.now() - acceptStartedAt),
        ...safeIceSummary(accepted.ice_servers || []),
      });
      setPhase("connecting");
      failureStage = "microphone";
      const microphone = await microphonePromise;
      if (microphone.error) throw microphone.error;
      const localStream = microphone.stream;
      localStreamRef.current = localStream;
      preparedMicrophoneRef.current = null;
      const localAudioTrack = localStream.getAudioTracks()[0];
      if (accepted.audio_profile && localAudioTrack && typeof localAudioTrack.applyConstraints === "function") {
        await localAudioTrack.applyConstraints(buildAudioConstraints(accepted.audio_profile) as MediaTrackConstraints).catch(() => undefined);
      }
      if (localAudioTrack && "contentHint" in localAudioTrack) localAudioTrack.contentHint = "speech";
      callDebug("microphone_acquired", incomingCall.call_uuid, safeTrackSettings(typeof localAudioTrack?.getSettings === "function" ? localAudioTrack.getSettings() : undefined));
      failureStage = "peer_setup";
      void refreshSpeakerDevices().then(setSpeakerDevices).catch(() => undefined);
      const remoteStream = new MediaStream();
      remoteStreamRef.current = remoteStream;
      if (remoteAudioRef.current) remoteAudioRef.current.srcObject = remoteStream;
      const peer = new RTCPeerConnection({
        iceServers: accepted.ice_servers || [],
        iceCandidatePoolSize: 4,
        bundlePolicy: "max-bundle",
        rtcpMuxPolicy: "require",
      });
      peerRef.current = peer;
      callDebug("peer_created", incomingCall.call_uuid, safeIceSummary(accepted.ice_servers || []));
      const audioSenders: RTCRtpSender[] = [];
      localStream.getTracks().forEach((track) => {
        const sender = peer.addTrack(track, localStream);
        if (track.kind === "audio") audioSenders.push(sender);
      });
      preferOpus(peer);
      await Promise.all(audioSenders.map(configureVoiceSender));
      peer.onicecandidate = (event) => {
        if (!event.candidate) return;
        negotiationRef.current.localCandidates += 1;
        callDebug("candidate_sent", incomingCall.call_uuid, { candidateType: candidateType(event.candidate.candidate) });
        // Send the answer first; ICE candidates queued before it otherwise
        // compete for the same API worker and can arrive out of order.
        pendingLocalCandidatesRef.current.push(event.candidate.toJSON());
        flushLocalCandidates(incomingCall.call_uuid);
      };
      peer.ontrack = (event) => {
        const tracks = event.streams[0]?.getTracks() ?? [event.track];
        tracks.forEach((track) => { if (!remoteStream.getTracks().some((current) => current.id === track.id)) remoteStream.addTrack(track); });
        if (remoteAudioRef.current) {
          remoteAudioRef.current.srcObject = remoteStream;
          void remoteAudioRef.current.play().then(() => setPlaybackBlocked(false)).catch(() => setPlaybackBlocked(true));
        }
      };
      const requestRecovery = () => {
        recoveryTimerRef.current = null;
        if (peerRef.current !== peer || peer.connectionState === "connected") return;
        // There is no ICE negotiation to restart before the first offer.
        // A delayed offer may already be in transit; restarting here races
        // its answer and creates an unnecessary new offer generation.
        if (!negotiationRef.current.offerReceived) {
          void sendSignal(incomingCall.call_uuid, "ready", {}).catch(() => undefined);
          recoveryTimerRef.current = setTimeout(requestRecovery, 8_000);
          return;
        }
        setPhase("reconnecting");
        if (iceRestartCountRef.current >= 3) {
          const reason = connectionFailureReason(negotiationRef.current, accepted.ice_servers || []);
          preserveFailureRef.current = true;
          setPhase("error");
          setError(connectionFailureMessage(negotiationRef.current, accepted.ice_servers || []));
          void sendEvent(incomingCall.call_uuid, "failed", { reason }).catch(() => undefined);
          cleanupMedia();
          return;
        }
        iceRestartCountRef.current += 1;
        callDebug("ice_restart_requested", incomingCall.call_uuid, { attempt: iceRestartCountRef.current });
        void Promise.allSettled([
          sendSignal(incomingCall.call_uuid, "restart_requested", { attempt: iceRestartCountRef.current }),
          sendSignal(incomingCall.call_uuid, "ready", {}),
        ]);
        recoveryTimerRef.current = setTimeout(requestRecovery, 8_000);
      };
      requestRecoveryRef.current = requestRecovery;
      const scheduleRecovery = (delayMs = 1_500) => {
        if (recoveryTimerRef.current) return;
        recoveryTimerRef.current = setTimeout(requestRecovery, delayMs);
      };
      peer.onconnectionstatechange = () => {
        callDebug("connection_state", incomingCall.call_uuid, { state: peer.connectionState });
        if (peer.connectionState === "connected") {
          if (recoveryTimerRef.current) clearTimeout(recoveryTimerRef.current);
          recoveryTimerRef.current = null;
          if (connectionTimerRef.current) clearTimeout(connectionTimerRef.current);
          connectionTimerRef.current = null;
          if (negotiationTimerRef.current) clearTimeout(negotiationTimerRef.current);
          negotiationTimerRef.current = null;
          setPhase("connected");
          setError(null);
          void logSelectedCandidatePair(peer, incomingCall.call_uuid);
          void collectQualityMetrics(peer, iceRestartCountRef.current).then((metrics) => {
            if (!metrics) return;
            setQuality(qualityLevel(metrics));
            void sendEvent(incomingCall.call_uuid, "quality", { metrics }).catch(() => undefined);
          });
          if (qualityTimerRef.current) clearInterval(qualityTimerRef.current);
          qualityTimerRef.current = setInterval(() => {
            void collectQualityMetrics(peer, iceRestartCountRef.current).then((metrics) => {
              if (!metrics || peerRef.current !== peer) return;
              setQuality(qualityLevel(metrics));
              void sendEvent(incomingCall.call_uuid, "quality", { metrics }).catch(() => undefined);
            });
          }, 5_000);
        }
        else if (peer.connectionState === "disconnected" || peer.connectionState === "failed") scheduleRecovery();
      };
      peer.oniceconnectionstatechange = () => {
        callDebug("ice_connection_state", incomingCall.call_uuid, { state: peer.iceConnectionState });
        if (peer.iceConnectionState === "disconnected" || peer.iceConnectionState === "failed") scheduleRecovery();
      };
      peer.onicegatheringstatechange = () => callDebug("ice_gathering_state", incomingCall.call_uuid, { state: peer.iceGatheringState });
      peer.onsignalingstatechange = () => callDebug("signaling_state", incomingCall.call_uuid, { state: peer.signalingState });
      // The accept event can reach the agent before this browser has finished requesting
      // microphone permission. Re-announcing readiness closes that race without making the
      // visitor an offerer (the agent portal is the protocol's offerer).
      failureStage = "signaling";
      // `ready` is a recovery hint, not a prerequisite for keeping the accepted
      // peer alive. The agent also observes call_accepted and polls active call
      // state. A temporarily busy API must not tear down the visitor peer after
      // the backend has already committed acceptance (the backend demo follows
      // this same fire-and-forget behavior).
      void sendSignal(incomingCall.call_uuid, "ready", {}).catch((readyError) => {
        callDebug("ready_signal_delayed", incomingCall.call_uuid, {
          name: readyError instanceof Error ? readyError.name : "unknown",
        });
      });
      for (const signal of queuedSignalsRef.current.splice(0)) await applySignal(signal);
      // The agent also sees the accepted call in its status poll. Repeating
      // `ready` every 500 ms starves the actual SDP offer on the local API.
      // Send only one reminder if no offer arrives after four seconds.
      negotiationTimerRef.current = setTimeout(() => {
        negotiationTimerRef.current = null;
        if (peerRef.current === peer && !peer.remoteDescription) {
          void sendSignal(incomingCall.call_uuid, "ready", {}).catch(() => undefined);
        }
      }, 4_000);
      connectionTimerRef.current = setTimeout(() => {
        if (peerRef.current === peer && peer.connectionState !== "connected") {
          // A peer can remain `new`/`connecting` without emitting a failed
          // state. Ask for the first offer again, or recover the established
          // negotiation once its deadline expires.
          requestRecovery();
        }
      }, 15_000);
    } catch (callError) {
      void microphonePromise.then(({ stream }) => {
        if (stream && stream !== localStreamRef.current) stream.getTracks().forEach((track) => track.stop());
      }).catch(() => undefined);
      setPhase("error");
      const failure = callSetupFailure(callError, failureStage);
      setError(failure.message);
      preserveFailureRef.current = true;
      callDebug("setup_failed", incomingCall.call_uuid, {
        durationMs: Math.round(performance.now() - acceptStartedAt),
        stage: failureStage,
        reason: failure.reason,
        ...(callError instanceof SupportApiError ? { httpStatus: callError.status } : {}),
      });
      // A timed-out Accept may already have committed server-side. Posting a
      // `failed` event would incorrectly terminate that active call.
      if (!(failureStage === "accept" && callError instanceof SupportApiError && callError.status === 0)) {
        await sendEvent(incomingCall.call_uuid, "failed", { reason: failure.reason }).catch(() => undefined);
      }
      cleanupMedia();
    } finally {
      callActionRef.current = null;
      setBusy(false);
    }
  }, [api, applySignal, busy, cleanupMedia, flushLocalCandidates, incomingCall, sendEvent, sendSignal, sessionUuid]);

  const startOutgoingCall = useCallback(async (recordingConsent: boolean) => {
    if (!api || !sessionUuid || !enabled || incomingCallRef.current || busy) return;
    setBusy(true);
    setError(null);
    try {
      // A click grants microphone permission before the agent answers.
      const stream = await getMicrophone();
      preparedMicrophoneRef.current = stream;
      const requested = await api.request<IncomingCall>("/api/calls/request", {
        method: "POST",
        body: { session_uuid: sessionUuid, timeout_seconds: 45, recording_consent: recordingConsent },
        retries: 0,
        timeoutMs: CALL_ACCEPT_TIMEOUT_MS,
      });
      receiveIncomingCall({ ...requested, direction: "visitor_to_agent", timeout_seconds: 45 });
    } catch (cause) {
      preparedMicrophoneRef.current?.getTracks().forEach((track) => track.stop());
      preparedMicrophoneRef.current = null;
      setError(cause instanceof Error ? cause.message : "Could not start a call.");
    } finally {
      setBusy(false);
    }
  }, [api, busy, enabled, receiveIncomingCall, sessionUuid]);

  useEffect(() => {
    if (!api || !sessionUuid || incomingCall?.direction !== "visitor_to_agent" || phase !== "ringing") return;
    let cancelled = false;
    let checking = false;
    const check = async () => {
      if (checking || cancelled) return;
      checking = true;
      try {
        const state = await api.request<IncomingCall | null>(`/api/calls/outgoing?session_uuid=${encodeURIComponent(sessionUuid)}`, { retries: 0 });
        if (cancelled || state?.call_uuid !== incomingCall.call_uuid) return;
        if (state.status === "active") {
          if (preparedMicrophoneRef.current) void accept(Boolean(incomingCall.recording_requested), true);
          else setPhase("accepted");
        }
        else if (["rejected", "missed", "ended", "failed"].includes(state.status ?? "")) {
          receiveIncomingCall(null);
          setError(state.status === "rejected" ? "The agent declined the call." : "The agent did not answer. Please try again.");
        }
      } catch { /* Keep waiting for the next poll. */ }
      finally { checking = false; }
    };
    void check();
    const timer = window.setInterval(() => void check(), 1_000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [accept, api, incomingCall, phase, receiveIncomingCall, sessionUuid]);

  const end = useCallback(async () => {
    const callUuid = activeCallUuidRef.current ?? incomingCall?.call_uuid;
    if (!api || !sessionUuid || !callUuid || busy) return;
    setBusy(true);
    setPhase("ending");
    try {
      // The authoritative end request must not wait behind an optional signal
      // POST. On a busy API that serial delay can leave the agent looking active.
      const endRequest = api.request(`/api/calls/${encodeURIComponent(callUuid)}/end`, { method: "POST", body: { session_uuid: sessionUuid, end_reason: "visitor_ended" }, retries: 0 });
      void sendSignal(callUuid, "bye", {}).catch(() => undefined);
      await endRequest;
    } catch {
      // Local media must still stop even when the backend already ended the call.
    } finally {
      cleanupMedia();
      setIncomingCall(null);
      preserveFailureRef.current = false;
      setError(null);
      setPhase("ended");
      setBusy(false);
    }
  }, [api, busy, cleanupMedia, incomingCall?.call_uuid, sendSignal, sessionUuid]);

  const toggleMute = useCallback(() => {
    const next = !muted;
    localStreamRef.current?.getAudioTracks().forEach((track) => { track.enabled = !next; });
    setMuted(next);
    const callUuid = activeCallUuidRef.current;
    if (callUuid) void sendEvent(callUuid, next ? "muted" : "unmuted").catch(() => undefined);
  }, [muted, sendEvent]);

  const resumeRemoteAudio = useCallback(async () => {
    if (!remoteAudioRef.current) return;
    try { await remoteAudioRef.current.play(); setPlaybackBlocked(false); }
    catch { setPlaybackBlocked(true); }
  }, []);

  const bindRemoteAudio = useCallback((node: HTMLAudioElement | null) => {
    remoteAudioRef.current = node;
    if (node && remoteStreamRef.current) node.srcObject = remoteStreamRef.current;
  }, []);

  const selectSpeaker = useCallback(async (deviceId: string) => {
    const audio = remoteAudioRef.current as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (!audio?.setSinkId) return;
    await audio.setSinkId(deviceId);
    setSelectedSpeakerId(deviceId);
  }, []);

  useEffect(() => {
    const callUuid = incomingCall?.call_uuid;
    // Do not flood the local API with signal polls while the critical Accept
    // mutation is still in flight. The agent cannot offer until it is accepted.
    if (!api || !sessionUuid || !callUuid || !["connecting", "reconnecting", "connected"].includes(phase)) return;
    let cancelled = false;
    let polling = false;
    let afterId = 0;
    const pollSignals = async () => {
      if (cancelled || polling) return;
      polling = true;
      try {
        const signals = await api.request<CallSignalEvent[]>(`/api/calls/${encodeURIComponent(callUuid)}/signals?session_uuid=${encodeURIComponent(sessionUuid)}&after_id=${afterId}`, { retries: 0, timeoutMs: 4_000 });
        for (const signal of signals) {
          if (cancelled) return;
          await receiveSignal(signal);
          const signalId = Number(signal.signal_id);
          if (Number.isInteger(signalId) && signalId > afterId) afterId = signalId;
        }
      } catch {
        // Reverb is the fast path; the next poll retries any missed durable signal.
      } finally {
        polling = false;
      }
    };
    void pollSignals();
    const timer = window.setInterval(() => void pollSignals(), 2_000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [api, incomingCall?.call_uuid, phase, receiveSignal, sessionUuid]);

  useEffect(() => {
    disposedRef.current = false;
    return () => { disposedRef.current = true; cleanupMedia(); };
  }, [cleanupMedia]);

  return { incomingCall, receiveIncomingCall, busy, phase, error, muted, playbackBlocked, quality, speakerDevices, selectedSpeakerId, selectSpeaker, accept, reject, end, startOutgoingCall, toggleMute, resumeRemoteAudio, bindRemoteAudio, handleSignal: receiveSignal, refresh };
}

function connectionFailureMessage(
  state: { offerReceived: boolean; answerSent: boolean; localCandidates: number; remoteCandidates: number },
  iceServers: RTCIceServer[],
): string {
  if (!state.offerReceived) return "The agent's WebRTC offer did not reach this browser. Check the agent Reverb connection and try again.";
  if (!state.answerSent) return "This browser received the call offer but could not return its audio answer.";
  if (state.localCandidates === 0) return "This browser could not discover a usable WebRTC network address.";
  if (state.remoteCandidates === 0) return "The agent's WebRTC network candidates did not reach this browser.";
  if (!iceServers.length) return "Both browsers exchanged audio details, but the backend supplied no STUN/TURN route.";
  return "Both browsers exchanged WebRTC details, but no audio route worked. The configured TURN server is unavailable or blocked.";
}

function connectionFailureReason(
  state: { offerReceived: boolean; answerSent: boolean; localCandidates: number; remoteCandidates: number },
  iceServers: RTCIceServer[],
) {
  if (!state.offerReceived) return "offer_not_received";
  if (!state.answerSent) return "answer_not_sent";
  if (state.localCandidates === 0) return "local_candidates_missing";
  if (state.remoteCandidates === 0) return "remote_candidates_missing";
  return hasUsableTurn(iceServers) ? "connection_timeout" : "turn_unreachable";
}

function normalizeDescription(description: RTCSessionDescriptionInit): RTCSessionDescriptionInit {
  if (typeof description.sdp !== "string") return description;
  return { ...description, sdp: description.sdp.replace(/\r?\n/g, "\r\n").replace(/(?:\r\n)*$/, "\r\n") };
}

async function addCandidate(peer: RTCPeerConnection, candidate: RTCIceCandidateInit, callUuid: string) {
  try {
    await peer.addIceCandidate(candidate);
    callDebug("candidate_applied", callUuid, { candidateType: candidateType(candidate.candidate || "") });
  } catch (error) {
    callDebug("candidate_apply_failed", callUuid, { name: error instanceof Error ? error.name : "unknown", signalingState: peer.signalingState });
  }
}

async function getMicrophone(profile?: Record<string, unknown> | null): Promise<MediaStream> {
  const preferred = buildAudioConstraints(profile);
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: preferred, video: false });
  } catch (error) {
    if (error instanceof DOMException && ["NotAllowedError", "SecurityError", "NotFoundError", "DevicesNotFoundError"].includes(error.name)) throw error;
    return navigator.mediaDevices.getUserMedia({ audio: defaultAudioConstraints(), video: false });
  }
}

function defaultAudioConstraints(): MediaTrackConstraints {
  return {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    channelCount: { ideal: 1 },
    sampleRate: { ideal: 48_000 },
    latency: { ideal: 0.01 },
  } as MediaTrackConstraints;
}

function callSetupFailure(
  error: unknown,
  stage: "accept" | "microphone" | "peer_setup" | "signaling",
): { reason: string; message: string } {
  if (stage === "accept" && error instanceof SupportApiError) {
    if (error.status === 0) return { reason: "accept_timeout", message: error.message };
    const suffix = process.env.NODE_ENV === "development" ? ` (HTTP ${error.status})` : "";
    return { reason: `accept_http_${error.status}`, message: `${error.message}${suffix}` };
  }
  if (error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "SecurityError")) {
    return { reason: "microphone_denied", message: "Microphone permission was denied or blocked by the page/iframe permissions." };
  }
  if (error instanceof DOMException && (error.name === "NotFoundError" || error.name === "DevicesNotFoundError")) {
    return { reason: "microphone_missing", message: "No microphone device is available." };
  }
  if (error instanceof DOMException && (error.name === "NotReadableError" || error.name === "TrackStartError" || error.name === "AbortError")) {
    return { reason: "microphone_busy", message: "The microphone is busy in another app. Close the other app, then try the call again." };
  }
  if (error instanceof Error && error.message === "insecure-context") {
    return { reason: "insecure_context", message: "Voice calling requires HTTPS, except when testing on localhost." };
  }
  if (error instanceof Error && (error.message === "webrtc-unavailable" || error.message === "media-unavailable")) {
    return { reason: "webrtc_unsupported", message: "This browser does not support WebRTC audio calling." };
  }
  if (stage === "signaling") return { reason: "answer_not_sent", message: error instanceof Error ? error.message : "The visitor could not reach call signaling." };
  if (stage === "peer_setup") return { reason: "peer_setup_failed", message: error instanceof Error ? error.message : "The browser could not create the audio connection." };
  return { reason: "microphone_busy", message: error instanceof Error ? error.message : "The microphone could not be started." };
}

function safeIceSummary(servers: RTCIceServer[]): Record<string, unknown> {
  const urls = servers.flatMap((server) => Array.isArray(server.urls) ? server.urls : [server.urls]).filter((url): url is string => typeof url === "string");
  return {
    iceServerCount: servers.length,
    protocols: [...new Set(urls.map((url) => url.split(":", 1)[0].toLowerCase()))],
    hasTurn: urls.some((url) => /^turns?:/i.test(url)),
    hasPrivateTurn: urls.some((url) => /^turns?:192\.168\.|^turns?:10\.|^turns?:172\.(1[6-9]|2\d|3[01])\./i.test(url)),
  };
}

function hasUsableTurn(servers: RTCIceServer[]) {
  const urls = servers.flatMap((server) => Array.isArray(server.urls) ? server.urls : [server.urls]).filter((url): url is string => typeof url === "string");
  return urls.some((url) => /^turns?:/i.test(url) && !/^turns?:(localhost|127\.0\.0\.1|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(url));
}

function candidateType(candidate: string) {
  return / typ (host|srflx|prflx|relay)(?: |$)/.exec(candidate)?.[1] ?? "unknown";
}

async function logSelectedCandidatePair(peer: RTCPeerConnection, callUuid: string) {
  if (process.env.NODE_ENV !== "development") return;
  const reports = await peer.getStats().catch(() => null);
  if (!reports) return;
  reports.forEach((report) => {
    if (report.type !== "candidate-pair" || report.state !== "succeeded" || !report.nominated) return;
    const local = reports.get(report.localCandidateId);
    const remote = reports.get(report.remoteCandidateId);
    callDebug("selected_candidate_pair", callUuid, { localType: local?.candidateType, remoteType: remote?.candidateType, protocol: local?.protocol });
  });
}

function safeTrackSettings(settings?: MediaTrackSettings): Record<string, unknown> {
  if (!settings) return { tracks: 0 };
  const { channelCount, sampleRate, sampleSize, echoCancellation, noiseSuppression, autoGainControl, latency } = settings as MediaTrackSettings & { latency?: number };
  return { tracks: 1, channelCount, sampleRate, sampleSize, echoCancellation, noiseSuppression, autoGainControl, latency };
}

async function refreshSpeakerDevices(): Promise<MediaDeviceInfo[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  return (await navigator.mediaDevices.enumerateDevices()).filter((device) => device.kind === "audiooutput");
}

function preferOpus(peer: RTCPeerConnection) {
  if (typeof peer.getTransceivers !== "function" || typeof RTCRtpReceiver === "undefined" || typeof RTCRtpReceiver.getCapabilities !== "function") return;
  const codecs = RTCRtpReceiver.getCapabilities("audio")?.codecs;
  if (!codecs?.length) return;
  const opus = codecs.filter((codec) => codec.mimeType.toLowerCase() === "audio/opus");
  if (!opus.length) return;
  const ordered = [...opus, ...codecs.filter((codec) => codec.mimeType.toLowerCase() !== "audio/opus")];
  peer.getTransceivers().forEach((transceiver) => {
    if (transceiver.receiver.track.kind === "audio" && typeof transceiver.setCodecPreferences === "function") {
      transceiver.setCodecPreferences(ordered);
    }
  });
}

// Keep voice intelligible without replacing the browser's native acoustic echo
// cancellation/noise suppression pipeline with a custom Web Audio graph.
async function configureVoiceSender(sender: RTCRtpSender | undefined): Promise<void> {
  if (!sender || typeof sender.getParameters !== "function" || typeof sender.setParameters !== "function") return;
  const parameters = sender.getParameters();
  if (!parameters.encodings?.length) return;
  parameters.encodings = parameters.encodings.map((encoding) => ({
    ...encoding,
    maxBitrate: 96_000,
    priority: "high" as RTCPriorityType,
    networkPriority: "high" as RTCPriorityType,
  }));
  // Sender tuning is optional. Some browser/device combinations leave this
  // promise pending, which must not block offer processing or the ready signal.
  await Promise.race([
    sender.setParameters(parameters).catch(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, 750)),
  ]);
}

function tuneOpusForVoice(description: RTCSessionDescriptionInit): RTCSessionDescriptionInit {
  if (typeof description.sdp !== "string") return description;
  const lines = description.sdp.split(/\r?\n/).filter((line, index, all) => line || index < all.length - 1);
  const opusLineIndex = lines.findIndex((line) => /^a=rtpmap:\d+ opus\/48000(?:\/\d+)?$/i.test(line));
  if (opusLineIndex < 0) return description;
  const payloadType = /^a=rtpmap:(\d+)/i.exec(lines[opusLineIndex])?.[1];
  if (!payloadType) return description;

  const prefix = `a=fmtp:${payloadType} `;
  const fmtpIndex = lines.findIndex((line) => line.toLowerCase().startsWith(prefix.toLowerCase()));
  const existing = fmtpIndex >= 0 ? lines[fmtpIndex].slice(prefix.length).split(";") : [];
  const tunedNames = new Set(["maxaveragebitrate", "maxplaybackrate", "stereo", "sprop-stereo", "useinbandfec", "usedtx"]);
  const parameters = existing.map((value) => value.trim()).filter((value) => value && !tunedNames.has(value.split("=", 1)[0].toLowerCase()));
  parameters.push("maxaveragebitrate=96000", "maxplaybackrate=48000", "stereo=0", "sprop-stereo=0", "useinbandfec=1", "usedtx=0");
  const tunedLine = `${prefix}${parameters.join(";")}`;
  if (fmtpIndex >= 0) lines[fmtpIndex] = tunedLine;
  else lines.splice(opusLineIndex + 1, 0, tunedLine);
  return { ...description, sdp: `${lines.join("\r\n")}\r\n` };
}

async function collectQualityMetrics(peer: RTCPeerConnection, iceRestartCount: number): Promise<QualityMetrics | null> {
  const reports = await peer.getStats().catch(() => null);
  if (!reports) return null;
  let inbound: RTCInboundRtpStreamStats | undefined;
  let selectedPair: RTCIceCandidatePairStats | undefined;
  reports.forEach((report) => {
    if (report.type === "inbound-rtp" && report.kind === "audio") inbound = report as RTCInboundRtpStreamStats;
    if (report.type === "candidate-pair" && report.state === "succeeded" && report.nominated) selectedPair = report as RTCIceCandidatePairStats;
  });
  if (!inbound && !selectedPair) return null;
  const local = selectedPair?.localCandidateId ? reports.get(selectedPair.localCandidateId) : undefined;
  const remote = selectedPair?.remoteCandidateId ? reports.get(selectedPair.remoteCandidateId) : undefined;
  const packetsReceived = inbound?.packetsReceived ?? 0;
  const packetsLost = inbound?.packetsLost ?? 0;
  const packetTotal = Math.max(0, packetsReceived + packetsLost);
  const candidateTypes = [local?.candidateType, remote?.candidateType];
  const route: QualityMetrics["route"] = candidateTypes.includes("relay") ? "turn" : candidateTypes.includes("srflx") || candidateTypes.includes("prflx") ? "stun" : candidateTypes.includes("host") ? "direct" : "unknown";
  const rawProtocol = String(local?.relayProtocol || local?.protocol || remote?.protocol || "unknown").toLowerCase();
  const protocol: QualityMetrics["protocol"] = rawProtocol === "udp" || rawProtocol === "tcp" || rawProtocol === "tls" ? rawProtocol : "unknown";
  return compactMetrics({
    rtt_ms: typeof selectedPair?.currentRoundTripTime === "number" ? selectedPair.currentRoundTripTime * 1000 : undefined,
    jitter_ms: typeof inbound?.jitter === "number" ? inbound.jitter * 1000 : undefined,
    packet_loss_percent: packetTotal ? Math.max(0, packetsLost) / packetTotal * 100 : undefined,
    available_outgoing_bitrate_kbps: typeof selectedPair?.availableOutgoingBitrate === "number" ? selectedPair.availableOutgoingBitrate / 1000 : undefined,
    route,
    protocol,
    ice_restart_count: iceRestartCount,
  });
}

function compactMetrics(metrics: QualityMetrics): QualityMetrics {
  return Object.fromEntries(Object.entries(metrics).filter(([, value]) => value !== undefined && Number.isFinite(value))) as unknown as QualityMetrics;
}

function qualityLevel(metrics: QualityMetrics): CallQualityLevel {
  const rtt = metrics.rtt_ms;
  const loss = metrics.packet_loss_percent;
  if ((rtt !== undefined && rtt > 300) || (loss !== undefined && loss > 3)) return "poor";
  if ((rtt !== undefined && rtt >= 150) || (loss !== undefined && loss >= 1)) return "fair";
  if (rtt !== undefined || loss !== undefined) return "good";
  return "unknown";
}

function callDebug(event: string, callUuid: string, details: Record<string, unknown> = {}) {
  if (process.env.NODE_ENV === "development") console.info("[support-call]", { event, callUuid: callUuid.slice(0, 8), ...details });
}

function buildAudioConstraints(profile?: Record<string, unknown> | null): boolean | MediaTrackConstraints {
  if (typeof navigator === "undefined" || !navigator.mediaDevices) return defaultAudioConstraints();
  const supported = (navigator.mediaDevices.getSupportedConstraints?.() ?? {}) as Record<string, boolean | undefined>;
  const allowed = ["echoCancellation", "noiseSuppression", "autoGainControl", "voiceIsolation", "channelCount", "sampleRate", "sampleSize", "latency"];
  const constraints: Record<string, unknown> = { ...defaultAudioConstraints() };
  // Safari and Chromium expose voiceIsolation selectively. Unknown constraints
  // are avoided so older browsers retain the normal microphone fallback.
  if (supported.voiceIsolation) constraints.voiceIsolation = true;
  if (!profile) return constraints as MediaTrackConstraints;
  for (const key of allowed) if (supported[key] && profile[key] !== undefined) constraints[key] = profile[key];
  return constraints as MediaTrackConstraints;
}
