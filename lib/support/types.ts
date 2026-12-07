export type WidgetPosition = "left" | "right";

export interface WidgetConfig {
  site_id: number;
  site_name: string;
  theme_color?: string | null;
  position?: WidgetPosition | null;
  welcome_message?: string | null;
  call_enabled: boolean;
  recording_enabled?: boolean;
  chat_enabled: boolean;
  pre_chat_form_enabled?: boolean;
  offline_message_enabled?: boolean;
  business_hours?: unknown;
}

export interface VisitorSession { visitor_id: number; session_id: number; session_uuid: string; }
export interface ChatSummary { chat_uuid: string; status: string; assigned_agent_id?: number | null; assigned_agent_name?: string | null; assigned_agent_status?: string | null; bot_handled?: boolean; }

export interface ChatMessage {
  message_id: number;
  client_message_id?: string | null;
  chat_uuid?: string;
  sender_type: "visitor" | "agent" | "bot" | "system";
  sender_id?: number | null;
  message_type: "text" | "file" | "image" | string;
  message: string;
  attachment_id?: number | null;
  is_private_note?: boolean;
  delivery_status?: string;
  created_at: string;
}

export interface StartedChat extends ChatSummary {
  message_id?: number | null;
  created_at?: string | null;
}

export interface ChatTranscript extends ChatSummary { messages: ChatMessage[]; }

export interface IncomingCall {
  call_uuid: string;
  agent_id: number;
  agent_name: string;
  department?: string | { id?: number; name?: string } | null;
  direction?: string;
  timeout_seconds?: number;
  recording_requested?: boolean;
  timestamp?: string;
  status?: string;
}

export interface AcceptedCall {
  call_uuid: string;
  room: string;
  visitor_token: string;
  ice_servers: RTCIceServer[];
  audio_profile?: Record<string, unknown> | null;
}

export type CallSignalType = "offer" | "answer" | "candidate" | "ice_candidate" | "renegotiate" | "ready" | "restart_requested" | "bye";

export interface CallSignalEvent {
  signal_id?: number;
  call_uuid: string;
  from: "agent" | "visitor";
  type: CallSignalType;
  payload: Record<string, unknown>;
}

export type VisitorCallPhase = "ringing" | "accepted" | "accepting" | "connecting" | "connected" | "reconnecting" | "ending" | "ended" | "rejected" | "error";

export type CallQualityLevel = "good" | "fair" | "poor" | "unknown";

export interface ValidationErrors { [field: string]: string[]; }
