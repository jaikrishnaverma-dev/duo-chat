import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  EcoLauncherApp,
  EcoUser,
  LockMode,
  MyRoomSummary,
  PendingInviteSummary,
} from '../lib/api';
import { formatLastSeen } from '../lib/format';
import { PendingSharePayload, formatSharedText } from '../lib/shareTarget';
import { EcoAppsGrid, FALLBACK_ECO_APPS } from './EcoAppsSwitcher';
import { PinModal, PinModalMode } from './PinModal';
import {
  CloseIcon,
  CopyIcon,
  HeartOutlineIcon,
  LockIcon,
  MoonIcon,
  PinIcon,
  PlusIcon,
  SearchIcon,
  SendIcon,
  ShieldCheckIcon,
  SunIcon,
  UserIcon,
  UsersIcon,
} from './Icons';

type FilterChip = 'all' | 'group' | 'unread';

function formatShortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  const diffDays = Math.floor((now.getTime() - d.getTime()) / 86_400_000);
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return d.toLocaleDateString([], { weekday: 'short' });
  return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
}

interface WhatsAppHomeProps {
  dark: boolean;
  ecoUser: EcoUser | null;
  authError: string | null;
  onClearAuthError: () => void;
  onEcoLogout: () => void;
  myRooms: MyRoomSummary[];
  pendingInvites: PendingInviteSummary[];
  pendingShare: PendingSharePayload | null;
  onClearPendingShare: () => void;
  onToggleTheme: () => void;
  onOpenRoom: (slug: string) => void;
  onOpenInvite: (token: string) => void;
  onOpenNewGroup: () => void;
  onOpenAi: () => void;
  onForgetRoom: (slug: string) => void;
  onCreated: (slug: string) => void;
  onRefresh: () => void;
}

