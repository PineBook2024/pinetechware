import { useCallback, useEffect, useRef, useState } from "react";
import { SupportApiError, type SupportApi } from "@/lib/support/api";
import type { ChatMessage, ChatSummary, ChatTranscript, StartedChat } from "@/lib/support/types";

export interface DisplayMessage extends ChatMessage { pending?: boolean; failed?: boolean; }
type MessageCandidate = Omit<DisplayMessage, "message_id"> & {
  message_id?: number | string | null;
  id?: number | string | null;
};
const MESSAGE_TIMEOUT_MS = 15_000;
const MESSAGE_RETRY_COUNT = 2;

export function deduplicateMessages(messages: MessageCandidate[]): DisplayMessage[] {
  const unique = new Map<number, DisplayMessage>();
  messages.forEach((candidate) => {
    if (candidate.is_private_note) return;
    // Realtime broadcasts call this field `message_id`, while the transcript
    // endpoint currently serializes the Eloquent model's primary key as `id`.
    // Normalize before merging so one persisted message can never render twice.
    const rawId = candidate.message_id ?? candidate.id;
    const messageId = typeof rawId === "number" ? rawId : Number(rawId);
    if (!Number.isSafeInteger(messageId)) {
      chatTiming("invalid_message_ignored", { rawId, senderType: candidate.sender_type });
      return;
    }
    const { id: _legacyId, ...message } = candidate;
    unique.set(messageId, { ...message, message_id: messageId } as DisplayMessage);
  });
  return [...unique.values()].sort((a, b) => {
    const chronological = new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
    return chronological || a.message_id - b.message_id;
  });
}

function transcriptMessages(transcript: ChatTranscript): ChatMessage[] {
  const value = transcript.messages as unknown as MessageCandidate[] | { data?: MessageCandidate[] };
  const messages = Array.isArray(value) ? value : Array.isArray(value?.data) ? value.data : [];
  return deduplicateMessages(messages);
}

