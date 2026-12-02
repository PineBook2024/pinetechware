import { useCallback, useEffect, useRef, useState } from "react";
import type Echo from "laravel-echo";
import type { Channel } from "laravel-echo";
import type { SupportApi } from "@/lib/support/api";
import type { SupportEnvironment } from "@/lib/support/config";
import { createRealtime } from "@/lib/support/realtime";
import type { CallSignalEvent, ChatMessage, ChatSummary, IncomingCall } from "@/lib/support/types";

interface RealtimeOptions {
  config: SupportEnvironment | null;
  api: SupportApi | null;
  sessionUuid: string | null;
  activeCallUuid: string | null;
  chat: ChatSummary | null;
  panelOpen: boolean;
  onNewChat: (chat: ChatSummary) => void;
  onAssignment: (chat: ChatSummary) => void;
  onMessage: (message: ChatMessage) => void;
  onRefresh: () => Promise<void>;
  onIncomingCall: (call: IncomingCall | null) => void;
  onSignal: (signal: CallSignalEvent) => void;
  onTyping: (typing: boolean) => void;
  onSessionAuthorizationError: () => void;
}

interface PusherConnection {
  state?: string;
  bind(event: string, callback: () => void): void;
  unbind(event: string, callback: () => void): void;
}

interface TypingEvent { sender_type?: "visitor" | "agent" | "bot" | string; typing?: boolean; }

export function isSupportTypingEvent(payload?: TypingEvent) {
  return payload?.sender_type === "agent" || payload?.sender_type === "bot";
}

