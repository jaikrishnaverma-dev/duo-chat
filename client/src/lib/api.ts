import { ChatMessage, MemberSummary } from './types';

export interface EcoUser {
  spentUserId: number;
  email: string;
  name: string;
}

export interface AuthMeResponse {
  authenticated: boolean;
  user: EcoUser | null;
  providerUrl?: string;
}

export interface EcoLauncherApp {
  app_key: string;
  display_name: string;
  description: string;
  logo_url: string | null;
  app_url: string;
  icon_key: string;
}

export type RoomType = 'direct' | 'group' | 'flexible';
export type LockMode = 'auto' | 'always' | 'never';

export interface LastMessageSummary {
  text: string;
  type: 'text' | 'media' | 'system';
  isMine: boolean;
  createdAt: string;
}

export interface PendingInviteSummary {
  token: string;
  roomSlug: string;
  roomName: string;
  roomType: RoomType;
  inviterName: string;
  createdAt: string;
}

export interface InviteInfo {
  token: string;
  roomSlug: string;
  roomName: string;
  roomType: RoomType;
  inviterName: string;
  invitedEmailMasked: string;
  invitedEmail?: string;
  accepted: boolean;
  emailMatches: boolean;
  requiresLogin: boolean;
}

export interface ContactSuggestion {
  email: string;
  displayName: string;
  savedName: string | null;
}

export interface MyRoomSummary {
  id: number;
  slug: string;
  name: string;
  roomType?: RoomType;
  isGroup?: boolean;
  isDirect?: boolean;
  memberId: number;
  memberName: string;
  partnerName: string | null;
  partnerEmail?: string | null;
  savedContactName?: string | null;
  memberCount: number;
  maxMembers?: number;
  allowExtraMembers?: boolean;
  unreadCount?: number;
  lockMode?: LockMode;
  isLocked?: boolean;
  isPinned?: boolean;
  isMuted?: boolean;
  lastMessage?: LastMessageSummary | null;
  pendingInviteEmail?: string | null;
  pendingInviteUrl?: string | null;
  lastActivityAt: string;
}

export interface RoomInfoResponse {
  room: {
    id?: number;
    slug: string;
    name: string;
    roomType?: RoomType;
    isGroup?: boolean;
    isDirect?: boolean;
    canConvertToGroup?: boolean;
    memberCount: number;
    maxMembers?: number;
    allowExtraMembers?: boolean;
    passwordEnabled?: boolean;
    aiName?: string;
    aiPrompt?: string | null;
    isFull: boolean;
    isCreator?: boolean;
    lockMode?: LockMode;
    isLocked?: boolean;
    isPinned?: boolean;
    isMuted?: boolean;
    partnerEmail?: string | null;
    savedContactName?: string | null;
    createdAt?: string;
  };
  isMember: boolean;
  canLinkAccount?: boolean;
  me?: {
    id: number;
    name: string;
    email?: string | null;
    joinedAt?: string;
  };
  partner?: MemberSummary | null;
  members?: MemberSummary[];
}

export interface CreateRoomResult {
  room: {
    id: number;
    slug: string;
    name: string;
    memberCount: number;
    maxMembers?: number;
    allowExtraMembers?: boolean;
    passwordEnabled?: boolean;
    aiName?: string;
    aiPrompt?: string | null;
    isFull: boolean;
    isCreator?: boolean;
  };
  member: {
    id: number;
    name: string;
  };
  shareUrl: string;
}

