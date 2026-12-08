import React, { useEffect, useState } from 'react';
import { api, RoomInfoResponse } from './lib/api';
import {
  CheckIcon,
  CopyIcon,
  HeartOutlineIcon,
  LockIcon,
  MoonIcon,
  SunIcon,
  TrashIcon,
} from './components/Icons';

function getSlugFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/r\/([A-Za-z0-9_-]{8,32})\/?$/);
  return match ? match[1] : null;
}

export function App() {
  const [dark, setDark] = useState<boolean>(() => {
    const saved = localStorage.getItem('duo_theme');
    return saved ? saved === 'dark' : true;
  });

  const [slug, setSlug] = useState<string | null>(() => getSlugFromPath(window.location.pathname));

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('duo_theme', dark ? 'dark' : 'light');
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', dark ? '#0E0F12' : '#F7F6F3');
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

  return (
    <div className="app-dvh flex flex-col bg-surface-light text-stone-900 dark:bg-surface-dark dark:text-stone-100">
      {slug ? (
        <RoomGate
          slug={slug}
          dark={dark}
          onToggleTheme={() => setDark((d) => !d)}
          onExit={() => navigate('/')}
        />
      ) : (
        <CreateRoomScreen
          dark={dark}
          onToggleTheme={() => setDark((d) => !d)}
          onCreated={(createdSlug) => navigate(`/r/${createdSlug}`)}
        />
      )}
    </div>
  );
}

interface CreateRoomScreenProps {
  dark: boolean;
  onToggleTheme: () => void;
  onCreated: (slug: string) => void;
}

function CreateRoomScreen({ dark, onToggleTheme, onCreated }: CreateRoomScreenProps) {
  const [roomName, setRoomName] = useState('');
  const [memberName, setMemberName] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await api.createRoom({ roomName, memberName, password });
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
        <button
          type="button"
          onClick={onToggleTheme}
          aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
          className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center text-stone-600 dark:text-stone-300 hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
        >
          {dark ? <SunIcon /> : <MoonIcon />}
        </button>
      </header>

      <main className="flex-1 flex items-center justify-center">
        <div className="max-w-md w-full bg-surface-lightCard dark:bg-surface-card rounded-3xl p-6 sm:p-8 shadow-sm border border-stone-200/80 dark:border-white/10">
          <div className="mb-6">
            <h1 className="text-2xl font-semibold tracking-tight mb-1.5">
              A private room for two
            </h1>
            <p className="text-sm text-stone-600 dark:text-stone-400 leading-relaxed">
              Create a room, share the link with your partner, and once you are both in, the door locks behind you.
            </p>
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
            <span>Max 2 members</span>
            <span>No trackers · Encrypted at rest</span>
          </div>
        </div>
      </main>
    </div>
  );
}

interface RoomGateProps {
  slug: string;
  dark: boolean;
  onToggleTheme: () => void;
  onExit: () => void;
}

function RoomGate({ slug, dark, onToggleTheme, onExit }: RoomGateProps) {
  const [info, setInfo] = useState<RoomInfoResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [memberName, setMemberName] = useState('');
  const [password, setPassword] = useState('');
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const loadRoom = async () => {
    setLoading(true);
    setNotFound(false);
    try {
      const data = await api.getRoom(slug);
      setInfo(data);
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
      await loadRoom();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not join room');
    } finally {
      setJoining(false);
    }
  };

  const handleCopyLink = async () => {
    await navigator.clipboard.writeText(window.location.href).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleDelete = async () => {
    if (!window.confirm('Delete this room and all messages permanently?')) return;
    await api.deleteRoom(slug);
    onExit();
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
            Create a new room
          </button>
        </div>
      </div>
    );
  }

  if (info.isMember) {
    return (
      <div className="flex-1 flex flex-col safe-top safe-bottom">
        <header className="px-4 py-3 border-b border-stone-200/80 dark:border-white/10 flex items-center justify-between bg-surface-lightCard/80 dark:bg-surface-card/80 backdrop-blur">
          <div>
            <h1 className="font-semibold text-base leading-tight">{info.room.name}</h1>
            <p className="text-xs text-stone-500 dark:text-stone-400">
              {info.partner ? `With ${info.partner.name}` : 'Waiting for partner to join'}
            </p>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onToggleTheme}
              aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
              className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10"
            >
              {dark ? <SunIcon /> : <MoonIcon />}
            </button>
            <button
              type="button"
              onClick={handleDelete}
              aria-label="Delete room and all data"
              className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center text-red-500 hover:bg-red-500/10"
            >
              <TrashIcon />
            </button>
          </div>
        </header>

        <div className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-sm w-full bg-surface-lightCard dark:bg-surface-card rounded-3xl p-6 text-center border border-stone-200/80 dark:border-white/10">
            <h2 className="font-semibold text-lg mb-2">
              {info.partner ? `You & ${info.partner.name}` : 'Invite your partner'}
            </h2>
            <p className="text-sm text-stone-600 dark:text-stone-400 mb-4">
              {info.partner
                ? 'Room locked to the two of you.'
                : 'Share this private link and your room password.'}
            </p>
            <button
              type="button"
              onClick={handleCopyLink}
              className="w-full min-h-[44px] px-4 rounded-2xl bg-accent text-white font-medium flex items-center justify-center gap-2"
            >
              {copied ? <CheckIcon /> : <CopyIcon className="w-4 h-4" />}
              <span>{copied ? 'Link copied' : 'Copy invite link'}</span>
            </button>
          </div>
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
        <button
          type="button"
          onClick={onToggleTheme}
          aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
          className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10"
        >
          {dark ? <SunIcon /> : <MoonIcon />}
        </button>
      </header>

      <main className="flex-1 flex items-center justify-center">
        <div className="max-w-md w-full bg-surface-lightCard dark:bg-surface-card rounded-3xl p-6 sm:p-8 border border-stone-200/80 dark:border-white/10">
          {info.room.isFull ? (
            <div className="text-center">
              <div className="w-12 h-12 rounded-2xl bg-red-500/10 text-red-500 flex items-center justify-center mx-auto mb-4">
                <LockIcon className="w-6 h-6" />
              </div>
              <h1 className="text-xl font-semibold mb-2">Room is full</h1>
              <p className="text-sm text-stone-600 dark:text-stone-400 mb-6">
                &ldquo;{info.room.name}&rdquo; already has 2 members and is closed to everyone else.
              </p>
              <button
                type="button"
                onClick={onExit}
                className="min-h-[44px] px-5 rounded-2xl bg-stone-200 dark:bg-surface-elevated font-medium"
              >
                Back to home
              </button>
            </div>
          ) : (
            <>
              <h1 className="text-xl font-semibold mb-1">Join &ldquo;{info.room.name}&rdquo;</h1>
              <p className="text-sm text-stone-600 dark:text-stone-400 mb-5">
                Enter your name and the shared room password.
              </p>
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
