import { Phone } from "lucide-react";
import styles from "./SupportWidget.module.css";

export function OutgoingCallAction({ busy, error, onStart }: {
  busy: boolean;
  error: string | null;
  onStart: () => void;
}) {
  return <div className={styles.outgoingAction}>
    <button type="button" onClick={onStart} disabled={busy}>
      <Phone size={16} aria-hidden="true" />{busy ? "Preparing call…" : "Call an agent"}
    </button>
    {error && <p role="alert">{error}</p>}
  </div>;
}