export function useWidgetRealtime(options: RealtimeOptions) {
  const { config, api, sessionUuid, activeCallUuid, chat, panelOpen, onNewChat, onAssignment, onMessage, onRefresh, onIncomingCall, onSignal, onTyping, onSessionAuthorizationError } = options;
  const [sessionConnected, setSessionConnected] = useState(false);
  const [chatConnected, setChatConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => { setError(null); setAttempt((value) => value + 1); }, []);
  const echoRef = useRef<Echo<"reverb"> | null>(null);
  const sessionUuidRef = useRef(sessionUuid);
  sessionUuidRef.current = sessionUuid;
  const handlersRef = useRef({ activeCallUuid, onNewChat, onAssignment, onMessage, onRefresh, onIncomingCall, onSignal, onTyping, onSessionAuthorizationError });
  handlersRef.current = { activeCallUuid, onNewChat, onAssignment, onMessage, onRefresh, onIncomingCall, onSignal, onTyping, onSessionAuthorizationError };
  // Incoming calls and SDP/ICE use the visitor-session channel. A temporary
  // chat-channel re-subscription must not mark calling offline or block Accept.
  const connected = sessionConnected;

  useEffect(() => {
    if (!config) return;
    // Start the socket handshake on page load, alongside config/session HTTP
    // requests. Private channels are added only after the API issues a session.
    const echo = createRealtime(config, () => sessionUuidRef.current);
    echoRef.current = echo;
    return () => {
      echo.disconnect();
      echoRef.current = null;
      setSessionConnected(false);
      setChatConnected(false);
    };
  }, [config, attempt]);

  useEffect(() => {
    const echo = echoRef.current;
    if (!echo || !sessionUuid) return;
    const connection = (echo.connector as unknown as { pusher: { connection: PusherConnection } }).pusher.connection;
    let socketConnected = connection.state === "connected";
    let channelSubscribed = false;
    let wasReady = false;
    const refresh = () => { void handlersRef.current.onRefresh().catch(() => undefined); };
    const updateReady = () => {
      const ready = socketConnected && channelSubscribed;
      setSessionConnected(ready);
      if (ready && !wasReady) { setError(null); refresh(); }
      wasReady = ready;
    };
    const markConnected = () => { socketConnected = true; updateReady(); };
    const markDisconnected = () => {
      socketConnected = false;
      channelSubscribed = false;
      wasReady = false;
      setSessionConnected(false);
      setChatConnected(false);
      setError("The realtime support connection was interrupted.");
    };
    const markConnecting = () => {
      socketConnected = false;
      channelSubscribed = false;
      wasReady = false;
      setSessionConnected(false);
      setChatConnected(false);
    };
    connection.bind("connected", markConnected);
    connection.bind("connecting", markConnecting);
    connection.bind("disconnected", markDisconnected);
    connection.bind("unavailable", markDisconnected);
    connection.bind("failed", markDisconnected);
    setSessionConnected(false);
    setError(null);

    const sessionChannel = echo.private(`visitor-session.${sessionUuid}`);
    sessionChannel.subscribed(() => {
      channelSubscribed = true;
      callRealtimeDebug("visitor_subscription_ready", { session: sessionUuid.slice(0, 8) });
      updateReady();
    });
    sessionChannel.error((channelError: unknown) => {
      channelSubscribed = false;
      setSessionConnected(false);
      setError("The secure call channel could not be authorized.");
      callRealtimeDebug("visitor_subscription_error", { session: sessionUuid.slice(0, 8) });
      if (isAuthorizationFailure(channelError)) handlersRef.current.onSessionAuthorizationError();
    });
    sessionChannel.listen(".new_chat", (payload: ChatSummary) => handlersRef.current.onNewChat(payload));
    sessionChannel.listen(".incoming_call", (payload: IncomingCall) => handlersRef.current.onIncomingCall(payload));
    sessionChannel.listen(".call_accepted", () => undefined);
    const finishMatchingCall = (payload: { call_uuid?: string }) => {
      if (payload.call_uuid && payload.call_uuid === handlersRef.current.activeCallUuid) handlersRef.current.onIncomingCall(null);
    };
    sessionChannel.listen(".call_rejected", finishMatchingCall);
    sessionChannel.listen(".call_ended", finishMatchingCall);
    sessionChannel.listen(".signal", (payload: CallSignalEvent) => handlersRef.current.onSignal(payload));
    return () => {
      connection.unbind("connected", markConnected);
      connection.unbind("connecting", markConnecting);
      connection.unbind("disconnected", markDisconnected);
      connection.unbind("unavailable", markDisconnected);
      connection.unbind("failed", markDisconnected);
      echo.leave(`visitor-session.${sessionUuid}`);
      setSessionConnected(false);
      setChatConnected(false);
    };
  }, [config, sessionUuid, attempt]);

  useEffect(() => {
    const echo = echoRef.current;
    if (!echo || !sessionUuid || !chat) {
      setChatConnected(false);
      return;
    }
    const channelName = `chat.${chat.chat_uuid}`;
    const channel: Channel = echo.private(channelName);
    setChatConnected(false);
    let typingTimer: ReturnType<typeof setTimeout> | null = null;
    const stopTyping = (payload?: TypingEvent) => {
      if (payload?.sender_type && !isSupportTypingEvent(payload)) return;
      if (typingTimer) clearTimeout(typingTimer);
      typingTimer = null;
      handlersRef.current.onTyping(false);
    };
    const startTyping = (payload: TypingEvent) => {
      if (!isSupportTypingEvent(payload)) return;
      if (typingTimer) clearTimeout(typingTimer);
      handlersRef.current.onTyping(true);
      typingTimer = setTimeout(() => stopTyping(), 3_500);
    };
    const receiveMessage = (payload: ChatMessage) => {
      if (isSupportTypingEvent(payload)) stopTyping();
      handlersRef.current.onMessage(payload);
    };
    channel.subscribed(() => {
      setChatConnected(true);
      setError(null);
      callRealtimeDebug("chat_subscription_ready", { chat: chat.chat_uuid.slice(0, 8) });
      // Reconcile messages that may have been published between learning the
      // chat UUID and completing the private-channel subscription.
      void handlersRef.current.onRefresh().catch(() => undefined);
    });
    channel.error(() => {
      setChatConnected(false);
      setError("The secure chat channel could not be authorized.");
      callRealtimeDebug("chat_subscription_error", { chat: chat.chat_uuid.slice(0, 8) });
    });
    channel.listen(".chat_message", receiveMessage);
    channel.listen(".chat_assigned", (payload: ChatSummary) => handlersRef.current.onAssignment(payload));
    channel.listen(".typing_started", startTyping);
    channel.listen(".typing_stopped", stopTyping);
    return () => {
      if (typingTimer) clearTimeout(typingTimer);
      setChatConnected(false);
      echo.leave(channelName);
      handlersRef.current.onTyping(false);
    };
  }, [config, sessionUuid, attempt, chat?.chat_uuid]);

  useEffect(() => {
    if (!api || !sessionUuid) return;
    // Realtime is the fast path, while this low-frequency reconciliation is
    // the guarantee against events lost during reconnects or subscription gaps.
    const milliseconds = connected
      ? (chat ? (panelOpen ? 10_000 : 30_000) : 30_000)
      : 5_000;
    const poll = window.setInterval(() => { void onRefresh().catch(() => undefined); }, milliseconds);
    return () => window.clearInterval(poll);
  }, [api, chat, connected, onRefresh, panelOpen, sessionUuid]);

  useEffect(() => {
    if (!api || !sessionUuid) return;
    const reconcile = () => {
      if (document.visibilityState === "visible") void onRefresh().catch(() => undefined);
    };
    document.addEventListener("visibilitychange", reconcile);
    window.addEventListener("focus", reconcile);
    window.addEventListener("online", reconcile);
    return () => {
      document.removeEventListener("visibilitychange", reconcile);
      window.removeEventListener("focus", reconcile);
      window.removeEventListener("online", reconcile);
    };
  }, [api, onRefresh, sessionUuid]);

  return { connected, sessionConnected, chatConnected, error, retry };
}

export function isAuthorizationFailure(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const value = error as { status?: unknown; statusCode?: unknown; error?: { status?: unknown; statusCode?: unknown } };
  const status = Number(value.status ?? value.statusCode ?? value.error?.status ?? value.error?.statusCode);
  return [401, 403, 404, 422].includes(status);
}

function callRealtimeDebug(event: string, details: Record<string, unknown>) {
  if (process.env.NODE_ENV === "development") console.info("[support-call]", { event, ...details });
}
