import React, { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { MemberSummary } from '../lib/types';
import {
  getCurrentPushSubscription,
  isPushSupported,
  subscribeToPush,
  unsubscribeFromPush,
} from '../lib/push';
import {
  getBiometricCredentialId,
  isAppLockEnabled,
  isBiometricAvailable,
  registerBiometric,
  removeBiometricCredential,
  setAppLockEnabled,
} from '../lib/biometric';
import { soundEngine } from '../lib/sound';
import {
  BellIcon,
  CloseIcon,
  CopyIcon,
  LockIcon,
  ShieldCheckIcon,
  TrashIcon,
  UsersIcon,
  VolumeIcon,
  VolumeMuteIcon,
} from './Icons';

interface RoomSettingsModalProps {
  slug: string;
  roomName: string;
  memberName: string;
  roomType?: 'direct' | 'group' | 'flexible';
  isGroup?: boolean;
  isCreator?: boolean;
  members?: MemberSummary[];
  maxMembers?: number;
  allowExtraMembers?: boolean;
  lockMode?: 'auto' | 'always' | 'never';
  highlightPush?: boolean;
  onClose: () => void;
  onDeleteRoom: () => void;
  onLockNow: () => void;
  onPushSubscribed?: () => void;
  onRoomSettingsUpdated?: (update: {
    maxMembers: number;
    allowExtraMembers: boolean;
    memberCount: number;
  }) => void;
}

const HIDE_PREVIEW_KEY = 'duo_hide_push_preview';

export const RoomSettingsModal: React.FC<RoomSettingsModalProps> = ({
  slug,
  roomName,
  memberName,
  roomType = 'flexible',
  isGroup = false,
  isCreator = false,
  members = [],
  maxMembers = 2,
  allowExtraMembers = false,
  lockMode: initialLockMode = 'auto',
  highlightPush = false,
  onClose,
  onDeleteRoom,
  onLockNow,
  onPushSubscribed,
  onRoomSettingsUpdated,
}) => {
  const [lockMode, setLockMode] = useState<'auto' | 'always' | 'never'>(initialLockMode);
  const [prefBusy, setPrefBusy] = useState(false);
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);
  const [testStatus, setTestStatus] = useState<string | null>(null);
  const [capBusy, setCapBusy] = useState(false);
  const [capError, setCapError] = useState<string | null>(null);
  const [hidePreview, setHidePreview] = useState(
    () => localStorage.getItem(HIDE_PREVIEW_KEY) === '1'
  );
  const [muted, setMuted] = useState(() => soundEngine.isMuted());
  const [volume, setVolume] = useState(() => soundEngine.getVolume());
  const [appLock, setAppLock] = useState(() => isAppLockEnabled(slug));
  const [bioAvailable, setBioAvailable] = useState(false);
  const [bioEnabled, setBioEnabled] = useState(() => Boolean(getBiometricCredentialId(slug)));
  const [bioStatus, setBioStatus] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    getCurrentPushSubscription()
      .then((sub) => setPushSubscribed(Boolean(sub)))
      .catch(() => undefined);
    isBiometricAvailable()
      .then(setBioAvailable)
      .catch(() => undefined);
  }, []);

  const togglePush = async () => {
    setPushError(null);
    setPushBusy(true);
    try {
      if (pushSubscribed) {
        await unsubscribeFromPush(slug);
        setPushSubscribed(false);
      } else {
        const res = await subscribeToPush(slug, hidePreview);
        if (res.ok) {
          setPushSubscribed(true);
          onPushSubscribed?.();
        } else {
          setPushError(res.error || 'Could not enable notifications');
        }
      }
    } finally {
      setPushBusy(false);
    }
  };

  const handleTestPush = async () => {
    setPushError(null);
    setTestStatus(null);
    setPushBusy(true);
    try {
      await api.testPush(slug);
      setTestStatus('Test notification sent!');
    } catch (err) {
      setPushError(err instanceof Error ? err.message : 'Test failed');
    } finally {
      setPushBusy(false);
    }
  };

  const toggleHidePreview = async () => {
    const next = !hidePreview;
    setHidePreview(next);
    localStorage.setItem(HIDE_PREVIEW_KEY, next ? '1' : '0');
    if (pushSubscribed) {
      await api.updatePushPreferences(slug, next).catch(() => undefined);
    }
  };

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    soundEngine.setMuted(next);
    if (!next) {
      soundEngine.play('reaction');
    }
  };

  const handleVolumeChange = (val: number) => {
    setVolume(val);
    soundEngine.setVolume(val);
    if (muted && val > 0) {
      setMuted(false);
      soundEngine.setMuted(false);
    }
  };

  const toggleAppLock = () => {
    const next = !appLock;
    setAppLock(next);
    setAppLockEnabled(slug, next);
  };

  const toggleBiometric = async () => {
    setBioStatus(null);
    if (bioEnabled) {
      removeBiometricCredential(slug);
      setBioEnabled(false);
      setBioStatus('Fingerprint / Face ID removed.');
      return;
    }
    const res = await registerBiometric(slug, memberName);
    if (res.ok) {
      setBioEnabled(true);
      setBioStatus('Fingerprint / Face ID enabled!');
    } else {
      setBioStatus(res.error || 'Could not enable biometric unlock.');
    }
  };

  const copyLink = async () => {
    await navigator.clipboard.writeText(window.location.href).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const toggleExtraMembers = async () => {
    setCapBusy(true);
    setCapError(null);
    try {
      const next = !allowExtraMembers;
      const res = await api.updateRoomSettings(slug, { allowExtraMembers: next });
      onRoomSettingsUpdated?.({
        maxMembers: res.maxMembers,
        allowExtraMembers: res.allowExtraMembers,
        memberCount: res.memberCount,
      });
    } catch (err) {
      setCapError(err instanceof Error ? err.message : 'Could not update room capacity');
    } finally {
      setCapBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Room settings"
      className="fixed inset-0 z-40 bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-t-3xl sm:rounded-3xl bg-surface-lightCard dark:bg-surface-card border border-stone-200/80 dark:border-white/10 p-5 safe-bottom space-y-4 animate-pop-spring"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div>
            <h2 className="font-semibold text-lg">{roomName}</h2>
            <p className="text-xs text-stone-500 dark:text-stone-400">Room &amp; device settings</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center hover:bg-black/5 dark:hover:bg-white/10"
          >
            <CloseIcon />
          </button>
        </div>

        {/* Notifications */}
        <div
          className={`rounded-2xl p-3.5 space-y-3 transition-all ${
            highlightPush && !pushSubscribed
              ? 'bg-accent/12 dark:bg-accent/15 ring-2 ring-accent shadow-lg shadow-accent/15'
              : 'bg-stone-100 dark:bg-surface-elevated'
          }`}
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <BellIcon className="w-5 h-5 text-accent shrink-0" />
              <div>
                <div className="text-sm font-medium flex items-center gap-2">
                  <span>Push notifications</span>
                  {highlightPush && !pushSubscribed && (
                    <span className="px-1.5 py-0.5 rounded-full bg-accent text-white text-[10px] font-semibold leading-none">
                      Tap Enable
                    </span>
                  )}
                </div>
                <div className="text-xs text-stone-500 dark:text-stone-400">
                  {isPushSupported()
                    ? 'Alert when partner sends a message'
                    : 'Install to Home Screen to enable push'}
                </div>
              </div>
            </div>
            <button
              type="button"
              disabled={pushBusy || !isPushSupported()}
              onClick={togglePush}
              className={`min-h-[38px] px-3.5 rounded-xl text-xs font-semibold transition-colors ${
                pushSubscribed
                  ? 'bg-emerald-500/20 text-emerald-500'
                  : `bg-accent text-white disabled:opacity-40 ${
                      highlightPush ? 'ring-2 ring-accent/50 ring-offset-2 ring-offset-surface-lightCard dark:ring-offset-surface-card animate-pulse' : ''
                    }`
              }`}
            >
              {pushBusy ? '...' : pushSubscribed ? 'Enabled' : 'Enable'}
            </button>
          </div>

          <label className="flex items-center justify-between gap-3 pt-2 border-t border-stone-200/70 dark:border-white/10 cursor-pointer">
            <span className="text-xs text-stone-700 dark:text-stone-300">
              Hide message content in notifications
            </span>
            <input
              type="checkbox"
              checked={hidePreview}
              onChange={toggleHidePreview}
              className="w-4 h-4 accent-[#7C3AED]"
            />
          </label>

          {pushSubscribed && (
            <button
              type="button"
              disabled={pushBusy}
              onClick={handleTestPush}
              className="w-full min-h-[38px] px-3 rounded-xl bg-black/5 dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/15 text-xs font-medium"
            >
              Send test notification
            </button>
          )}

          {testStatus && <p className="text-xs text-emerald-500">{testStatus}</p>}
          {pushError && <p className="text-xs text-red-500">{pushError}</p>}
        </div>

        {/* In-app sounds */}
        <div className="rounded-2xl bg-stone-100 dark:bg-surface-elevated p-3.5 space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              {muted ? (
                <VolumeMuteIcon className="w-5 h-5 text-stone-500" />
              ) : (
                <VolumeIcon className="w-5 h-5 text-accent" />
              )}
              <span className="text-sm font-medium">In-app sounds</span>
            </div>
            <button
              type="button"
              onClick={toggleMute}
              className="min-h-[36px] px-3 rounded-xl bg-black/5 dark:bg-white/10 text-xs font-medium"
            >
              {muted ? 'Unmute' : 'Mute'}
            </button>
          </div>

          <div className="flex items-center gap-3">
            <span className="text-xs text-stone-500 w-12">Volume</span>
            <input
              type="range"
              min="0"
              max="1"
              step="0.05"
              value={muted ? 0 : volume}
              onChange={(e) => handleVolumeChange(Number(e.target.value))}
              aria-label="Sound volume"
              className="flex-1 accent-[#7C3AED]"
            />
          </div>
        </div>

        {/* Privacy Lock */}
        <div className="rounded-2xl bg-stone-100 dark:bg-surface-elevated p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <LockIcon className="w-5 h-5 text-accent shrink-0" />
              <div>
                <div className="text-sm font-medium">App privacy lock</div>
                <div className="text-xs text-stone-500 dark:text-stone-400">
                  Ask fingerprint or password on return
                </div>
              </div>
            </div>
            <input
              type="checkbox"
              aria-label="Enable app privacy lock"
              checked={appLock}
              onChange={toggleAppLock}
              className="w-4 h-4 accent-[#7C3AED]"
            />
          </div>

          {appLock && bioAvailable && (
            <div className="flex items-center justify-between gap-3 pt-2 border-t border-stone-200/70 dark:border-white/10">
              <span className="text-xs text-stone-700 dark:text-stone-300">
                Fingerprint / Face ID unlock
              </span>
              <button
                type="button"
                onClick={toggleBiometric}
                className={`min-h-[34px] px-3 rounded-xl text-xs font-semibold ${
                  bioEnabled
                    ? 'bg-emerald-500/20 text-emerald-500'
                    : 'bg-accent text-white'
                }`}
              >
                {bioEnabled ? 'Enabled' : 'Set up'}
              </button>
            </div>
          )}

          {bioStatus && <p className="text-xs text-stone-600 dark:text-stone-300">{bioStatus}</p>}

          {appLock && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onLockNow();
              }}
              className="w-full min-h-[36px] px-3 rounded-xl bg-black/5 dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/15 text-xs font-medium"
            >
              Lock room now
            </button>
          )}

          {/* Smart Auto Lock Mode (personal to your account) */}
          <div className="pt-2 border-t border-stone-200/70 dark:border-white/10 space-y-1.5">
            <div className="text-xs font-medium text-stone-700 dark:text-stone-300">
              Chat list lock rule (only for you)
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {([
                { id: 'auto', label: 'Auto' },
                { id: 'always', label: 'Always lock' },
                { id: 'never', label: 'Unlocked' },
              ] as const).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  disabled={prefBusy}
                  onClick={async () => {
                    setPrefBusy(true);
                    try {
                      const res = await api.updateRoomPreferences(slug, { lockMode: opt.id });
                      setLockMode(res.lockMode);
                    } finally {
                      setPrefBusy(false);
                    }
                  }}
                  className={`min-h-[34px] rounded-xl text-[11px] font-semibold transition-colors ${
                    lockMode === opt.id
                      ? 'bg-accent text-white'
                      : 'bg-black/5 dark:bg-white/10 text-stone-700 dark:text-stone-300'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-stone-500 dark:text-stone-400">
              Auto locks 1-to-1 private chats and leaves groups unlocked.
            </p>
          </div>
        </div>

        {/* Room members & invite capacity */}
        <div className="rounded-2xl bg-stone-100 dark:bg-surface-elevated p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-sm font-medium flex items-center gap-1.5">
                {isGroup ? (
                  <>
                    <UsersIcon className="w-4 h-4 text-violet-500" />
                    <span>Group members ({members.length} / {maxMembers})</span>
                  </>
                ) : (
                  <>
                    <ShieldCheckIcon className="w-4 h-4 text-emerald-500" />
                    <span>1-to-1 Private Chat ({members.length} / 2)</span>
                  </>
                )}
              </div>
              <div className="text-xs text-stone-500 dark:text-stone-400">
                {roomType === 'direct'
                  ? 'Permanently capped at 2 people — nobody can add extra members.'
                  : allowExtraMembers
                    ? 'Extra people with the link & password can join'
                    : members.length >= maxMembers
                      ? 'Locked — no new members can join'
                      : 'Private 2-person room'}
              </div>
            </div>
          </div>

          {members.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {members.map((m) => (
                <span
                  key={m.id}
                  className="px-2.5 py-0.5 rounded-full text-xs bg-black/5 dark:bg-white/10 text-stone-700 dark:text-stone-200"
                >
                  {m.name}
                </span>
              ))}
            </div>
          )}

          {roomType === 'direct' ? (
            <div className="pt-2 border-t border-stone-200/70 dark:border-white/10 text-[11px] text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
              <ShieldCheckIcon className="w-3.5 h-3.5 shrink-0" />
              <span>Protected 1-to-1 chat: cannot be converted into a group.</span>
            </div>
          ) : isCreator ? (
            <label className="flex items-center justify-between gap-3 pt-2 border-t border-stone-200/70 dark:border-white/10 cursor-pointer">
              <span className="text-xs text-stone-700 dark:text-stone-300">
                Allow extra members to join via link
              </span>
              <input
                type="checkbox"
                disabled={capBusy}
                checked={allowExtraMembers}
                onChange={toggleExtraMembers}
                aria-label="Allow extra members to join via link"
                className="w-4 h-4 accent-[#7C3AED]"
              />
            </label>
          ) : (
            <p className="text-[11px] text-stone-500 dark:text-stone-400 pt-1 border-t border-stone-200/70 dark:border-white/10">
              Only the room creator can allow or lock extra joins.
            </p>
          )}
          {capError && <p className="text-xs text-red-500">{capError}</p>}
        </div>

        {/* Actions */}
        <div className="space-y-2">
          <button
            type="button"
            onClick={copyLink}
            className="w-full min-h-[44px] px-4 rounded-2xl bg-stone-100 dark:bg-surface-elevated hover:bg-stone-200 dark:hover:bg-white/10 flex items-center justify-center gap-2 text-sm font-medium"
          >
            <CopyIcon className="w-4 h-4" />
            <span>{copied ? 'Invite link copied!' : 'Copy private invite link'}</span>
          </button>

          <button
            type="button"
            onClick={onDeleteRoom}
            className="w-full min-h-[44px] px-4 rounded-2xl bg-red-500/10 hover:bg-red-500/20 text-red-500 flex items-center justify-center gap-2 text-sm font-medium"
          >
            <TrashIcon className="w-4 h-4" />
            <span>Delete room and all data</span>
          </button>
        </div>
      </div>
    </div>
  );
};
