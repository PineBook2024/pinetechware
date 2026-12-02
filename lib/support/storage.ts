const visitorKey = (siteId: number) => `support:${siteId}:visitor_uuid`;
const sessionKey = (siteId: number) => `support:${siteId}:session_uuid`;

function safeStorage(kind: "localStorage" | "sessionStorage"): Storage | null {
  if (typeof window === "undefined") return null;
  try { return window[kind]; } catch { return null; }
}

export function getOrCreateVisitorUuid(siteId: number): string {
  const storage = safeStorage("localStorage");
  const stored = storage?.getItem(visitorKey(siteId));
  if (stored) return stored;
  const uuid = crypto.randomUUID();
  storage?.setItem(visitorKey(siteId), uuid);
  return uuid;
}

export const getSessionUuid = (siteId: number): string | null => safeStorage("sessionStorage")?.getItem(sessionKey(siteId)) ?? null;
export const setSessionUuid = (siteId: number, uuid: string): void => { safeStorage("sessionStorage")?.setItem(sessionKey(siteId), uuid); };
export const clearSessionUuid = (siteId: number): void => { safeStorage("sessionStorage")?.removeItem(sessionKey(siteId)); };