export function useWidgetChat(api: SupportApi | null, sessionUuid: string | null) {
  const [chat, setChat] = useState<ChatSummary | null>(null);
  const [messages, setMessages] = useState<DisplayMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const temporaryId = useRef(-1);
  const messagesRef = useRef<DisplayMessage[]>([]);
  const previousSessionUuid = useRef(sessionUuid);
  messagesRef.current = messages;

  useEffect(() => {
    if (previousSessionUuid.current && previousSessionUuid.current !== sessionUuid) {
      // Never send through a chat reference that belonged to an expired
      // visitor session. Keep the visible transcript so a failed bubble can
      // still be retried safely after session initialization completes.
      setChat(null);
      setError(null);
    }
    previousSessionUuid.current = sessionUuid;
  }, [sessionUuid]);

  const confirmOptimistic = useCallback((clientMessageId: string, result: { message_id: number; created_at: string }) => {
    setMessages((current) => deduplicateMessages(current.map((item) => item.client_message_id === clientMessageId
      ? { ...item, message_id: result.message_id, created_at: result.created_at, pending: false, failed: false }
      : item)));
    chatTiming("optimistic_confirmed", { clientMessageId, messageId: result.message_id });
    setError(null);
  }, []);

  const loadMessages = useCallback(async (chatUuid: string) => {
    if (!api) return;
    try {
      const transcript = await api.request<ChatTranscript>(`/api/chats/${encodeURIComponent(chatUuid)}/messages`, { timeoutMs: 10_000 });
      setChat({ chat_uuid: transcript.chat_uuid, status: transcript.status, assigned_agent_id: transcript.assigned_agent_id, assigned_agent_name: transcript.assigned_agent_name, assigned_agent_status: transcript.assigned_agent_status, bot_handled: transcript.bot_handled });
      const restored = transcriptMessages(transcript);
      const recoveredOptimistic = currentMessageMatchesTranscript(messagesRef.current, restored);
      setMessages((current) => deduplicateMessages([
        ...current.filter((message) => message.message_id >= 0 || !messageMatchesTranscript(message, restored)),
        ...restored,
      ]));
      if (recoveredOptimistic) setError(null);
      return restored;
    } catch (loadError) {
      // Transcript loads are background reconciliation. Preserve the messages
      // already on screen and let the next realtime/focus/poll cycle retry.
      chatTiming("transcript_load_retry_scheduled", {
        chat: chatUuid.slice(0, 8),
        reason: loadError instanceof Error ? loadError.name : "unknown",
      });
      return null;
    }
  }, [api]);

  const restore = useCallback(async () => {
    if (!api || !sessionUuid) return;
    try {
      const current = await api.request<ChatSummary | null>(`/api/chats/current?session_uuid=${encodeURIComponent(sessionUuid)}`, { timeoutMs: 10_000 });
      if (current) { setChat(current); await loadMessages(current.chat_uuid); }
      else setChat(null);
    } catch {
      // Restores run in the background on subscription, focus, and a safety
      // interval. A transient failure must not cover a working conversation
      // with a persistent error banner; the next reconciliation retries it.
      chatTiming("restore_retry_scheduled", {});
    }
  }, [api, loadMessages, sessionUuid]);

  useEffect(() => { void restore(); }, [restore]);

  const addRealtimeMessage = useCallback((message: ChatMessage) => {
    if (message.is_private_note) return;
    chatTiming("realtime_received", { messageId: message.message_id, senderType: message.sender_type });
    setMessages((current) => deduplicateMessages([
      ...current.filter((item) => !message.client_message_id || item.client_message_id !== message.client_message_id),
      message,
    ]));
    if (message.sender_type === "visitor" && message.client_message_id) setError(null);
  }, []);

  const deliver = useCallback(async (optimistic: DisplayMessage) => {
    if (!api || !sessionUuid || !optimistic.client_message_id) return false;
    const startedAt = performance.now();
    chatTiming("request_started", { clientMessageId: optimistic.client_message_id });
    const postToChat = (chatUuid: string) => api.request<{ message_id: number; created_at: string }>(`/api/chats/${encodeURIComponent(chatUuid)}/messages`, {
      method: "POST",
      body: { message: optimistic.message, message_type: "text", client_message_id: optimistic.client_message_id },
      retries: MESSAGE_RETRY_COUNT,
      timeoutMs: MESSAGE_TIMEOUT_MS,
    });
    try {
      if (!chat) {
        const started = await api.request<StartedChat>("/api/chats/start", {
          method: "POST",
          body: { session_uuid: sessionUuid, message: optimistic.message, client_message_id: optimistic.client_message_id },
          // The API retries this exact request body, so every attempt keeps the
          // same idempotency key and cannot create a duplicate message.
          retries: MESSAGE_RETRY_COUNT,
          timeoutMs: MESSAGE_TIMEOUT_MS,
        });
        chatTiming("response_received", { clientMessageId: optimistic.client_message_id, durationMs: performance.now() - startedAt });
        setChat(started);
        if (started.message_id && started.created_at) confirmOptimistic(optimistic.client_message_id, { message_id: started.message_id, created_at: started.created_at });
        else setMessages((current) => current.map((item) => item.client_message_id === optimistic.client_message_id ? { ...item, pending: false } : item));
      } else {
        const result = await postToChat(chat.chat_uuid);
        chatTiming("response_received", { clientMessageId: optimistic.client_message_id, durationMs: performance.now() - startedAt });
        confirmOptimistic(optimistic.client_message_id, result);
      }
      return true;
    } catch (deliveryError) {
      const status = deliveryError instanceof SupportApiError ? deliveryError.status : 0;
      chatTiming("request_failed", {
        clientMessageId: optimistic.client_message_id,
        durationMs: performance.now() - startedAt,
        status,
        reason: deliveryError instanceof Error ? deliveryError.name : "unknown",
      });

      // The first message creates both the chat and its first row in one
      // transaction. If that response is lost or times out, `chat` is still
      // null in this browser even though the portal already shows the message
      // (and the bot may already have replied). Resolve the authoritative
      // current chat and transcript before presenting a false failure.
      if (!chat && (status === 0 || status === 409 || status === 429 || status >= 500)) {
        try {
          const current = await api.request<ChatSummary | null>(`/api/chats/current?session_uuid=${encodeURIComponent(sessionUuid)}`, {
            retries: 1,
            timeoutMs: MESSAGE_TIMEOUT_MS,
          });
          if (current) {
            setChat(current);
            const restored = await loadMessages(current.chat_uuid);
            const persisted = restored?.find((message) => message.client_message_id === optimistic.client_message_id);
            if (persisted) {
              confirmOptimistic(optimistic.client_message_id, persisted);
              chatTiming("uncertain_start_reconciled", {
                clientMessageId: optimistic.client_message_id,
                messageId: persisted.message_id,
              });
              return true;
            }
          }
        } catch (recoveryError) {
          chatTiming("uncertain_start_recovery_failed", {
            clientMessageId: optimistic.client_message_id,
            status: recoveryError instanceof SupportApiError ? recoveryError.status : 0,
          });
        }
      }

      // A long-lived tab can retain a chat that the backend has since closed
      // or replaced. Resolve the active chat and retry once with the same
      // idempotency key rather than asking the visitor to retype the message.
      if (chat && (status === 404 || status === 409)) {
        try {
          const current = await api.request<ChatSummary | null>(`/api/chats/current?session_uuid=${encodeURIComponent(sessionUuid)}`, { retries: 1, timeoutMs: 5_000 });
          if (current && current.chat_uuid !== chat.chat_uuid) {
            setChat(current);
            const recovered = await postToChat(current.chat_uuid);
            confirmOptimistic(optimistic.client_message_id, recovered);
            chatTiming("stale_chat_recovered", { clientMessageId: optimistic.client_message_id });
            return true;
          }
          if (!current) {
            const started = await api.request<StartedChat>("/api/chats/start", {
              method: "POST",
              body: { session_uuid: sessionUuid, message: optimistic.message, client_message_id: optimistic.client_message_id },
              retries: MESSAGE_RETRY_COUNT,
              timeoutMs: MESSAGE_TIMEOUT_MS,
            });
            setChat(started);
            if (started.message_id && started.created_at) {
              confirmOptimistic(optimistic.client_message_id, { message_id: started.message_id, created_at: started.created_at });
            } else {
              setMessages((currentMessages) => currentMessages.map((item) => item.client_message_id === optimistic.client_message_id ? { ...item, pending: false, failed: false } : item));
            }
            chatTiming("stale_chat_restarted", { clientMessageId: optimistic.client_message_id });
            return true;
          }
        } catch (recoveryError) {
          chatTiming("stale_chat_recovery_failed", {
            clientMessageId: optimistic.client_message_id,
            status: recoveryError instanceof SupportApiError ? recoveryError.status : 0,
          });
        }
      }

      // Timeouts and transient server errors are ambiguous: the backend may
      // have committed the message even though its response was lost. Confirm
      // against the transcript before presenting a failure to the visitor.
      if (chat && (status === 0 || status === 409 || status === 429 || status >= 500)) {
        const restored = await loadMessages(chat.chat_uuid);
        const persisted = restored?.find((message) => message.client_message_id === optimistic.client_message_id);
        if (persisted) {
          confirmOptimistic(optimistic.client_message_id, persisted);
          chatTiming("uncertain_send_reconciled", { clientMessageId: optimistic.client_message_id, messageId: persisted.message_id });
          return true;
        }
      }

      setMessages((current) => current.map((item) => item.client_message_id === optimistic.client_message_id ? { ...item, pending: false, failed: true } : item));
      setError("Message not sent. Please try again.");
      return false;
    }
  }, [api, chat, confirmOptimistic, loadMessages, sessionUuid]);

  const send = useCallback(async (raw: string) => {
    const text = raw.trim();
    if (!api || !sessionUuid || sending || !text || text.length > 5000) return false;
    setSending(true); setError(null);
    const clientMessageId = createClientMessageId();
    const optimistic: DisplayMessage = { message_id: temporaryId.current--, client_message_id: clientMessageId, sender_type: "visitor", message_type: "text", message: text, created_at: new Date().toISOString(), pending: true };
    chatTiming("send_clicked", { clientMessageId });
    setMessages((current) => [...current, optimistic]);
    try { return await deliver(optimistic); }
    finally { setSending(false); }
  }, [api, deliver, sending, sessionUuid]);


  const sendVoice = useCallback(async (audio: Blob, clientMessageId: string) => {
    if (!api || !sessionUuid || sending || !audio.size || audio.size > 10 * 1024 * 1024) return false;
    setSending(true); setError(null);
    let targetChatUuid = chat?.chat_uuid ?? null;
    try {
      if (!targetChatUuid) {
        const current = await api.request<ChatSummary | null>(`/api/chats/current?session_uuid=${encodeURIComponent(sessionUuid)}`, { timeoutMs: 10_000 });
        if (current) { targetChatUuid = current.chat_uuid; setChat(current); }
        else {
          const started = await api.request<StartedChat>("/api/chats/start", {
            method: "POST", body: { session_uuid: sessionUuid }, retries: 0, timeoutMs: MESSAGE_TIMEOUT_MS,
          });
          targetChatUuid = started.chat_uuid;
          setChat(started);
        }
      }
      const type = audio.type.split(";")[0] || "audio/webm";
      const extension = type.includes("mp4") ? "m4a" : type.includes("ogg") ? "ogg" : type.includes("wav") ? "wav" : "webm";
      const form = new FormData();
      form.append("audio", audio, `voice-${clientMessageId}.${extension}`);
      form.append("client_message_id", clientMessageId);
      const result = await api.request<{ message_id: number; created_at: string }>(`/api/chats/${encodeURIComponent(targetChatUuid)}/voice-messages`, {
        method: "POST", headers: { "X-Visitor-Session": sessionUuid }, body: form,
        retries: MESSAGE_RETRY_COUNT, timeoutMs: MESSAGE_TIMEOUT_MS,
      });
      setMessages((current) => deduplicateMessages([...current, {
        message_id: result.message_id, client_message_id: clientMessageId, sender_type: "visitor",
        message_type: "audio", message: "", created_at: result.created_at,
      }]));
      void loadMessages(targetChatUuid);
      return true;
    } catch (deliveryError) {
      const status = deliveryError instanceof SupportApiError ? deliveryError.status : 0;
      // A timed-out upload may already have been saved. Reconcile before
      // showing a failure; retrying uses the same client message ID.
      if (targetChatUuid && (status === 0 || status === 409 || status === 429 || status >= 500)) {
        const restored = await loadMessages(targetChatUuid);
        if (restored?.some((message) => message.client_message_id === clientMessageId && message.message_type === "audio")) return true;
      }
      setError("Voice message not sent. Please try again.");
      return false;
    } finally {
      setSending(false);
    }
  }, [api, chat, loadMessages, sending, sessionUuid]);

  const retry = useCallback(async (messageId: number) => {
    if (sending) return false;
    const failed = messages.find((message) => message.message_id === messageId && message.failed);
    if (!failed) return false;
    setSending(true); setError(null);
    setMessages((current) => current.map((message) => message.message_id === messageId ? { ...message, failed: false, pending: true } : message));
    try { return await deliver({ ...failed, failed: false, pending: true }); }
    finally { setSending(false); }
  }, [deliver, messages, sending]);

  const markRead = useCallback(async () => {
    if (api && chat) await api.request(`/api/chats/${encodeURIComponent(chat.chat_uuid)}/read`, { method: "POST", retries: 0, timeoutMs: 5_000 }).catch(() => undefined);
  }, [api, chat]);

  const sendTyping = useCallback(async (typing: boolean) => {
    if (api && chat) await api.request(`/api/chats/${encodeURIComponent(chat.chat_uuid)}/typing`, { method: "POST", body: { typing }, retries: 0, timeoutMs: 5_000 }).catch(() => undefined);
  }, [api, chat]);

  return { chat, setChat, messages, loading, setLoading, sending, error, send, sendVoice, retry, restore, loadMessages, addRealtimeMessage, markRead, sendTyping };
}

function createClientMessageId() {
  return crypto.randomUUID();
}

function messageMatchesTranscript(message: DisplayMessage, restored: ChatMessage[]) {
  return restored.some((saved) => saved.client_message_id
    ? saved.client_message_id === message.client_message_id
    : saved.sender_type === message.sender_type && saved.message === message.message);
}

function currentMessageMatchesTranscript(current: DisplayMessage[], restored: ChatMessage[]) {
  return current.some((message) => message.message_id < 0 && messageMatchesTranscript(message, restored));
}

function chatTiming(event: string, details: Record<string, unknown>) {
  if (process.env.NODE_ENV === "development") console.info("[support-chat-timing]", { event, at: performance.now(), ...details });
}
