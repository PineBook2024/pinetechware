import { MessageCircleMore, X } from "lucide-react";
import styles from "./SupportWidget.module.css";

interface Props { open: boolean; unread: number; disabled?: boolean; busy?: boolean; onClick: () => void; }

export function WidgetLauncher({ open, unread, disabled, busy, onClick }: Props) {
  return (
    <button className={`${styles.launcher} ${open ? styles.launcherOpen : ""}`} type="button" onClick={onClick} disabled={disabled} aria-busy={busy || undefined} aria-label={open ? "Close support chat" : "Open support chat"} aria-expanded={open}>
      {open ? <X aria-hidden="true" size={27} strokeWidth={1.9} /> : <MessageCircleMore aria-hidden="true" size={27} strokeWidth={1.9} />}
      {!open && <span className={styles.launcherGreeting} aria-hidden="true"><strong>Hi there!</strong><span>Talk to a human</span></span>}
      {!open && unread > 0 && <span className={styles.badge} aria-label={`${unread} unread messages`}>{Math.min(unread, 99)}</span>}
    </button>
  );
}
