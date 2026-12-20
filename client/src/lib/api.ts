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

export interface MyRoomSummary {
  id: number;
  slug: string;
  name: string;
  memberId: number;
  memberName: string;
  partnerName: string | null;
  memberCount: number;
  maxMembers?: number;
  allowExtraMembers?: boolean;
  lastActivityAt: string;
}

export interface RoomInfoResponse {
  room: {
    id?: number;
    slug: string;
    name: string;
    memberCount: number;
    maxMembers?: number;
    allowExtraMembers?: boolean;
    isFull: boolean;
    isCreator?: boolean;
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
    };
    err.status = res.status;
    throw err;
  }
  return data as T;
}

export const api = {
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

  listMyRooms: () => apiFetch<{ rooms: MyRoomSummary[] }>('/api/rooms'),

  forgetRoom: (slug: string) =>
    apiFetch<{ ok: boolean }>(`/api/rooms/${encodeURIComponent(slug)}/forget`, {
      method: 'POST',
    }),

  createRoom: (payload: {
    roomName: string;
    memberName: string;
    password: string;
    allowExtraMembers?: boolean;
  }) =>
    apiFetch<CreateRoomResult>('/api/rooms', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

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
