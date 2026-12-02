import Echo from "laravel-echo";
import Pusher from "pusher-js";
import type { SupportEnvironment } from "./config";

export function createRealtime(config: SupportEnvironment, sessionUuid: string | (() => string | null)): Echo<"reverb"> {
  if (typeof window !== "undefined") (window as typeof window & { Pusher: typeof Pusher }).Pusher = Pusher;
  return new Echo({
    broadcaster: "reverb", key: config.reverbKey, wsHost: config.reverbHost,
    wsPort: config.reverbPort, wssPort: config.reverbPort,
    forceTLS: config.reverbScheme === "https", enabledTransports: ["ws", "wss"],
    channelAuthorization: {
      endpoint: `${config.apiUrl}/api/widget/broadcasting/auth`, transport: "ajax",
      headers: { Accept: "application/json", "X-Widget-Key": config.widgetKey },
      paramsProvider: () => ({ session_uuid: typeof sessionUuid === "function" ? sessionUuid() : sessionUuid }),
    },
  });
}
