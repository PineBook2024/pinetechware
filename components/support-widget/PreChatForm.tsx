import React, { FormEvent, useState } from "react";
import styles from "./SupportWidget.module.css";

export function PreChatForm({ onContinue }: { onContinue: (message: string) => Promise<boolean> }) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!message.trim()) return;
    setBusy(true);
    try { await onContinue(message); }
    catch { /* The widget displays request failures next to the form. */ }
    finally { setBusy(false); }
  };
  return (
    <form className={styles.prechat} onSubmit={submit}>
      <label htmlFor="support-first-message">How can we help?</label>
      <textarea id="support-first-message" value={message} onChange={(event) => setMessage(event.target.value.slice(0, 5000))} maxLength={5000} rows={4} required />
      <button type="submit" disabled={busy || !message.trim()}>{busy ? "Starting…" : "Start chat"}</button>
    </form>
  );
}
