import { MessageCircleMore } from "lucide-react";
import styles from "./SupportWidget.module.css";

interface Props { open: boolean; unread: number; disabled?: boolean; busy?: boolean; onClick: () => void; }

export function WidgetLauncher({ open, unread, disabled, busy, onClick }: Props) {
  return (
    <button className={styles.launcher} type="button" onClick={onClick} disabled={disabled} aria-busy={busy || undefined} aria-label={open ? "Close support chat" : "Open support chat"} aria-expanded={open}>
      <MessageCircleMore aria-hidden="true" size={27} strokeWidth={1.9} />
      {unread > 0 && <span className={styles.badge} aria-label={`${unread} unread messages`}>{Math.min(unread, 99)}</span>}
    </button>
  );
}
