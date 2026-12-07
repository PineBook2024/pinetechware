import { useLayoutEffect, useRef, useState } from "react";
import { Bot, UserRound } from "lucide-react";
import type { DisplayMessage } from "@/hooks/useWidgetChat";
import type { SupportApi } from "@/lib/support/api";
import { VoiceMessagePlayer } from "./VoiceMessagePlayer";
import styles from "./SupportWidget.module.css";

function AttachmentMessage({ message, api, sessionUuid, chatUuid }: {
  message: DisplayMessage;
  api: SupportApi | null;
  sessionUuid: string | null;
  chatUuid: string | null;
}) {
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const loadFile = async () => {
    if (!api?.requestFile || !sessionUuid) {
      setError("This file is not available.");
      return null;
    }
    const attachmentId = message.attachment_id;
    const paths = [
      attachmentId ? `/api/attachments/${encodeURIComponent(String(attachmentId))}/download?session_uuid=${encodeURIComponent(sessionUuid)}${chatUuid ? `&chat_uuid=${encodeURIComponent(chatUuid)}` : ""}` : null,
      attachmentId && chatUuid ? `/api/chats/${encodeURIComponent(chatUuid)}/attachments/${encodeURIComponent(String(attachmentId))}/download?session_uuid=${encodeURIComponent(sessionUuid)}` : null,
    ].filter((path): path is string => Boolean(path));
    let lastError: unknown = null;
    for (const path of paths) {
      try {
        return await api.requestFile(path, sessionUuid);
      } catch (cause) {
        lastError = cause;
      }
    }
    throw lastError instanceof Error ? lastError : new Error("The file could not be loaded.");
  };

  const openFile = async (download: boolean) => {
    setLoading(true);
    setError(null);
    try {
      const file = await loadFile();
      if (!file) return;
      const url = URL.createObjectURL(file.blob);
      const filename = file.filename || message.message || "support-file";
      if (download) {
        const link = document.createElement("a");
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
      } else {
        window.open(url, "_blank", "noopener,noreferrer");
      }
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The file could not be loaded.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className={styles.fileMessage}>
      <p>{message.message}</p>
      <div className={styles.fileActions}>
        <button type="button" disabled={loading} onClick={() => void openFile(false)}>Open</button>
        <button type="button" disabled={loading} onClick={() => void openFile(true)}>Download</button>
      </div>
      {error && <small role="alert">{error}</small>}
    </div>
  );
}

export function ChatMessageList({ messages, typing, onRetry, api = null, sessionUuid = null, chatUuid = null, welcomeMessage = "Hi, how can I help today?", onTalkToAgent = async () => false, sessionReady = false }: { messages: DisplayMessage[]; typing: boolean; onRetry: (messageId: number) => void; api?: SupportApi | null; sessionUuid?: string | null; chatUuid?: string | null; welcomeMessage?: string; onTalkToAgent?: () => Promise<boolean>; sessionReady?: boolean }) {
  const list = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const renderedList = useRef(false);
  const previousChatUuid = useRef(chatUuid);
  useLayoutEffect(() => {
    if (previousChatUuid.current !== chatUuid || !messages.length) {
      stickToBottom.current = true;
      renderedList.current = false;
      previousChatUuid.current = chatUuid;
    }
    const element = list.current;
    if (!element) return;
    if (!renderedList.current || stickToBottom.current) element.scrollTop = element.scrollHeight;
    renderedList.current = true;
  }, [chatUuid, messages, typing]);
  if (!messages.length) return <div className={styles.emptyHero}>
    <span className={styles.datePill}>Today</span>
    <span className={styles.heroOrb} aria-hidden="true" />
    <h2>{welcomeMessage}</h2>
    <button type="button" className={styles.talkButton} disabled={!sessionReady} onClick={() => void onTalkToAgent()}>Talk to an agent</button>
  </div>;
  return (
    <div
      ref={list}
      className={styles.messages}
      aria-live="polite"
      aria-relevant="additions"
      onScroll={(event) => {
        const element = event.currentTarget;
        stickToBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight <= 48;
      }}
      onPlayCapture={(event) => {
        const playingAudio = event.target;
        if (!(playingAudio instanceof HTMLAudioElement)) return;
        event.currentTarget.querySelectorAll("audio").forEach((audio) => {
          if (audio !== playingAudio && !audio.paused) audio.pause();
        });
      }}
    >
      <span className={styles.datePill}>Today</span>
      {messages.map((message) => {
        const isVisitor = message.sender_type === "visitor";
        return (
          <div key={message.message_id} className={`${styles.messageRow} ${isVisitor ? styles.visitorRow : styles.supportRow}`}>
            {!isVisitor && <div className={`${styles.messageAvatar} ${styles.botAvatar}`} aria-hidden="true"><Bot /></div>}
            <div className={`${styles.messageStack} ${isVisitor ? styles.visitorStack : styles.supportStack}`}>
              <div className={`${styles.message} ${isVisitor ? styles.visitor : styles.support}`}>
                {message.message_type === "audio"
                  ? <VoiceMessagePlayer api={api} sessionUuid={sessionUuid} chatUuid={chatUuid} messageId={message.message_id} />
                  : message.message_type === "file" || message.message_type === "image" || message.attachment_id
                    ? <AttachmentMessage message={message} api={api} sessionUuid={sessionUuid} chatUuid={chatUuid} />
                    : <p>{message.message}</p>}
                <span className={styles.messageMeta}>
                  {new Date(message.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                  {message.pending ? " · Sending…" : message.failed ? " · Failed" : ""}
                </span>
                {message.failed && <button type="button" className={styles.retryMessage} onClick={() => onRetry(message.message_id)}>Retry</button>}
              </div>
            </div>
            {isVisitor && <div className={`${styles.messageAvatar} ${styles.visitorAvatar}`} aria-hidden="true"><UserRound /></div>}
          </div>
        );
      })}
      {typing && (
        <div className={`${styles.messageRow} ${styles.supportRow}`}>
          <div className={`${styles.messageAvatar} ${styles.botAvatar}`} aria-hidden="true"><Bot /></div>
          <div className={styles.typing} aria-label="Support is typing"><i /><i /><i /></div>
        </div>
      )}
    </div>
  );
}
