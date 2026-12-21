export type MessageType = 'text' | 'media' | 'system';

export interface ReactionItem {
  emoji: string;
  memberId: number;
}

export interface ReplyPreview {
  id: number;
  memberId: number;
  body: string;
  type: MessageType;
  deletedAt: string | null;
}

export interface ReceiptState {
  deliveredAt: string | null;
  readAt: string | null;
}

export type LocalSendStatus = 'sending' | 'failed';

export interface ChatMessage {
  id: number; // negative temporary id for optimistic local messages
  roomId: number;
  memberId: number;
  clientId: string;
  body: string;
  type: MessageType;
  replyTo: number | null;
  replyPreview: ReplyPreview | null;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  reactions: ReactionItem[];
  receipt: ReceiptState;
  localStatus?: LocalSendStatus;
}

export interface UploadMediaPayload {
  kind: 'upload';
  mediaType: 'image' | 'video' | 'audio';
  url: string;
  thumbUrl?: string;
  width?: number;
  height?: number;
  mimeType: string;
  size: number;
  filename: string;
  caption?: string;
}

export interface MemberSummary {
  id: number;
  name: string;
  displayName?: string;
  email?: string | null;
  savedName?: string | null;
  emailVerified?: boolean;
  isAdmin?: boolean;
  isMe?: boolean;
  joinedAt?: string;
  lastSeenAt?: string | null;
}
