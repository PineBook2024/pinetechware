import { Phone } from "lucide-react";
import styles from "./SupportWidget.module.css";

export function OutgoingCallAction({ busy, onStart }: {
  busy: boolean;
  onStart: () => void;
}) {
  return <button
    type="button"
    className={styles.headerCallButton}
    onClick={onStart}
    disabled={busy}
    aria-label={busy ? "Preparing call" : "Call an agent"}
    aria-busy={busy}
    title={busy ? "Preparing call" : "Call an agent"}
  >
    <Phone size={20} aria-hidden="true" />
  </button>;
}