export function WhatsAppHome({
  dark,
  ecoUser,
  authError,
  onClearAuthError,
  onEcoLogout,
  myRooms,
  pendingInvites,
  pendingShare,
  onClearPendingShare,
  onToggleTheme,
  onOpenRoom,
  onOpenInvite,
  onOpenNewGroup,
  onOpenAi,
  onForgetRoom,
  onRefresh,
}: WhatsAppHomeProps) {
  const [filter, setFilter] = useState<FilterChip>('all');
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [menuRoom, setMenuRoom] = useState<MyRoomSummary | null>(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const [ecoApps, setEcoApps] = useState<EcoLauncherApp[]>(FALLBACK_ECO_APPS);
  const [appsLoaded, setAppsLoaded] = useState(false);
  const [hasPin, setHasPin] = useState(false);

  useEffect(() => {
    if (!profileOpen || appsLoaded) return;
    let active = true;
    api
      .getEcoApps()
      .then((res) => {
        if (active && Array.isArray(res.apps) && res.apps.length > 0) {
          setEcoApps(res.apps);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setAppsLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [profileOpen, appsLoaded]);
  const [pinModal, setPinModal] = useState<null | {
    mode: PinModalMode;
    action: 'lock-after-setup' | 'unlock-room' | 'setup-only' | 'change-only';
    slug?: string;
    title?: string;
  }>(null);
  const [pinNotice, setPinNotice] = useState<string | null>(null);
  const longPressTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!ecoUser) {
      setHasPin(false);
      return;
    }
    api
      .getPinStatus()
      .then((res) => setHasPin(res.hasPin))
      .catch(() => undefined);
  }, [ecoUser]);
  const longPressTriggeredRef = useRef(false);
  const pressStartRef = useRef<{ x: number; y: number } | null>(null);

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    pressStartRef.current = null;
  };

  // Composer sheet: null | 'menu' | 'direct' (New Group opens full-page /new-group route)
  const [sheet, setSheet] = useState<null | 'menu' | 'direct'>(null);

  // Direct chat by email state
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteLabel, setInviteLabel] = useState('');
  const [inviteResultUrl, setInviteResultUrl] = useState<string | null>(null);
  const [inviteCreatedSlug, setInviteCreatedSlug] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  // Save contact name dialog (WhatsApp-style: unsaved shows email, saved shows name)
  const [saveContactTarget, setSaveContactTarget] = useState<{
    email: string;
    currentName: string;
  } | null>(null);
  const [saveContactName, setSaveContactName] = useState('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sharedTextPreview = pendingShare ? formatSharedText(pendingShare) : '';

  const counts = useMemo(() => {
    const group = myRooms.filter((r) => Boolean(r.isGroup ?? (r.memberCount > 2))).length;
    const unread = myRooms.filter((r) => (r.unreadCount || 0) > 0).length;
    return { all: myRooms.length, group, unread };
  }, [myRooms]);

  const filteredRooms = useMemo(() => {
    const q = search.trim().toLowerCase();
    return myRooms.filter((r) => {
      const isGrp = Boolean(r.isGroup ?? (r.memberCount > 2));
      if (filter === 'group' && !isGrp) return false;
      if (filter === 'unread' && (r.unreadCount || 0) === 0) return false;
      if (q) {
        const hay = `${r.name} ${r.partnerName || ''} ${r.memberName || ''} ${r.pendingInviteEmail || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [myRooms, filter, search]);

  const handleCreateDirect = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await api.createDirectChat({
        email: inviteEmail.trim(),
        memberName: ecoUser?.name,
        label: inviteLabel.trim() || undefined,
      });
      setInviteResultUrl(res.shareUrl);
      setInviteCreatedSlug(res.room.slug);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start 1-to-1 chat');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveContactSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!saveContactTarget || !saveContactName.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api.saveContact({
        email: saveContactTarget.email,
        name: saveContactName.trim(),
      });
      setSaveContactTarget(null);
      setSaveContactName('');
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save contact');
    } finally {
      setBusy(false);
    }
  };

  const handleUpdatePref = async (
    slug: string,
    payload: { lockMode?: LockMode; isPinned?: boolean; isMuted?: boolean; pin?: string }
  ) => {
    setMenuRoom(null);
    setPinNotice(null);
    try {
      // Ensure room cookie exists on this device before patching preferences
      await api.getRoom(slug);
      await api.updateRoomPreferences(slug, payload);
      onRefresh();
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'PIN_REQUIRED') {
        setPinModal({ mode: 'setup', action: 'lock-after-setup', slug });
        return;
      }
      if (code === 'PIN_VERIFY_REQUIRED') {
        setHasPin(true);
        setPinModal({ mode: 'verify', action: 'unlock-room', slug, title: 'Unlock chat' });
        return;
      }
      setPinNotice(err instanceof Error ? err.message : 'Could not update chat setting.');
    }
  };

  const handleToggleLockFromMenu = (room: MyRoomSummary) => {
    setMenuRoom(null);
    setPinNotice(null);
    if (!ecoUser) {
      setPinNotice('Sign in with Spent App to lock chats with your personal PIN.');
      return;
    }
    if (room.isLocked) {
      if (hasPin) {
        setPinModal({
          mode: 'verify',
          action: 'unlock-room',
          slug: room.slug,
          title: 'Unlock chat',
        });
      } else {
        handleUpdatePref(room.slug, { lockMode: 'never' });
      }
      return;
    }
    if (!hasPin) {
      setPinModal({ mode: 'setup', action: 'lock-after-setup', slug: room.slug });
      return;
    }
    handleUpdatePref(room.slug, { lockMode: 'always' });
  };

  const copyShareUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 1800);
    } catch {
      // ignore
    }
  };

  const renderChatRow = (r: MyRoomSummary) => {
    const isGrp = Boolean(r.isGroup ?? (r.memberCount > 2));
    // WhatsApp rule: for 1-to-1 chats, show saved name if saved, otherwise show email!
    const isUnsavedEmail = !isGrp && Boolean(r.partnerEmail) && !r.savedContactName;
    const displayTitle = isGrp
      ? r.name
      : r.savedContactName || r.partnerEmail || r.partnerName || r.name;
    const unread = r.unreadCount || 0;
    const preview = r.isLocked
      ? 'Locked chat — tap to unlock'
      : r.pendingInviteEmail
        ? `Invite sent · Waiting to join`
        : r.lastMessage
          ? `${r.lastMessage.isMine ? 'You: ' : ''}${r.lastMessage.text}`
          : isGrp
            ? `${r.memberCount} members · ${r.partnerName || 'Waiting for members'}`
            : isUnsavedEmail
              ? 'Not saved · long-press to save name'
              : `Private 1-to-1 · You: ${r.memberName}`;

    return (
      <div
        key={r.slug}
        onContextMenu={(e) => {
          e.preventDefault();
          clearLongPress();
          setMenuRoom(r);
        }}
        className={`relative flex items-center gap-3 px-3 py-2.5 rounded-2xl transition-colors select-none ${
          pendingShare
            ? 'bg-accent/10 border border-accent/40'
            : 'hover:bg-black/[0.04] dark:hover:bg-white/[0.05]'
        }`}
      >
        <button
          type="button"
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            longPressTriggeredRef.current = false;
            clearLongPress();
            pressStartRef.current = { x: e.clientX, y: e.clientY };
            longPressTimerRef.current = window.setTimeout(() => {
              longPressTriggeredRef.current = true;
              pressStartRef.current = null;
              setMenuRoom(r);
            }, 450);
          }}
          onPointerMove={(e) => {
            const start = pressStartRef.current;
            if (!start) return;
            if (Math.abs(e.clientX - start.x) > 10 || Math.abs(e.clientY - start.y) > 10) {
              clearLongPress();
            }
          }}
          onPointerUp={clearLongPress}
          onPointerLeave={clearLongPress}
          onPointerCancel={clearLongPress}
          onClick={() => {
            if (longPressTriggeredRef.current) {
              longPressTriggeredRef.current = false;
              return;
            }
            onOpenRoom(r.slug);
          }}
          className="flex-1 min-w-0 flex items-center gap-3 text-left"
        >
          {/* Distinct Avatar: Rounded-square for GROUP, Circular for 1-to-1 */}
          <div className="relative shrink-0">
            <span
              className={`w-12 h-12 flex items-center justify-center font-semibold text-base ${
                isGrp
                  ? 'rounded-2xl bg-violet-500/20 text-violet-600 dark:text-violet-300'
                  : 'rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
              }`}
            >
              {isGrp ? (
                <UsersIcon className="w-5 h-5" />
              ) : (
                displayTitle.slice(0, 1).toUpperCase()
              )}
            </span>
            {r.isLocked ? (
              <span
                className="absolute -bottom-0.5 -right-0.5 w-5 h-5 rounded-full bg-surface-lightCard dark:bg-surface-card border border-stone-200 dark:border-white/15 flex items-center justify-center text-accent"
                title="Locked chat"
              >
                <LockIcon className="w-2.5 h-2.5" />
              </span>
            ) : isGrp ? (
              <span
                className="absolute -bottom-0.5 -right-0.5 px-1 min-w-[18px] h-[18px] rounded-md bg-violet-600 text-white text-[9px] font-bold flex items-center justify-center border border-surface-lightCard dark:border-surface-card"
                title={`${r.memberCount} members`}
              >
                {r.memberCount}
              </span>
            ) : null}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="font-semibold text-[15px] truncate">{displayTitle}</span>
                <span
                  className={`px-1.5 py-0.5 rounded-md text-[9px] font-bold uppercase tracking-wide shrink-0 ${
                    isGrp
                      ? 'bg-violet-500/15 text-violet-600 dark:text-violet-300'
                      : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  }`}
                >
                  {isGrp ? 'Group' : '1-to-1'}
                </span>
              </div>
              <span
                className={`text-[11px] shrink-0 ${
                  unread > 0 ? 'text-accent font-semibold' : 'text-stone-400 dark:text-stone-500'
                }`}
              >
                {formatShortTime(r.lastActivityAt) ||
                  formatLastSeen(r.lastActivityAt).replace('last seen ', '')}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2 mt-0.5">
              <p
                className={`text-[13px] truncate ${
                  r.isLocked
                    ? 'text-stone-400 dark:text-stone-500 italic'
                    : 'text-stone-500 dark:text-stone-400'
                }`}
              >
                {preview}
              </p>
              <div className="flex items-center gap-1 shrink-0">
                {r.isPinned && (
                  <span className="text-stone-400" title="Pinned">
                    <PinIcon className="w-3.5 h-3.5" />
                  </span>
                )}
                {unread > 0 && (
                  <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-accent text-white text-[11px] font-bold flex items-center justify-center">
                    {unread > 99 ? '99+' : unread}
                  </span>
                )}
              </div>
            </div>
          </div>
        </button>

        {/* Row menu trigger */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setMenuRoom(r);
          }}
          aria-label={`Options for ${displayTitle}`}
          className="min-w-[32px] min-h-[32px] rounded-full flex items-center justify-center text-stone-400 hover:bg-black/5 dark:hover:bg-white/10 shrink-0"
        >
          <span className="text-lg leading-none">⋮</span>
        </button>
      </div>
    );
  };

  return (
    <div
      className="flex-1 flex flex-col safe-top safe-bottom overflow-hidden relative"
      onClick={() => {
        if (profileOpen) setProfileOpen(false);
      }}
    >
      {/* WhatsApp-style Compact Top Header (z-40 so profile/apps popups always float above chat list) */}
      <header className="relative z-40 shrink-0 px-4 pt-3 pb-2 border-b border-stone-200/70 dark:border-white/10 bg-surface-lightCard dark:bg-surface-card">
        <div className="max-w-2xl mx-auto flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-9 h-9 rounded-2xl bg-accent/15 text-accent flex items-center justify-center shrink-0">
              <HeartOutlineIcon className="w-5 h-5" />
            </span>
            <span className="text-xl font-bold tracking-tight">Duo</span>
          </div>

          <div
            className="flex items-center gap-1"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => {
                setSearchOpen((v) => !v);
                if (searchOpen) setSearch('');
              }}
              aria-label="Search chats"
              className="min-w-[40px] min-h-[40px] rounded-full flex items-center justify-center text-stone-600 dark:text-stone-300 hover:bg-black/5 dark:hover:bg-white/10"
            >
              <SearchIcon className="w-5 h-5" />
            </button>

            <button
              type="button"
              onClick={onToggleTheme}
              aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
              className="min-w-[40px] min-h-[40px] rounded-full flex items-center justify-center text-stone-600 dark:text-stone-300 hover:bg-black/5 dark:hover:bg-white/10"
            >
              {dark ? <SunIcon /> : <MoonIcon />}
            </button>

            <div className="relative">
              <button
                type="button"
                onClick={() => setProfileOpen((p) => !p)}
                aria-label="Account and apps menu"
                className={`w-9 h-9 rounded-full flex items-center justify-center font-bold text-xs shrink-0 ${
                  ecoUser
                    ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                    : 'bg-stone-200 dark:bg-surface-elevated text-stone-600 dark:text-stone-300'
                }`}
              >
                {ecoUser ? (ecoUser.name || ecoUser.email).slice(0, 1).toUpperCase() : <UserIcon className="w-4 h-4" />}
              </button>

              {profileOpen && (
                <div className="absolute right-0 mt-2 w-72 max-w-[calc(100vw-2rem)] rounded-2xl bg-white dark:bg-[#1E182B] border border-stone-200 dark:border-white/15 shadow-2xl p-3.5 z-50 space-y-3">
                  {ecoUser ? (
                    <div className="space-y-2.5">
                      <div>
                        <div className="text-sm font-semibold truncate">{ecoUser.name}</div>
                        <div className="text-xs text-stone-500 dark:text-stone-400 truncate">
                          {ecoUser.email}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setProfileOpen(false);
                          setPinModal({
                            mode: hasPin ? 'change' : 'setup',
                            action: hasPin ? 'change-only' : 'setup-only',
                          });
                        }}
                        className="w-full min-h-[36px] rounded-xl bg-accent/15 text-accent text-xs font-semibold flex items-center justify-center gap-1.5"
                      >
                        <LockIcon className="w-3.5 h-3.5" />
                        <span>{hasPin ? 'Change Chat Lock PIN' : 'Set up Chat Lock PIN'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setProfileOpen(false);
                          onEcoLogout();
                        }}
                        className="w-full min-h-[36px] rounded-xl bg-red-500/10 text-red-600 dark:text-red-400 text-xs font-semibold"
                      >
                        Sign out
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <p className="text-xs text-stone-500 dark:text-stone-400">
                        Sign in with Spent App email to sync all chats across devices.
                      </p>
                      <a
                        href="/api/auth/eco/start?returnTo=/"
                        className="w-full min-h-[38px] rounded-xl bg-accent text-white text-xs font-semibold flex items-center justify-center"
                      >
                        Continue with Spent App
                      </a>
                    </div>
                  )}

                  <div className="pt-2.5 border-t border-stone-200 dark:border-white/10">
                    <div className="flex items-center justify-between mb-2 px-0.5">
                      <span className="text-xs font-semibold">Apptiva Apps</span>
                      <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-accent/10 text-accent">
                        Single Login
                      </span>
                    </div>
                    <EcoAppsGrid
                      apps={ecoApps}
                      currentAppKey="duo"
                      onSelect={() => setProfileOpen(false)}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Search Input */}
        {searchOpen && (
          <div className="max-w-2xl mx-auto mt-2">
            <input
              type="search"
              autoFocus
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search chats, people, or groups..."
              className="w-full min-h-[40px] px-4 rounded-2xl bg-stone-100 dark:bg-surface-elevated text-sm border border-transparent focus:border-accent focus:outline-none"
            />
          </div>
        )}

        {/* Filter Chips */}
        <div className="max-w-2xl mx-auto mt-2.5 flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
          {([
            { id: 'all', label: `All${counts.all ? ` (${counts.all})` : ''}` },
            { id: 'group', label: `Groups${counts.group ? ` (${counts.group})` : ''}` },
            { id: 'unread', label: `Unread${counts.unread ? ` (${counts.unread})` : ''}` },
          ] as const).map((chip) => (
            <button
              key={chip.id}
              type="button"
              onClick={() => setFilter(chip.id)}
              className={`px-3 py-1 rounded-full text-xs font-semibold whitespace-nowrap transition-colors ${
                filter === chip.id
                  ? 'bg-accent text-white'
                  : 'bg-stone-100 dark:bg-surface-elevated text-stone-600 dark:text-stone-300 hover:bg-black/5 dark:hover:bg-white/10'
              }`}
            >
              {chip.label}
            </button>
          ))}
        </div>
      </header>

      {/* Scrollable Chat List */}
      <main className="flex-1 overflow-y-auto px-2 sm:px-4 py-3 pb-24">
        <div className="max-w-2xl mx-auto space-y-2.5">
          {pinNotice && (
            <div className="mx-1 flex items-start justify-between gap-2 text-xs text-amber-700 dark:text-amber-300 bg-amber-500/10 rounded-2xl px-3.5 py-2.5">
              <span>{pinNotice}</span>
              <button type="button" onClick={() => setPinNotice(null)} className="shrink-0">
                <CloseIcon className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {authError && (
            <div className="mx-1 flex items-start justify-between gap-2 text-xs text-red-600 dark:text-red-400 bg-red-500/10 rounded-2xl px-3.5 py-2.5">
              <span>{authError}</span>
              <button type="button" onClick={onClearAuthError} className="shrink-0">
                <CloseIcon className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {!ecoUser && (
            <div className="mx-1 rounded-2xl bg-surface-lightCard dark:bg-surface-card border border-stone-200/80 dark:border-white/10 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className="text-sm font-semibold">Sync chats across every device</div>
                <div className="text-xs text-stone-500 dark:text-stone-400">
                  Sign in with your Spent App email to see all 1-to-1 chats, groups &amp; invites.
                </div>
              </div>
              <a
                href="/api/auth/eco/start?returnTo=/"
                className="inline-flex items-center justify-center px-4 min-h-[38px] rounded-xl bg-accent hover:bg-accent-hover text-white text-xs font-semibold shrink-0"
              >
                Continue with Spent App
              </a>
            </div>
          )}

          {pendingShare && (
            <section className="mx-1 rounded-2xl bg-surface-lightCard dark:bg-surface-card border-2 border-accent/60 p-3.5 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-accent flex items-center gap-1.5">
                  <SendIcon className="w-3.5 h-3.5" />
                  <span>Tap a chat below to send shared content</span>
                </div>
                {sharedTextPreview && (
                  <p className="text-xs text-stone-500 truncate mt-0.5">{sharedTextPreview}</p>
                )}
              </div>
              <button type="button" onClick={onClearPendingShare} className="p-1 text-stone-400">
                <CloseIcon className="w-4 h-4" />
              </button>
            </section>
          )}

          {/* Pending Email Invites Addressed to You */}
          {pendingInvites.length > 0 && (
            <section className="mx-1 rounded-2xl bg-emerald-500/10 border border-emerald-500/25 p-3 space-y-2">
              <div className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                Pending invites ({pendingInvites.length})
              </div>
              {pendingInvites.map((inv) => (
                <div
                  key={inv.token}
                  className="flex items-center justify-between gap-2 bg-surface-lightCard dark:bg-surface-card rounded-xl p-2.5"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-semibold truncate">
                      {inv.inviterName} ·{' '}
                      <span className="text-xs font-normal text-stone-500">
                        {inv.roomType === 'group' ? 'Group' : 'Private 1-to-1'}
                      </span>
                    </div>
                    <div className="text-xs text-stone-500 truncate">{inv.roomName}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenInvite(inv.token)}
                    className="px-3 min-h-[34px] rounded-xl bg-emerald-600 text-white text-xs font-semibold shrink-0"
                  >
                    Open
                  </button>
                </div>
              ))}
            </section>
          )}

          {/* Always-Pinned Duo AI Assistant Chat (special 1-to-1 AI + MCP Hub) */}
          {filter === 'all' && !search.trim() && (
            <button
              type="button"
              onClick={onOpenAi}
              className="w-full flex items-center gap-3 px-3 py-2.5 rounded-2xl bg-gradient-to-r from-indigo-500/10 to-violet-500/10 border border-indigo-500/20 hover:border-indigo-500/40 text-left transition-colors"
            >
              <span className="relative w-12 h-12 rounded-full bg-gradient-to-br from-indigo-500 to-violet-600 text-white flex items-center justify-center text-xl shrink-0">
                ✨
                <span className="absolute -bottom-0.5 -right-0.5 px-1 h-4 rounded-md bg-emerald-500 text-white text-[8px] font-bold flex items-center justify-center border border-surface-lightCard dark:border-surface-card">
                  MCP
                </span>
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="font-semibold text-[15px] truncate">Duo AI Assistant</span>
                    <span className="px-1.5 py-0.5 rounded-md bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 text-[9px] font-bold uppercase tracking-wide shrink-0">
                      AI
                    </span>
                  </div>
                  <span className="text-[10px] font-semibold text-indigo-600 dark:text-indigo-300 shrink-0">
                    Pinned
                  </span>
                </div>
                <p className="text-[13px] text-stone-500 dark:text-stone-400 truncate mt-0.5">
                  Tasks, reminders &amp; MCP Hub · Or type @ai in any chat
                </p>
              </div>
            </button>
          )}

          {/* Main Chat Rows (locked chats appear inline with lock badge) */}
          {filteredRooms.length > 0 ? (
            <div className="space-y-0.5">{filteredRooms.map(renderChatRow)}</div>
          ) : (
            <div className="py-14 px-6 text-center">
              <p className="text-sm font-medium text-stone-600 dark:text-stone-300">
                {myRooms.length === 0 ? 'No chats yet' : 'No chats match this filter'}
              </p>
              <p className="text-xs text-stone-500 dark:text-stone-400 mt-1">
                Tap the <strong>+</strong> button below to start a private 1-to-1 chat or create a group.
              </p>
            </div>
          )}
        </div>
      </main>

      {/* Floating Action Button (+) — offset with bottom style so safe-area padding never shifts the icon off-center */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setError(null);
          setInviteResultUrl(null);
          setSheet('menu');
        }}
        style={{ bottom: 'calc(1.5rem + env(safe-area-inset-bottom, 0px))' }}
        aria-label="New chat or group"
        className="fixed right-5 w-14 h-14 p-0 rounded-2xl bg-accent hover:bg-accent-hover text-white shadow-lg flex items-center justify-center z-30 transition-transform active:scale-95"
      >
        <PlusIcon className="w-6 h-6" />
      </button>

      {/* Action Sheet / Modal */}
      {sheet && (
        <div
          className="fixed inset-0 bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 z-50"
          onClick={() => setSheet(null)}
        >
          <div
            className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-surface-lightCard dark:bg-surface-card border border-stone-200 dark:border-white/10 p-5 space-y-4 safe-bottom"
            onClick={(e) => e.stopPropagation()}
          >
            {sheet === 'menu' && (
              <>
                <div className="flex items-center justify-between">
                  <h2 className="text-lg font-semibold">Start chatting</h2>
                  <button type="button" onClick={() => setSheet(null)} className="p-1 text-stone-400">
                    <CloseIcon className="w-5 h-5" />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setSheet('direct');
                  }}
                  className="w-full flex items-center gap-3.5 p-3.5 rounded-2xl bg-emerald-500/10 hover:bg-emerald-500/15 text-left transition-colors"
                >
                  <span className="w-11 h-11 rounded-full bg-emerald-500/20 text-emerald-600 dark:text-emerald-300 flex items-center justify-center shrink-0">
                    <ShieldCheckIcon className="w-5 h-5" />
                  </span>
                  <div>
                    <div className="text-sm font-semibold">New 1-to-1 Chat (by email)</div>
                    <div className="text-xs text-stone-500 dark:text-stone-400">
                      Locked to 2 people · Can never become a group
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setSheet(null);
                    onOpenNewGroup();
                  }}
                  className="w-full flex items-center gap-3.5 p-3.5 rounded-2xl bg-violet-500/10 hover:bg-violet-500/15 text-left transition-colors"
                >
                  <span className="w-11 h-11 rounded-2xl bg-violet-500/20 text-violet-600 dark:text-violet-300 flex items-center justify-center shrink-0">
                    <UsersIcon className="w-5 h-5" />
                  </span>
                  <div>
                    <div className="text-sm font-semibold">New Group</div>
                    <div className="text-xs text-stone-500 dark:text-stone-400">
                      Pick contacts or add emails · No password needed
                    </div>
                  </div>
                </button>
              </>
            )}

            {sheet === 'direct' && (
              <>
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-lg font-semibold">New 1-to-1 Chat</h2>
                    <p className="text-xs text-emerald-600 dark:text-emerald-400">
                      Always private — nobody else can be added.
                    </p>
                  </div>
                  <button type="button" onClick={() => setSheet(null)} className="p-1 text-stone-400">
                    <CloseIcon className="w-5 h-5" />
                  </button>
                </div>

                {!ecoUser ? (
                  <div className="space-y-3">
                    <p className="text-sm text-stone-500 dark:text-stone-400">
                      Sign in with your Spent App email to invite someone by email.
                    </p>
                    <a
                      href="/api/auth/eco/start?returnTo=/"
                      className="w-full min-h-[46px] rounded-2xl bg-accent text-white text-sm font-semibold flex items-center justify-center"
                    >
                      Continue with Spent App
                    </a>
                  </div>
                ) : inviteResultUrl ? (
                  <div className="space-y-3">
                    <p className="text-sm text-stone-600 dark:text-stone-300">
                      Chat ready! Share this private invite link with <strong>{inviteEmail}</strong>. Even if they aren&apos;t on Duo yet, they can sign up and land straight inside your chat.
                    </p>
                    <div className="flex items-center gap-2 p-2.5 rounded-xl bg-stone-100 dark:bg-surface-elevated">
                      <span className="text-xs truncate flex-1">{inviteResultUrl}</span>
                      <button
                        type="button"
                        onClick={() => copyShareUrl(inviteResultUrl)}
                        className="px-3 py-1.5 rounded-lg bg-accent text-white text-xs font-semibold flex items-center gap-1 shrink-0"
                      >
                        <CopyIcon className="w-3.5 h-3.5" />
                        {copiedUrl ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const slug = inviteCreatedSlug;
                        setSheet(null);
                        setInviteEmail('');
                        setInviteLabel('');
                        setInviteResultUrl(null);
                        if (slug) onOpenRoom(slug);
                      }}
                      className="w-full min-h-[46px] rounded-2xl bg-emerald-600 text-white text-sm font-semibold"
                    >
                      Open chat
                    </button>
                  </div>
                ) : (
                  <form onSubmit={handleCreateDirect} className="space-y-3">
                    <div>
                      <label className="block text-xs font-medium text-stone-500 mb-1">
                        Person&apos;s email
                      </label>
                      <input
                        type="email"
                        required
                        value={inviteEmail}
                        onChange={(e) => setInviteEmail(e.target.value)}
                        placeholder="friend@gmail.com"
                        className="w-full min-h-[46px] px-4 rounded-2xl bg-stone-100 dark:bg-surface-elevated text-sm focus:outline-none focus:ring-2 focus:ring-accent"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-stone-500 mb-1">
                        Label (optional)
                      </label>
                      <input
                        type="text"
                        maxLength={80}
                        value={inviteLabel}
                        onChange={(e) => setInviteLabel(e.target.value)}
                        placeholder="e.g. Anu"
                        className="w-full min-h-[46px] px-4 rounded-2xl bg-stone-100 dark:bg-surface-elevated text-sm focus:outline-none focus:ring-2 focus:ring-accent"
                      />
                    </div>
                    {error && <p className="text-xs text-red-500">{error}</p>}
                    <button
                      type="submit"
                      disabled={busy}
                      className="w-full min-h-[46px] rounded-2xl bg-accent hover:bg-accent-hover disabled:opacity-60 text-white text-sm font-semibold"
                    >
                      {busy ? 'Creating invite...' : 'Create Private 1-to-1 Chat'}
                    </button>
                  </form>
                )}
              </>
            )}
          </div>
        </div>
      )}
      {/* Chat Long-Press / Options Bottom Sheet */}
      {menuRoom && (() => {
        const isGrp = Boolean(menuRoom.isGroup ?? (menuRoom.memberCount > 2));
        const displayTitle = isGrp
          ? menuRoom.name
          : menuRoom.savedContactName || menuRoom.partnerEmail || menuRoom.partnerName || menuRoom.name;
        return (
          <div
            className="fixed inset-0 bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 z-50"
            onClick={() => setMenuRoom(null)}
          >
            <div
              className="w-full sm:max-w-sm rounded-t-3xl sm:rounded-3xl bg-surface-lightCard dark:bg-surface-card border border-stone-200 dark:border-white/10 p-4 space-y-1 safe-bottom text-sm"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between gap-2 px-2 pb-2 mb-1 border-b border-stone-200/70 dark:border-white/10">
                <div className="min-w-0">
                  <div className="font-semibold truncate">{displayTitle}</div>
                  <div className="text-xs text-stone-500 dark:text-stone-400">
                    {isGrp ? `Group · ${menuRoom.memberCount} members` : 'Private 1-to-1 chat'}
                    {menuRoom.isLocked ? ' · Locked' : ''}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setMenuRoom(null)}
                  className="p-1 text-stone-400 shrink-0"
                >
                  <CloseIcon className="w-5 h-5" />
                </button>
              </div>

              <button
                type="button"
                onClick={() => {
                  const slug = menuRoom.slug;
                  setMenuRoom(null);
                  onOpenRoom(slug);
                }}
                className="w-full text-left px-3 py-2.5 rounded-xl hover:bg-black/5 dark:hover:bg-white/10 font-medium"
              >
                Open chat
              </button>

              {!isGrp && menuRoom.partnerEmail && ecoUser && (
                <button
                  type="button"
                  onClick={() => {
                    const target = menuRoom;
                    setMenuRoom(null);
                    setError(null);
                    setSaveContactTarget({
                      email: target.partnerEmail!,
                      currentName: target.savedContactName || '',
                    });
                    setSaveContactName(target.savedContactName || '');
                  }}
                  className="w-full text-left px-3 py-2.5 rounded-xl hover:bg-black/5 dark:hover:bg-white/10 text-emerald-600 dark:text-emerald-400 font-medium"
                >
                  {menuRoom.savedContactName ? 'Edit saved name' : 'Save contact name'}
                </button>
              )}

              <button
                type="button"
                onClick={() => handleUpdatePref(menuRoom.slug, { isPinned: !menuRoom.isPinned })}
                className="w-full text-left px-3 py-2.5 rounded-xl hover:bg-black/5 dark:hover:bg-white/10"
              >
                {menuRoom.isPinned ? 'Unpin chat' : 'Pin chat to top'}
              </button>

              <button
                type="button"
                onClick={() => handleToggleLockFromMenu(menuRoom)}
                className="w-full text-left px-3 py-2.5 rounded-xl hover:bg-black/5 dark:hover:bg-white/10"
              >
                {menuRoom.isLocked ? 'Unlock chat (for me)' : 'Lock chat (for me)'}
              </button>

              {menuRoom.pendingInviteUrl && (
                <button
                  type="button"
                  onClick={() => {
                    const url = menuRoom.pendingInviteUrl!;
                    setMenuRoom(null);
                    copyShareUrl(url);
                  }}
                  className="w-full text-left px-3 py-2.5 rounded-xl hover:bg-black/5 dark:hover:bg-white/10 text-accent font-medium"
                >
                  Copy invite link
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  const target = menuRoom;
                  setMenuRoom(null);
                  if (
                    window.confirm(
                      `Remove "${displayTitle}" from this device's list? (The chat stays active for everyone.)`
                    )
                  ) {
                    onForgetRoom(target.slug);
                  }
                }}
                className="w-full text-left px-3 py-2.5 rounded-xl hover:bg-red-500/10 text-red-500"
              >
                Hide from device
              </button>
            </div>
          </div>
        );
      })()}

      {pinModal && (
        <PinModal
          mode={pinModal.mode}
          title={pinModal.title}
          onClose={() => setPinModal(null)}
          onSuccess={async (verifiedPin) => {
            const target = pinModal;
            setPinModal(null);
            if (target.action === 'setup-only') {
              setHasPin(true);
              setPinNotice('Chat Lock PIN created! Long-press any chat to lock it for you.');
              return;
            }
            if (target.action === 'change-only') {
              setPinNotice('Chat Lock PIN updated.');
              return;
            }
            if (target.action === 'lock-after-setup' && target.slug) {
              setHasPin(true);
              await handleUpdatePref(target.slug, { lockMode: 'always' });
              return;
            }
            if (target.action === 'unlock-room' && target.slug) {
              await handleUpdatePref(target.slug, { lockMode: 'never', pin: verifiedPin });
            }
          }}
        />
      )}

      {/* Save Contact Name Modal (WhatsApp-style email -> name) */}
      {saveContactTarget && (
        <div
          className="fixed inset-0 bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 z-50"
          onClick={() => setSaveContactTarget(null)}
        >
          <div
            className="w-full sm:max-w-sm rounded-t-3xl sm:rounded-3xl bg-surface-lightCard dark:bg-surface-card border border-stone-200 dark:border-white/10 p-5 space-y-3 safe-bottom"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">
                {saveContactTarget.currentName ? 'Edit contact name' : 'Save contact'}
              </h2>
              <button
                type="button"
                onClick={() => setSaveContactTarget(null)}
                className="p-1 text-stone-400"
              >
                <CloseIcon className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-stone-500 dark:text-stone-400">
              Email: <strong>{saveContactTarget.email}</strong>
            </p>
            <form onSubmit={handleSaveContactSubmit} className="space-y-3">
              <input
                type="text"
                autoFocus
                required
                maxLength={80}
                value={saveContactName}
                onChange={(e) => setSaveContactName(e.target.value)}
                placeholder="Enter name (e.g. Anu)"
                className="w-full min-h-[44px] px-4 rounded-2xl bg-stone-100 dark:bg-surface-elevated text-sm focus:outline-none focus:ring-2 focus:ring-accent"
              />
              {error && <p className="text-xs text-red-500">{error}</p>}
              <div className="flex items-center gap-2">
                {saveContactTarget.currentName && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await api.deleteContact(saveContactTarget.email);
                        setSaveContactTarget(null);
                        onRefresh();
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="px-3 min-h-[42px] rounded-2xl bg-red-500/10 text-red-500 text-xs font-semibold"
                  >
                    Remove
                  </button>
                )}
                <button
                  type="submit"
                  disabled={busy}
                  className="flex-1 min-h-[42px] rounded-2xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-semibold"
                >
                  {busy ? 'Saving...' : 'Save name'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
