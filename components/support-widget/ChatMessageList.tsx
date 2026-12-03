import { useLayoutEffect, useRef } from "react";
import { Bot, UserRound } from "lucide-react";
import type { DisplayMessage } from "@/hooks/useWidgetChat";
import type { SupportApi } from "@/lib/support/api";
import { VoiceMessagePlayer } from "./VoiceMessagePlayer";
import styles from "./SupportWidget.module.css";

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
                {message.message_type === "audio" ? <VoiceMessagePlayer api={api} sessionUuid={sessionUuid} chatUuid={chatUuid} messageId={message.message_id} /> : <p>{message.message}</p>}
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
