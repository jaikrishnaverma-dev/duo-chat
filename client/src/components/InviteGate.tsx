import React, { useEffect, useState } from 'react';
import { api, EcoUser, InviteInfo } from '../lib/api';
import { LockIcon, ShieldCheckIcon, UsersIcon } from './Icons';

interface InviteGateProps {
  token: string;
  ecoUser: EcoUser | null;
  onAccepted: (slug: string) => void;
  onGoHome: () => void;
}

export function InviteGate({ token, ecoUser, onAccepted, onGoHome }: InviteGateProps) {
  const [invite, setInvite] = useState<InviteInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [accepting, setAccepting] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    api
      .getInvite(token)
      .then((res) => {
        if (active) setInvite(res.invite);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Invite not found');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token, ecoUser?.email]);

  const handleAccept = async () => {
    setError(null);
    setAccepting(true);
    try {
      const res = await api.acceptInvite(token);
      sessionStorage.setItem(`duo_unlocked_${res.room.slug}`, '1');
      onAccepted(res.room.slug);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not accept invite');
    } finally {
      setAccepting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex-1 flex items-center justify-center p-6">
        <div className="max-w-sm w-full h-48 rounded-3xl bg-stone-200/70 dark:bg-surface-card animate-pulse" />
      </div>
    );
  }

  if (!invite) {
    return (
      <div className="flex-1 flex items-center justify-center p-6">
        <div className="max-w-sm w-full bg-surface-lightCard dark:bg-surface-card rounded-3xl p-6 text-center border border-stone-200/80 dark:border-white/10">
          <h1 className="text-lg font-semibold mb-2">Invite unavailable</h1>
          <p className="text-sm text-stone-500 dark:text-stone-400 mb-5">
            {error || 'This invite link does not exist or has been revoked.'}
          </p>
          <button
            type="button"
            onClick={onGoHome}
            className="min-h-[44px] px-5 rounded-2xl bg-accent text-white font-medium"
          >
            Back to Duo
          </button>
        </div>
      </div>
    );
  }

  const isGroup = invite.roomType === 'group';
  const returnTo = encodeURIComponent(`/i/${token}`);

  return (
    <div className="flex-1 flex items-center justify-center p-4 safe-top safe-bottom">
      <div className="max-w-md w-full bg-surface-lightCard dark:bg-surface-card rounded-3xl p-6 sm:p-8 border border-stone-200/80 dark:border-white/10 shadow-sm text-center">
        <div
          className={`w-14 h-14 mx-auto mb-4 flex items-center justify-center ${
            isGroup
              ? 'rounded-2xl bg-violet-500/15 text-violet-600 dark:text-violet-300'
              : 'rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
          }`}
        >
          {isGroup ? <UsersIcon className="w-7 h-7" /> : <ShieldCheckIcon className="w-7 h-7" />}
        </div>

        <span
          className={`inline-block px-2.5 py-0.5 rounded-full text-[11px] font-semibold uppercase tracking-wide mb-2 ${
            isGroup
              ? 'bg-violet-500/15 text-violet-600 dark:text-violet-300'
              : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
          }`}
        >
          {isGroup ? 'Group Chat Invite' : 'Private 1-to-1 Invite'}
        </span>

        <h1 className="text-xl font-semibold mb-1.5">
          {invite.inviterName} invited you to chat
        </h1>
        <p className="text-sm text-stone-600 dark:text-stone-400 mb-5">
          {isGroup
            ? `Join the group "${invite.roomName}".`
            : `Only ${invite.invitedEmailMasked} can join this private 1-to-1 chat. No one else can ever be added.`}
        </p>

        {error && (
          <p className="mb-4 text-xs text-red-600 dark:text-red-400 bg-red-500/10 rounded-xl px-3.5 py-2.5">
            {error}
          </p>
        )}

        {!ecoUser ? (
          <div className="space-y-2.5">
            <a
              href={`/api/auth/eco/start?returnTo=${returnTo}`}
              className="w-full min-h-[46px] rounded-2xl bg-accent hover:bg-accent-hover text-white text-sm font-semibold flex items-center justify-center transition-colors"
            >
              Sign in with Spent App
            </a>
            <a
              href={`/api/auth/eco/start?mode=signup&returnTo=${returnTo}`}
              className="w-full min-h-[44px] rounded-2xl border border-stone-300 dark:border-white/15 text-sm font-medium flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
            >
              New here? Create free account
            </a>
          </div>
        ) : invite.emailMatches ? (
          <button
            type="button"
            disabled={accepting}
            onClick={handleAccept}
            className="w-full min-h-[48px] rounded-2xl bg-accent hover:bg-accent-hover disabled:opacity-60 text-white text-sm font-semibold flex items-center justify-center gap-2"
          >
            <LockIcon className="w-4 h-4" />
            <span>{accepting ? 'Opening chat...' : 'Accept & Open Chat'}</span>
          </button>
        ) : (
          <div className="space-y-3">
            <p className="text-xs text-amber-700 dark:text-amber-300 bg-amber-500/10 rounded-xl px-3.5 py-2.5">
              You&apos;re signed in as <strong>{ecoUser.email}</strong>, but this invite is for{' '}
              <strong>{invite.invitedEmailMasked}</strong>.
            </p>
            <a
              href={`/api/auth/eco/start?prompt=login&returnTo=${returnTo}`}
              className="w-full min-h-[44px] rounded-2xl bg-stone-200 dark:bg-surface-elevated text-sm font-medium flex items-center justify-center"
            >
              Switch Spent App account
            </a>
          </div>
        )}

        <button
          type="button"
          onClick={onGoHome}
          className="mt-4 text-xs text-stone-500 hover:text-stone-700 dark:hover:text-stone-300"
        >
          Back to Duo
        </button>
      </div>
    </div>
  );
}
