const SENSITIVE_QUERY_KEYS = /^(token|access_token|auth|authorization|password|secret|key|email|phone)$/i;

export function safeCurrentUrl(): string {
  if (typeof window === "undefined") return "";
  const url = new URL(window.location.href);
  url.username = "";
  url.password = "";
  url.hash = "";
  [...url.searchParams.keys()].forEach((key) => { if (SENSITIVE_QUERY_KEYS.test(key)) url.searchParams.delete(key); });
  return url.toString().slice(0, 2000);
}

export function detectDeviceType(): "desktop" | "mobile" | "tablet" | "unknown" {
  if (typeof window === "undefined") return "unknown";
  if (window.innerWidth < 768) return "mobile";
  if (window.innerWidth < 1024) return "tablet";
  return window.innerWidth ? "desktop" : "unknown";
}

export function getUtmValues(url: string): Record<"utm_source" | "utm_medium" | "utm_campaign", string | null> {
  const params = new URL(url).searchParams;
  return { utm_source: params.get("utm_source"), utm_medium: params.get("utm_medium"), utm_campaign: params.get("utm_campaign") };
}
