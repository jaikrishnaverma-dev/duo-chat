import React, { useEffect, useMemo, useState } from 'react';
import { api, ContactSuggestion, EcoUser } from '../lib/api';
import { ChevronLeftIcon, CloseIcon, SearchIcon, UsersIcon } from './Icons';

interface NewGroupPageProps {
  ecoUser: EcoUser | null;
  onCancel: () => void;
  onCreated: (slug: string) => void;
}

export function NewGroupPage({ ecoUser, onCancel, onCreated }: NewGroupPageProps) {
  const [groupName, setGroupName] = useState('');
  const [query, setQuery] = useState('');
  const [selectedEmails, setSelectedEmails] = useState<string[]>([]);
  const [suggestions, setSuggestions] = useState<ContactSuggestion[]>([]);
  const [loadingContacts, setLoadingContacts] = useState(true);
  const [usePassword, setUsePassword] = useState(false);
  const [password, setPassword] = useState('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!ecoUser) {
      setLoadingContacts(false);
      return;
    }
    let active = true;
    setLoadingContacts(true);
    api
      .getContacts()
      .then((res) => {
        if (active) setSuggestions(res.suggestions || []);
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setLoadingContacts(false);
      });
    return () => {
      active = false;
    };
  }, [ecoUser]);

  const trimmedQuery = query.trim().toLowerCase();
  const isValidEmailQuery =
    trimmedQuery.length > 3 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedQuery) &&
    (!ecoUser || trimmedQuery !== ecoUser.email.toLowerCase());

  const filteredSuggestions = useMemo(() => {
    if (!trimmedQuery) return suggestions;
    return suggestions.filter(
      (c) =>
        c.email.toLowerCase().includes(trimmedQuery) ||
        (c.savedName || '').toLowerCase().includes(trimmedQuery) ||
        c.displayName.toLowerCase().includes(trimmedQuery)
    );
  }, [suggestions, trimmedQuery]);

  const queryAlreadyListed =
    isValidEmailQuery &&
    (selectedEmails.includes(trimmedQuery) ||
      suggestions.some((c) => c.email.toLowerCase() === trimmedQuery));

  const toggleEmail = (emailRaw: string) => {
    const email = emailRaw.trim().toLowerCase();
    if (!email) return;
    setError(null);
    setSelectedEmails((prev) =>
      prev.includes(email) ? prev.filter((x) => x !== email) : [...prev, email]
    );
  };

  const addCustomEmail = (emailRaw: string) => {
    const email = emailRaw.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setError('Enter a valid email address.');
      return;
    }
    if (ecoUser && email === ecoUser.email.toLowerCase()) {
      setError('You are automatically included in the group.');
      return;
    }
    setError(null);
    setSelectedEmails((prev) => (prev.includes(email) ? prev : [...prev, email]));
    setQuery('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!groupName.trim()) {
      setError('Please enter a group name.');
      return;
    }
    if (usePassword && password.trim().length < 4) {
      setError('Password must be at least 4 characters (or turn off password protection).');
      return;
    }

    const finalEmails =
      isValidEmailQuery && !selectedEmails.includes(trimmedQuery)
        ? [...selectedEmails, trimmedQuery]
        : selectedEmails;

    setError(null);
    setCreating(true);
    try {
      if (ecoUser) {
        const res = await api.createGroupChat({
          groupName: groupName.trim(),
          memberName: ecoUser.name,
          memberEmails: finalEmails,
          password: usePassword && password.trim().length >= 4 ? password.trim() : undefined,
        });
        sessionStorage.setItem(`duo_unlocked_${res.room.slug}`, '1');
        onCreated(res.room.slug);
      } else {
        const res = await api.createRoom({
          roomName: groupName.trim(),
          memberName: 'Member',
          password: password.trim(),
          allowExtraMembers: true,
          roomType: 'group',
        });
        sessionStorage.setItem(`duo_unlocked_${res.room.slug}`, '1');
        onCreated(res.room.slug);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create group.');
    } finally {
      setCreating(false);
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="flex-1 flex flex-col w-full max-w-2xl mx-auto bg-surface-light dark:bg-surface-dark overflow-hidden"
    >
      {/* Full-page Sticky Top Bar */}
      <header className="safe-top shrink-0 px-3 py-2.5 border-b border-stone-200/80 dark:border-white/10 bg-surface-lightCard/95 dark:bg-surface-card/95 backdrop-blur-md flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onCancel}
            aria-label="Back to chats"
            className="min-w-[40px] min-h-[40px] rounded-full flex items-center justify-center text-stone-600 dark:text-stone-300 hover:bg-black/5 dark:hover:bg-white/10 shrink-0"
          >
            <ChevronLeftIcon className="w-5 h-5" />
          </button>
          <div className="min-w-0">
            <h1 className="text-lg font-bold leading-tight truncate">New Group</h1>
            <p className="text-xs text-stone-500 dark:text-stone-400 truncate">
              {selectedEmails.length > 0
                ? `${selectedEmails.length} selected · ${selectedEmails.length + 1} total`
                : 'Add members from chats or by email'}
            </p>
          </div>
        </div>

        <span className="px-2 py-0.5 rounded-md bg-violet-500/15 text-violet-600 dark:text-violet-300 text-[10px] font-bold uppercase tracking-wide shrink-0">
          Group
        </span>
      </header>

      {/* Main Scrollable Content */}
      <main className="flex-1 overflow-y-auto px-4 py-4 space-y-5">
        {!ecoUser && (
          <div className="rounded-2xl bg-violet-500/10 border border-violet-500/25 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="text-sm font-semibold">Sign in to invite by email</div>
              <div className="text-xs text-stone-600 dark:text-stone-300">
                Sign in with Spent App to create passwordless groups and pick friends from your chats.
              </div>
            </div>
            <a
              href="/api/auth/eco/start?returnTo=/new-group"
              className="inline-flex items-center justify-center px-4 min-h-[38px] rounded-xl bg-accent text-white text-xs font-semibold shrink-0"
            >
              Continue with Spent App
            </a>
          </div>
        )}

        {/* Group Identity Card */}
        <section className="flex items-center gap-3.5 p-4 rounded-2xl bg-surface-lightCard dark:bg-surface-card border border-stone-200/80 dark:border-white/10">
          <span className="w-14 h-14 rounded-2xl bg-violet-500/20 text-violet-600 dark:text-violet-300 flex items-center justify-center shrink-0">
            <UsersIcon className="w-7 h-7" />
          </span>
          <div className="flex-1 min-w-0">
            <label
              htmlFor="new-group-name"
              className="block text-[11px] font-semibold uppercase tracking-wider text-stone-500 dark:text-stone-400 mb-1"
            >
              Group name
            </label>
            <input
              id="new-group-name"
              type="text"
              autoFocus
              required
              maxLength={80}
              value={groupName}
              onChange={(e) => setGroupName(e.target.value)}
              placeholder="e.g. Rascals, Weekend Trip"
              className="w-full min-h-[42px] px-3.5 rounded-xl bg-stone-100 dark:bg-surface-elevated text-base border border-transparent focus:border-violet-500 focus:outline-none"
            />
          </div>
        </section>

        {/* Selected Members Chips */}
        {selectedEmails.length > 0 && (
          <section className="space-y-2">
            <div className="text-xs font-semibold text-stone-500 dark:text-stone-400 px-1">
              Selected members ({selectedEmails.length})
            </div>
            <div className="flex flex-wrap gap-2">
              {selectedEmails.map((em) => {
                const match = suggestions.find((s) => s.email === em);
                return (
                  <span
                    key={em}
                    className="inline-flex items-center gap-1.5 pl-2 pr-1.5 py-1 rounded-full bg-violet-600 text-white text-xs font-medium"
                  >
                    <span className="w-5 h-5 rounded-full bg-white/20 flex items-center justify-center text-[10px] font-bold">
                      {(match?.savedName || em).slice(0, 1).toUpperCase()}
                    </span>
                    <span className="max-w-[180px] truncate">{match?.savedName || em}</span>
                    <button
                      type="button"
                      onClick={() => toggleEmail(em)}
                      aria-label={`Remove ${em}`}
                      className="w-5 h-5 rounded-full hover:bg-white/20 flex items-center justify-center"
                    >
                      <CloseIcon className="w-3 h-3" />
                    </button>
                  </span>
                );
              })}
            </div>
          </section>
        )}

        {/* Search / Add Member by Email */}
        {ecoUser && (
          <section className="space-y-2.5">
            <div className="text-xs font-semibold text-stone-500 dark:text-stone-400 px-1">
              Add participants
            </div>
            <div className="relative">
              <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-stone-400 pointer-events-none">
                <SearchIcon className="w-4 h-4" />
              </span>
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && isValidEmailQuery) {
                    e.preventDefault();
                    addCustomEmail(trimmedQuery);
                  }
                }}
                placeholder="Search saved chats or type friend@gmail.com"
                className="w-full min-h-[46px] pl-10 pr-4 rounded-2xl bg-surface-lightCard dark:bg-surface-card border border-stone-200/80 dark:border-white/10 text-sm focus:border-violet-500 focus:outline-none"
              />
            </div>

            {/* Direct Invite Option for Any Typed Email */}
            {isValidEmailQuery && !queryAlreadyListed && (
              <button
                type="button"
                onClick={() => addCustomEmail(trimmedQuery)}
                className="w-full flex items-center justify-between gap-3 p-3 rounded-2xl bg-violet-500/10 border border-violet-500/25 hover:bg-violet-500/15 text-left transition-colors"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-10 h-10 rounded-full bg-violet-600 text-white font-bold text-sm flex items-center justify-center shrink-0">
                    +
                  </span>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold truncate">Add {trimmedQuery}</div>
                    <div className="text-xs text-stone-500 dark:text-stone-400">
                      They&apos;ll see the group invite when they sign in
                    </div>
                  </div>
                </div>
                <span className="px-3 py-1 rounded-xl bg-violet-600 text-white text-xs font-semibold shrink-0">
                  Add
                </span>
              </button>
            )}

            {/* Full Contacts & People from Existing Chats List */}
            <div className="rounded-2xl bg-surface-lightCard dark:bg-surface-card border border-stone-200/80 dark:border-white/10 divide-y divide-stone-200/60 dark:divide-white/10 overflow-hidden">
              {loadingContacts ? (
                <div className="p-4 text-xs text-stone-500 text-center">Loading contacts...</div>
              ) : filteredSuggestions.length === 0 ? (
                <div className="p-5 text-center space-y-1">
                  <div className="text-sm font-medium text-stone-600 dark:text-stone-300">
                    {trimmedQuery ? 'No matching contacts' : 'No saved contacts yet'}
                  </div>
                  <div className="text-xs text-stone-500 dark:text-stone-400">
                    Type any email address above to invite them directly to this group.
                  </div>
                </div>
              ) : (
                filteredSuggestions.map((c) => {
                  const checked = selectedEmails.includes(c.email);
                  return (
                    <button
                      key={c.email}
                      type="button"
                      onClick={() => toggleEmail(c.email)}
                      className="w-full px-3.5 py-3 flex items-center justify-between gap-3 text-left hover:bg-black/[0.03] dark:hover:bg-white/[0.04] transition-colors"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="w-10 h-10 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-semibold text-sm flex items-center justify-center shrink-0">
                          {(c.savedName || c.email).slice(0, 1).toUpperCase()}
                        </span>
                        <div className="min-w-0">
                          <div className="text-sm font-semibold truncate">
                            {c.savedName || c.email}
                          </div>
                          {c.savedName && (
                            <div className="text-xs text-stone-500 dark:text-stone-400 truncate">
                              {c.email}
                            </div>
                          )}
                        </div>
                      </div>
                      <span
                        className={`w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 transition-colors ${
                          checked
                            ? 'bg-violet-600 border-violet-600 text-white'
                            : 'border-stone-300 dark:border-stone-600'
                        }`}
                      >
                        {checked && <span className="text-[11px] font-bold">✓</span>}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </section>
        )}

        {/* Optional Join Password (collapsed off by default) */}
        <section className="rounded-2xl bg-surface-lightCard dark:bg-surface-card border border-stone-200/80 dark:border-white/10 p-3.5 space-y-2.5">
          {ecoUser ? (
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <div>
                <div className="text-sm font-medium">Require password for invite link</div>
                <div className="text-xs text-stone-500 dark:text-stone-400">
                  Optional — invited emails join directly without any password.
                </div>
              </div>
              <input
                type="checkbox"
                checked={usePassword}
                onChange={(e) => setUsePassword(e.target.checked)}
                className="w-4 h-4 accent-violet-600 shrink-0"
              />
            </label>
          ) : (
            <div className="text-xs text-stone-500">
              Set a group password (sign in with Spent App to create passwordless groups).
            </div>
          )}

          {(!ecoUser || usePassword) && (
            <input
              type="password"
              required={!ecoUser || usePassword}
              minLength={4}
              maxLength={128}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Group password (min 4 characters)"
              className="w-full min-h-[42px] px-3.5 rounded-xl bg-stone-100 dark:bg-surface-elevated text-sm focus:border-violet-500 focus:outline-none"
            />
          )}
        </section>

        {error && (
          <p
            role="alert"
            className="text-xs text-red-600 dark:text-red-400 bg-red-500/10 rounded-xl px-3.5 py-2.5"
          >
            {error}
          </p>
        )}
      </main>

      {/* Sticky Bottom Create Bar */}
      <footer className="safe-bottom shrink-0 px-4 py-3 border-t border-stone-200/80 dark:border-white/10 bg-surface-lightCard/95 dark:bg-surface-card/95 backdrop-blur-md">
        <button
          type="submit"
          disabled={creating || !groupName.trim()}
          className="w-full min-h-[48px] rounded-2xl bg-violet-600 hover:bg-violet-700 disabled:opacity-50 text-white text-sm font-semibold transition-colors"
        >
          {creating
            ? 'Creating group...'
            : selectedEmails.length > 0
              ? `Create Group (${selectedEmails.length + 1} members)`
              : 'Create Group'}
        </button>
      </footer>
    </form>
  );
}
