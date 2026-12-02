export interface SupportEnvironment {
  apiUrl: string;
  siteId: number;
  widgetKey: string;
  reverbKey: string;
  reverbHost: string;
  reverbPort: number;
  reverbScheme: "http" | "https";
}

export interface SupportConfigResult { config: SupportEnvironment | null; error: string | null; }

export function parseSupportConfig(env: Record<string, string | undefined> = process.env): SupportConfigResult {
  const apiUrl = env.NEXT_PUBLIC_SUPPORT_API_URL?.replace(/\/+$/, "") ?? "";
  const siteId = Number(env.NEXT_PUBLIC_SUPPORT_SITE_ID);
  const widgetKey = env.NEXT_PUBLIC_SUPPORT_WIDGET_KEY?.trim() ?? "";
  const reverbKey = env.NEXT_PUBLIC_REVERB_APP_KEY?.trim() ?? "";
  const reverbHost = env.NEXT_PUBLIC_REVERB_HOST?.trim() ?? "";
  const reverbPort = Number(env.NEXT_PUBLIC_REVERB_PORT);
  const scheme = env.NEXT_PUBLIC_REVERB_SCHEME;
  const missing: string[] = [];
  if (!apiUrl) missing.push("NEXT_PUBLIC_SUPPORT_API_URL");
  if (!Number.isInteger(siteId) || siteId <= 0) missing.push("NEXT_PUBLIC_SUPPORT_SITE_ID");
  if (!widgetKey) missing.push("NEXT_PUBLIC_SUPPORT_WIDGET_KEY");
  if (!reverbKey) missing.push("NEXT_PUBLIC_REVERB_APP_KEY");
  if (!reverbHost) missing.push("NEXT_PUBLIC_REVERB_HOST");
  if (!Number.isInteger(reverbPort) || reverbPort <= 0) missing.push("NEXT_PUBLIC_REVERB_PORT");
  if (scheme !== "http" && scheme !== "https") missing.push("NEXT_PUBLIC_REVERB_SCHEME");
  if (missing.length) return { config: null, error: `Support widget is not configured: ${missing.join(", ")}` };
  return { config: { apiUrl, siteId, widgetKey, reverbKey, reverbHost, reverbPort, reverbScheme: scheme as "http" | "https" }, error: null };
}

export const supportConfigResult = parseSupportConfig({
  NEXT_PUBLIC_SUPPORT_API_URL: process.env.NEXT_PUBLIC_SUPPORT_API_URL,
  NEXT_PUBLIC_SUPPORT_SITE_ID: process.env.NEXT_PUBLIC_SUPPORT_SITE_ID,
  NEXT_PUBLIC_SUPPORT_WIDGET_KEY: process.env.NEXT_PUBLIC_SUPPORT_WIDGET_KEY,
  NEXT_PUBLIC_REVERB_APP_KEY: process.env.NEXT_PUBLIC_REVERB_APP_KEY,
  NEXT_PUBLIC_REVERB_HOST: process.env.NEXT_PUBLIC_REVERB_HOST,
  NEXT_PUBLIC_REVERB_PORT: process.env.NEXT_PUBLIC_REVERB_PORT,
  NEXT_PUBLIC_REVERB_SCHEME: process.env.NEXT_PUBLIC_REVERB_SCHEME,
});
