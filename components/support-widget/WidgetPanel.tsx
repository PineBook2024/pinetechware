import React from "react";
import { X } from "lucide-react";
import type { DisplayMessage } from "@/hooks/useWidgetChat";
import type { SupportApi } from "@/lib/support/api";
import type { CallQualityLevel, IncomingCall, VisitorCallPhase, WidgetConfig } from "@/lib/support/types";
import { ChatComposer } from "./ChatComposer";
import { ChatMessageList } from "./ChatMessageList";
import { IncomingCallDialog } from "./IncomingCallDialog";
import { PreChatForm } from "./PreChatForm";
import styles from "./SupportWidget.module.css";

interface Props {
  api?: SupportApi | null;
  sessionUuid?: string | null;
  chatUuid?: string | null;
  config: WidgetConfig;
  assignedAgentName?: string | null;
  assignedAgentStatus?: string | null;
  botHandled?: boolean;
  messages: DisplayMessage[];
  hasChat: boolean;
  sessionReady: boolean;
  connected: boolean;
  sending: boolean;
  error: string | null;
  typing: boolean;
  incomingCall: IncomingCall | null;
  callBusy: boolean;
  callPhase: VisitorCallPhase;
  callError: string | null;
  callMuted: boolean;
  callPlaybackBlocked: boolean;
  callQuality: CallQualityLevel;
  speakerDevices: MediaDeviceInfo[];
  selectedSpeakerId: string;
  onClose: () => void;
  onSend: (text: string) => Promise<boolean>;
  onSendVoice: (audio: Blob, clientMessageId: string) => Promise<boolean>;
  onRetryMessage: (messageId: number) => void;
  onTyping: (typing: boolean) => void;
  onRejectCall: () => void;
  onAcceptCall: (recordingConsent: boolean) => void;
  onEndCall: () => void;
  onToggleCallMute: () => void;
  onResumeCallAudio: () => void;
  onSelectSpeaker: (deviceId: string) => void;
  bindRemoteAudio: (node: HTMLAudioElement | null) => void;
}

export function WidgetPanel(props: Props) {
  const { api, sessionUuid, chatUuid, config, assignedAgentName, assignedAgentStatus, botHandled, messages, hasChat, sessionReady, connected, sending, error, typing, incomingCall, callBusy, callPhase, callError, callMuted, callPlaybackBlocked, callQuality, speakerDevices, selectedSpeakerId, onClose, onSend, onSendVoice, onRetryMessage, onTyping, onRejectCall, onAcceptCall, onEndCall, onToggleCallMute, onResumeCallAudio, onSelectSpeaker, bindRemoteAudio } = props;
  const agentName = (incomingCall?.agent_name || (!botHandled && assignedAgentStatus === "online" ? assignedAgentName : "") || "").trim();
  const siteName = config.site_name || "Support";
  const supportLabel = incomingCall ? (callPhase === "connected" ? "In a call" : "Incoming call")
    : botHandled ? "AI assistant"
    : assignedAgentStatus === "online" ? "Online"
    : assignedAgentStatus === "offline" ? "Agents offline"
    : assignedAgentStatus ? "Agents unavailable"
    : hasChat ? "Waiting for an agent" : "Online";
  const connectionLabel = sessionReady ? (connected ? supportLabel : "Reconnecting…") : "Connecting…";
  const indicator = !sessionReady || !connected ? "connecting"
    : incomingCall || botHandled || assignedAgentStatus === "online" || !hasChat ? "available" : "unavailable";
  return (
    <section className={styles.panel} aria-label="Customer support">
      <header className={styles.header} data-support-status={indicator}>
        <div><strong>{agentName || siteName}</strong><span>{agentName ? `${siteName} · ${connectionLabel}` : connectionLabel}</span></div>
        <button type="button" onClick={onClose} disabled={Boolean(incomingCall)} aria-label={incomingCall ? "Call must remain open" : "Minimize support chat"}><X size={20} /></button>
      </header>
      <div className={styles.welcome}>{config.welcome_message || "Hi! How can we help you today?"}</div>
      {incomingCall && <IncomingCallDialog call={incomingCall} busy={callBusy} phase={callPhase} error={callError} muted={callMuted} playbackBlocked={callPlaybackBlocked} quality={callQuality} speakerDevices={speakerDevices} selectedSpeakerId={selectedSpeakerId} onAccept={onAcceptCall} onReject={onRejectCall} onEnd={onEndCall} onToggleMute={onToggleCallMute} onResumeAudio={onResumeCallAudio} onSelectSpeaker={onSelectSpeaker} bindRemoteAudio={bindRemoteAudio} />}
      {config.chat_enabled && (
        <>
          {config.pre_chat_form_enabled && !hasChat && !messages.length
            ? <PreChatForm onContinue={onSend} />
            : <><ChatMessageList messages={messages} typing={typing} onRetry={onRetryMessage} api={api} sessionUuid={sessionUuid} chatUuid={chatUuid} /><ChatComposer disabled={!sessionReady} sending={sending} onSend={onSend} onSendVoice={onSendVoice} onTyping={onTyping} /></>}
        </>
      )}
      {!config.chat_enabled && config.call_enabled && <div className={styles.empty}>Chat is unavailable. Support may contact you here when needed.</div>}
      {error && <div className={styles.error} role="status">{error}</div>}
    </section>
  );
}
