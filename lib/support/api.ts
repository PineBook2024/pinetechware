import type { SupportEnvironment } from "./config";
import type { ValidationErrors } from "./types";

interface ApiEnvelope<T> { success: boolean; message?: string; data: T; errors?: ValidationErrors; }

export class SupportApiError extends Error {
  constructor(public readonly status: number, message: string, public readonly validationErrors?: ValidationErrors) {
    super(message);
    this.name = "SupportApiError";
  }
}

interface RequestOptions extends Omit<RequestInit, "body"> { body?: unknown; retries?: number; timeoutMs?: number; }
const TRANSIENT_STATUSES = new Set([429, 500, 502, 503, 504]);

export function createSupportApi(config: SupportEnvironment) {
  async function requestAudio(path: string, sessionUuid: string): Promise<Blob> {
    const response = await fetch(`${config.apiUrl}${path}`, {
      headers: {
        Accept: "audio/*",
        "X-Widget-Key": config.widgetKey,
        "X-Visitor-Session": sessionUuid,
      },
    });
    if (!response.ok) throw new SupportApiError(response.status, "Voice message could not be loaded.");
    return response.blob();
  }
  async function requestFile(path: string, sessionUuid: string): Promise<{ blob: Blob; filename: string | null }> {
    const response = await fetch(`${config.apiUrl}${path}`, {
      headers: {
        Accept: "application/octet-stream",
        "X-Widget-Key": config.widgetKey,
        "X-Visitor-Session": sessionUuid,
      },
    });
    if (!response.ok) throw new SupportApiError(response.status, "The file could not be loaded.");
    const disposition = response.headers.get("Content-Disposition");
    const encodedFilename = disposition?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
    const plainFilename = disposition?.match(/filename="?([^";]+)"?/i)?.[1];
    const filename = encodedFilename ? decodeURIComponent(encodedFilename) : plainFilename ?? null;
    return { blob: await response.blob(), filename };
  }

  async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const { body, retries = 2, timeoutMs, headers, signal: callerSignal, ...init } = options;
    const isFormData = typeof FormData !== "undefined" && body instanceof FormData;
    const requestHeaders = new Headers(headers);
    requestHeaders.set("Accept", "application/json");
    requestHeaders.set("X-Widget-Key", config.widgetKey);
    if (body !== undefined && !isFormData) requestHeaders.set("Content-Type", "application/json");
    const requestController = timeoutMs || callerSignal ? new AbortController() : null;
    let timedOut = false;
    const abortFromCaller = () => requestController?.abort(callerSignal?.reason);
    callerSignal?.addEventListener("abort", abortFromCaller, { once: true });
    if (callerSignal?.aborted) abortFromCaller();
    const timeout = timeoutMs ? setTimeout(() => { timedOut = true; requestController?.abort(); }, timeoutMs) : null;
    const signal = requestController?.signal;
    let attempt = 0;
    try {
      while (true) {
        try {
          const response = await fetch(`${config.apiUrl}${path}`, { ...init, signal, headers: requestHeaders, body: body === undefined ? undefined : isFormData ? body : JSON.stringify(body) });
        let envelope: ApiEnvelope<T> | null = null;
        try { envelope = (await response.json()) as ApiEnvelope<T>; } catch { /* safe fallback below */ }
        if (!response.ok || !envelope?.success) {
          const error = new SupportApiError(response.status, envelope?.message || "The support service could not complete the request.", envelope?.errors);
          if (attempt < retries && TRANSIENT_STATUSES.has(response.status)) { await delay(400 * 2 ** attempt++, signal); continue; }
          throw error;
        }
        return envelope.data;
        } catch (error) {
          if (timedOut) throw new SupportApiError(0, "The support request timed out. Please try again.");
          if (callerSignal?.aborted) throw new DOMException("Aborted", "AbortError");
          if (error instanceof SupportApiError || (error instanceof DOMException && error.name === "AbortError")) throw error;
          if (attempt < retries) { await delay(400 * 2 ** attempt++, signal); continue; }
          throw new SupportApiError(0, "The support service is temporarily unreachable.");
        }
      }
    } finally {
      if (timeout) clearTimeout(timeout);
      callerSignal?.removeEventListener("abort", abortFromCaller);
    }
  }
  return { request, requestAudio, requestFile };
}

function delay(milliseconds: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, milliseconds);
    signal?.addEventListener("abort", () => { clearTimeout(timer); reject(new DOMException("Aborted", "AbortError")); }, { once: true });
  });
}
export type SupportApi = {
  request: <T>(path: string, options?: RequestOptions) => Promise<T>;
  requestAudio?: (path: string, sessionUuid: string) => Promise<Blob>;
  requestFile?: (path: string, sessionUuid: string) => Promise<{ blob: Blob; filename: string | null }>;
};
