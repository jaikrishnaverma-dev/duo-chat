import React, { useEffect, useMemo, useState } from 'react';
import {
  api,
  ContactSuggestion,
  EcoUser,
  LockMode,
  MyRoomSummary,
  PendingInviteSummary,
} from '../lib/api';
import { formatLastSeen } from '../lib/format';
import { PendingSharePayload, formatSharedText } from '../lib/shareTarget';
import { EcoAppsSwitcher } from './EcoAppsSwitcher';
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

type FilterChip = 'all' | 'direct' | 'group' | 'unread' | 'locked';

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
  onForgetRoom,
  onCreated,
  onRefresh,
}: WhatsAppHomeProps) {
  const [filter, setFilter] = useState<FilterChip>('all');
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [lockedOpen, setLockedOpen] = useState(false);
  const [menuSlug, setMenuSlug] = useState<string | null>(null);
  const [profileOpen, setProfileOpen] = useState(false);

  // Composer sheet: null | 'menu' | 'direct' | 'group' | 'join'
  const [sheet, setSheet] = useState<null | 'menu' | 'direct' | 'group' | 'join'>(null);

  // Direct chat by email state
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteLabel, setInviteLabel] = useState('');
  const [inviteResultUrl, setInviteResultUrl] = useState<string | null>(null);
  const [inviteCreatedSlug, setInviteCreatedSlug] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  // Group creation state (passwordless by default — like WhatsApp!)
  const [groupName, setGroupName] = useState('');
  const [groupPassword, setGroupPassword] = useState('');
  const [groupUsePassword, setGroupUsePassword] = useState(false);
  const [groupMemberEmails, setGroupMemberEmails] = useState<string[]>([]);
  const [groupEmailInput, setGroupEmailInput] = useState('');
  const [contactSuggestions, setContactSuggestions] = useState<ContactSuggestion[]>([]);

  // Save contact name dialog (WhatsApp-style: unsaved shows email, saved shows name)
  const [saveContactTarget, setSaveContactTarget] = useState<{
    email: string;
    currentName: string;
  } | null>(null);
  const [saveContactName, setSaveContactName] = useState('');

  // Join link state
  const [joinInput, setJoinInput] = useState('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!ecoUser || sheet !== 'group') return;
    api
      .getContacts()
      .then((res) => setContactSuggestions(res.suggestions || []))
      .catch(() => undefined);
  }, [ecoUser, sheet]);

  const sharedTextPreview = pendingShare ? formatSharedText(pendingShare) : '';

  const counts = useMemo(() => {
    const direct = myRooms.filter((r) => !(r.isGroup ?? (r.memberCount > 2))).length;
    const group = myRooms.filter((r) => Boolean(r.isGroup ?? (r.memberCount > 2))).length;
    const unread = myRooms.filter((r) => (r.unreadCount || 0) > 0).length;
    const locked = myRooms.filter((r) => Boolean(r.isLocked)).length;
    return { all: myRooms.length, direct, group, unread, locked };
  }, [myRooms]);

  const filteredRooms = useMemo(() => {
    const q = search.trim().toLowerCase();
    return myRooms.filter((r) => {
      const isGrp = Boolean(r.isGroup ?? (r.memberCount > 2));
      if (filter === 'direct' && isGrp) return false;
      if (filter === 'group' && !isGrp) return false;
      if (filter === 'unread' && (r.unreadCount || 0) === 0) return false;
      if (filter === 'locked' && !r.isLocked) return false;
      if (q) {
        const hay = `${r.name} ${r.partnerName || ''} ${r.memberName || ''} ${r.pendingInviteEmail || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [myRooms, filter, search]);

  const lockedRooms = useMemo(() => filteredRooms.filter((r) => r.isLocked), [filteredRooms]);
  const openRooms = useMemo(() => filteredRooms.filter((r) => !r.isLocked), [filteredRooms]);
  const showLockedFolder =
    filter === 'all' && !search.trim() && lockedRooms.length > 0 && openRooms.length > 0;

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

  const addGroupEmail = (rawEmail: string) => {
    const email = rawEmail.trim().toLowerCase();
    if (!email || !email.includes('@')) {
      setError('Enter a valid email address.');
      return;
    }
    if (ecoUser && email === ecoUser.email.toLowerCase()) {
      setError('You are automatically added to the group.');
      return;
    }
    setError(null);
    setGroupMemberEmails((prev) => (prev.includes(email) ? prev : [...prev, email]));
    setGroupEmailInput('');
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const pendingTyped = groupEmailInput.trim().toLowerCase();
      const allEmails =
        pendingTyped && pendingTyped.includes('@')
          ? Array.from(new Set([...groupMemberEmails, pendingTyped]))
          : groupMemberEmails;

      if (ecoUser) {
        const res = await api.createGroupChat({
          groupName: groupName.trim(),
          memberName: ecoUser.name,
          memberEmails: allEmails,
          password: groupUsePassword && groupPassword.trim() ? groupPassword.trim() : undefined,
        });
        sessionStorage.setItem(`duo_unlocked_${res.room.slug}`, '1');
        setSheet(null);
        setGroupName('');
        setGroupPassword('');
        setGroupUsePassword(false);
        setGroupMemberEmails([]);
        setGroupEmailInput('');
        onCreated(res.room.slug);
      } else {
        const res = await api.createRoom({
          roomName: groupName.trim(),
          memberName: 'Member',
          password: groupPassword,
          allowExtraMembers: true,
          roomType: 'group',
        });
        sessionStorage.setItem(`duo_unlocked_${res.room.slug}`, '1');
        setSheet(null);
        setGroupName('');
        setGroupPassword('');
        onCreated(res.room.slug);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create group');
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

  const handleJoinByLink = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = joinInput.trim();
    if (!raw) return;
    const invMatch = raw.match(/\/i\/([A-Za-z0-9_-]{12,64})/);
    if (invMatch) {
      setSheet(null);
      onOpenInvite(invMatch[1]);
      return;
    }
    const roomMatch = raw.match(/\/r\/([A-Za-z0-9_-]{8,32})/);
    if (roomMatch) {
      setSheet(null);
      onOpenRoom(roomMatch[1]);
      return;
    }
    if (/^[A-Za-z0-9_-]{8,32}$/.test(raw)) {
      setSheet(null);
      onOpenRoom(raw);
      return;
    }
    setError('Paste a valid Duo invite link (/i/...) or room link (/r/...).');
  };

  const handleUpdatePref = async (
    slug: string,
    payload: { lockMode?: LockMode; isPinned?: boolean; isMuted?: boolean }
  ) => {
    setMenuSlug(null);
    try {
      // Ensure room cookie exists on this device before patching preferences
      await api.getRoom(slug);
      await api.updateRoomPreferences(slug, payload);
      onRefresh();
    } catch {
      // ignore
    }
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
              ? 'Not saved · tap ⋮ to save name'
              : `Private 1-to-1 · You: ${r.memberName}`;

    return (
      <div
        key={r.slug}
        className={`relative flex items-center gap-3 px-3 py-2.5 rounded-2xl transition-colors ${
          pendingShare
            ? 'bg-accent/10 border border-accent/40'
            : 'hover:bg-black/[0.04] dark:hover:bg-white/[0.05]'
        }`}
      >
        <button
          type="button"
          onClick={() => onOpenRoom(r.slug)}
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
          onClick={() => setMenuSlug(menuSlug === r.slug ? null : r.slug)}
          aria-label={`Options for ${displayTitle}`}
          className="min-w-[32px] min-h-[32px] rounded-full flex items-center justify-center text-stone-400 hover:bg-black/5 dark:hover:bg-white/10 shrink-0"
        >
          <span className="text-lg leading-none">⋮</span>
        </button>

        {menuSlug === r.slug && (
          <div className="absolute right-3 top-14 w-52 rounded-2xl bg-surface-lightCard dark:bg-surface-elevated border border-stone-200 dark:border-white/15 shadow-xl p-1.5 z-30 text-xs">
            {!isGrp && r.partnerEmail && ecoUser && (
              <button
                type="button"
                onClick={() => {
                  setMenuSlug(null);
                  setError(null);
                  setSaveContactTarget({
                    email: r.partnerEmail!,
                    currentName: r.savedContactName || '',
                  });
                  setSaveContactName(r.savedContactName || '');
                }}
                className="w-full text-left px-3 py-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/10 text-emerald-600 dark:text-emerald-400 font-medium"
              >
                {r.savedContactName ? 'Edit saved name' : 'Save contact name'}
              </button>
            )}
            <button
              type="button"
              onClick={() => handleUpdatePref(r.slug, { isPinned: !r.isPinned })}
              className="w-full text-left px-3 py-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/10"
            >
              {r.isPinned ? 'Unpin chat' : 'Pin chat to top'}
            </button>
            <button
              type="button"
              onClick={() =>
                handleUpdatePref(r.slug, {
                  lockMode: r.isLocked ? 'never' : 'always',
                })
              }
              className="w-full text-left px-3 py-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/10"
            >
              {r.isLocked ? 'Unlock chat (for me)' : 'Lock chat (for me)'}
            </button>
            <button
              type="button"
              onClick={() => handleUpdatePref(r.slug, { lockMode: 'auto' })}
              className="w-full text-left px-3 py-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/10 text-stone-500"
            >
              Reset lock to Auto
            </button>
            {r.pendingInviteUrl && (
              <button
                type="button"
                onClick={() => {
                  setMenuSlug(null);
                  copyShareUrl(r.pendingInviteUrl!);
                }}
                className="w-full text-left px-3 py-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/10 text-accent"
              >
                Copy invite link
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setMenuSlug(null);
                if (
                  window.confirm(
                    `Remove "${r.name}" from this device's list? (The chat stays active for everyone.)`
                  )
                ) {
                  onForgetRoom(r.slug);
                }
              }}
              className="w-full text-left px-3 py-2 rounded-xl hover:bg-red-500/10 text-red-500"
            >
              Hide from device
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      className="flex-1 flex flex-col safe-top safe-bottom overflow-hidden relative"
      onClick={() => {
        if (menuSlug) setMenuSlug(null);
        if (profileOpen) setProfileOpen(false);
      }}
    >
      {/* WhatsApp-style Compact Top Header */}
      <header className="shrink-0 px-4 pt-3 pb-2 border-b border-stone-200/70 dark:border-white/10 bg-surface-lightCard/90 dark:bg-surface-card/90 backdrop-blur-md">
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

            <EcoAppsSwitcher currentAppKey="duo" />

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
                aria-label="Account menu"
                className={`w-9 h-9 rounded-full flex items-center justify-center font-bold text-xs shrink-0 ${
                  ecoUser
                    ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                    : 'bg-stone-200 dark:bg-surface-elevated text-stone-600 dark:text-stone-300'
                }`}
              >
                {ecoUser ? (ecoUser.name || ecoUser.email).slice(0, 1).toUpperCase() : <UserIcon className="w-4 h-4" />}
              </button>

              {profileOpen && (
                <div className="absolute right-0 mt-2 w-64 rounded-2xl bg-surface-lightCard dark:bg-surface-elevated border border-stone-200 dark:border-white/15 shadow-xl p-3 z-40">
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
            { id: 'direct', label: `1-to-1${counts.direct ? ` (${counts.direct})` : ''}` },
            { id: 'group', label: `Groups${counts.group ? ` (${counts.group})` : ''}` },
            { id: 'unread', label: `Unread${counts.unread ? ` (${counts.unread})` : ''}` },
            { id: 'locked', label: `Locked${counts.locked ? ` (${counts.locked})` : ''}` },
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

          {/* WhatsApp-style Collapsible Locked Chats Folder */}
          {showLockedFolder && (
            <div className="mx-1 rounded-2xl bg-surface-lightCard/80 dark:bg-surface-card/80 border border-stone-200/70 dark:border-white/10 overflow-hidden">
              <button
                type="button"
                onClick={() => setLockedOpen((v) => !v)}
                className="w-full px-3.5 py-3 flex items-center justify-between text-left hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
              >
                <div className="flex items-center gap-3">
                  <span className="w-10 h-10 rounded-full bg-accent/15 text-accent flex items-center justify-center">
                    <LockIcon className="w-4 h-4" />
                  </span>
                  <div>
                    <div className="text-sm font-semibold">Locked chats</div>
                    <div className="text-xs text-stone-500 dark:text-stone-400">
                      {lockedRooms.length} {lockedRooms.length === 1 ? 'chat' : 'chats'} protected
                    </div>
                  </div>
                </div>
                <span className="text-xs font-semibold text-accent">
                  {lockedOpen ? 'Hide' : 'Show'}
                </span>
              </button>
              {lockedOpen && (
                <div className="px-1.5 pb-1.5 space-y-0.5 border-t border-stone-200/60 dark:border-white/10">
                  {lockedRooms.map(renderChatRow)}
                </div>
              )}
            </div>
          )}

          {/* Main Chat Rows */}
          {showLockedFolder ? (
            <div className="space-y-0.5">{openRooms.map(renderChatRow)}</div>
          ) : filteredRooms.length > 0 ? (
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

      {/* Floating Action Button (+) */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setError(null);
          setInviteResultUrl(null);
          setSheet('menu');
        }}
        aria-label="New chat or group"
        className="fixed right-5 bottom-6 safe-bottom w-14 h-14 rounded-2xl bg-accent hover:bg-accent-hover text-white shadow-lg flex items-center justify-center z-30 transition-transform active:scale-95"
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
                    setError(null);
                    setGroupMemberEmails([]);
                    setGroupEmailInput('');
                    setGroupUsePassword(false);
                    setGroupPassword('');
                    setSheet('group');
                  }}
                  className="w-full flex items-center gap-3.5 p-3.5 rounded-2xl bg-violet-500/10 hover:bg-violet-500/15 text-left transition-colors"
                >
                  <span className="w-11 h-11 rounded-2xl bg-violet-500/20 text-violet-600 dark:text-violet-300 flex items-center justify-center shrink-0">
                    <UsersIcon className="w-5 h-5" />
                  </span>
                  <div>
                    <div className="text-sm font-semibold">New Group</div>
                    <div className="text-xs text-stone-500 dark:text-stone-400">
                      Pick from chats or add by email · No password needed
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setSheet('join');
                  }}
                  className="w-full flex items-center gap-3.5 p-3.5 rounded-2xl bg-stone-100 dark:bg-surface-elevated hover:bg-black/5 dark:hover:bg-white/10 text-left transition-colors"
                >
                  <span className="w-11 h-11 rounded-full bg-black/5 dark:bg-white/10 flex items-center justify-center shrink-0">
                    <LockIcon className="w-5 h-5" />
                  </span>
                  <div>
                    <div className="text-sm font-semibold">Join via invite link</div>
                    <div className="text-xs text-stone-500 dark:text-stone-400">
                      Paste a Duo /i/... or /r/... link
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

            {sheet === 'group' && (
              <>
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-lg font-semibold">New Group</h2>
                    <p className="text-xs text-violet-600 dark:text-violet-400">
                      No password required · Add people from chats or by email
                    </p>
                  </div>
                  <button type="button" onClick={() => setSheet(null)} className="p-1 text-stone-400">
                    <CloseIcon className="w-5 h-5" />
                  </button>
                </div>

                <form onSubmit={handleCreateGroup} className="space-y-3">
                  <div>
                    <label className="block text-xs font-medium text-stone-500 mb-1">
                      Group name
                    </label>
                    <input
                      type="text"
                      required
                      maxLength={80}
                      value={groupName}
                      onChange={(e) => setGroupName(e.target.value)}
                      placeholder="e.g. Rascals"
                      className="w-full min-h-[44px] px-4 rounded-2xl bg-stone-100 dark:bg-surface-elevated text-sm focus:outline-none focus:ring-2 focus:ring-accent"
                    />
                  </div>

                  {ecoUser && (
                    <>
                      <div>
                        <label className="block text-xs font-medium text-stone-500 mb-1">
                          Add members by email
                        </label>
                        <div className="flex items-center gap-2">
                          <input
                            type="email"
                            value={groupEmailInput}
                            onChange={(e) => setGroupEmailInput(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                if (groupEmailInput.trim()) addGroupEmail(groupEmailInput);
                              }
                            }}
                            placeholder="friend@gmail.com"
                            className="flex-1 min-h-[42px] px-3.5 rounded-2xl bg-stone-100 dark:bg-surface-elevated text-sm focus:outline-none focus:ring-2 focus:ring-accent"
                          />
                          <button
                            type="button"
                            onClick={() => addGroupEmail(groupEmailInput)}
                            className="px-3.5 min-h-[42px] rounded-2xl bg-violet-500/15 text-violet-700 dark:text-violet-300 text-xs font-semibold shrink-0"
                          >
                            Add
                          </button>
                        </div>
                      </div>

                      {groupMemberEmails.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {groupMemberEmails.map((em) => (
                            <span
                              key={em}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-violet-600 text-white text-[11px] font-medium"
                            >
                              {em}
                              <button
                                type="button"
                                onClick={() =>
                                  setGroupMemberEmails((prev) => prev.filter((x) => x !== em))
                                }
                                aria-label={`Remove ${em}`}
                                className="opacity-80 hover:opacity-100"
                              >
                                ×
                              </button>
                            </span>
                          ))}
                        </div>
                      )}

                      {contactSuggestions.length > 0 && (
                        <div className="space-y-1.5">
                          <div className="text-[11px] font-medium text-stone-500">
                            From your chats
                          </div>
                          <div className="max-h-32 overflow-y-auto flex flex-wrap gap-1.5">
                            {contactSuggestions.map((c) => {
                              const selected = groupMemberEmails.includes(c.email);
                              return (
                                <button
                                  key={c.email}
                                  type="button"
                                  onClick={() =>
                                    selected
                                      ? setGroupMemberEmails((prev) =>
                                          prev.filter((x) => x !== c.email)
                                        )
                                      : setGroupMemberEmails((prev) => [...prev, c.email])
                                  }
                                  className={`px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors ${
                                    selected
                                      ? 'bg-violet-600 text-white'
                                      : 'bg-stone-100 dark:bg-surface-elevated text-stone-700 dark:text-stone-200 hover:bg-violet-500/15'
                                  }`}
                                >
                                  {c.savedName ? `${c.savedName}` : c.email}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      <label className="flex items-center justify-between gap-2 text-xs text-stone-600 dark:text-stone-300 pt-1">
                        <span>Optional: protect invite link with a password</span>
                        <input
                          type="checkbox"
                          checked={groupUsePassword}
                          onChange={(e) => setGroupUsePassword(e.target.checked)}
                          className="accent-violet-600 w-4 h-4"
                        />
                      </label>
                    </>
                  )}

                  {(!ecoUser || groupUsePassword) && (
                    <input
                      type="password"
                      required={!ecoUser || groupUsePassword}
                      minLength={4}
                      maxLength={128}
                      value={groupPassword}
                      onChange={(e) => setGroupPassword(e.target.value)}
                      placeholder="Optional group password (min 4 chars)"
                      className="w-full min-h-[42px] px-4 rounded-2xl bg-stone-100 dark:bg-surface-elevated text-sm focus:outline-none focus:ring-2 focus:ring-accent"
                    />
                  )}

                  {error && <p className="text-xs text-red-500">{error}</p>}
                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full min-h-[46px] rounded-2xl bg-violet-600 hover:bg-violet-700 disabled:opacity-60 text-white text-sm font-semibold"
                  >
                    {busy
                      ? 'Creating group...'
                      : groupMemberEmails.length > 0
                        ? `Create Group (${groupMemberEmails.length + 1} members)`
                        : 'Create Group'}
                  </button>
                </form>
              </>
            )}

            {sheet === 'join' && (
              <>
                <div className="flex items-center justify-between">
                  <h2 className="text-lg font-semibold">Join via invite link</h2>
                  <button type="button" onClick={() => setSheet(null)} className="p-1 text-stone-400">
                    <CloseIcon className="w-5 h-5" />
                  </button>
                </div>
                <form onSubmit={handleJoinByLink} className="space-y-3">
                  <input
                    type="text"
                    required
                    value={joinInput}
                    onChange={(e) => setJoinInput(e.target.value)}
                    placeholder="https://duo.apptiva.in/i/... or /r/..."
                    className="w-full min-h-[46px] px-4 rounded-2xl bg-stone-100 dark:bg-surface-elevated text-sm focus:outline-none focus:ring-2 focus:ring-accent"
                  />
                  {error && <p className="text-xs text-red-500">{error}</p>}
                  <button
                    type="submit"
                    className="w-full min-h-[46px] rounded-2xl bg-accent text-white text-sm font-semibold"
                  >
                    Open invite
                  </button>
                </form>
              </>
            )}
          </div>
        </div>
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
