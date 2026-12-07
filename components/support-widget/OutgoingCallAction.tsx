import { useState } from "react";
import { Phone } from "lucide-react";
import styles from "./SupportWidget.module.css";

export function OutgoingCallAction({ recordingEnabled, busy, error, onStart }: {
  recordingEnabled: boolean;
  busy: boolean;
  error: string | null;
  onStart: (recordingConsent: boolean) => void;
}) {
  const [consent, setConsent] = useState(false);
  return <div className={styles.outgoingAction}>
    {/* Temporarily disabled
    {recordingEnabled && <label className={styles.outgoingConsent}>
      <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} />
      I agree to this call being recorded for transcription and support quality.
    </label>}
    <button type="button" onClick={() => onStart(consent)} disabled={busy || (recordingEnabled && !consent)}>
      <Phone size={16} aria-hidden="true" />{busy ? "Preparing call…" : "Call an agent"}
    </button>
    */}
    {error && <p role="alert">{error}</p>}
  </div>;
}
