import { useEffect, useState } from "react";
import type { SupportApi } from "@/lib/support/api";

export function VoiceMessagePlayer({ api, sessionUuid, chatUuid, messageId }: {
  api: SupportApi | null;
  sessionUuid: string | null;
  chatUuid: string | null;
  messageId: number;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  const load = async () => {
    if (!api?.requestAudio || !sessionUuid || !chatUuid) return;
    setLoading(true);
    setError(null);
    try {
      const blob = await api.requestAudio(`/api/chats/${encodeURIComponent(chatUuid)}/messages/${messageId}/audio`, sessionUuid);
      setUrl(URL.createObjectURL(blob));
    } catch {
      setError("Voice message could not be loaded. Try again.");
    } finally {
      setLoading(false);
    }
  };

  return <div>
    {url ? <audio controls preload="metadata" src={url} aria-label="Voice message" style={{ maxWidth: "100%", height: 36 }} /> : <button type="button" onClick={() => void load()} disabled={!api?.requestAudio || !sessionUuid || !chatUuid || loading} aria-label="Play voice message">{loading ? "Loading voice…" : "▶ Play voice message"}</button>}
    {error ? <p role="alert">{error}</p> : null}
  </div>;
}
