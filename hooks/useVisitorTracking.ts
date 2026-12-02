import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { SupportApiError, type SupportApi } from "@/lib/support/api";
import { safeCurrentUrl } from "@/lib/support/identity";

const sentPageViews = new Set<string>();

export function useVisitorTracking(api: SupportApi | null, sessionUuid: string | null, onInvalidSession: () => void) {
  const pathname = usePathname();
  const currentUrl = useRef("");

  useEffect(() => {
    if (!api || !sessionUuid) return;
    let active = true;
    let heartbeatTimer: ReturnType<typeof setTimeout> | null = null;

    const activity = async (pageView: boolean, keepalive = false) => {
      currentUrl.current = safeCurrentUrl();
      const viewKey = `${sessionUuid}:${currentUrl.current}`;
      if (pageView && sentPageViews.has(viewKey)) return;
      if (pageView) sentPageViews.add(viewKey);
      try {
        await api.request("/api/widget/visitor/activity", {
          method: "POST", keepalive, retries: keepalive ? 0 : 1,
          body: {
            session_uuid: sessionUuid,
            current_url: currentUrl.current,
            ...(pageView ? { page_url: currentUrl.current, page_title: document.title.slice(0, 255) } : {}),
            is_online: true,
          },
        });
      } catch (error) {
        if (error instanceof SupportApiError && error.status === 404) onInvalidSession();
      }
    };

    const scheduleHeartbeat = () => {
      if (heartbeatTimer) clearTimeout(heartbeatTimer);
      heartbeatTimer = setTimeout(async () => {
        if (document.visibilityState === "visible") await activity(false);
        if (active) scheduleHeartbeat();
      }, 25_000);
    };
    const onVisible = () => { if (document.visibilityState === "visible") void activity(false); };
    void activity(true);
    scheduleHeartbeat();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      active = false;
      if (heartbeatTimer) clearTimeout(heartbeatTimer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [api, onInvalidSession, pathname, sessionUuid]);

  useEffect(() => {
    if (!api || !sessionUuid) return;
    const offline = () => {
      void api.request("/api/widget/visitor/activity", {
        method: "POST", keepalive: true, retries: 0,
        body: { session_uuid: sessionUuid, current_url: safeCurrentUrl(), is_online: false },
      }).catch(() => undefined);
    };
    window.addEventListener("pagehide", offline);
    return () => window.removeEventListener("pagehide", offline);
  }, [api, sessionUuid]);
}
