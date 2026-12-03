import React, { FormEvent, useEffect, useRef, useState } from "react";
import { ArrowRight, Paperclip } from "lucide-react";
import styles from "./SupportWidget.module.css";
import { VoiceRecorder } from "./VoiceRecorder";

interface Props { disabled: boolean; sending?: boolean; onSend: (text: string) => Promise<boolean>; onSendVoice: (audio: Blob, clientMessageId: string) => Promise<boolean>; onTyping: (typing: boolean) => void; }

export function ChatComposer({ disabled, sending = false, onSend, onSendVoice, onTyping }: Props) {
  const [value, setValue] = useState("");
  const timeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const typingActive = useRef(false);
  const stopTyping = () => {
    if (timeout.current) clearTimeout(timeout.current);
    timeout.current = null;
    if (typingActive.current) {
      typingActive.current = false;
      onTyping(false);
    }
  };
  useEffect(() => () => { if (timeout.current) clearTimeout(timeout.current); }, []);
  const change = (next: string) => {
    setValue(next.slice(0, 5000));
    if (!typingActive.current && next.trim()) {
      typingActive.current = true;
      onTyping(true);
    }
    if (timeout.current) clearTimeout(timeout.current);
    timeout.current = setTimeout(stopTyping, 2500);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!value.trim() || disabled || sending) return;
    const message = value;
    setValue("");
    stopTyping();
    // Delivery continues independently. The optimistic bubble owns pending,
    // retrying, and failed state, so the composer can stay responsive.
    void onSend(message).catch(() => undefined);
  };
  return (
    <form className={styles.composer} onSubmit={submit}>
      <Paperclip className={styles.attachmentIcon} size={21} aria-hidden="true" />
      <textarea value={value} onChange={(event) => change(event.target.value)} onBlur={stopTyping} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} rows={1} maxLength={5000} placeholder="Type your message…" aria-label="Message" disabled={disabled} />
      <VoiceRecorder disabled={disabled || sending} onSend={onSendVoice} />
      <button type="submit" aria-label="Send message" disabled={disabled || sending || !value.trim()}><ArrowRight size={21} /></button>
    </form>
  );
}
