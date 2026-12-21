import React, { useEffect, useRef, useState } from 'react';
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
  isBiometricAvailable,
  registerBiometric,
  removeBiometricCredential,
} from '../lib/biometric';
import { PinModal, PinModalMode } from './PinModal';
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
  passwordEnabled?: boolean;
  lockMode?: 'auto' | 'always' | 'never';
  isLocked?: boolean;
  aiName?: string;
  aiPrompt?: string | null;
  highlightPush?: boolean;
  onClose: () => void;
  onDeleteRoom: () => void;
  onLockNow: () => void;
  onLockChanged?: (locked: boolean) => void;
  onAiNameUpdated?: (aiName: string) => void;
  onAiPromptUpdated?: (aiPrompt: string | null) => void;
  onPushSubscribed?: () => void;
  onMembersChanged?: (members: MemberSummary[]) => void;
  onOpenDirectChat?: (slug: string) => void;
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
  members: initialMembers = [],
  maxMembers = 2,
  allowExtraMembers = false,
  passwordEnabled: initialPasswordEnabled = false,
  lockMode: initialLockMode = 'never',
  isLocked: initialIsLocked,
  aiName: initialAiName = 'Duo AI',
  aiPrompt: initialAiPrompt = null,
  highlightPush = false,
  onClose,
  onDeleteRoom,
  onLockNow,
  onLockChanged,
  onAiNameUpdated,
  onAiPromptUpdated,
  onPushSubscribed,
  onMembersChanged,
  onOpenDirectChat,
  onRoomSettingsUpdated,
}) => {
  const [members, setMembers] = useState<MemberSummary[]>(initialMembers);
  useEffect(() => {
    setMembers(initialMembers);
  }, [initialMembers]);

  const [isLocked, setIsLocked] = useState<boolean>(() =>
    initialIsLocked !== undefined ? initialIsLocked : initialLockMode === 'always'
  );
  const [hasPin, setHasPin] = useState<boolean>(false);
  const [pinSignedIn, setPinSignedIn] = useState<boolean>(true);
  const [pinModal, setPinModal] = useState<null | {
    mode: PinModalMode;
    action: 'lock-after-setup' | 'unlock-chat' | 'change-only' | 'setup-only';
  }>(null);
  const [lockMsg, setLockMsg] = useState<string | null>(null);
  const [prefBusy, setPrefBusy] = useState(false);

  // Per-group AI name (any member can customize)
  const [aiNameDraft, setAiNameDraft] = useState(initialAiName);
  const [aiNameBusy, setAiNameBusy] = useState(false);
  const [aiNameMsg, setAiNameMsg] = useState<string | null>(null);
  useEffect(() => {
    setAiNameDraft(initialAiName);
  }, [initialAiName]);

  // Per-group AI role / persona prompt (admin-only edit; visible to all members)
  const [aiPromptDraft, setAiPromptDraft] = useState(initialAiPrompt || '');
  const [aiPromptBusy, setAiPromptBusy] = useState(false);
  const [aiPromptMsg, setAiPromptMsg] = useState<string | null>(null);
  useEffect(() => {
    setAiPromptDraft(initialAiPrompt || '');
  }, [initialAiPrompt]);

  const AI_ROLE_PRESETS = [
    { label: 'Default', prompt: '' },
    {
      label: 'Witty Banter',
      prompt: 'Speak like a witty, playful best friend with light roasting and sharp humor.',
    },
    {
      label: 'Hinglish Dost',
      prompt: 'Reply in casual, friendly Hinglish like a close college buddy — warm, funny, and relatable.',
    },
    {
      label: 'Tech / Study Mentor',
      prompt: 'Act as a sharp, supportive tech & study mentor: give clear explanations and practical next steps.',
    },
    {
      label: 'Hype Buddy',
      prompt: 'Be super encouraging, energetic, and positive — celebrate wins and keep spirits high.',
    },
  ];

  // Member actions sheet (tap opens 1-to-1 chat; long-press / ⋮ opens options)
  const [selectedMember, setSelectedMember] = useState<MemberSummary | null>(null);
  const [memberBusy, setMemberBusy] = useState(false);
  const [memberMsg, setMemberMsg] = useState<string | null>(null);
  const longPressRef = useRef<number | null>(null);

  // Admin: Add member by email
  const [addEmail, setAddEmail] = useState('');
  const [addingMember, setAddingMember] = useState(false);

  // Admin: Group password toggle / set / remove
  const [passwordEnabled, setPasswordEnabled] = useState(initialPasswordEnabled);
  const [showPwdForm, setShowPwdForm] = useState(false);
  const [newGroupPwd, setNewGroupPwd] = useState('');
  const [pwdBusy, setPwdBusy] = useState(false);
  const [pwdMsg, setPwdMsg] = useState<string | null>(null);

  const handleDirectMessage = async (m: MemberSummary) => {
    if (!m.email) {
      setSelectedMember(m);
      return;
    }
    setMemberBusy(true);
    setCapError(null);
    try {
      const res = await api.createDirectChat({
        email: m.email,
        memberName,
        label: m.savedName || m.name,
      });
      setSelectedMember(null);
      onClose();
      if (onOpenDirectChat) {
        onOpenDirectChat(res.room.slug);
      } else {
        window.history.pushState({}, '', `/r/${res.room.slug}`);
        window.dispatchEvent(new PopStateEvent('popstate'));
      }
    } catch (err) {
      setCapError(err instanceof Error ? err.message : 'Could not open 1-to-1 chat.');
    } finally {
      setMemberBusy(false);
    }
  };

  const handleSaveMemberContact = async (m: MemberSummary) => {
    if (!m.email) return;
    const entered = window.prompt(`Save a name for ${m.email}:`, m.savedName || m.name);
    if (entered === null || !entered.trim()) return;
    setMemberBusy(true);
    try {
      const res = await api.saveContact({ email: m.email, name: entered.trim() });
      const updated = members.map((x) =>
        x.id === m.id ? { ...x, savedName: res.savedName, displayName: res.savedName } : x
      );
      setMembers(updated);
      onMembersChanged?.(updated);
      setSelectedMember(null);
    } finally {
      setMemberBusy(false);
    }
  };

  const handleRemoveMember = async (m: MemberSummary) => {
    if (
      !window.confirm(
        `Remove ${m.displayName || m.name} from this group? This will also remove their messages from the group.`
      )
    )
      return;
    setMemberBusy(true);
    setCapError(null);
    try {
      await api.removeRoomMember(slug, m.id);
      const next = members.filter((x) => x.id !== m.id);
      setMembers(next);
      onMembersChanged?.(next);
      onRoomSettingsUpdated?.({
        maxMembers,
        allowExtraMembers,
        memberCount: next.length,
      });
      setSelectedMember(null);
      setMemberMsg(`Removed ${m.displayName || m.name}`);
    } catch (err) {
      setCapError(err instanceof Error ? err.message : 'Could not remove member.');
    } finally {
      setMemberBusy(false);
    }
  };

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addEmail.trim()) return;
    setAddingMember(true);
    setCapError(null);
    setMemberMsg(null);
    try {
      const res = await api.addRoomMember(slug, addEmail.trim());
      setAddEmail('');
      setMemberMsg(
        res.emailSent
          ? `Invitation email sent to ${res.invitedEmail}!`
          : `Invited ${res.invitedEmail}! They'll see it in Duo when they sign in.`
      );
    } catch (err) {
      setCapError(err instanceof Error ? err.message : 'Could not invite member.');
    } finally {
      setAddingMember(false);
    }
  };

  const handleSetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newGroupPwd.trim().length < 4) {
      setCapError('Password must be at least 4 characters.');
      return;
    }
    setPwdBusy(true);
    setCapError(null);
    setPwdMsg(null);
    try {
      await api.updateRoomPassword(slug, { enabled: true, password: newGroupPwd.trim() });
      setPasswordEnabled(true);
      setNewGroupPwd('');
      setShowPwdForm(false);
      setPwdMsg('Group password updated.');
    } catch (err) {
      setCapError(err instanceof Error ? err.message : 'Could not update password.');
    } finally {
      setPwdBusy(false);
    }
  };

  const handleRemovePassword = async () => {
    if (!window.confirm('Remove the join password for this group? Anyone invited via email can join directly.')) return;
    setPwdBusy(true);
    setCapError(null);
    setPwdMsg(null);
    try {
      await api.updateRoomPassword(slug, { enabled: false });
      setPasswordEnabled(false);
      setShowPwdForm(false);
      setPwdMsg('Group password removed.');
    } catch (err) {
      setCapError(err instanceof Error ? err.message : 'Could not remove password.');
    } finally {
      setPwdBusy(false);
    }
  };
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
    api
      .getPinStatus()
      .then((res) => {
        setHasPin(res.hasPin);
        setPinSignedIn(res.signedIn);
      })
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

  const applyLockChat = async () => {
    setPrefBusy(true);
    setLockMsg(null);
    try {
      await api.updateRoomPreferences(slug, { lockMode: 'always' });
      setIsLocked(true);
      onLockChanged?.(true);
      setLockMsg('Chat locked with your personal PIN.');
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'PIN_REQUIRED') {
        setPinModal({ mode: 'setup', action: 'lock-after-setup' });
      } else {
        setLockMsg(err instanceof Error ? err.message : 'Could not lock chat.');
      }
    } finally {
      setPrefBusy(false);
    }
  };

  const toggleChatLock = async () => {
    setLockMsg(null);
    if (!pinSignedIn) {
      setLockMsg('Sign in with Spent App to use personal PIN chat lock.');
      return;
    }
    if (isLocked) {
      if (hasPin) {
        setPinModal({ mode: 'verify', action: 'unlock-chat' });
      } else {
        setPrefBusy(true);
        try {
          await api.updateRoomPreferences(slug, { lockMode: 'never' });
          setIsLocked(false);
          onLockChanged?.(false);
        } finally {
          setPrefBusy(false);
        }
      }
      return;
    }
    if (!hasPin) {
      setPinModal({ mode: 'setup', action: 'lock-after-setup' });
      return;
    }
    await applyLockChat();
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

        {/* Personal PIN Chat Lock (individual per user, never affects others) */}
        <div className="rounded-2xl bg-stone-100 dark:bg-surface-elevated p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <LockIcon className="w-5 h-5 text-accent shrink-0" />
              <div>
                <div className="text-sm font-medium">Lock this chat (only for you)</div>
                <div className="text-xs text-stone-500 dark:text-stone-400">
                  {isLocked
                    ? 'Protected with your personal PIN'
                    : 'Not locked — use your personal PIN to lock it'}
                </div>
              </div>
            </div>
            <input
              type="checkbox"
              disabled={prefBusy}
              aria-label="Lock this chat with my PIN"
              checked={isLocked}
              onChange={toggleChatLock}
              className="w-4 h-4 accent-[#7C3AED]"
            />
          </div>

          {lockMsg && <p className="text-xs text-stone-600 dark:text-stone-300">{lockMsg}</p>}

          {isLocked && bioAvailable && (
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

          {isLocked && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onLockNow();
              }}
              className="w-full min-h-[36px] px-3 rounded-xl bg-black/5 dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/15 text-xs font-medium"
            >
              Lock chat now
            </button>
          )}

          {pinSignedIn && (
            <button
              type="button"
              onClick={() =>
                setPinModal({
                  mode: hasPin ? 'change' : 'setup',
                  action: hasPin ? 'change-only' : 'setup-only',
                })
              }
              className="w-full min-h-[34px] px-3 rounded-xl border border-stone-300/70 dark:border-white/15 text-xs font-medium text-stone-700 dark:text-stone-200 hover:bg-black/5 dark:hover:bg-white/5"
            >
              {hasPin ? 'Change Chat Lock PIN' : 'Create Chat Lock PIN'}
            </button>
          )}
        </div>

        {/* Group AI Name (any member can rename AI in this group) */}
        {isGroup && (
          <div className="rounded-2xl bg-stone-100 dark:bg-surface-elevated p-3.5 space-y-2">
            <div>
              <div className="text-sm font-medium flex items-center gap-1.5">
                <span aria-hidden="true">✨</span>
                <span>Group AI Name</span>
              </div>
              <div className="text-xs text-stone-500 dark:text-stone-400">
                Any member can rename the AI in this group (e.g. shows &ldquo;{aiNameDraft.trim() || 'Duo AI'} is thinking...&rdquo;)
              </div>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const cleaned = aiNameDraft.trim();
                if (!cleaned) return;
                setAiNameBusy(true);
                setAiNameMsg(null);
                try {
                  const res = await api.updateRoomAiName(slug, cleaned);
                  setAiNameDraft(res.aiName);
                  onAiNameUpdated?.(res.aiName);
                  setAiNameMsg(`AI renamed to "${res.aiName}"`);
                } catch (err) {
                  setAiNameMsg(err instanceof Error ? err.message : 'Could not rename AI.');
                } finally {
                  setAiNameBusy(false);
                }
              }}
              className="flex items-center gap-2"
            >
              <input
                type="text"
                maxLength={40}
                value={aiNameDraft}
                onChange={(e) => setAiNameDraft(e.target.value)}
                placeholder="Duo AI"
                className="flex-1 min-w-0 min-h-[38px] px-3 rounded-xl bg-white dark:bg-surface-card text-xs border border-stone-200 dark:border-white/10"
              />
              <button
                type="submit"
                disabled={aiNameBusy || !aiNameDraft.trim()}
                className="min-h-[38px] px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold shrink-0"
              >
                {aiNameBusy ? 'Saving...' : 'Save'}
              </button>
            </form>
            {aiNameMsg && (
              <p className="text-xs text-emerald-600 dark:text-emerald-400">{aiNameMsg}</p>
            )}

            {/* Group AI Role / Persona Prompt (Admin-only edit, visible to all members) */}
            <div className="pt-2.5 border-t border-stone-200/70 dark:border-white/10 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-medium text-stone-700 dark:text-stone-200">
                  AI Role &amp; Persona
                </div>
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-violet-500/15 text-violet-600 dark:text-violet-300 font-semibold">
                  {isCreator ? 'Admin control' : 'Set by admin'}
                </span>
              </div>

              {isCreator ? (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setAiPromptBusy(true);
                    setAiPromptMsg(null);
                    try {
                      const val = aiPromptDraft.trim() || null;
                      const res = await api.updateRoomAiPrompt(slug, val);
                      setAiPromptDraft(res.aiPrompt || '');
                      onAiPromptUpdated?.(res.aiPrompt);
                      setAiPromptMsg(
                        res.aiPrompt ? 'AI role prompt updated for this group.' : 'Reset to default persona.'
                      );
                    } catch (err) {
                      setAiPromptMsg(
                        err instanceof Error ? err.message : 'Could not update AI role prompt.'
                      );
                    } finally {
                      setAiPromptBusy(false);
                    }
                  }}
                  className="space-y-2"
                >
                  <div className="flex flex-wrap gap-1.5">
                    {AI_ROLE_PRESETS.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => {
                          setAiPromptDraft(preset.prompt);
                          setAiPromptMsg(null);
                        }}
                        className={`px-2 py-1 rounded-lg text-[11px] font-medium transition-colors ${
                          aiPromptDraft.trim() === preset.prompt
                            ? 'bg-accent text-white'
                            : 'bg-white dark:bg-surface-card text-stone-600 dark:text-stone-300 border border-stone-200 dark:border-white/10'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                  <textarea
                    rows={3}
                    maxLength={400}
                    value={aiPromptDraft}
                    onChange={(e) => setAiPromptDraft(e.target.value)}
                    placeholder="e.g. Reply like a chill Hinglish buddy who jokes around and keeps replies short..."
                    className="w-full px-3 py-2 rounded-xl bg-white dark:bg-surface-card text-xs border border-stone-200 dark:border-white/10 resize-none focus:outline-none focus:ring-2 focus:ring-accent"
                  />
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] text-stone-400">
                      {aiPromptDraft.length}/400
                    </span>
                    <div className="flex items-center gap-1.5">
                      {aiPromptDraft.trim() && (
                        <button
                          type="button"
                          disabled={aiPromptBusy}
                          onClick={async () => {
                            setAiPromptBusy(true);
                            setAiPromptMsg(null);
                            try {
                              await api.updateRoomAiPrompt(slug, null);
                              setAiPromptDraft('');
                              onAiPromptUpdated?.(null);
                              setAiPromptMsg('Reset to default persona.');
                            } finally {
                              setAiPromptBusy(false);
                            }
                          }}
                          className="min-h-[32px] px-2.5 rounded-lg bg-black/5 dark:bg-white/10 text-[11px] font-medium"
                        >
                          Reset
                        </button>
                      )}
                      <button
                        type="submit"
                        disabled={aiPromptBusy}
                        className="min-h-[32px] px-3 rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-50 text-white text-[11px] font-semibold"
                      >
                        {aiPromptBusy ? 'Saving...' : 'Save Role'}
                      </button>
                    </div>
                  </div>
                  {aiPromptMsg && (
                    <p className="text-xs text-emerald-600 dark:text-emerald-400">{aiPromptMsg}</p>
                  )}
                </form>
              ) : (
                <p className="text-xs text-stone-600 dark:text-stone-300 bg-white/60 dark:bg-surface-card/60 rounded-xl px-2.5 py-2">
                  {initialAiPrompt
                    ? initialAiPrompt
                    : 'Default friendly persona (only the group admin can customize this).'}
                </p>
              )}
            </div>
          </div>
        )}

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
            <div className="divide-y divide-stone-200/60 dark:divide-white/10 rounded-xl bg-white/60 dark:bg-surface-card/70 overflow-hidden">
              {members.map((m) => {
                const label = m.displayName || m.savedName || m.name;
                return (
                  <div
                    key={m.id}
                    className="flex items-center gap-2.5 px-2.5 py-2 hover:bg-black/[0.03] dark:hover:bg-white/[0.04] select-none"
                    onTouchStart={() => {
                      if (longPressRef.current) window.clearTimeout(longPressRef.current);
                      longPressRef.current = window.setTimeout(() => {
                        setSelectedMember(m);
                      }, 450);
                    }}
                    onTouchEnd={() => {
                      if (longPressRef.current) {
                        window.clearTimeout(longPressRef.current);
                        longPressRef.current = null;
                      }
                    }}
                    onTouchMove={() => {
                      if (longPressRef.current) {
                        window.clearTimeout(longPressRef.current);
                        longPressRef.current = null;
                      }
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setSelectedMember(m);
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => (m.isMe ? setSelectedMember(m) : handleDirectMessage(m))}
                      className="flex-1 min-w-0 flex items-center gap-2.5 text-left"
                    >
                      <span
                        className={`w-9 h-9 rounded-full flex items-center justify-center font-semibold text-xs shrink-0 ${
                          m.emailVerified
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            : 'bg-stone-200 dark:bg-white/10 text-stone-600 dark:text-stone-300'
                        }`}
                      >
                        {label.slice(0, 1).toUpperCase()}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1 flex-wrap">
                          <span className="text-xs font-semibold truncate">{label}</span>
                          {m.isMe && (
                            <span className="px-1.5 py-0.5 rounded bg-black/10 dark:bg-white/10 text-[9px] font-semibold">
                              You
                            </span>
                          )}
                          {m.isAdmin && (
                            <span className="px-1.5 py-0.5 rounded bg-violet-500/15 text-violet-600 dark:text-violet-300 text-[9px] font-bold uppercase">
                              Admin
                            </span>
                          )}
                          {m.emailVerified && (
                            <span
                              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[9px] font-semibold"
                              title="Verified Spent App email"
                            >
                              ✓ Verified
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] text-stone-500 dark:text-stone-400 truncate">
                          {m.email || 'Unverified / legacy member'}
                        </div>
                      </div>
                    </button>

                    <button
                      type="button"
                      aria-label={`Options for ${label}`}
                      onClick={() => setSelectedMember(m)}
                      className="min-w-[30px] min-h-[30px] rounded-full flex items-center justify-center text-stone-400 hover:bg-black/5 dark:hover:bg-white/10 shrink-0"
                    >
                      <span className="text-base leading-none">⋮</span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          <p className="text-[10px] text-stone-500 dark:text-stone-400">
            Tap a member to open 1-to-1 chat · Long-press or tap ⋮ for options.
          </p>

          {memberMsg && (
            <p className="text-xs text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 rounded-xl px-2.5 py-1.5">
              {memberMsg}
            </p>
          )}

          {/* Admin: Add member by email */}
          {isCreator && roomType !== 'direct' && (
            <form onSubmit={handleAddMember} className="pt-2 border-t border-stone-200/70 dark:border-white/10 flex items-center gap-2">
              <input
                type="email"
                value={addEmail}
                onChange={(e) => setAddEmail(e.target.value)}
                placeholder="Add member email..."
                className="flex-1 min-w-0 min-h-[36px] px-3 rounded-xl bg-white dark:bg-surface-card text-xs border border-stone-200 dark:border-white/10"
              />
              <button
                type="submit"
                disabled={addingMember || !addEmail.trim()}
                className="px-3 min-h-[36px] rounded-xl bg-violet-600 text-white text-xs font-semibold disabled:opacity-50 shrink-0"
              >
                {addingMember ? '…' : '+ Add'}
              </button>
            </form>
          )}

          {/* Admin: Add / Change / Remove Group Password */}
          {isCreator && roomType !== 'direct' && (
            <div className="pt-2 border-t border-stone-200/70 dark:border-white/10 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-stone-700 dark:text-stone-300">
                  Group password:{' '}
                  <strong className={passwordEnabled ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'}>
                    {passwordEnabled ? 'Required' : 'None'}
                  </strong>
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={pwdBusy}
                    onClick={() => setShowPwdForm((v) => !v)}
                    className="px-2.5 py-1 rounded-lg bg-black/5 dark:bg-white/10 text-[11px] font-semibold"
                  >
                    {passwordEnabled ? 'Change' : 'Add password'}
                  </button>
                  {passwordEnabled && (
                    <button
                      type="button"
                      disabled={pwdBusy}
                      onClick={handleRemovePassword}
                      className="px-2.5 py-1 rounded-lg bg-red-500/10 text-red-500 text-[11px] font-semibold"
                    >
                      Remove
                    </button>
                  )}
                </div>
              </div>
              {showPwdForm && (
                <form onSubmit={handleSetPassword} className="flex items-center gap-2">
                  <input
                    type="password"
                    required
                    minLength={4}
                    value={newGroupPwd}
                    onChange={(e) => setNewGroupPwd(e.target.value)}
                    placeholder="New password (min 4 chars)"
                    className="flex-1 min-w-0 min-h-[36px] px-3 rounded-xl bg-white dark:bg-surface-card text-xs border border-stone-200 dark:border-white/10"
                  />
                  <button
                    type="submit"
                    disabled={pwdBusy}
                    className="px-3 min-h-[36px] rounded-xl bg-accent text-white text-xs font-semibold shrink-0"
                  >
                    Save
                  </button>
                </form>
              )}
              {pwdMsg && <p className="text-[11px] text-emerald-600 dark:text-emerald-400">{pwdMsg}</p>}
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

      {/* Member Action Sheet (long-press or ⋮ on any member row) */}
      {selectedMember && (
        <div
          className="fixed inset-0 z-[60] bg-black/60 flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setSelectedMember(null)}
        >
          <div
            className="w-full sm:max-w-sm rounded-t-3xl sm:rounded-3xl bg-surface-lightCard dark:bg-surface-card border border-stone-200 dark:border-white/10 p-5 space-y-2.5 safe-bottom"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="pb-2 border-b border-stone-200/70 dark:border-white/10 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-sm font-bold flex items-center gap-1.5 flex-wrap">
                  <span className="truncate">{selectedMember.displayName || selectedMember.name}</span>
                  {selectedMember.emailVerified && (
                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[9px] font-semibold">
                      ✓ Verified
                    </span>
                  )}
                </div>
                <div className="text-xs text-stone-500 truncate">
                  {selectedMember.email || 'No linked email yet'}
                </div>
              </div>
              <button type="button" onClick={() => setSelectedMember(null)} className="p-1 text-stone-400">
                <CloseIcon className="w-4 h-4" />
              </button>
            </div>

            {!selectedMember.isMe && selectedMember.email && (
              <>
                <button
                  type="button"
                  disabled={memberBusy}
                  onClick={() => handleDirectMessage(selectedMember)}
                  className="w-full min-h-[42px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold"
                >
                  Message directly (1-to-1)
                </button>
                <button
                  type="button"
                  disabled={memberBusy}
                  onClick={() => handleSaveMemberContact(selectedMember)}
                  className="w-full min-h-[42px] px-4 rounded-xl bg-stone-100 dark:bg-surface-elevated text-xs font-semibold"
                >
                  {selectedMember.savedName ? 'Edit saved contact name' : 'Save contact name'}
                </button>
              </>
            )}

            {isCreator && !selectedMember.isMe && roomType !== 'direct' && (
              <button
                type="button"
                disabled={memberBusy}
                onClick={() => handleRemoveMember(selectedMember)}
                className="w-full min-h-[42px] px-4 rounded-xl bg-red-500/10 hover:bg-red-500/20 text-red-500 text-xs font-semibold"
              >
                Remove from group
              </button>
            )}

            <button
              type="button"
              onClick={() => setSelectedMember(null)}
              className="w-full min-h-[38px] rounded-xl text-xs text-stone-500"
            >
              Close
            </button>
          </div>
        </div>
      )}

      {pinModal && (
        <PinModal
          mode={pinModal.mode}
          onClose={() => setPinModal(null)}
          onSuccess={async (verifiedPin) => {
            const action = pinModal.action;
            setPinModal(null);
            if (action === 'setup-only') {
              setHasPin(true);
              setLockMsg('Chat Lock PIN created! Toggle the switch to lock this chat.');
              return;
            }
            if (action === 'change-only') {
              setLockMsg('Chat Lock PIN updated.');
              return;
            }
            if (action === 'lock-after-setup') {
              setHasPin(true);
              await applyLockChat();
              return;
            }
            if (action === 'unlock-chat') {
              setPrefBusy(true);
              try {
                await api.updateRoomPreferences(slug, { lockMode: 'never', pin: verifiedPin });
                setIsLocked(false);
                onLockChanged?.(false);
                setLockMsg('Chat unlocked for you.');
              } catch (err) {
                const code = (err as { code?: string })?.code;
                if (code === 'PIN_VERIFY_REQUIRED') {
                  setHasPin(true);
                  setPinModal({ mode: 'verify', action: 'unlock-chat' });
                } else {
                  setLockMsg(err instanceof Error ? err.message : 'Could not unlock chat.');
                }
              } finally {
                setPrefBusy(false);
              }
            }
          }}
        />
      )}
    </div>
  );
};
