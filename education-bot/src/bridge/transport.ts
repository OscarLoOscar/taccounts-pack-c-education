export type InboundMedia = {
  kind: 'image' | 'document' | 'audio' | 'video';
  mimeType: string;
  path: string;
  fileName?: string;
};

export type InboundMessage = {
  id: string;
  chatId: string;
  senderId: string;
  senderPhone: string;
  isGroup: boolean;
  text: string;
  quotedText?: string;
  isForwarded?: boolean;
  media: InboundMedia[];
  timestampMs: number;
};

export type TransportStatus = {
  connected: boolean;
  healthState: 'healthy' | 'degraded' | 'offline';
  lifecycle: string;
  reconnectAttempts: number;
  lastInboundAt: number | null;
  lastOutboundAt: number | null;
  detail: string;
};

export type InboundHandler = (message: InboundMessage) => void;

export type GroupParticipant = {
  id: string;
  admin?: string | null;
};

export type GroupMetadata = {
  id: string;
  subject?: string;
  owner?: string;
  subjectOwner?: string;
  participants: GroupParticipant[];
};

export interface Transport {
  start(): Promise<void>;
  stop(): Promise<void>;
  sendText(target: string, text: string): Promise<void>;
  sendMedia(target: string, mediaPath: string, caption: string): Promise<void>;
  status(): TransportStatus;
  onMessage(handler: InboundHandler): void;
  groupMetadata?(jid: string): Promise<GroupMetadata | null>;
}

export type Logger = (line: string) => void;
