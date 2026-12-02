import { useCallback, useEffect, useMemo, useState } from "react";
import { createSupportApi, SupportApiError } from "@/lib/support/api";
import type { SupportEnvironment } from "@/lib/support/config";
import { detectDeviceType, getUtmValues, safeCurrentUrl } from "@/lib/support/identity";
import { clearSessionUuid, getOrCreateVisitorUuid, getSessionUuid, setSessionUuid } from "@/lib/support/storage";
import type { VisitorSession } from "@/lib/support/types";

const initialization = new Map<number, Promise<VisitorSession>>();

export function useVisitorSession(config: SupportEnvironment | null) {
  const api = useMemo(() => config ? createSupportApi(config) : null, [config]);
  const [session, setSession] = useState<VisitorSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const retry = useCallback(() => { setError(null); setAttempt((value) => value + 1); }, []);
  const invalidate = useCallback(() => {
    if (!config) return;
    clearSessionUuid(config.siteId);
    initialization.delete(config.siteId);
    setSession(null);
    setAttempt((value) => value + 1);
  }, [config]);

  useEffect(() => {
    if (!config || !api) return;
    let active = true;
    const initialize = async (allowStoredSession: boolean): Promise<VisitorSession> => {
      const currentUrl = safeCurrentUrl();
      const existing = allowStoredSession ? getSessionUuid(config.siteId) : null;
      try {
        return await api.request<VisitorSession>("/api/widget/visitor/init", {
          method: "POST",
          timeoutMs: 10_000,
          body: {
            visitor_uuid: getOrCreateVisitorUuid(config.siteId),
            ...(existing ? { session_uuid: existing } : {}),
            landing_url: currentUrl,
            current_url: currentUrl,
            referrer_url: document.referrer || null,
            ...getUtmValues(currentUrl),
            device_type: detectDeviceType(),
          },
        });
      } catch (requestError) {
        if (existing && requestError instanceof SupportApiError && (requestError.status === 404 || requestError.status === 422)) {
          clearSessionUuid(config.siteId);
          return initialize(false);
        }
        throw requestError;
      }
    };

    let pending = initialization.get(config.siteId);
    if (!pending) {
      pending = initialize(true);
      initialization.set(config.siteId, pending);
      pending.catch(() => initialization.delete(config.siteId));
    }
    pending.then((value) => {
      if (!active) return;
      setSessionUuid(config.siteId, value.session_uuid);
      setSession(value);
      setError(null);
    }).catch((requestError: unknown) => {
      if (active) setError(requestError instanceof SupportApiError ? requestError.message : "Support is temporarily unavailable.");
    });
    return () => { active = false; };
  }, [api, attempt, config]);

  return { api, session, error, retry, invalidate };
}