export interface JoinRoomResult {
  room: {
    id: number;
    slug: string;
    name: string;
    memberCount?: number;
    maxMembers?: number;
    allowExtraMembers?: boolean;
    isFull?: boolean;
  };
  member: {
    id: number;
    name: string;
  };
  rejoined?: boolean;
}

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(init?.headers || {}),
    },
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`) as Error & {
      status?: number;
      code?: string;
    };
    err.status = res.status;
    if (typeof data.code === 'string') err.code = data.code;
    throw err;
  }
  return data as T;
}

export interface AiToolEvent {
  serverId: number;
  serverName: string;
  toolName: string;
  ok: boolean;
  summary: string;
}

export interface AiChatMessage {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  model?: string | null;
  toolEvents?: AiToolEvent[];
  createdAt: string;
}

export interface AiMcpServer {
  id: number;
  name: string;
  serverUrl: string;
  hasAuthToken: boolean;
  description: string | null;
  enabled: boolean;
  isDefault: boolean;
  disabledTools: string[];
  tools: Array<{ name: string; description: string; disabled: boolean }>;
  statusError?: string;
}

export interface AiMcpWorkflow {
  id: string;
  name: string;
  slug: string;
  mcpUrl: string;
  toolAllowlist: string[];
  scopes: string[];
  instructions: string | null;
  isDefault: boolean;
}

export interface ActiveWorkflow {
  slug: string;
  name: string;
  mcpUrl: string;
  instructions: string | null;
}

export const api = {
  getAiWorkflows: () =>
    apiFetch<{
      workflows: AiMcpWorkflow[];
      activeWorkflow: ActiveWorkflow | null;
      activeSlug: string | null;
      error?: string;
    }>('/api/ai/workflows'),

  setActiveAiWorkflow: (payload: {
    slug: string;
    name: string;
    mcpUrl: string;
    instructions?: string | null;
  }) =>
    apiFetch<{ ok: boolean; activeWorkflow: ActiveWorkflow }>('/api/ai/workflows/active', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  getAiMessages: () => apiFetch<{ messages: AiChatMessage[] }>('/api/ai/messages'),

  sendAiMessage: (message: string) =>
    apiFetch<{ ok: boolean; userMessageId: number; assistantMessage: AiChatMessage }>(
      '/api/ai/chat',
      { method: 'POST', body: JSON.stringify({ message }) }
    ),

  clearAiMessages: () => apiFetch<{ ok: boolean }>('/api/ai/messages', { method: 'DELETE' }),

  getMcpServers: (discover = false) =>
    apiFetch<{ servers: AiMcpServer[] }>(`/api/ai/mcp-servers${discover ? '?discover=1' : ''}`),

  addMcpServer: (payload: {
    name: string;
    serverUrl: string;
    authToken?: string;
    description?: string;
  }) =>
    apiFetch<{ ok: boolean; id: number }>('/api/ai/mcp-servers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateMcpServer: (
    id: number,
    payload: {
      name?: string;
      serverUrl?: string;
      authToken?: string;
      enabled?: boolean;
      disabledTools?: string[];
    }
  ) =>
    apiFetch<{ ok: boolean }>(`/api/ai/mcp-servers/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteMcpServer: (id: number) =>
    apiFetch<{ ok: boolean }>(`/api/ai/mcp-servers/${id}`, { method: 'DELETE' }),

  getAuthMe: () => apiFetch<AuthMeResponse>('/api/auth/me'),

  getEcoApps: () => apiFetch<{ success: boolean; apps: EcoLauncherApp[] }>('/api/auth/eco/apps'),

  logoutAuth: () =>
    apiFetch<{ ok: boolean }>('/api/auth/logout', {
      method: 'POST',
    }),

  linkRoomAccount: (slug: string) =>
    apiFetch<{ ok: boolean; email: string }>(`/api/rooms/${encodeURIComponent(slug)}/link`, {
      method: 'POST',
    }),

  getContacts: () =>
    apiFetch<{
      contacts: Array<{ email: string; savedName: string; updatedAt: string }>;
      suggestions: ContactSuggestion[];
    }>('/api/contacts'),

  saveContact: (payload: { email: string; name: string }) =>
    apiFetch<{ ok: boolean; email: string; savedName: string }>('/api/contacts', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteContact: (email: string) =>
    apiFetch<{ ok: boolean }>(`/api/contacts/${encodeURIComponent(email)}`, {
      method: 'DELETE',
    }),

  createGroupChat: (payload: {
    groupName: string;
    memberName?: string;
    memberEmails?: string[];
    password?: string;
  }) =>
    apiFetch<{
      room: { id: number; slug: string; name: string; roomType: RoomType };
      invitedEmails: string[];
      shareUrl: string;
    }>('/api/rooms/group', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listMyRooms: () =>
    apiFetch<{ rooms: MyRoomSummary[]; pendingInvites?: PendingInviteSummary[] }>('/api/rooms'),

  createDirectChat: (payload: { email: string; memberName?: string; label?: string }) =>
    apiFetch<{
      alreadyExists: boolean;
      room: { id: number; slug: string; name: string; roomType: RoomType };
      invitedEmail?: string;
      shareUrl: string;
    }>('/api/rooms/direct', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getInvite: (token: string) =>
    apiFetch<{ invite: InviteInfo }>(`/api/invites/${encodeURIComponent(token)}`),

  acceptInvite: (token: string, payload?: { memberName?: string }) =>
    apiFetch<{
      ok: boolean;
      room: { id: number; slug: string; name: string; roomType: RoomType };
      member: { id: number; name: string };
    }>(`/api/invites/${encodeURIComponent(token)}/accept`, {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),

  getPinStatus: () =>
    apiFetch<{ hasPin: boolean; signedIn: boolean }>('/api/pin/status'),

  setupPin: (pin: string) =>
    apiFetch<{ ok: boolean; hasPin: boolean }>('/api/pin/setup', {
      method: 'POST',
      body: JSON.stringify({ pin }),
    }),

  changePin: (currentPin: string, newPin: string) =>
    apiFetch<{ ok: boolean }>('/api/pin/change', {
      method: 'PATCH',
      body: JSON.stringify({ currentPin, newPin }),
    }),

  verifyPin: (pin: string) =>
    apiFetch<{ ok: boolean }>('/api/pin/verify', {
      method: 'POST',
      body: JSON.stringify({ pin }),
    }),

  requestPinReset: () =>
    apiFetch<{ ok: boolean; maskedEmail: string }>('/api/pin/request-reset', {
      method: 'POST',
    }),

  confirmPinReset: (token: string, newPin: string) =>
    apiFetch<{ ok: boolean; maskedEmail: string }>('/api/pin/confirm-reset', {
      method: 'POST',
      body: JSON.stringify({ token, newPin }),
    }),

  updateRoomPreferences: (
    slug: string,
    payload: { lockMode?: LockMode; isPinned?: boolean; isMuted?: boolean; pin?: string }
  ) =>
    apiFetch<{
      ok: boolean;
      lockMode: LockMode;
      isLocked: boolean;
      isPinned: boolean;
      isMuted: boolean;
    }>(`/api/rooms/${encodeURIComponent(slug)}/preferences`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  forgetRoom: (slug: string) =>
    apiFetch<{ ok: boolean }>(`/api/rooms/${encodeURIComponent(slug)}/forget`, {
      method: 'POST',
    }),

  forwardMessage: (slug: string, payload: { body: string; type?: 'text' | 'media' }) =>
    apiFetch<{ ok: boolean; message: ChatMessage }>(
      `/api/rooms/${encodeURIComponent(slug)}/forward`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  createRoom: (payload: {
    roomName: string;
    memberName: string;
    password: string;
    allowExtraMembers?: boolean;
    roomType?: RoomType;
  }) =>
    apiFetch<CreateRoomResult>('/api/rooms', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  removeRoomMember: (slug: string, memberId: number) =>
    apiFetch<{ ok: boolean; removedId: number; memberCount: number }>(
      `/api/rooms/${encodeURIComponent(slug)}/members/${memberId}`,
      { method: 'DELETE' }
    ),

  addRoomMember: (slug: string, email: string) =>
    apiFetch<{ ok: boolean; invitedEmail: string; shareUrl: string; emailSent?: boolean }>(
      `/api/rooms/${encodeURIComponent(slug)}/members`,
      { method: 'POST', body: JSON.stringify({ email }) }
    ),

  updateRoomPassword: (slug: string, payload: { enabled: boolean; password?: string }) =>
    apiFetch<{ ok: boolean; passwordEnabled: boolean }>(
      `/api/rooms/${encodeURIComponent(slug)}/password`,
      { method: 'PATCH', body: JSON.stringify(payload) }
    ),

  updateRoomAiName: (slug: string, aiName: string) =>
    apiFetch<{ ok: boolean; aiName: string }>(
      `/api/rooms/${encodeURIComponent(slug)}/ai-name`,
      { method: 'PATCH', body: JSON.stringify({ aiName }) }
    ),

  updateRoomAiPrompt: (slug: string, aiPrompt: string | null) =>
    apiFetch<{ ok: boolean; aiPrompt: string | null }>(
      `/api/rooms/${encodeURIComponent(slug)}/ai-prompt`,
      { method: 'PATCH', body: JSON.stringify({ aiPrompt }) }
    ),

  updateRoomSettings: (slug: string, payload: { allowExtraMembers: boolean }) =>
    apiFetch<{
      ok: boolean;
      maxMembers: number;
      allowExtraMembers: boolean;
      memberCount: number;
      isFull: boolean;
    }>(`/api/rooms/${encodeURIComponent(slug)}/settings`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  getRoom: (slug: string) => apiFetch<RoomInfoResponse>(`/api/rooms/${encodeURIComponent(slug)}`),

  joinRoom: (slug: string, payload: { memberName: string; password: string }) =>
    apiFetch<JoinRoomResult>(`/api/rooms/${encodeURIComponent(slug)}/join`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  verifyPassword: (slug: string, password: string) =>
    apiFetch<{ ok: boolean }>(`/api/rooms/${encodeURIComponent(slug)}/verify-password`, {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),

  deleteRoom: (slug: string) =>
    apiFetch<{ ok: boolean }>(`/api/rooms/${encodeURIComponent(slug)}`, {
      method: 'DELETE',
    }),

  getMessages: (slug: string, opts: { before?: number; after?: number; limit?: number } = {}) => {
    const params = new URLSearchParams();
    if (opts.before !== undefined) params.set('before', String(opts.before));
    if (opts.after !== undefined) params.set('after', String(opts.after));
    if (opts.limit !== undefined) params.set('limit', String(opts.limit));
    const qs = params.toString();
    return apiFetch<{ messages: ChatMessage[]; hasMore: boolean }>(
      `/api/rooms/${encodeURIComponent(slug)}/messages${qs ? `?${qs}` : ''}`
    );
  },

  uploadMedia: (slug: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return apiFetch<{
      mediaType: 'image' | 'video' | 'audio';
      url: string;
      thumbUrl?: string;
      width?: number;
      height?: number;
      mimeType: string;
      size: number;
      filename: string;
    }>(`/api/rooms/${encodeURIComponent(slug)}/upload`, {
      method: 'POST',
      body: form,
    });
  },

  getVapidPublicKey: () =>
    apiFetch<{ enabled: boolean; publicKey: string | null }>('/api/push/vapid-public-key'),

  subscribePush: (payload: {
    roomSlug: string;
    hidePreview: boolean;
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } };
  }) =>
    apiFetch<{ ok: boolean; hidePreview: boolean }>('/api/push/subscribe', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updatePushPreferences: (roomSlug: string, hidePreview: boolean) =>
    apiFetch<{ ok: boolean; hidePreview: boolean }>('/api/push/preferences', {
      method: 'PATCH',
      body: JSON.stringify({ roomSlug, hidePreview }),
    }),

  unsubscribePush: (roomSlug: string, endpoint: string) =>
    apiFetch<{ ok: boolean }>('/api/push/subscribe', {
      method: 'DELETE',
      body: JSON.stringify({ roomSlug, endpoint }),
    }),

  testPush: (roomSlug: string) =>
    apiFetch<{ ok: boolean; sent: number }>('/api/push/test', {
      method: 'POST',
      body: JSON.stringify({ roomSlug }),
    }),
};
