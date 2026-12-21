import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, EcoUser, MyRoomSummary, RoomInfoResponse } from './lib/api';
import { formatLastSeen } from './lib/format';
import { isPushSupported, syncPushIfGranted } from './lib/push';
import {
  PendingSharePayload,
  clearPendingShare,
  formatSharedText,
  getPendingShare,
  savePendingShare,
} from './lib/shareTarget';
import { ChatRoom } from './components/ChatRoom';
import { EcoAppsSwitcher } from './components/EcoAppsSwitcher';
import {
  CloseIcon,
  HeartOutlineIcon,
  LockIcon,
  MoonIcon,
  SendIcon,
  SunIcon,
} from './components/Icons';

const SAVED_ROOMS_KEY = 'duo_saved_rooms';

function loadCachedRooms(): MyRoomSummary[] {
  try {
    const raw = localStorage.getItem(SAVED_ROOMS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveCachedRooms(rooms: MyRoomSummary[]): void {
  try {
    localStorage.setItem(SAVED_ROOMS_KEY, JSON.stringify(rooms));
  } catch {
    // ignore storage errors
  }
}

function getSlugFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/r\/([A-Za-z0-9_-]{8,32})\/?$/);
  return match ? match[1] : null;
}

export function App() {
  const [dark, setDark] = useState<boolean>(() => {
    const saved = localStorage.getItem('duo_theme');
    return saved ? saved === 'dark' : false;
  });

  const [slug, setSlug] = useState<string | null>(() => getSlugFromPath(window.location.pathname));
  const [myRooms, setMyRooms] = useState<MyRoomSummary[]>(() => loadCachedRooms());
  const [ecoUser, setEcoUser] = useState<EcoUser | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [pendingShare, setPendingShare] = useState<PendingSharePayload | null>(null);
  const syncedPushSlugsRef = useRef<Set<string>>(new Set());

  const refreshAuth = useCallback(async () => {
    try {
      const me = await api.getAuthMe();
      setEcoUser(me.user);
    } catch {
      // ignore transient network errors
    }
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const err = params.get('authError');
    if (err) {
      setAuthError(err);
      params.delete('authError');
      const qs = params.toString();
      window.history.replaceState({}, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`);
    }
    refreshAuth();
  }, [refreshAuth]);

  useEffect(() => {
    let active = true;
    const loadShare = async () => {
      const params = new URLSearchParams(window.location.search);
      const qTitle = params.get('title') || undefined;
      const qText = params.get('text') || undefined;
      const qUrl = params.get('url') || undefined;
      const hasShareFlag = params.get('share') === '1';

      if (qTitle || qText || qUrl) {
        const saved = await savePendingShare({ title: qTitle, text: qText, url: qUrl });
        if (active) setPendingShare(saved);
        window.history.replaceState({}, '', window.location.pathname);
        return;
      }

      const stored = await getPendingShare().catch(() => null);
      if (active && stored) {
        setPendingShare(stored);
      }
      if (hasShareFlag) {
        window.history.replaceState({}, '', window.location.pathname);
      }
    };
    loadShare();
    return () => {
      active = false;
    };
  }, []);

  const handleClearPendingShare = useCallback(() => {
    setPendingShare(null);
    clearPendingShare().catch(() => undefined);
  }, []);

  const refreshMyRooms = useCallback(async () => {
    try {
      const res = await api.listMyRooms();
      setMyRooms(res.rooms);
      saveCachedRooms(res.rooms);
    } catch {
      // keep cached rooms when offline
    }
  }, []);

  useEffect(() => {
    refreshMyRooms();
  }, [refreshMyRooms, slug]);

  // Refresh auth & room list when returning to the Duo PWA from another app/browser
  useEffect(() => {
    const onResume = () => {
      if (document.visibilityState === 'visible') {
        refreshAuth();
        refreshMyRooms();
      }
    };
    window.addEventListener('pageshow', onResume);
    document.addEventListener('visibilitychange', onResume);
    return () => {
      window.removeEventListener('pageshow', onResume);
      document.removeEventListener('visibilitychange', onResume);
    };
  }, [refreshAuth, refreshMyRooms]);

  // Keep push subscription active across every room this device belongs to
  useEffect(() => {
    if (!isPushSupported() || Notification.permission !== 'granted' || myRooms.length === 0) return;
    const hidePreview = localStorage.getItem('duo_hide_push_preview') === '1';
    for (const r of myRooms) {
      if (syncedPushSlugsRef.current.has(r.slug)) continue;
      syncedPushSlugsRef.current.add(r.slug);
      syncPushIfGranted(r.slug, hidePreview).catch(() => {
        syncedPushSlugsRef.current.delete(r.slug);
      });
    }
  }, [myRooms]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('duo_theme', dark ? 'dark' : 'light');
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', dark ? '#100D18' : '#F3EEFF');
    }
  }, [dark]);

  useEffect(() => {
    const onPopState = () => setSlug(getSlugFromPath(window.location.pathname));
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = (path: string) => {
    window.history.pushState({}, '', path);
    setSlug(getSlugFromPath(path));
  };

  const handleForgetRoom = async (roomSlug: string) => {
    await api.forgetRoom(roomSlug).catch(() => undefined);
    setMyRooms((prev) => {
      const next = prev.filter((r) => r.slug !== roomSlug);
      saveCachedRooms(next);
      return next;
    });
  };

  const handleEcoLogout = async () => {
    await api.logoutAuth().catch(() => undefined);
    setEcoUser(null);
    refreshMyRooms();
  };

  return (
    <div className="app-dvh flex flex-col bg-surface-light text-stone-900 dark:bg-surface-dark dark:text-stone-100">
      {slug ? (
        <RoomGate
          slug={slug}
          dark={dark}
          ecoUser={ecoUser}
          authError={authError}
          onClearAuthError={() => setAuthError(null)}
          myRoomsCount={myRooms.length}
          pendingShare={pendingShare}
          onConsumePendingShare={handleClearPendingShare}
          onToggleTheme={() => setDark((d) => !d)}
          onExit={() => {
            refreshMyRooms();
            navigate('/');
          }}
          onJoinedOrLoaded={refreshMyRooms}
        />
      ) : (
        <CreateRoomScreen
          dark={dark}
          ecoUser={ecoUser}
          authError={authError}
          onClearAuthError={() => setAuthError(null)}
          onEcoLogout={handleEcoLogout}
          myRooms={myRooms}
          pendingShare={pendingShare}
          onClearPendingShare={handleClearPendingShare}
          onToggleTheme={() => setDark((d) => !d)}
          onOpenRoom={(roomSlug) => navigate(`/r/${roomSlug}`)}
          onForgetRoom={handleForgetRoom}
          onCreated={(createdSlug) => {
            refreshMyRooms();
            navigate(`/r/${createdSlug}`);
          }}
        />
      )}
    </div>
  );
}

interface CreateRoomScreenProps {
  dark: boolean;
  ecoUser: EcoUser | null;
  authError: string | null;
  onClearAuthError: () => void;
  onEcoLogout: () => void;
  myRooms: MyRoomSummary[];
  pendingShare: PendingSharePayload | null;
  onClearPendingShare: () => void;
  onToggleTheme: () => void;
  onOpenRoom: (slug: string) => void;
  onForgetRoom: (slug: string) => void;
  onCreated: (slug: string) => void;
}

function CreateRoomScreen({
  dark,
  ecoUser,
  authError,
  onClearAuthError,
  onEcoLogout,
  myRooms,
  pendingShare,
  onClearPendingShare,
  onToggleTheme,
  onOpenRoom,
  onForgetRoom,
  onCreated,
}: CreateRoomScreenProps) {
  const [roomName, setRoomName] = useState('');
  const [memberName, setMemberName] = useState('');
  const [password, setPassword] = useState('');
  const [allowExtraMembers, setAllowExtraMembers] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showCreateForm, setShowCreateForm] = useState(myRooms.length === 0);
  const [sharePreviewUrl, setSharePreviewUrl] = useState<string | null>(null);

  useEffect(() => {
    if (ecoUser?.name && !memberName) {
      setMemberName(ecoUser.name);
    }
  }, [ecoUser?.name]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const firstFile = pendingShare?.files?.[0];
    if (!firstFile || (!firstFile.type.startsWith('image/') && !firstFile.type.startsWith('video/'))) {
      setSharePreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(firstFile);
    setSharePreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [pendingShare]);

  const sharedTextPreview = pendingShare ? formatSharedText(pendingShare) : '';

  useEffect(() => {
    if (myRooms.length === 0) {
      setShowCreateForm(true);
    }
  }, [myRooms.length]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await api.createRoom({ roomName, memberName, password, allowExtraMembers });
      sessionStorage.setItem(`duo_unlocked_${res.room.slug}`, '1');
      onCreated(res.room.slug);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create room');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex-1 flex flex-col safe-top safe-bottom overflow-y-auto px-4 py-6">
      <header className="max-w-md w-full mx-auto flex items-center justify-between mb-6">
        <div className="flex items-center gap-2.5">
          <span className="w-9 h-9 rounded-2xl bg-accent/15 text-accent flex items-center justify-center">
            <HeartOutlineIcon className="w-5 h-5" />
          </span>
          <span className="text-lg font-semibold tracking-tight">Duo</span>
        </div>
        <div className="flex items-center gap-1">
          <EcoAppsSwitcher currentAppKey="duo" />
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
            className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center text-stone-600 dark:text-stone-300 hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
          >
            {dark ? <SunIcon /> : <MoonIcon />}
          </button>
        </div>
      </header>

      <main className="flex-1 flex flex-col items-center justify-center gap-4">
        <section className="max-w-md w-full bg-surface-lightCard dark:bg-surface-card rounded-3xl p-4 shadow-sm border border-stone-200/80 dark:border-white/10">
          {authError && (
            <div className="mb-3 flex items-start justify-between gap-2 text-xs text-red-600 dark:text-red-400 bg-red-500/10 rounded-xl px-3 py-2">
              <span>{authError}</span>
              <button
                type="button"
                onClick={onClearAuthError}
                aria-label="Dismiss error"
                className="shrink-0 opacity-70 hover:opacity-100"
              >
                <CloseIcon className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {ecoUser ? (
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-9 h-9 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 font-semibold text-sm flex items-center justify-center shrink-0">
                  {(ecoUser.name || ecoUser.email).slice(0, 1).toUpperCase()}
                </span>
                <div className="min-w-0">
                  <div className="text-sm font-semibold truncate">{ecoUser.name}</div>
                  <div className="text-xs text-stone-500 dark:text-stone-400 truncate">
                    {ecoUser.email}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={onEcoLogout}
                className="px-3 py-1.5 rounded-xl text-xs font-medium bg-stone-100 dark:bg-surface-elevated hover:bg-stone-200 dark:hover:bg-white/10 shrink-0"
              >
                Sign out
              </button>
            </div>
          ) : (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-sm font-semibold">Sync chats across devices</div>
                <div className="text-xs text-stone-500 dark:text-stone-400">
                  Sign in with your Spent App email so every device opens the same account.
                </div>
              </div>
              <a
                href="/api/auth/eco/start?returnTo=/"
                className="inline-flex items-center justify-center px-4 min-h-[40px] rounded-2xl bg-accent hover:bg-accent-hover text-white text-xs font-semibold whitespace-nowrap transition-colors shrink-0"
              >
                Continue with Spent App
              </a>
            </div>
          )}
        </section>

        {pendingShare && (
          <section className="max-w-md w-full bg-surface-lightCard dark:bg-surface-card rounded-3xl p-4 shadow-sm border-2 border-accent/60">
            <div className="flex items-start justify-between gap-2 mb-2.5">
              <div>
                <h2 className="text-base font-semibold text-accent flex items-center gap-1.5">
                  <SendIcon className="w-4 h-4" />
                  <span>Share to a Duo chat</span>
                </h2>
                <p className="text-xs text-stone-500 dark:text-stone-400">
                  {myRooms.length > 0
                    ? 'Tap a room below to stage and send this content.'
                    : 'Create or open a room first — your shared item is ready.'}
                </p>
              </div>
              <button
                type="button"
                onClick={onClearPendingShare}
                aria-label="Cancel shared content"
                className="min-w-[34px] min-h-[34px] rounded-full flex items-center justify-center text-stone-400 hover:bg-black/5 dark:hover:bg-white/10 shrink-0"
              >
                <CloseIcon className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-2xl bg-stone-100/90 dark:bg-surface-elevated p-3 flex items-center gap-3">
              {sharePreviewUrl && pendingShare.files[0]?.type.startsWith('image/') && (
                <img
                  src={sharePreviewUrl}
                  alt={pendingShare.files[0].name}
                  className="w-14 h-14 rounded-xl object-cover shrink-0 bg-black/10"
                />
              )}
              {sharePreviewUrl && pendingShare.files[0]?.type.startsWith('video/') && (
                <video
                  src={sharePreviewUrl}
                  muted
                  playsInline
                  className="w-14 h-14 rounded-xl object-cover shrink-0 bg-black"
                />
              )}
              <div className="min-w-0 flex-1 space-y-0.5">
                {pendingShare.files.length > 0 && (
                  <div className="text-xs font-semibold truncate">
                    {pendingShare.files[0].name}
                    {pendingShare.files.length > 1
                      ? ` (+${pendingShare.files.length - 1} more)`
                      : ''}
                  </div>
                )}
                {sharedTextPreview && (
                  <p className="text-xs text-stone-700 dark:text-stone-300 line-clamp-3 break-words whitespace-pre-wrap">
                    {sharedTextPreview}
                  </p>
                )}
              </div>
            </div>
          </section>
        )}

        {myRooms.length > 0 && (
          <section className="max-w-md w-full bg-surface-lightCard dark:bg-surface-card rounded-3xl p-5 shadow-sm border border-stone-200/80 dark:border-white/10">
            <div className="flex items-center justify-between mb-3">
              <h1 className="text-lg font-semibold tracking-tight">
                {pendingShare ? 'Choose room to send to' : 'Your chats'}
              </h1>
              <span className="text-xs text-stone-500 dark:text-stone-400">
                {myRooms.length} {myRooms.length === 1 ? 'room' : 'rooms'}
              </span>
            </div>

            <div className="space-y-2">
              {myRooms.map((r) => (
                <div
                  key={r.slug}
                  className={`flex items-center gap-2 rounded-2xl p-2 pr-1.5 transition-colors ${
                    pendingShare
                      ? 'bg-accent/10 dark:bg-accent/15 border border-accent/40 hover:bg-accent/20'
                      : 'bg-stone-100/80 dark:bg-surface-elevated hover:bg-accent/10 dark:hover:bg-accent/15'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onOpenRoom(r.slug)}
                    className="flex-1 min-w-0 flex items-center gap-3 text-left min-h-[48px] px-1"
                  >
                    <span className="w-10 h-10 rounded-full bg-accent/15 text-accent font-semibold text-sm flex items-center justify-center shrink-0">
                      {(r.partnerName || r.name).slice(0, 1).toUpperCase()}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold text-sm truncate">{r.name}</div>
                      <div className="text-xs text-stone-500 dark:text-stone-400 truncate">
                        {r.memberCount > 2 && r.partnerName
                          ? `${r.memberCount} members · ${r.partnerName}`
                          : r.partnerName
                            ? `With ${r.partnerName} · You: ${r.memberName}`
                            : `Waiting for partner · You: ${r.memberName}`}
                      </div>
                      <div className="text-[11px] text-stone-400 dark:text-stone-500">
                        {formatLastSeen(r.lastActivityAt).replace('last seen ', 'active ')}
                      </div>
                    </div>
                    {pendingShare && (
                      <span className="px-2.5 py-1 rounded-xl bg-accent text-white text-xs font-semibold shrink-0">
                        Send here
                      </span>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      if (
                        window.confirm(
                          `Remove "${r.name}" from this device's list? (The room stays active for your partner.)`
                        )
                      ) {
                        onForgetRoom(r.slug);
                      }
                    }}
                    aria-label={`Remove ${r.name} from this device`}
                    className="min-w-[38px] min-h-[38px] rounded-full flex items-center justify-center text-stone-400 hover:text-red-500 hover:bg-red-500/10 shrink-0"
                  >
                    <CloseIcon className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>

            {!showCreateForm && (
              <button
                type="button"
                onClick={() => setShowCreateForm(true)}
                className="mt-3 w-full min-h-[44px] rounded-2xl border border-stone-300/80 dark:border-white/10 text-sm font-medium hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
              >
                + Create a new private room
              </button>
            )}
          </section>
        )}

        {showCreateForm && (
          <div className="max-w-md w-full bg-surface-lightCard dark:bg-surface-card rounded-3xl p-6 sm:p-8 shadow-sm border border-stone-200/80 dark:border-white/10">
            <div className="mb-6 flex items-start justify-between gap-2">
              <div>
                <h2 className="text-2xl font-semibold tracking-tight mb-1.5">
                  A private room for two
                </h2>
                <p className="text-sm text-stone-600 dark:text-stone-400 leading-relaxed">
                  Create a room, share the link with your partner, and once you are both in, the door locks behind you.
                </p>
              </div>
              {myRooms.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowCreateForm(false)}
                  aria-label="Hide create room form"
                  className="min-w-[36px] min-h-[36px] rounded-full flex items-center justify-center text-stone-500 hover:bg-black/5 dark:hover:bg-white/10 shrink-0"
                >
                  <CloseIcon className="w-4 h-4" />
                </button>
              )}
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="room-name"
                  className="block text-xs font-medium uppercase tracking-wider text-stone-500 dark:text-stone-400 mb-1.5"
                >
                  Room name
                </label>
                <input
                  id="room-name"
                  type="text"
                  required
                  maxLength={80}
                  value={roomName}
                  onChange={(e) => setRoomName(e.target.value)}
                  placeholder="Just Us"
                  className="w-full min-h-[46px] px-4 rounded-2xl bg-stone-100 dark:bg-surface-elevated text-base border border-transparent focus:border-accent focus:outline-none transition-colors"
                />
              </div>

              <div>
                <label
                  htmlFor="member-name"
                  className="block text-xs font-medium uppercase tracking-wider text-stone-500 dark:text-stone-400 mb-1.5"
                >
                  Your name
                </label>
                <input
                  id="member-name"
                  type="text"
                  required
                  maxLength={40}
                  value={memberName}
                  onChange={(e) => setMemberName(e.target.value)}
                  placeholder="Alex"
                  className="w-full min-h-[46px] px-4 rounded-2xl bg-stone-100 dark:bg-surface-elevated text-base border border-transparent focus:border-accent focus:outline-none transition-colors"
                />
              </div>

              <div>
                <label
                  htmlFor="room-password"
                  className="block text-xs font-medium uppercase tracking-wider text-stone-500 dark:text-stone-400 mb-1.5"
                >
                  Room password
                </label>
                <input
                  id="room-password"
                  type="password"
                  required
                  minLength={4}
                  maxLength={128}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="At least 4 characters"
                  className="w-full min-h-[46px] px-4 rounded-2xl bg-stone-100 dark:bg-surface-elevated text-base border border-transparent focus:border-accent focus:outline-none transition-colors"
                />
              </div>

              <label className="flex items-start justify-between gap-3 rounded-2xl bg-stone-100/80 dark:bg-surface-elevated px-3.5 py-3 cursor-pointer">
                <div className="min-w-0">
                  <div className="text-sm font-medium leading-snug">
                    Allow more than 2 members
                  </div>
                  <div className="text-xs text-stone-500 dark:text-stone-400 mt-0.5">
                    Let extra people join via the shared link &amp; password (you can change this later in settings)
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={allowExtraMembers}
                  onChange={(e) => setAllowExtraMembers(e.target.checked)}
                  className="mt-0.5 w-4 h-4 shrink-0 accent-[#7C3AED]"
                />
              </label>

              {error && (
                <p
                  role="alert"
                  className="text-sm text-red-600 dark:text-red-400 bg-red-500/10 rounded-xl px-3.5 py-2.5"
                >
                  {error}
                </p>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full min-h-[48px] rounded-2xl bg-accent hover:bg-accent-hover disabled:opacity-60 text-white font-medium transition-colors flex items-center justify-center gap-2"
              >
                <LockIcon className="w-4 h-4" />
                <span>{loading ? 'Creating room...' : 'Create private room'}</span>
              </button>
            </form>

            <div className="mt-6 pt-5 border-t border-stone-200/80 dark:border-white/10 text-xs text-stone-500 dark:text-stone-400 flex items-center justify-between">
              <span>{allowExtraMembers ? 'Up to 20 members' : 'Max 2 members'}</span>
              <span>No trackers · Encrypted at rest</span>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

interface RoomGateProps {
  slug: string;
  dark: boolean;
  ecoUser: EcoUser | null;
  authError: string | null;
  onClearAuthError: () => void;
  myRoomsCount: number;
  pendingShare: PendingSharePayload | null;
  onConsumePendingShare: () => void;
  onToggleTheme: () => void;
  onExit: () => void;
  onJoinedOrLoaded: () => void;
}

function RoomGate({
  slug,
  dark,
  ecoUser,
  authError,
  onClearAuthError,
  myRoomsCount,
  pendingShare,
  onConsumePendingShare,
  onToggleTheme,
  onExit,
  onJoinedOrLoaded,
}: RoomGateProps) {
  const [info, setInfo] = useState<RoomInfoResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [memberName, setMemberName] = useState('');
  const [password, setPassword] = useState('');
  const [joining, setJoining] = useState(false);
  const [linking, setLinking] = useState(false);
  const [linkDismissed, setLinkDismissed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (ecoUser?.name && !memberName) {
      setMemberName(ecoUser.name);
    }
  }, [ecoUser?.name]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadRoom = async () => {
    setLoading(true);
    setNotFound(false);
    try {
      const data = await api.getRoom(slug);
      setInfo(data);
      if (data.isMember) {
        onJoinedOrLoaded();
      }
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 404) {
        setNotFound(true);
      } else {
        setError(err instanceof Error ? err.message : 'Failed to load room');
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadRoom();
  }, [slug]);

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setJoining(true);
    try {
      await api.joinRoom(slug, { memberName, password });
      sessionStorage.setItem(`duo_unlocked_${slug}`, '1');
      await loadRoom();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not join room');
    } finally {
      setJoining(false);
    }
  };

  if (loading) {
    return (
      <div className="flex-1 flex items-center justify-center p-6">
        <div className="max-w-sm w-full space-y-3 animate-pulse">
          <div className="h-7 w-40 rounded-xl bg-stone-200 dark:bg-surface-elevated mx-auto" />
          <div className="h-44 rounded-3xl bg-stone-200 dark:bg-surface-card" />
        </div>
      </div>
    );
  }

  if (notFound || !info) {
    return (
      <div className="flex-1 flex items-center justify-center p-6">
        <div className="max-w-sm w-full bg-surface-lightCard dark:bg-surface-card rounded-3xl p-6 text-center border border-stone-200/80 dark:border-white/10">
          <h1 className="text-xl font-semibold mb-2">Room not found</h1>
          <p className="text-sm text-stone-600 dark:text-stone-400 mb-5">
            This room link does not exist or may have been deleted.
          </p>
          <button
            type="button"
            onClick={onExit}
            className="min-h-[44px] px-5 rounded-2xl bg-accent text-white font-medium"
          >
            {myRoomsCount > 0 ? 'Back to your chats' : 'Create a new room'}
          </button>
        </div>
      </div>
    );
  }

  const handleLinkAccount = async () => {
    setLinking(true);
    setError(null);
    try {
      await api.linkRoomAccount(slug);
      setInfo((prev) =>
        prev
          ? {
              ...prev,
              canLinkAccount: false,
              me: prev.me ? { ...prev.me, email: ecoUser?.email ?? prev.me.email } : prev.me,
            }
          : prev
      );
      onJoinedOrLoaded();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not link account');
    } finally {
      setLinking(false);
    }
  };

  if (info.isMember) {
    return (
      <div className="flex-1 flex flex-col min-h-0">
        {info.canLinkAccount && ecoUser && !linkDismissed && (
          <div className="bg-accent/10 border-b border-accent/20 px-4 py-2 flex items-center justify-between gap-2 text-xs">
            <span className="truncate">
              Link this chat to <strong>{ecoUser.email}</strong> to open it on any device?
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                disabled={linking}
                onClick={handleLinkAccount}
                className="px-2.5 py-1 rounded-lg bg-accent text-white font-semibold disabled:opacity-60"
              >
                {linking ? 'Linking...' : 'Link email'}
              </button>
              <button
                type="button"
                onClick={() => setLinkDismissed(true)}
                aria-label="Dismiss"
                className="p-1 opacity-70 hover:opacity-100"
              >
                <CloseIcon className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
        <div className="flex-1 flex flex-col min-h-0">
          <ChatRoom
            slug={slug}
            initialInfo={info}
            dark={dark}
            myRoomsCount={myRoomsCount}
            pendingShare={pendingShare}
            onConsumePendingShare={onConsumePendingShare}
            onToggleTheme={onToggleTheme}
            onGoHome={onExit}
            onRoomDeleted={onExit}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col safe-top safe-bottom px-4 py-6">
      <header className="max-w-md w-full mx-auto flex items-center justify-between mb-6">
        <button
          type="button"
          onClick={onExit}
          className="min-h-[44px] px-2 text-sm font-medium text-stone-600 dark:text-stone-300"
        >
          Duo
        </button>
        <div className="flex items-center gap-1">
          <EcoAppsSwitcher currentAppKey="duo" />
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
            className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10"
          >
            {dark ? <SunIcon /> : <MoonIcon />}
          </button>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center">
        <div className="max-w-md w-full bg-surface-lightCard dark:bg-surface-card rounded-3xl p-6 sm:p-8 border border-stone-200/80 dark:border-white/10">
          {authError && (
            <div className="mb-4 flex items-start justify-between gap-2 text-xs text-red-600 dark:text-red-400 bg-red-500/10 rounded-xl px-3.5 py-2.5">
              <span>{authError}</span>
              <button
                type="button"
                onClick={onClearAuthError}
                aria-label="Dismiss error"
                className="shrink-0 opacity-70 hover:opacity-100"
              >
                <CloseIcon className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {info.room.isFull ? (
            <div className="text-center">
              <div className="w-12 h-12 rounded-2xl bg-red-500/10 text-red-500 flex items-center justify-center mx-auto mb-4">
                <LockIcon className="w-6 h-6" />
              </div>
              <h1 className="text-xl font-semibold mb-2">Room is full</h1>
              <p className="text-sm text-stone-600 dark:text-stone-400 mb-5">
                &ldquo;{info.room.name}&rdquo; already has {info.room.maxMembers ?? 2} members and is closed to everyone else.
              </p>
              {!ecoUser ? (
                <div className="space-y-2.5">
                  <p className="text-xs text-stone-500 dark:text-stone-400">
                    Already joined from another device? Sign in with your Spent App email to restore your chat.
                  </p>
                  <a
                    href={`/api/auth/eco/start?returnTo=${encodeURIComponent(`/r/${slug}`)}`}
                    className="w-full min-h-[46px] rounded-2xl bg-accent hover:bg-accent-hover text-white font-medium flex items-center justify-center transition-colors"
                  >
                    Continue with Spent App
                  </a>
                  <button
                    type="button"
                    onClick={onExit}
                    className="w-full min-h-[42px] px-5 rounded-2xl bg-stone-200 dark:bg-surface-elevated text-sm font-medium"
                  >
                    Back to home
                  </button>
                </div>
              ) : (
                <div className="space-y-2.5">
                  <p className="text-xs text-stone-500 dark:text-stone-400">
                    Signed in as <strong>{ecoUser.email}</strong>, which is not a member of this room.
                  </p>
                  <button
                    type="button"
                    onClick={onExit}
                    className="min-h-[44px] px-5 rounded-2xl bg-stone-200 dark:bg-surface-elevated font-medium"
                  >
                    Back to home
                  </button>
                </div>
              )}
            </div>
          ) : (
            <>
              <h1 className="text-xl font-semibold mb-1">Join &ldquo;{info.room.name}&rdquo;</h1>
              <p className="text-sm text-stone-600 dark:text-stone-400 mb-4">
                Enter your name and the shared room password.
              </p>

              {ecoUser ? (
                <div className="mb-4 px-3.5 py-2.5 rounded-2xl bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-xs">
                  Signed in as <strong>{ecoUser.email}</strong> — joining links this chat to your email so you never get duplicated on another device.
                </div>
              ) : (
                <div className="mb-4 p-3 rounded-2xl bg-stone-100/90 dark:bg-surface-elevated flex flex-col gap-2">
                  <span className="text-xs text-stone-600 dark:text-stone-300">
                    Recommended: sign in with Spent App so your email is your unique ID across all devices.
                  </span>
                  <a
                    href={`/api/auth/eco/start?returnTo=${encodeURIComponent(`/r/${slug}`)}`}
                    className="w-full min-h-[40px] rounded-xl bg-accent hover:bg-accent-hover text-white text-xs font-semibold flex items-center justify-center transition-colors"
                  >
                    Continue with Spent App
                  </a>
                </div>
              )}

              <form onSubmit={handleJoin} className="space-y-4">
                <div>
                  <label
                    htmlFor="join-name"
                    className="block text-xs font-medium uppercase tracking-wider text-stone-500 dark:text-stone-400 mb-1.5"
                  >
                    Your name
                  </label>
                  <input
                    id="join-name"
                    type="text"
                    required
                    maxLength={40}
                    value={memberName}
                    onChange={(e) => setMemberName(e.target.value)}
                    placeholder="Sam"
                    className="w-full min-h-[46px] px-4 rounded-2xl bg-stone-100 dark:bg-surface-elevated text-base border border-transparent focus:border-accent focus:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor="join-password"
                    className="block text-xs font-medium uppercase tracking-wider text-stone-500 dark:text-stone-400 mb-1.5"
                  >
                    Room password
                  </label>
                  <input
                    id="join-password"
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Password"
                    className="w-full min-h-[46px] px-4 rounded-2xl bg-stone-100 dark:bg-surface-elevated text-base border border-transparent focus:border-accent focus:outline-none"
                  />
                </div>
                {error && (
                  <p
                    role="alert"
                    className="text-sm text-red-600 dark:text-red-400 bg-red-500/10 rounded-xl px-3.5 py-2.5"
                  >
                    {error}
                  </p>
                )}
                <button
                  type="submit"
                  disabled={joining}
                  className="w-full min-h-[48px] rounded-2xl bg-accent hover:bg-accent-hover disabled:opacity-60 text-white font-medium transition-colors"
                >
                  {joining ? 'Joining...' : 'Join room'}
                </button>
              </form>
            </>
          )}
        </div>
      </main>
    </div>
  );
}

export default App;
