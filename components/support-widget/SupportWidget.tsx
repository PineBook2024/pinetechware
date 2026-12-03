"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import { createSupportApi, SupportApiError } from "@/lib/support/api";
import { supportConfigResult } from "@/lib/support/config";
import type { ChatMessage, ChatSummary, IncomingCall, WidgetConfig } from "@/lib/support/types";
import { useVisitorSession } from "@/hooks/useVisitorSession";
import { useVisitorTracking } from "@/hooks/useVisitorTracking";
import { useWidgetChat } from "@/hooks/useWidgetChat";
import { useIncomingCall } from "@/hooks/useIncomingCall";
import { useWidgetRealtime } from "@/hooks/useWidgetRealtime";
import { WidgetLauncher } from "./WidgetLauncher";
import { WidgetPanel } from "./WidgetPanel";
import { WidgetErrorBoundary } from "./WidgetErrorBoundary";
import styles from "./SupportWidget.module.css";

function WidgetContent() {
  const environment = supportConfigResult.config;
  const [widgetConfig, setWidgetConfig] = useState<WidgetConfig | null>(null);
  const [configError, setConfigError] = useState<string | null>(supportConfigResult.error);
  const [invalid, setInvalid] = useState(false);
  const [configAttempt, setConfigAttempt] = useState(0);
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [typing, setTyping] = useState(false);
  const configApi = useMemo(() => environment ? createSupportApi(environment) : null, [environment]);

  useEffect(() => {
    if (!environment || !configApi) return;
    const controller = new AbortController();
    setConfigError(null);
    configApi.request<WidgetConfig>(`/api/sites/${environment.siteId}/widget-config`, { signal: controller.signal, timeoutMs: 10_000 })
      .then((value) => {
        if (value.site_id !== environment.siteId || (!value.chat_enabled && !value.call_enabled)) { setInvalid(true); return; }
        setWidgetConfig(value);
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        if (error instanceof SupportApiError && (error.status === 401 || error.status === 403 || error.status === 404)) setInvalid(true);
        else setConfigError("Support is temporarily unavailable.");
      });
    return () => controller.abort();
  }, [configApi, configAttempt, environment]);

  // Session initialization and the socket handshake run alongside settings.
  const activeEnvironment = invalid ? null : environment;
  const visitor = useVisitorSession(activeEnvironment);
  useVisitorTracking(visitor.api, visitor.session?.session_uuid ?? null, visitor.invalidate);
  const chat = useWidgetChat(visitor.api, visitor.session?.session_uuid ?? null);
  const calls = useIncomingCall(visitor.api, visitor.session?.session_uuid ?? null, Boolean(widgetConfig?.call_enabled));

  const refresh = useCallback(async () => {
    // Accept is the critical state transition. Background chat/call reads can
    // wait until it completes, especially on a single-worker local API.
    if (calls.phase === "accepting") return;
    // Call reconciliation must never wait for a slow or failed chat request.
    await Promise.allSettled([calls.refresh(), chat.restore()]);
  }, [calls.phase, calls.refresh, chat.restore]);
  const newChat = useCallback((value: ChatSummary) => {
    chat.setChat(value);
    void chat.loadMessages(value.chat_uuid).catch(() => undefined);
    setUnread((count) => count + 1);
  }, [chat.loadMessages, chat.setChat]);
  const updateAssignment = useCallback((value: ChatSummary) => {
    chat.setChat((current) => current?.chat_uuid === value.chat_uuid
      ? { ...current, ...value }
      : current);
  }, [chat.setChat]);
  const newMessage = useCallback((message: ChatMessage) => {
    chat.addRealtimeMessage(message);
    if (message.sender_type !== "visitor") {
      if (!open) setUnread((count) => count + 1);
      else void chat.markRead();
    }
  }, [chat.addRealtimeMessage, chat.markRead, open]);
  const incomingCall = useCallback((call: IncomingCall | null) => { calls.receiveIncomingCall(call); if (call) setOpen(true); }, [calls.receiveIncomingCall]);
  const setRemoteTyping = useCallback((value: boolean) => setTyping(value), []);
  const realtime = useWidgetRealtime({
    config: activeEnvironment, api: visitor.api, sessionUuid: visitor.session?.session_uuid ?? null, activeCallUuid: calls.incomingCall?.call_uuid ?? null,
    chat: chat.chat, panelOpen: open, onNewChat: newChat, onAssignment: updateAssignment, onMessage: newMessage,
    onRefresh: refresh, onIncomingCall: incomingCall, onSignal: calls.handleSignal, onTyping: setRemoteTyping,
    onSessionAuthorizationError: visitor.invalidate,
  });

  const retryStartup = useCallback(() => {
    if (configError) setConfigAttempt((value) => value + 1);
    if (visitor.error) visitor.retry();
    if (realtime.error) realtime.retry();
  }, [configError, visitor.error, visitor.retry, realtime.error, realtime.retry]);
  useEffect(() => {
    // Retry failed HTTP initialization, but leave an in-progress socket
    // handshake alone. Pusher handles its own reconnects.
    if (invalid || !environment || (!configError && !visitor.error)) return;
    const timer = window.setTimeout(retryStartup, 3_000);
    return () => window.clearTimeout(timer);
  }, [invalid, environment, configError, visitor.error, retryStartup]);
  const handleLauncherClick = () => {
    if (calls.incomingCall) { setOpen(true); return; }
    if (open) { setOpen(false); return; }
    if (configError || visitor.error || realtime.error) retryStartup();
    setOpen(true);
  };

  useEffect(() => {
    if (!open) { void chat.sendTyping(false); return; }
    setUnread(0); void chat.markRead();
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape" && !calls.incomingCall) setOpen(false); };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [calls.incomingCall, chat.markRead, chat.sendTyping, open]);

  if (invalid) return null;
  if (!environment) {
    if (process.env.NODE_ENV === "development") return <div className={styles.devError}>{configError}</div>;
    return null;
  }
  if (!widgetConfig) {
    return (
      <div className={`${styles.root} ${styles.right}`}>
        {open && <section className={styles.panel} aria-label="Customer support">
          <header className={styles.header} data-support-status="connecting">
            <div className={styles.headerIdentity}><strong>Support</strong><span>Connecting…</span></div>
            <div className={styles.headerActions}>
              <button type="button" onClick={() => setOpen(false)} aria-label="Dismiss support panel"><X size={20} /></button>
            </div>
          </header>
          <div className={styles.empty} role="status">
            {configError ? <><span>{configError}</span><button type="button" onClick={retryStartup}>Retry connection</button></> : "Connecting to support…"}
          </div>
          <footer className={styles.footer}>Powered by Pine AI</footer>
        </section>}
        <WidgetLauncher open={open} unread={unread} busy={false} onClick={handleLauncherClick} />
      </div>
    );
  }

  const position = widgetConfig.position === "left" ? styles.left : styles.right;
  const theme = { "--support-theme": widgetConfig.theme_color || "#2563eb" } as React.CSSProperties;
  return (
    <div className={`${styles.root} ${position}`} style={theme}>
      {open && <WidgetPanel api={visitor.api} sessionUuid={visitor.session?.session_uuid ?? null} chatUuid={chat.chat?.chat_uuid ?? null} config={widgetConfig} assignedAgentName={chat.chat?.assigned_agent_name} assignedAgentStatus={chat.chat?.assigned_agent_status} botHandled={chat.chat?.bot_handled} messages={chat.messages} hasChat={Boolean(chat.chat)} sessionReady={Boolean(visitor.session)} connected={realtime.connected} sending={chat.sending} error={visitor.error || realtime.error || chat.error} typing={typing} incomingCall={calls.incomingCall} callBusy={calls.busy} callPhase={calls.phase} callError={calls.error} callMuted={calls.muted} callPlaybackBlocked={calls.playbackBlocked} callQuality={calls.quality} speakerDevices={calls.speakerDevices} selectedSpeakerId={calls.selectedSpeakerId} onClose={() => setOpen(false)} onSend={chat.send} onSendVoice={chat.sendVoice} onRetryMessage={(messageId) => void chat.retry(messageId)} onTyping={chat.sendTyping} onAcceptCall={(consent) => void calls.accept(consent, realtime.connected)} onRejectCall={() => void calls.reject()} onEndCall={() => void calls.end()} onToggleCallMute={calls.toggleMute} onResumeCallAudio={() => void calls.resumeRemoteAudio()} onSelectSpeaker={(deviceId) => void calls.selectSpeaker(deviceId)} bindRemoteAudio={calls.bindRemoteAudio} />}
      <WidgetLauncher open={open} unread={unread} onClick={handleLauncherClick} />
    </div>
  );
}

export function SupportWidget() { return <WidgetErrorBoundary><WidgetContent /></WidgetErrorBoundary>; }
