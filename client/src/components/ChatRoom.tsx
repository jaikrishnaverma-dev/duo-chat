import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { io, Socket } from 'socket.io-client';
import { api, MyRoomSummary, RoomInfoResponse } from '../lib/api';
import {
  formatDayLabel,
  formatLastSeen,
  formatMessageTime,
  getDayKey,
  makeClientId,
} from '../lib/format';
import {
  dequeueOfflineMessage,
  enqueueOfflineMessage,
  loadDraft,
  loadOfflineQueue,
  saveDraft,
} from '../lib/offlineQueue';
import { ChatMessage, MemberSummary, ReactionItem, UploadMediaPayload } from '../lib/types';
import {
  isPushSupported,
  sendUnfocusBeacon,
  showLocalNotification,
  subscribeToPush,
  syncPushIfGranted,
} from '../lib/push';
import { PendingSharePayload, formatSharedText } from '../lib/shareTarget';
import { soundEngine } from '../lib/sound';
import { InstallPrompt } from './InstallPrompt';
import { Lightbox } from './Lightbox';
import { ActiveCallSnapshot, CallOverlay } from './CallOverlay';
import { LockScreen } from './LockScreen';
import { MessageBubble } from './MessageBubble';
import { extractMessageMediaItems } from './MessageContent';
import { RoomSettingsModal } from './RoomSettingsModal';
import {
  BellIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  CloseIcon,
  CopyIcon,
  MicIcon,
  MoonIcon,
  MoreIcon,
  PaperclipIcon,
  PhoneRingIcon,
  SendIcon,
  SunIcon,
  UsersIcon,
  VideoIcon,
} from './Icons';

interface ChatRoomProps {
  slug: string;
  initialInfo: RoomInfoResponse;
  dark: boolean;
  myRoomsCount: number;
  pendingShare?: PendingSharePayload | null;
  onConsumePendingShare?: () => void;
  onToggleTheme: () => void;
  onGoHome: () => void;
  onRoomDeleted: () => void;
}

const GROUP_WINDOW_MS = 2 * 60 * 1000;

export function ChatRoom({
  slug,
  initialInfo,
  dark,
  myRoomsCount,
  pendingShare = null,
  onConsumePendingShare,
  onToggleTheme,
  onGoHome,
  onRoomDeleted,
}: ChatRoomProps) {
  const me = initialInfo.me!;
  const [members, setMembers] = useState<MemberSummary[]>(() => {
    if (initialInfo.members && initialInfo.members.length > 0) {
      return initialInfo.members;
    }
    return initialInfo.partner ? [initialInfo.me!, initialInfo.partner] : [initialInfo.me!];
  });
  const [onlineMemberIds, setOnlineMemberIds] = useState<number[]>([]);
  const [typingMemberIds, setTypingMemberIds] = useState<number[]>([]);
  const [roomMaxMembers, setRoomMaxMembers] = useState<number>(initialInfo.room.maxMembers ?? 2);
  const [roomAllowExtra, setRoomAllowExtra] = useState<boolean>(
    initialInfo.room.allowExtraMembers ?? false
  );
  const [savedContactName, setSavedContactName] = useState<string | null>(
    initialInfo.room.savedContactName ?? null
  );
  const [savingContact, setSavingContact] = useState(false);
  const partnerEmail = initialInfo.room.partnerEmail ?? null;
  const isCreator = Boolean(initialInfo.room.isCreator);

  useEffect(() => {
    setSavedContactName(initialInfo.room.savedContactName ?? null);
  }, [initialInfo.room.savedContactName]);

  const otherMembers = useMemo(
    () => members.filter((m) => m.id !== me.id),
    [members, me.id]
  );
  const partner = otherMembers[0] ?? null;
  const partnerOnline = useMemo(
    () => otherMembers.some((m) => onlineMemberIds.includes(m.id)),
    [otherMembers, onlineMemberIds]
  );
  const partnerTyping = typingMemberIds.length > 0;
  const [aiThinking, setAiThinking] = useState(false);
  const [roomAiName, setRoomAiName] = useState<string>(
    () => initialInfo.room.aiName || 'Duo AI'
  );
  const [roomAiPrompt, setRoomAiPrompt] = useState<string | null>(
    () => initialInfo.room.aiPrompt ?? null
  );
  const [thinkingAiName, setThinkingAiName] = useState<string>(
    () => initialInfo.room.aiName || 'Duo AI'
  );
  const aiThinkingTimerRef = useRef<number | null>(null);
  const [actionToast, setActionToast] = useState<string | null>(null);
  const [forwardTarget, setForwardTarget] = useState<ChatMessage | null>(null);
  const [forwardRooms, setForwardRooms] = useState<MyRoomSummary[]>([]);
  const [forwardSearch, setForwardSearch] = useState('');
  const [forwardBusySlug, setForwardBusySlug] = useState<string | null>(null);
  const [forwardError, setForwardError] = useState<string | null>(null);
  const [activeCallState, setActiveCallState] = useState<ActiveCallSnapshot | null>(null);
  const [incomingCall, setIncomingCall] = useState<{
    fromName: string;
    mode: 'audio' | 'video';
  } | null>(null);
  const [inCall, setInCall] = useState<{
    mode: 'audio' | 'video';
    action: 'start' | 'join';
  } | null>(null);

  const showToast = useCallback((msg: string) => {
    setActionToast(msg);
    window.setTimeout(() => {
      setActionToast((cur) => (cur === msg ? null : cur));
    }, 2200);
  }, []);

  const openForwardModal = useCallback(async (msg: ChatMessage) => {
    setForwardTarget(msg);
    setForwardSearch('');
    setForwardError(null);
    try {
      const res = await api.listMyRooms();
      setForwardRooms(res.rooms || []);
    } catch {
      setForwardRooms([]);
    }
  }, []);

  const handleConfirmForward = useCallback(
    async (room: MyRoomSummary) => {
      if (!forwardTarget || forwardBusySlug) return;
      setForwardBusySlug(room.slug);
      setForwardError(null);
      try {
        await api.forwardMessage(room.slug, {
          body: forwardTarget.body,
          type: forwardTarget.type === 'media' ? 'media' : 'text',
        });
        const label =
          room.isGroup || room.memberCount > 2
            ? room.name
            : room.savedContactName || room.partnerEmail || room.partnerName || room.name;
        setForwardTarget(null);
        showToast(`Forwarded to ${label}`);
      } catch (err) {
        setForwardError(err instanceof Error ? err.message : 'Could not forward message.');
      } finally {
        setForwardBusySlug(null);
      }
    },
    [forwardTarget, forwardBusySlug, showToast]
  );
  const memberNameById = useMemo(() => {
    const map = new Map<number, string>();
    for (const m of members) {
      map.set(m.id, m.name);
    }
    return map;
  }, [members]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingInitial, setLoadingInitial] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [connected, setConnected] = useState(false);
  const [draft, setDraft] = useState(() => loadDraft(slug));
  const [replyTarget, setReplyTarget] = useState<ChatMessage | null>(null);
  const [editTarget, setEditTarget] = useState<ChatMessage | null>(null);
  const [activeMenuId, setActiveMenuId] = useState<number | null>(null);
  const [highlightedId, setHighlightedId] = useState<number | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);
  const [nearBottom, setNearBottom] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [highlightPushOnOpen, setHighlightPushOnOpen] = useState(false);
  const [showNotifPrompt, setShowNotifPrompt] = useState(
    () =>
      isPushSupported() &&
      Notification.permission === 'default' &&
      localStorage.getItem('duo_notif_dismissed') !== '1'
  );
  const [copiedLink, setCopiedLink] = useState(false);
  const [roomIsLocked, setRoomIsLocked] = useState<boolean>(() => Boolean(initialInfo.room.isLocked));
  const [locked, setLocked] = useState<boolean>(() => {
    if (!initialInfo.room.isLocked) return false;
    return sessionStorage.getItem(`duo_unlocked_${slug}`) !== '1';
  });
  const [viewportHeight, setViewportHeight] = useState<number | null>(null);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [pendingMedia, setPendingMedia] = useState<{
    file: File;
    previewUrl: string;
    mediaType: 'image' | 'video' | 'audio';
  } | null>(null);
  const [extraSharedFiles, setExtraSharedFiles] = useState<File[]>([]);
  const [recording, setRecording] = useState(false);
  const [recordingSec, setRecordingSec] = useState(0);
  const [ringingCooldown, setRingingCooldown] = useState(false);
  const [ringFeedback, setRingFeedback] = useState<string | null>(null);
  const [incomingRing, setIncomingRing] = useState<{ fromName: string } | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('ring') === '1'
      ? { fromName: initialInfo.partner?.name || 'Partner' }
      : null;
  });

  const mediaItems = useMemo(() => extractMessageMediaItems(messages), [messages]);

  const socketRef = useRef<Socket | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordChunksRef = useRef<Blob[]>([]);
  const recordTimerRef = useRef<number | null>(null);
  const recordCancelRef = useRef(false);
  const topSentinelRef = useRef<HTMLDivElement | null>(null);
  const nearBottomRef = useRef(true);
  const prevScrollHeightRef = useRef<number | null>(null);
  const shouldScrollToBottomRef = useRef(false);
  const maxServerIdRef = useRef<number>(0);
  const highlightTimerRef = useRef<number | null>(null);
  const suppressNextLockRef = useRef(false);
  const leftAtRef = useRef<number | null>(null);
  const lockedRef = useRef(locked);
  lockedRef.current = locked;
  const consumedShareIdRef = useRef<string | null>(null);
  const memberNameByIdRef = useRef(memberNameById);
  memberNameByIdRef.current = memberNameById;

  // Typing throttle/debounce timers
  const lastTypingSentRef = useRef<number>(0);
  const typingStopTimerRef = useRef<number | null>(null);
  const showTypingDelayRef = useRef<number | null>(null);
  const hideTypingTimerRef = useRef<number | null>(null);

  const isTouchDevice = useMemo(() => {
    if (typeof window === 'undefined') return false;
    return 'ontouchstart' in window || navigator.maxTouchPoints > 0;
  }, []);

  // Handle mobile keyboard via visualViewport
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => {
      setViewportHeight(vv.height);
      if (nearBottomRef.current && scrollRef.current) {
        requestAnimationFrame(() => {
          if (scrollRef.current) {
            scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
          }
        });
      }
    };
    update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
    };
  }, []);

  // Persist draft when not editing
  useEffect(() => {
    if (!editTarget) {
      saveDraft(slug, draft);
    }
  }, [slug, draft, editTarget]);

  // Auto-resize composer textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
  }, [draft]);

  const mergeServerMessages = useCallback((incoming: ChatMessage[], prepend = false) => {
    setMessages((prev) => {
      const byClientId = new Map<string, ChatMessage>();
      const ordered: ChatMessage[] = [];
      const base = prepend ? [...incoming, ...prev] : [...prev, ...incoming];

      for (const msg of base) {
        if (msg.id > 0 && msg.id > maxServerIdRef.current) {
          maxServerIdRef.current = msg.id;
        }
        const existing = byClientId.get(msg.clientId);
        if (!existing || msg.id > 0 || existing.id < 0) {
          byClientId.set(msg.clientId, msg);
        }
      }

      for (const msg of byClientId.values()) {
        ordered.push(msg);
      }

      ordered.sort((a, b) => {
        const ta = new Date(a.createdAt).getTime();
        const tb = new Date(b.createdAt).getTime();
        if (ta !== tb) return ta - tb;
        if (a.id > 0 && b.id > 0) return a.id - b.id;
        return a.id > 0 ? -1 : 1;
      });
      return ordered;
    });
  }, []);

  const markPartnerMessagesRead = useCallback(
    (msgs: ChatMessage[]) => {
      const sock = socketRef.current;
      if (!sock || !sock.connected) return;
      if (document.visibilityState !== 'visible') return;
      const latestPartnerMsg = [...msgs]
        .reverse()
        .find((m) => m.id > 0 && m.memberId !== me.id && !m.receipt.readAt);
      if (latestPartnerMsg) {
        sock.emit('receipt:read', { upToMessageId: latestPartnerMsg.id });
      }
    },
    [me.id]
  );

  // Auto-sync push subscription for this room if notification permission is already granted
  useEffect(() => {
    const hidePreview = localStorage.getItem('duo_hide_push_preview') === '1';
    syncPushIfGranted(slug, hidePreview).catch(() => undefined);
  }, [slug]);

  // On user's very first arrival in chat, auto-open Settings and highlight Push Notifications
  useEffect(() => {
    if (locked) return;
    if (!isPushSupported() || Notification.permission !== 'default') return;
    if (localStorage.getItem('duo_push_onboarding_seen') === '1') return;

    const timer = window.setTimeout(() => {
      localStorage.setItem('duo_push_onboarding_seen', '1');
      setHighlightPushOnOpen(true);
      setSettingsOpen(true);
    }, 450);
    return () => window.clearTimeout(timer);
  }, [locked]);

  // Lock screen when user leaves the app and comes back (only if THIS user locked this chat)
  useEffect(() => {
    const onVisChange = () => {
      if (!roomIsLocked) return;
      if (document.visibilityState === 'hidden') {
        if (!suppressNextLockRef.current) {
          leftAtRef.current = Date.now();
        }
      } else if (document.visibilityState === 'visible') {
        if (suppressNextLockRef.current) {
          suppressNextLockRef.current = false;
          leftAtRef.current = null;
          return;
        }
        if (leftAtRef.current !== null && Date.now() - leftAtRef.current >= 500) {
          sessionStorage.removeItem(`duo_unlocked_${slug}`);
          setLocked(true);
        }
        leftAtRef.current = null;
      }
    };
    const onWinFocus = () => {
      if (suppressNextLockRef.current) {
        window.setTimeout(() => {
          suppressNextLockRef.current = false;
        }, 400);
      }
    };
    document.addEventListener('visibilitychange', onVisChange);
    window.addEventListener('focus', onWinFocus);
    return () => {
      document.removeEventListener('visibilitychange', onVisChange);
      window.removeEventListener('focus', onWinFocus);
    };
  }, [slug, roomIsLocked]);

  // Load initial history + offline queue
  useEffect(() => {
    let active = true;
    setLoadingInitial(true);
    api
      .getMessages(slug, { limit: 30 })
      .then((res) => {
        if (!active) return;
        const queued = loadOfflineQueue(slug).map<ChatMessage>((q) => ({
          id: -Math.floor(Math.random() * 1_000_000_000) - 1,
          roomId: initialInfo.room.id || 0,
          memberId: me.id,
          clientId: q.clientId,
          body: q.body,
          type: q.type,
          replyTo: q.replyTo,
          replyPreview: null,
          createdAt: q.createdAt,
          editedAt: null,
          deletedAt: null,
          reactions: [],
          receipt: { deliveredAt: null, readAt: null },
          localStatus: 'sending',
        }));
        shouldScrollToBottomRef.current = true;
        const combined = [...res.messages, ...queued];
        mergeServerMessages(combined);
        setHasMore(res.hasMore);
        markPartnerMessagesRead(res.messages);
      })
      .finally(() => {
        if (active) setLoadingInitial(false);
      });
    return () => {
      active = false;
    };
  }, [slug, initialInfo.room.id, me.id, mergeServerMessages, markPartnerMessagesRead]);

  const sendViaSocket = useCallback(
    (payload: { clientId: string; body: string; type: 'text' | 'media'; replyTo: number | null }) => {
      const sock = socketRef.current;
      if (!sock || !sock.connected) {
        enqueueOfflineMessage(slug, { ...payload, createdAt: new Date().toISOString() });
        setMessages((prev) =>
          prev.map((m) => (m.clientId === payload.clientId ? { ...m, localStatus: 'failed' } : m))
        );
        return;
      }

      sock
        .timeout(8000)
        .emit('message:send', payload, (err: Error | null, ack?: { ok: boolean; message?: ChatMessage }) => {
          if (err || !ack?.ok || !ack.message) {
            enqueueOfflineMessage(slug, { ...payload, createdAt: new Date().toISOString() });
            setMessages((prev) =>
              prev.map((m) =>
                m.clientId === payload.clientId ? { ...m, localStatus: 'failed' } : m
              )
            );
            return;
          }
          dequeueOfflineMessage(slug, payload.clientId);
          mergeServerMessages([ack.message]);
        });
    },
    [slug, mergeServerMessages]
  );

  // Socket.io connection & events
  useEffect(() => {
    const socket = io({
      withCredentials: true,
      auth: { slug },
      transports: ['polling', 'websocket'],
      reconnection: true,
      reconnectionDelay: 600,
      reconnectionDelayMax: 5000,
    });
    socketRef.current = socket;

    const flushOfflineQueue = () => {
      const queued = loadOfflineQueue(slug);
      for (const item of queued) {
        sendViaSocket({
          clientId: item.clientId,
          body: item.body,
          type: item.type,
          replyTo: item.replyTo,
        });
      }
    };

    const joinAndSync = () => {
      const focused = !lockedRef.current && document.visibilityState === 'visible' && document.hasFocus();
      socket.emit('join_room', { focused }, (ack?: {
        ok: boolean;
        onlineMemberIds?: number[];
        activeCall?: ActiveCallSnapshot | null;
        partner?: MemberSummary | null;
        members?: MemberSummary[];
      }) => {
        if (!ack?.ok) return;
        setConnected(true);
        if (ack.onlineMemberIds) {
          setOnlineMemberIds(ack.onlineMemberIds);
        }
        if (ack.activeCall !== undefined) {
          setActiveCallState(ack.activeCall);
        }
        if (ack.members && ack.members.length > 0) {
          setMembers((prev) => {
            const byId = new Map(prev.map((m) => [m.id, m]));
            return ack.members!.map((am) => {
              const existing = byId.get(am.id);
              return existing
                ? {
                    ...existing,
                    lastSeenAt: am.lastSeenAt ?? existing.lastSeenAt,
                    joinedAt: am.joinedAt ?? existing.joinedAt,
                  }
                : {
                    ...am,
                    isMe: am.id === me.id,
                  };
            });
          });
        } else if (ack.partner) {
          setMembers((prev) =>
            prev.some((m) => m.id === ack.partner!.id) ? prev : [...prev, ack.partner!]
          );
        }
        if (maxServerIdRef.current > 0) {
          api
            .getMessages(slug, { after: maxServerIdRef.current, limit: 100 })
            .then((res) => {
              if (res.messages.length > 0) {
                mergeServerMessages(res.messages);
                markPartnerMessagesRead(res.messages);
              }
            })
            .catch(() => undefined);
        }
        flushOfflineQueue();
      });
    };

    socket.on('connect', joinAndSync);
    socket.on('disconnect', () => {
      setConnected(false);
    });

    socket.on('message:new', ({ message }: { message: ChatMessage }) => {
      const isOwn = message.memberId === me.id;
      if (isOwn || nearBottomRef.current) {
        shouldScrollToBottomRef.current = true;
      } else {
        setUnreadCount((c) => c + 1);
      }
      if (!isOwn && message.type !== 'system') {
        soundEngine.play('receive');
        const isBackgrounded =
          lockedRef.current || document.visibilityState !== 'visible' || !document.hasFocus();
        if (isBackgrounded && Notification.permission === 'granted') {
          const hidePreview = localStorage.getItem('duo_hide_push_preview') === '1';
          let previewBody = message.body;
          if (message.type === 'media') {
            try {
              const p = JSON.parse(message.body) as { mediaType?: string };
              previewBody =
                p.mediaType === 'image'
                  ? 'Sent a photo'
                  : p.mediaType === 'video'
                    ? 'Sent a video'
                    : p.mediaType === 'audio'
                      ? 'Sent a voice note'
                      : 'Sent media';
            } catch {
              previewBody = 'Sent media';
            }
          }
          const senderTitle =
            memberNameByIdRef.current.get(message.memberId) || initialInfo.room.name;
          showLocalNotification({
            title: hidePreview ? initialInfo.room.name : senderTitle,
            body: hidePreview ? 'New message 💌' : previewBody,
            url: `/r/${slug}`,
            tag: `duo-msg-${message.id}`,
          }).catch(() => undefined);
        }
      }
      mergeServerMessages([message]);
      if (!isOwn && !lockedRef.current && document.visibilityState === 'visible' && nearBottomRef.current) {
        socket.emit('receipt:read', { upToMessageId: message.id });
      }
    });

    socket.on('message:updated', ({ message }: { message: ChatMessage }) => {
      setMessages((prev) =>
        prev.map((m) => (m.id === message.id ? message : m))
      );
    });

    socket.on('message:deleted', ({ messageId, deletedAt }: { messageId: number; deletedAt: string }) => {
      setMessages((prev) =>
        prev.map((m) => {
          if (m.id === messageId) {
            return { ...m, body: '', deletedAt, reactions: [] };
          }
          if (m.replyPreview?.id === messageId) {
            return {
              ...m,
              replyPreview: { ...m.replyPreview, body: '', deletedAt },
            };
          }
          return m;
        })
      );
    });

    socket.on('reaction:updated', ({ messageId, reactions }: { messageId: number; reactions: ReactionItem[] }) => {
      setMessages((prev) =>
        prev.map((m) => (m.id === messageId ? { ...m, reactions } : m))
      );
    });

    socket.on('typing:update', ({ memberId, typing }: { memberId: number; typing: boolean }) => {
      if (memberId === me.id) return;
      if (showTypingDelayRef.current) {
        window.clearTimeout(showTypingDelayRef.current);
        showTypingDelayRef.current = null;
      }
      if (hideTypingTimerRef.current) {
        window.clearTimeout(hideTypingTimerRef.current);
        hideTypingTimerRef.current = null;
      }

      if (typing) {
        showTypingDelayRef.current = window.setTimeout(() => {
          setTypingMemberIds((prev) => (prev.includes(memberId) ? prev : [...prev, memberId]));
          hideTypingTimerRef.current = window.setTimeout(() => {
            setTypingMemberIds((prev) => prev.filter((id) => id !== memberId));
          }, 3000);
        }, 300);
      } else {
        setTypingMemberIds((prev) => prev.filter((id) => id !== memberId));
      }
    });

    socket.on(
      'ai:thinking',
      ({ thinking, aiName, error }: { thinking: boolean; aiName?: string; error?: string }) => {
        if (aiThinkingTimerRef.current) {
          window.clearTimeout(aiThinkingTimerRef.current);
          aiThinkingTimerRef.current = null;
        }
        if (aiName) {
          setThinkingAiName(aiName);
        }
        if (thinking) {
          const el = scrollRef.current;
          if (!el || el.scrollHeight - el.scrollTop - el.clientHeight < 140) {
            shouldScrollToBottomRef.current = true;
          }
          setAiThinking(true);
          aiThinkingTimerRef.current = window.setTimeout(() => {
            setAiThinking(false);
            showToast(`${aiName || roomAiName} took too long to respond.`);
          }, 45_000);
        } else {
          setAiThinking(false);
          if (error) {
            showToast(error);
          }
        }
      }
    );

    socket.on('receipt:updated', (data: {
      memberId: number;
      messageIds: number[];
      deliveredAt?: string;
      readAt?: string;
    }) => {
      if (data.memberId === me.id) return;
      const idSet = new Set(data.messageIds);
      setMessages((prev) =>
        prev.map((m) => {
          if (!idSet.has(m.id)) return m;
          return {
            ...m,
            receipt: {
              deliveredAt: m.receipt.deliveredAt ?? data.deliveredAt ?? null,
              readAt: m.receipt.readAt ?? data.readAt ?? null,
            },
          };
        })
      );
    });

    socket.on('presence:update', (data: {
      memberId: number;
      online: boolean;
      lastSeenAt?: string;
    }) => {
      if (data.memberId === me.id) return;
      setOnlineMemberIds((prev) => {
        if (data.online) {
          return prev.includes(data.memberId) ? prev : [...prev, data.memberId];
        }
        return prev.filter((id) => id !== data.memberId);
      });
      if (data.lastSeenAt) {
        setMembers((prev) =>
          prev.map((m) => (m.id === data.memberId ? { ...m, lastSeenAt: data.lastSeenAt } : m))
        );
      }
    });

    socket.on('call:state', (data: { call: ActiveCallSnapshot | null }) => {
      setActiveCallState(data.call);
      if (!data.call) {
        setIncomingCall(null);
      }
    });

    socket.on(
      'call:incoming',
      (data: { fromMemberId: number; fromName: string; mode: 'audio' | 'video' }) => {
        if (data.fromMemberId === me.id) return;
        setIncomingCall({ fromName: data.fromName, mode: data.mode });
        soundEngine.play('ping');
      }
    );

    socket.on('call:ended', () => {
      setActiveCallState(null);
      setIncomingCall(null);
    });

    socket.on('partner:joined', (data: {
      partner: MemberSummary;
      memberCount?: number;
      maxMembers?: number;
      allowExtraMembers?: boolean;
    }) => {
      setMembers((prev) =>
        prev.some((m) => m.id === data.partner.id) ? prev : [...prev, data.partner]
      );
      setOnlineMemberIds((prev) =>
        prev.includes(data.partner.id) ? prev : [...prev, data.partner.id]
      );
      if (typeof data.maxMembers === 'number') setRoomMaxMembers(data.maxMembers);
      if (typeof data.allowExtraMembers === 'boolean') setRoomAllowExtra(data.allowExtraMembers);
    });

    socket.on('room:updated', (data: {
      maxMembers?: number;
      allowExtraMembers?: boolean;
      memberCount?: number;
      aiName?: string;
      aiPrompt?: string | null;
    }) => {
      if (typeof data.maxMembers === 'number') setRoomMaxMembers(data.maxMembers);
      if (typeof data.allowExtraMembers === 'boolean') setRoomAllowExtra(data.allowExtraMembers);
      if (typeof data.aiName === 'string' && data.aiName.trim()) {
        setRoomAiName(data.aiName);
        setThinkingAiName(data.aiName);
      }
      if ('aiPrompt' in data) {
        setRoomAiPrompt(data.aiPrompt ?? null);
      }
    });

    socket.on('room:deleted', () => {
      onRoomDeleted();
    });

    socket.on('ring:incoming', (data: { fromName: string }) => {
      setIncomingRing({ fromName: data.fromName });
      soundEngine.startRingtone();
      const isBg = lockedRef.current || document.visibilityState !== 'visible' || !document.hasFocus();
      if (isBg && Notification.permission === 'granted') {
        showLocalNotification({
          title: `${data.fromName} rang you`,
          body: 'Come check your Duo chat 💌',
          url: `/r/${slug}?ring=1`,
          tag: `duo-ring-${slug}`,
        }).catch(() => undefined);
      }
    });

    socket.on('ring:acknowledged', (data: { byName: string; status?: 'here' | 'declined' }) => {
      if (data.status === 'declined') {
        setRingFeedback(`${data.byName} declined the ring`);
      } else {
        soundEngine.play('ping');
        navigator.vibrate?.([70, 40, 70]);
        setRingFeedback(`${data.byName} is here!`);
      }
      window.setTimeout(() => setRingFeedback(null), 5000);
    });

    const onPageExit = () => {
      const sock = socketRef.current;
      if (sock?.connected) {
        sock.emit('presence', { focused: false });
      }
      sendUnfocusBeacon(slug);
    };
    const onHiddenBeacon = () => {
      if (document.visibilityState === 'hidden') {
        sendUnfocusBeacon(slug);
      }
    };
    window.addEventListener('pagehide', onPageExit);
    window.addEventListener('beforeunload', onPageExit);
    document.addEventListener('visibilitychange', onHiddenBeacon);
    return () => {
      window.removeEventListener('pagehide', onPageExit);
      window.removeEventListener('beforeunload', onPageExit);
      document.removeEventListener('visibilitychange', onHiddenBeacon);
      soundEngine.stopRingtone();
      socket.disconnect();
      socketRef.current = null;
    };
  }, [slug, me.id, mergeServerMessages, sendViaSocket, onRoomDeleted, markPartnerMessagesRead]);

  // Track focus & visibility for presence + read receipts
  useEffect(() => {
    const syncPresence = () => {
      const sock = socketRef.current;
      if (!sock || !sock.connected) return;
      const focused = !locked && document.visibilityState === 'visible' && document.hasFocus();
      sock.emit('presence', { focused });
      if (focused && nearBottomRef.current) {
        markPartnerMessagesRead(messages);
      }
    };
    syncPresence();
    window.addEventListener('focus', syncPresence);
    window.addEventListener('blur', syncPresence);
    document.addEventListener('visibilitychange', syncPresence);
    return () => {
      window.removeEventListener('focus', syncPresence);
      window.removeEventListener('blur', syncPresence);
      document.removeEventListener('visibilitychange', syncPresence);
    };
  }, [messages, markPartnerMessagesRead, locked]);

  // Scroll anchoring after older messages prepend or auto-scroll to bottom
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (prevScrollHeightRef.current !== null) {
      const diff = el.scrollHeight - prevScrollHeightRef.current;
      el.scrollTop += diff;
      prevScrollHeightRef.current = null;
    } else if (shouldScrollToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
      shouldScrollToBottomRef.current = false;
    }
  }, [messages, partnerTyping, aiThinking]);

  const loadOlderMessages = useCallback(async () => {
    if (loadingOlder || !hasMore) return;
    const firstServerMsg = messages.find((m) => m.id > 0);
    if (!firstServerMsg) return;
    setLoadingOlder(true);
    if (scrollRef.current) {
      prevScrollHeightRef.current = scrollRef.current.scrollHeight;
    }
    try {
      const res = await api.getMessages(slug, { before: firstServerMsg.id, limit: 30 });
      mergeServerMessages(res.messages, true);
      setHasMore(res.hasMore);
    } finally {
      setLoadingOlder(false);
    }
  }, [loadingOlder, hasMore, messages, slug, mergeServerMessages]);

  useEffect(() => {
    const sentinel = topSentinelRef.current;
    const container = scrollRef.current;
    if (!sentinel || !container || !hasMore) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          loadOlderMessages();
        }
      },
      { root: container, rootMargin: '120px 0px 0px 0px' }
    );
    obs.observe(sentinel);
    return () => obs.disconnect();
  }, [hasMore, loadOlderMessages]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const isNear = distFromBottom < 120;
    nearBottomRef.current = isNear;
    setNearBottom(isNear);
    if (isNear) {
      if (unreadCount > 0) setUnreadCount(0);
      markPartnerMessagesRead(messages);
    }
  };

  const jumpToLatest = () => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    setUnreadCount(0);
    markPartnerMessagesRead(messages);
  };

  const emitTypingActivity = () => {
    const sock = socketRef.current;
    if (!sock || !sock.connected) return;
    const now = Date.now();
    if (now - lastTypingSentRef.current > 1800) {
      sock.emit('typing:start');
      lastTypingSentRef.current = now;
    }
    if (typingStopTimerRef.current) {
      window.clearTimeout(typingStopTimerRef.current);
    }
    typingStopTimerRef.current = window.setTimeout(() => {
      sock.emit('typing:stop');
      lastTypingSentRef.current = 0;
    }, 2500);
  };

  const stopTypingImmediately = () => {
    if (typingStopTimerRef.current) {
      window.clearTimeout(typingStopTimerRef.current);
      typingStopTimerRef.current = null;
    }
    if (lastTypingSentRef.current > 0 && socketRef.current?.connected) {
      socketRef.current.emit('typing:stop');
      lastTypingSentRef.current = 0;
    }
  };

  const handleSend = () => {
    const trimmed = draft.trim();

    if (pendingMedia) {
      stopTypingImmediately();
      const mediaToSend = pendingMedia;
      const queuedExtras = extraSharedFiles;
      setPendingMedia(null);
      setExtraSharedFiles([]);
      setDraft('');
      (async () => {
        try {
          await sendMediaFile(mediaToSend.file, trimmed || undefined);
          for (const extraFile of queuedExtras) {
            await sendMediaFile(extraFile);
          }
        } finally {
          URL.revokeObjectURL(mediaToSend.previewUrl);
        }
      })();
      return;
    }

    if (!trimmed) return;
    stopTypingImmediately();

    if (editTarget) {
      const targetId = editTarget.id;
      socketRef.current?.emit(
        'message:edit',
        { messageId: targetId, body: trimmed },
        (ack?: { ok: boolean; message?: ChatMessage }) => {
          if (ack?.ok && ack.message) {
            setMessages((prev) => prev.map((m) => (m.id === targetId ? ack.message! : m)));
          }
        }
      );
      setEditTarget(null);
      setDraft(loadDraft(slug));
      return;
    }

    const clientId = makeClientId();
    const nowIso = new Date().toISOString();
    const replyToId = replyTarget ? replyTarget.id : null;
    const optimistic: ChatMessage = {
      id: -Math.floor(Math.random() * 1_000_000_000) - 1,
      roomId: initialInfo.room.id || 0,
      memberId: me.id,
      clientId,
      body: trimmed,
      type: 'text',
      replyTo: replyToId,
      replyPreview: replyTarget
        ? {
            id: replyTarget.id,
            memberId: replyTarget.memberId,
            body: replyTarget.body,
            type: replyTarget.type,
            deletedAt: replyTarget.deletedAt,
          }
        : null,
      createdAt: nowIso,
      editedAt: null,
      deletedAt: null,
      reactions: [],
      receipt: { deliveredAt: null, readAt: null },
      localStatus: 'sending',
    };

    shouldScrollToBottomRef.current = true;
    setMessages((prev) => [...prev, optimistic]);
    setDraft('');
    setReplyTarget(null);
    enqueueOfflineMessage(slug, {
      clientId,
      body: trimmed,
      type: 'text',
      replyTo: replyToId,
      createdAt: nowIso,
    });
    sendViaSocket({ clientId, body: trimmed, type: 'text', replyTo: replyToId });
    soundEngine.play('send');
    navigator.vibrate?.(10);
  };

  const clearPendingMedia = () => {
    setExtraSharedFiles([]);
    setPendingMedia((prev) => {
      if (prev) URL.revokeObjectURL(prev.previewUrl);
      return null;
    });
  };

  const stageMediaFile = (file: File) => {
    setUploadError(null);
    const mime = file.type.toLowerCase();
    const mediaType: 'image' | 'video' | 'audio' = mime.startsWith('image/')
      ? 'image'
      : mime.startsWith('video/')
        ? 'video'
        : 'audio';

    setEditTarget(null);
    setPendingMedia((prev) => {
      if (prev) URL.revokeObjectURL(prev.previewUrl);
      return {
        file,
        previewUrl: URL.createObjectURL(file),
        mediaType,
      };
    });
    textareaRef.current?.focus();
  };

  useEffect(() => {
    if (locked || !pendingShare) return;
    if (consumedShareIdRef.current === pendingShare.id) return;
    consumedShareIdRef.current = pendingShare.id;

    if (pendingShare.files.length > 0) {
      stageMediaFile(pendingShare.files[0]);
      setExtraSharedFiles(pendingShare.files.slice(1));
    }

    const sharedText = formatSharedText(pendingShare);
    if (sharedText) {
      setDraft((prev) => (prev.trim() ? `${prev.trim()}\n${sharedText}` : sharedText));
      window.setTimeout(() => textareaRef.current?.focus(), 60);
    }

    onConsumePendingShare?.();
  }, [locked, pendingShare, onConsumePendingShare]);

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items || []);
    const mediaFiles: File[] = [];

    for (const item of items) {
      if (
        item.kind === 'file' &&
        (item.type.startsWith('image/') || item.type.startsWith('video/'))
      ) {
        const f = item.getAsFile();
        if (f) mediaFiles.push(f);
      }
    }

    if (mediaFiles.length === 0 && e.clipboardData?.files?.length) {
      for (const f of Array.from(e.clipboardData.files)) {
        if (f.type.startsWith('image/') || f.type.startsWith('video/')) {
          mediaFiles.push(f);
        }
      }
    }

    if (mediaFiles.length === 0) return;

    // Prefer animated GIF if the clipboard offers both GIF and PNG representations
    const chosen =
      mediaFiles.find((f) => f.type.toLowerCase() === 'image/gif') || mediaFiles[0];

    e.preventDefault();
    const ext = chosen.type.split('/')[1]?.split(';')[0] || 'png';
    const namedFile =
      chosen.name && chosen.name !== 'image.png'
        ? chosen
        : new File([chosen], `pasted-${Date.now()}.${ext}`, { type: chosen.type });

    stageMediaFile(namedFile);
  };

  const sendMediaFile = async (file: File, caption?: string) => {
    setUploadError(null);
    setUploading(true);
    try {
      const uploaded = await api.uploadMedia(slug, file);
      const payload: UploadMediaPayload = {
        kind: 'upload',
        mediaType: uploaded.mediaType,
        url: uploaded.url,
        thumbUrl: uploaded.thumbUrl,
        width: uploaded.width,
        height: uploaded.height,
        mimeType: uploaded.mimeType,
        size: uploaded.size,
        filename: uploaded.filename,
        ...(caption ? { caption } : {}),
      };
      const bodyStr = JSON.stringify(payload);
      const clientId = makeClientId();
      const nowIso = new Date().toISOString();
      const replyToId = replyTarget ? replyTarget.id : null;
      const optimistic: ChatMessage = {
        id: -Math.floor(Math.random() * 1_000_000_000) - 1,
        roomId: initialInfo.room.id || 0,
        memberId: me.id,
        clientId,
        body: bodyStr,
        type: 'media',
        replyTo: replyToId,
        replyPreview: null,
        createdAt: nowIso,
        editedAt: null,
        deletedAt: null,
        reactions: [],
        receipt: { deliveredAt: null, readAt: null },
        localStatus: 'sending',
      };
      shouldScrollToBottomRef.current = true;
      setMessages((prev) => [...prev, optimistic]);
      setReplyTarget(null);
      enqueueOfflineMessage(slug, {
        clientId,
        body: bodyStr,
        type: 'media',
        replyTo: replyToId,
        createdAt: nowIso,
      });
      sendViaSocket({ clientId, body: bodyStr, type: 'media', replyTo: replyToId });
      soundEngine.play('send');
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  };

  const startVoiceRecording = async () => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setUploadError('Voice notes are not supported on this browser.');
      return;
    }
    setUploadError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : MediaRecorder.isTypeSupported('audio/mp4')
          ? 'audio/mp4'
          : '';
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recordChunksRef.current = [];
      recordCancelRef.current = false;

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) recordChunksRef.current.push(ev.data);
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        if (recordTimerRef.current) {
          window.clearInterval(recordTimerRef.current);
          recordTimerRef.current = null;
        }
        setRecording(false);
        setRecordingSec(0);
        if (recordCancelRef.current || recordChunksRef.current.length === 0) return;
        const blob = new Blob(recordChunksRef.current, {
          type: recorder.mimeType || 'audio/webm',
        });
        const ext = (recorder.mimeType || '').includes('mp4') ? 'm4a' : 'webm';
        const file = new File([blob], `voice-${Date.now()}.${ext}`, {
          type: blob.type,
        });
        await sendMediaFile(file);
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setRecording(true);
      setRecordingSec(0);
      recordTimerRef.current = window.setInterval(() => {
        setRecordingSec((s) => s + 1);
      }, 1000);
    } catch {
      setUploadError('Microphone permission denied.');
    }
  };

  const stopVoiceRecording = (cancel: boolean) => {
    recordCancelRef.current = cancel;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
  };

  const handleToggleReaction = (messageId: number, emoji: string) => {
    soundEngine.play('reaction');
    socketRef.current?.emit(
      'reaction:toggle',
      { messageId, emoji },
      (ack?: { ok: boolean; reactions?: ReactionItem[] }) => {
        if (ack?.ok && ack.reactions) {
          setMessages((prev) =>
            prev.map((m) => (m.id === messageId ? { ...m, reactions: ack.reactions! } : m))
          );
        }
      }
    );
  };

  const handleDeleteMessage = (msg: ChatMessage) => {
    socketRef.current?.emit(
      'message:delete',
      { messageId: msg.id },
      (ack?: { ok: boolean; deletedAt?: string }) => {
        if (ack?.ok) {
          const delAt = ack.deletedAt || new Date().toISOString();
          setMessages((prev) =>
            prev.map((m) =>
              m.id === msg.id ? { ...m, body: '', deletedAt: delAt, reactions: [] } : m
            )
          );
        }
      }
    );
  };

  const handleRetry = (msg: ChatMessage) => {
    setMessages((prev) =>
      prev.map((m) => (m.clientId === msg.clientId ? { ...m, localStatus: 'sending' } : m))
    );
    sendViaSocket({
      clientId: msg.clientId,
      body: msg.body,
      type: msg.type === 'media' ? 'media' : 'text',
      replyTo: msg.replyTo,
    });
  };

  const handleCopyInvite = async () => {
    await navigator.clipboard.writeText(window.location.href).catch(() => undefined);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2000);
  };

  const handleDeleteRoom = async () => {
    setSettingsOpen(false);
    if (!window.confirm('Delete this room and all messages permanently?')) return;
    await api.deleteRoom(slug);
    onRoomDeleted();
  };

  const handleRingPartner = () => {
    if (ringingCooldown || !socketRef.current?.connected) return;
    const ringLabel = otherMembers.length > 1 ? 'everyone' : partner?.name || 'partner';
    setRingingCooldown(true);
    setRingFeedback(`Ringing ${ringLabel}...`);
    soundEngine.play('ping');
    navigator.vibrate?.([80, 40, 80]);

    socketRef.current.emit(
      'ring:partner',
      (ack?: { ok: boolean; online?: boolean; pushed?: number; error?: string }) => {
        if (!ack?.ok) {
          setRingFeedback(ack?.error || 'Could not ring right now');
          setRingingCooldown(false);
        } else if (ack.pushed && ack.pushed > 0) {
          setRingFeedback(`Ringing ${ringLabel} (urgent push sent)`);
        } else if (ack.online) {
          setRingFeedback(`Ringing ${ringLabel} in app`);
        } else {
          setRingFeedback(
            `${otherMembers.length > 1 ? 'Members haven’t' : `${partner?.name || 'Partner'} hasn’t`} enabled notifications yet`
          );
        }
        window.setTimeout(() => setRingFeedback(null), 4000);
        window.setTimeout(() => setRingingCooldown(false), 15000);
      }
    );
  };

  const dismissIncomingRing = (status: 'here' | 'declined') => {
    soundEngine.stopRingtone();
    setIncomingRing(null);
    socketRef.current?.emit('ring:ack', { status });
    if (window.location.search.includes('ring=1')) {
      window.history.replaceState({}, '', `/r/${slug}`);
    }
  };

  const triggerHighlight = useCallback((messageId: number) => {
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    setHighlightedId(messageId);
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedId((curr) => (curr === messageId ? null : curr));
      highlightTimerRef.current = null;
    }, 1600);
  }, []);

  const scrollToMessage = async (messageId: number) => {
    let el = document.getElementById(`msg-${messageId}`);
    if (!el && hasMore) {
      // Load older pages until the target message is in the DOM (capped to avoid unbounded loops)
      let cursor = messages.find((m) => m.id > 0)?.id;
      let more: boolean = hasMore;
      for (let i = 0; i < 6 && more && cursor; i += 1) {
        const res = await api.getMessages(slug, { before: cursor, limit: 50 }).catch(() => null);
        if (!res || res.messages.length === 0) break;
        mergeServerMessages(res.messages, true);
        more = res.hasMore;
        setHasMore(more);
        cursor = res.messages[0]?.id;
        if (res.messages.some((m) => m.id === messageId)) {
          break;
        }
      }
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      el = document.getElementById(`msg-${messageId}`);
    }

    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      triggerHighlight(messageId);
    }
  };

  const handleQuickSaveContact = async () => {
    if (!partnerEmail) return;
    const entered = window.prompt(
      `Save a name for ${partnerEmail}:`,
      savedContactName || ''
    );
    if (entered === null) return;
    const trimmed = entered.trim();
    if (!trimmed) return;
    setSavingContact(true);
    try {
      const res = await api.saveContact({ email: partnerEmail, name: trimmed });
      setSavedContactName(res.savedName);
    } finally {
      setSavingContact(false);
    }
  };

  return (
    <div
      className="flex flex-col w-full max-w-2xl mx-auto bg-surface-light dark:bg-surface-dark relative overflow-hidden"
      style={{ height: viewportHeight ? `${viewportHeight}px` : '100dvh' }}
      onClick={() => {
        if (activeMenuId !== null) setActiveMenuId(null);
      }}
    >
      {/* Minimal Header */}
      <header className="safe-top shrink-0 z-20 px-2.5 pb-2 border-b border-stone-200/80 dark:border-white/10 bg-surface-lightCard/90 dark:bg-surface-card/90 backdrop-blur-md flex items-center justify-between gap-1">
        <div className="flex-1 flex items-center gap-1.5 min-w-0">
          <button
            type="button"
            onClick={onGoHome}
            aria-label={myRoomsCount > 1 ? 'Switch chats' : 'Back to chats'}
            className="min-w-[40px] min-h-[44px] px-1 rounded-full flex items-center justify-center text-stone-600 dark:text-stone-300 hover:bg-black/5 dark:hover:bg-white/10 shrink-0"
          >
            <ChevronLeftIcon className="w-5 h-5" />
            {myRoomsCount > 1 && (
              <span className="ml-0.5 px-1.5 py-0.5 rounded-full bg-accent/15 text-accent text-[11px] font-semibold leading-none">
                {myRoomsCount}
              </span>
            )}
          </button>

          {(() => {
            const isGroupChat =
              Boolean(initialInfo.room.isGroup) ||
              initialInfo.room.roomType === 'group' ||
              members.length > 2 ||
              roomMaxMembers > 2;
            return (
              <>
                <div
                  className={`relative w-10 h-10 flex items-center justify-center font-semibold text-sm shrink-0 ${
                    isGroupChat
                      ? 'rounded-xl bg-violet-500/20 text-violet-600 dark:text-violet-300'
                      : 'rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                  }`}
                >
                  {(isGroupChat ? initialInfo.room.name : partner?.name || initialInfo.room.name)
                    .slice(0, 1)
                    .toUpperCase()}
                  {isGroupChat ? (
                    <span
                      className="absolute -bottom-0.5 -right-0.5 w-4 h-4 rounded-md bg-violet-600 text-white text-[9px] font-bold flex items-center justify-center border border-surface-lightCard dark:border-surface-card"
                      title="Group chat"
                    >
                      G
                    </span>
                  ) : (
                    partner && (
                      <span
                        className={`absolute bottom-0 right-0 w-3 h-3 rounded-full border-2 border-surface-lightCard dark:border-surface-card ${
                          partnerOnline ? 'bg-emerald-500' : 'bg-stone-400 dark:bg-stone-600'
                        }`}
                      />
                    )
                  )}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <h1 className="font-semibold text-base leading-tight truncate">
                      {isGroupChat
                        ? initialInfo.room.name
                        : savedContactName || partnerEmail || partner?.name || initialInfo.room.name}
                    </h1>
                    {!isGroupChat && partnerEmail && !savedContactName && (
                      <button
                        type="button"
                        disabled={savingContact}
                        onClick={handleQuickSaveContact}
                        className="px-1.5 py-0.5 rounded-md bg-emerald-600 text-white text-[9px] font-bold uppercase tracking-wide shrink-0 hover:bg-emerald-700"
                      >
                        {savingContact ? '…' : '+ Save'}
                      </button>
                    )}
                    <span
                      className={`px-1.5 py-0.5 rounded-md text-[9px] font-semibold uppercase tracking-wide shrink-0 ${
                        isGroupChat
                          ? 'bg-violet-500/15 text-violet-600 dark:text-violet-300'
                          : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                      }`}
                    >
                      {isGroupChat ? `Group · ${members.length}` : '1-to-1'}
                    </span>
                  </div>
                  <p className="text-xs text-stone-500 dark:text-stone-400 truncate">
                    {!connected
                      ? 'Reconnecting...'
                      : aiThinking
                        ? <span className="text-emerald-600 dark:text-emerald-300 font-medium">✨ {thinkingAiName} is thinking...</span>
                        : !partner
                          ? isGroupChat
                            ? 'Group · Waiting for members'
                            : 'Private 1-to-1 · Waiting to join'
                          : partnerTyping
                            ? isGroupChat
                              ? `${typingMemberIds.map((id) => memberNameById.get(id) || 'Someone').join(', ')} typing...`
                              : 'typing...'
                            : isGroupChat
                              ? `${otherMembers.filter((m) => onlineMemberIds.includes(m.id)).length + 1} of ${members.length} online`
                              : partnerOnline
                                ? 'online'
                                : formatLastSeen(partner.lastSeenAt)}
                  </p>
                </div>
              </>
            );
          })()}
        </div>

        <div className="flex items-center gap-0.5 relative shrink-0" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            disabled={!connected}
            onClick={() => {
              setIncomingCall(null);
              setInCall({
                mode: 'audio',
                action: activeCallState ? 'join' : 'start',
              });
            }}
            aria-label="Voice call"
            title={activeCallState ? 'Join voice call' : 'Start voice call'}
            className="min-w-[38px] min-h-[42px] rounded-full flex items-center justify-center text-accent hover:bg-accent/10 disabled:opacity-40 transition-colors"
          >
            <PhoneRingIcon />
          </button>
          <button
            type="button"
            disabled={!connected}
            onClick={() => {
              setIncomingCall(null);
              setInCall({
                mode: 'video',
                action: activeCallState ? 'join' : 'start',
              });
            }}
            aria-label="Video call"
            title={activeCallState ? 'Join video call' : 'Start video call'}
            className="min-w-[38px] min-h-[42px] rounded-full flex items-center justify-center text-accent hover:bg-accent/10 disabled:opacity-40 transition-colors"
          >
            <VideoIcon />
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
            className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center text-stone-600 dark:text-stone-300 hover:bg-black/5 dark:hover:bg-white/10"
          >
            {dark ? <SunIcon /> : <MoonIcon />}
          </button>

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            aria-label="Room settings"
            className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center text-stone-600 dark:text-stone-300 hover:bg-black/5 dark:hover:bg-white/10"
          >
            <MoreIcon />
          </button>
        </div>
      </header>

      <InstallPrompt />

      {ringFeedback && (
        <div className="mx-3 mt-2 px-3.5 py-2 rounded-2xl bg-accent/15 border border-accent/30 text-xs font-medium text-center animate-pop-spring">
          {ringFeedback}
        </div>
      )}

      {incomingCall && !inCall && (
        <div
          role="alertdialog"
          aria-label="Incoming call"
          className="mx-3 mt-2 p-3.5 rounded-2xl bg-emerald-600 text-white shadow-lg flex items-center justify-between gap-3 animate-pop-spring"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-9 h-9 rounded-full bg-white/20 flex items-center justify-center shrink-0 animate-pulse">
              {incomingCall.mode === 'video' ? (
                <VideoIcon className="w-5 h-5" />
              ) : (
                <PhoneRingIcon className="w-5 h-5" />
              )}
            </span>
            <div className="min-w-0">
              <div className="font-semibold text-sm truncate">
                {incomingCall.fromName} is calling ({incomingCall.mode === 'video' ? 'Video' : 'Voice'})
              </div>
              <div className="text-xs text-white/85">Tap Accept to join call</div>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                setIncomingCall(null);
                socketRef.current?.emit('call:decline');
              }}
              className="min-h-[38px] px-3 rounded-xl bg-white/15 hover:bg-white/25 text-white font-semibold text-xs"
            >
              Decline
            </button>
            <button
              type="button"
              onClick={() => {
                const mode = incomingCall.mode;
                setIncomingCall(null);
                setInCall({ mode, action: 'join' });
              }}
              className="min-h-[38px] px-3.5 rounded-xl bg-white text-emerald-700 font-semibold text-xs"
            >
              Accept
            </button>
          </div>
        </div>
      )}

      {!incomingCall && !inCall && activeCallState && (
        <div className="mx-3 mt-2 px-3.5 py-2.5 rounded-2xl bg-emerald-500/15 border border-emerald-500/35 flex items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse shrink-0" />
            <span className="font-medium truncate">
              Ongoing {activeCallState.mode === 'video' ? 'video' : 'voice'} call ·{' '}
              {activeCallState.participants.length} in call
            </span>
          </div>
          <button
            type="button"
            onClick={() => setInCall({ mode: activeCallState.mode, action: 'join' })}
            className="min-h-[34px] px-3 rounded-xl bg-emerald-600 text-white font-semibold shrink-0"
          >
            Join
          </button>
        </div>
      )}

      {incomingRing && (
        <div
          role="alertdialog"
          aria-label="Incoming partner ring"
          className="mx-3 mt-2 p-3.5 rounded-2xl bg-accent text-white shadow-lg flex items-center justify-between gap-3 animate-pop-spring"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-9 h-9 rounded-full bg-white/20 flex items-center justify-center shrink-0 animate-pulse">
              <PhoneRingIcon className="w-5 h-5" />
            </span>
            <div className="min-w-0">
              <div className="font-semibold text-sm truncate">
                {incomingRing.fromName} rang you
              </div>
              <div className="text-xs text-white/85">Tap to reply or decline</div>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => dismissIncomingRing('declined')}
              className="min-h-[38px] px-3 rounded-xl bg-white/15 hover:bg-white/25 text-white font-semibold text-xs"
            >
              Decline
            </button>
            <button
              type="button"
              onClick={() => dismissIncomingRing('here')}
              className="min-h-[38px] px-3.5 rounded-xl bg-white text-accent font-semibold text-xs"
            >
              I&apos;m here
            </button>
          </div>
        </div>
      )}

      {showNotifPrompt && (
        <div className="mx-3 mt-2 px-3.5 py-2.5 rounded-2xl bg-accent/12 border border-accent/30 flex items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <BellIcon className="w-4 h-4 text-accent shrink-0" />
            <span className="font-medium truncate">Turn on notifications for new messages</span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={async () => {
                const hidePreview = localStorage.getItem('duo_hide_push_preview') === '1';
                const res = await subscribeToPush(slug, hidePreview);
                if (res.ok || Notification.permission !== 'default') {
                  setShowNotifPrompt(false);
                }
              }}
              className="min-h-[34px] px-3 rounded-xl bg-accent text-white font-semibold"
            >
              Enable
            </button>
            <button
              type="button"
              aria-label="Dismiss notification prompt"
              onClick={() => {
                localStorage.setItem('duo_notif_dismissed', '1');
                setShowNotifPrompt(false);
              }}
              className="min-w-[34px] min-h-[34px] rounded-full flex items-center justify-center text-stone-500 hover:bg-black/5 dark:hover:bg-white/10"
            >
              <CloseIcon className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Message List with WhatsApp-style doodle wallpaper */}
      <div className="relative flex-1 overflow-hidden flex flex-col">
        <ChatWallpaper />
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          className="relative z-10 flex-1 overflow-y-auto px-3.5 py-4 space-y-1"
        >
        <div ref={topSentinelRef} className="h-1" />

        {loadingOlder && (
          <div className="py-2 text-center text-xs text-stone-500">Loading earlier messages...</div>
        )}

        {loadingInitial ? (
          <div className="space-y-3 py-4 animate-pulse">
            <div className="h-10 w-2/3 rounded-2xl bg-stone-200 dark:bg-surface-card" />
            <div className="h-10 w-1/2 rounded-2xl bg-accent/30 ml-auto" />
            <div className="h-14 w-3/4 rounded-2xl bg-stone-200 dark:bg-surface-card" />
          </div>
        ) : (
          <>
            {!partner && (
              <div className="my-4 mx-auto max-w-xs rounded-2xl bg-surface-lightCard dark:bg-surface-card border border-stone-200/80 dark:border-white/10 p-4 text-center">
                <p className="text-sm font-medium mb-1">Share your private link</p>
                <p className="text-xs text-stone-500 dark:text-stone-400 mb-3">
                  Send the room link and password to your partner so they can join.
                </p>
                <button
                  type="button"
                  onClick={handleCopyInvite}
                  className="min-h-[44px] px-4 rounded-xl bg-accent text-white text-sm font-medium inline-flex items-center gap-2"
                >
                  <CopyIcon className="w-4 h-4" />
                  <span>{copiedLink ? 'Copied!' : 'Copy invite link'}</span>
                </button>
              </div>
            )}

            {messages.map((msg, idx) => {
              const prev = idx > 0 ? messages[idx - 1] : null;
              const next = idx < messages.length - 1 ? messages[idx + 1] : null;
              const showDay = !prev || getDayKey(prev.createdAt) !== getDayKey(msg.createdAt);

              if (msg.type === 'system') {
                const isRingMsg =
                  msg.clientId.startsWith('sys-ring-') &&
                  !msg.clientId.startsWith('sys-ring-ack-') &&
                  !msg.clientId.startsWith('sys-ring-dec-');
                const isRingAck = msg.clientId.startsWith('sys-ring-ack-');
                const isRingDeclined = msg.clientId.startsWith('sys-ring-dec-');
                const senderLabel =
                  memberNameById.get(msg.memberId) ||
                  partner?.name ||
                  'Partner';
                const ringText = isRingMsg
                  ? msg.memberId === me.id
                    ? `You rang ${otherMembers.length > 1 ? 'the room' : partner?.name || 'partner'}`
                    : `${msg.body.split(' rang ')[0] || senderLabel} rang you`
                  : isRingAck
                    ? msg.memberId === me.id
                      ? `You answered: I'm here`
                      : `${msg.body.replace(/ is here$/, '') || senderLabel} is here`
                    : isRingDeclined
                      ? msg.memberId === me.id
                        ? 'You declined the ring'
                        : `${msg.body.replace(/ declined the ring$/, '') || senderLabel} declined the ring`
                      : msg.body;

                return (
                  <React.Fragment key={msg.clientId}>
                    {showDay && <DaySeparator label={formatDayLabel(msg.createdAt)} />}
                    <div className="py-2 text-center">
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs text-stone-700 dark:text-stone-300 bg-white/85 dark:bg-surface-card/90 shadow-sm dark:shadow-none">
                        {isRingMsg && <PhoneRingIcon className="w-3.5 h-3.5 text-accent shrink-0" />}
                        {isRingAck && <PhoneRingIcon className="w-3.5 h-3.5 text-emerald-500 shrink-0" />}
                        {isRingDeclined && <PhoneRingIcon className="w-3.5 h-3.5 text-red-500 shrink-0" />}
                        <span>{ringText}</span>
                        {(isRingMsg || isRingAck || isRingDeclined) && (
                          <span className="opacity-70">· {formatMessageTime(msg.createdAt)}</span>
                        )}
                      </span>
                    </div>
                  </React.Fragment>
                );
              }

              const isOwn = msg.memberId === me.id;
              const groupedWithPrev =
                Boolean(prev) &&
                prev!.type !== 'system' &&
                prev!.memberId === msg.memberId &&
                !showDay &&
                new Date(msg.createdAt).getTime() - new Date(prev!.createdAt).getTime() <=
                  GROUP_WINDOW_MS;

              const groupedWithNext =
                Boolean(next) &&
                next!.type !== 'system' &&
                next!.memberId === msg.memberId &&
                getDayKey(next!.createdAt) === getDayKey(msg.createdAt) &&
                new Date(next!.createdAt).getTime() - new Date(msg.createdAt).getTime() <=
                  GROUP_WINDOW_MS;

              return (
                <React.Fragment key={msg.clientId}>
                  {showDay && <DaySeparator label={formatDayLabel(msg.createdAt)} />}
                  <MessageBubble
                    message={msg}
                    isOwn={isOwn}
                    myId={me.id}
                    myName={me.name}
                    partnerName={partner?.name || 'Partner'}
                    senderName={memberNameById.get(msg.memberId) || partner?.name || 'Member'}
                    showSenderName={!isOwn && members.length > 2}
                    aiName={roomAiName}
                    replyAuthorName={
                      msg.replyPreview
                        ? msg.replyPreview.memberId === me.id
                          ? me.name
                          : memberNameById.get(msg.replyPreview.memberId) ||
                            partner?.name ||
                            'Partner'
                        : undefined
                    }
                    groupedWithPrev={groupedWithPrev}
                    groupedWithNext={groupedWithNext}
                    highlighted={highlightedId === msg.id}
                    activeMenu={activeMenuId === msg.id}
                    onOpenMenu={(id) => setActiveMenuId(id)}
                    onToggleReaction={handleToggleReaction}
                    onReply={(m) => {
                      setEditTarget(null);
                      setReplyTarget(m);
                      textareaRef.current?.focus();
                    }}
                    onCopy={async (text) => {
                      try {
                        await navigator.clipboard.writeText(text);
                        showToast('Message copied');
                      } catch {
                        showToast('Could not copy');
                      }
                    }}
                    onForward={(m) => openForwardModal(m)}
                    onEdit={(m) => {
                      setReplyTarget(null);
                      setEditTarget(m);
                      setDraft(m.body);
                      textareaRef.current?.focus();
                    }}
                    onDelete={handleDeleteMessage}
                    onRetry={handleRetry}
                    onOpenLightbox={(src) => {
                      const found = mediaItems.findIndex((item) => item.src === src);
                      if (found >= 0) setLightboxIndex(found);
                    }}
                    onScrollToMessage={scrollToMessage}
                  />
                </React.Fragment>
              );
            })}

            {/* Animated 3-dot typing indicator bubble */}
            {partnerTyping && (
              <div className="flex items-start mt-2">
                <div className="px-4 py-3 rounded-[18px] rounded-bl-[5px] bg-surface-lightPartner dark:bg-surface-partner shadow-sm dark:shadow-none flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-stone-500 dark:bg-stone-400 animate-dot-1" />
                  <span className="w-2 h-2 rounded-full bg-stone-500 dark:bg-stone-400 animate-dot-2" />
                  <span className="w-2 h-2 rounded-full bg-stone-500 dark:bg-stone-400 animate-dot-3" />
                </div>
              </div>
            )}

            {/* Broadcast "<aiName> is thinking..." indicator for everyone in the chat */}
            {aiThinking && (
              <div className="flex items-start mt-2">
                <div className="px-3.5 py-2 rounded-[18px] rounded-bl-[5px] bg-emerald-100 dark:bg-emerald-900/65 border border-emerald-500/35 text-emerald-900 dark:text-emerald-100 text-xs font-medium flex items-center gap-2 shadow-sm">
                  <span aria-hidden="true">✨</span>
                  <span>{thinkingAiName} is thinking</span>
                  <span className="flex items-center gap-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-dot-1" />
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-dot-2" />
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-dot-3" />
                  </span>
                </div>
              </div>
            )}
          </>
        )}
        </div>
      </div>

      {/* Jump to latest + unread badge */}
      {!nearBottom && (
        <div className="absolute right-4 bottom-20 z-20">
          <button
            type="button"
            onClick={jumpToLatest}
            aria-label="Jump to latest messages"
            className="min-w-[44px] min-h-[44px] px-3 rounded-full bg-surface-lightCard dark:bg-surface-elevated shadow-lg border border-stone-200 dark:border-white/10 flex items-center gap-1.5 text-sm font-medium"
          >
            <ChevronDownIcon className="w-5 h-5" />
            {unreadCount > 0 && (
              <span className="px-1.5 py-0.5 rounded-full bg-accent text-white text-xs font-semibold leading-none">
                {unreadCount}
              </span>
            )}
          </button>
        </div>
      )}

      {/* Composer */}
      <footer className="safe-bottom shrink-0 px-3 pt-2 border-t border-stone-200/80 dark:border-white/10 bg-surface-lightCard/90 dark:bg-surface-card/90 backdrop-blur-md">
        {uploadError && (
          <div className="mb-2 px-3 py-1.5 rounded-xl bg-red-500/10 text-red-500 text-xs flex items-center justify-between">
            <span>{uploadError}</span>
            <button type="button" onClick={() => setUploadError(null)} aria-label="Dismiss upload error">
              <CloseIcon className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {(replyTarget || editTarget) && (
          <div className="mb-2 px-3 py-2 rounded-2xl bg-stone-100 dark:bg-surface-elevated border-l-2 border-accent flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-accent">
                {editTarget
                  ? 'Editing message'
                  : `Replying to ${
                      replyTarget!.memberId === me.id
                        ? me.name
                        : memberNameById.get(replyTarget!.memberId) || partner?.name || 'Partner'
                    }`}
              </div>
              <div className="text-xs text-stone-600 dark:text-stone-400 truncate">
                {editTarget
                  ? editTarget.body
                  : replyTarget!.type === 'media'
                    ? 'Media attachment'
                    : replyTarget!.body}
              </div>
            </div>
            <button
              type="button"
              aria-label="Cancel reply or edit"
              onClick={() => {
                if (editTarget) {
                  setEditTarget(null);
                  setDraft(loadDraft(slug));
                }
                setReplyTarget(null);
              }}
              className="min-w-[36px] min-h-[36px] rounded-full flex items-center justify-center text-stone-500 hover:bg-black/5 dark:hover:bg-white/10"
            >
              <CloseIcon className="w-4 h-4" />
            </button>
          </div>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*,video/*,audio/*"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) stageMediaFile(file);
          }}
        />

        {pendingMedia && !recording && (
          <div className="mb-2 p-2 rounded-2xl bg-stone-100 dark:bg-surface-elevated border border-stone-200/80 dark:border-white/10 flex items-center gap-3">
            {pendingMedia.mediaType === 'image' ? (
              <div className="relative shrink-0 rounded-xl overflow-hidden bg-black/15">
                <img
                  src={pendingMedia.previewUrl}
                  alt={pendingMedia.file.name}
                  className="block max-w-[96px] max-h-20 w-auto h-auto object-contain"
                />
                {pendingMedia.file.type.toLowerCase() === 'image/gif' && (
                  <span className="absolute bottom-1 left-1 px-1.5 py-0.5 rounded bg-black/70 text-[10px] font-bold text-white leading-none">
                    GIF
                  </span>
                )}
              </div>
            ) : pendingMedia.mediaType === 'video' ? (
              <video
                src={pendingMedia.previewUrl}
                muted
                playsInline
                className="w-16 h-16 rounded-xl object-cover bg-black shrink-0"
              />
            ) : (
              <div className="w-12 h-12 rounded-xl bg-accent/15 text-accent flex items-center justify-center shrink-0">
                <MicIcon className="w-5 h-5" />
              </div>
            )}

            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold truncate">
                {pendingMedia.file.name}
                {extraSharedFiles.length > 0 ? ` (+${extraSharedFiles.length} more)` : ''}
              </div>
              <div className="text-[11px] text-stone-500 dark:text-stone-400">
                {(pendingMedia.file.size / 1024).toFixed(0)} KB · Ready to send
              </div>
            </div>

            <button
              type="button"
              onClick={clearPendingMedia}
              aria-label="Remove attachment preview"
              className="min-w-[36px] min-h-[36px] rounded-full flex items-center justify-center text-stone-500 hover:bg-black/5 dark:hover:bg-white/10 shrink-0"
            >
              <CloseIcon className="w-4 h-4" />
            </button>
          </div>
        )}

        {recording ? (
          <div className="flex items-center justify-between gap-2 min-h-[44px] px-2">
            <button
              type="button"
              onClick={() => stopVoiceRecording(true)}
              className="min-h-[44px] px-3 rounded-xl text-sm text-red-500 font-medium"
            >
              Cancel
            </button>
            <div className="flex items-center gap-2 text-sm font-medium">
              <span className="w-2.5 h-2.5 rounded-full bg-red-500 animate-pulse" />
              <span>
                {Math.floor(recordingSec / 60)}:{String(recordingSec % 60).padStart(2, '0')}
              </span>
            </div>
            <button
              type="button"
              onClick={() => stopVoiceRecording(false)}
              aria-label="Send voice note"
              className="min-w-[44px] min-h-[44px] rounded-full bg-accent text-white flex items-center justify-center"
            >
              <SendIcon className="w-5 h-5" />
            </button>
          </div>
        ) : (
          <div className="flex items-end gap-1.5">
            <button
              type="button"
              disabled={uploading}
              onClick={() => {
                suppressNextLockRef.current = true;
                fileInputRef.current?.click();
              }}
              aria-label="Attach photo, video, or audio"
              className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center text-stone-500 dark:text-stone-400 hover:bg-black/5 dark:hover:bg-white/10 shrink-0 disabled:opacity-40"
            >
              <PaperclipIcon />
            </button>

            <textarea
              ref={textareaRef}
              rows={1}
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                emitTypingActivity();
              }}
              onBlur={stopTypingImmediately}
              onPaste={handlePaste}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && (editTarget || replyTarget || pendingMedia)) {
                  setEditTarget(null);
                  setReplyTarget(null);
                  clearPendingMedia();
                  return;
                }
                if (e.key === 'Enter' && !e.shiftKey && !isTouchDevice) {
                  e.preventDefault();
                  handleSend();
                }
              }}
              placeholder={
                uploading
                  ? 'Uploading...'
                  : pendingMedia
                    ? 'Add a caption (optional)...'
                    : editTarget
                      ? 'Edit message'
                      : 'Message'
              }
              aria-label="Message input"
              className="flex-1 resize-none min-h-[44px] max-h-[128px] px-4 py-2.5 rounded-3xl bg-stone-100 dark:bg-surface-elevated text-[16px] leading-snug focus:outline-none focus:ring-2 focus:ring-accent/50"
            />

            {draft.trim().length > 0 || pendingMedia ? (
              <button
                type="button"
                onClick={handleSend}
                aria-label={editTarget ? 'Save edited message' : 'Send message'}
                className="min-w-[44px] min-h-[44px] rounded-full bg-accent hover:bg-accent-hover text-white flex items-center justify-center shrink-0 transition-transform active:scale-95"
              >
                <SendIcon className="w-5 h-5" />
              </button>
            ) : (
              <button
                type="button"
                disabled={uploading}
                onClick={startVoiceRecording}
                aria-label="Record voice note"
                className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center text-stone-500 dark:text-stone-400 hover:bg-black/5 dark:hover:bg-white/10 shrink-0 disabled:opacity-40"
              >
                <MicIcon />
              </button>
            )}
          </div>
        )}
      </footer>

      {settingsOpen && (
        <RoomSettingsModal
          slug={slug}
          roomName={initialInfo.room.name}
          memberName={me.name}
          isCreator={isCreator}
          members={members}
          maxMembers={roomMaxMembers}
          roomType={initialInfo.room.roomType}
          isGroup={
            Boolean(initialInfo.room.isGroup) ||
            initialInfo.room.roomType === 'group' ||
            members.length > 2 ||
            roomMaxMembers > 2
          }
          lockMode={roomIsLocked ? 'always' : 'never'}
          isLocked={roomIsLocked}
          aiName={roomAiName}
          aiPrompt={roomAiPrompt}
          passwordEnabled={initialInfo.room.passwordEnabled ?? false}
          allowExtraMembers={roomAllowExtra}
          highlightPush={highlightPushOnOpen}
          onAiNameUpdated={(nextName) => {
            setRoomAiName(nextName);
            setThinkingAiName(nextName);
          }}
          onAiPromptUpdated={(nextPrompt) => {
            setRoomAiPrompt(nextPrompt);
          }}
          onLockChanged={(nextLocked) => {
            setRoomIsLocked(nextLocked);
            if (!nextLocked) {
              sessionStorage.setItem(`duo_unlocked_${slug}`, '1');
              setLocked(false);
            }
          }}
          onMembersChanged={(nextMembers) => setMembers(nextMembers)}
          onOpenDirectChat={(directSlug) => {
            window.history.pushState({}, '', `/r/${directSlug}`);
            window.dispatchEvent(new PopStateEvent('popstate'));
          }}
          onClose={() => {
            setSettingsOpen(false);
            setHighlightPushOnOpen(false);
          }}
          onDeleteRoom={handleDeleteRoom}
          onLockNow={() => {
            sessionStorage.removeItem(`duo_unlocked_${slug}`);
            setLocked(true);
          }}
          onPushSubscribed={() => {
            setShowNotifPrompt(false);
            setHighlightPushOnOpen(false);
          }}
          onRoomSettingsUpdated={(upd) => {
            setRoomMaxMembers(upd.maxMembers);
            setRoomAllowExtra(upd.allowExtraMembers);
          }}
        />
      )}

      {lightboxIndex !== null && (
        <Lightbox
          items={mediaItems}
          initialIndex={lightboxIndex}
          onClose={() => setLightboxIndex(null)}
        />
      )}

      {inCall && socketRef.current && (
        <CallOverlay
          socket={socketRef.current}
          roomName={initialInfo.room.name}
          myId={me.id}
          myName={me.name}
          initialMode={inCall.mode}
          action={inCall.action}
          onClose={() => setInCall(null)}
        />
      )}

      {locked && (
        <LockScreen
          slug={slug}
          roomName={initialInfo.room.name}
          memberName={me.name}
          onUnlocked={() => {
            sessionStorage.setItem(`duo_unlocked_${slug}`, '1');
            setLocked(false);
          }}
          onBack={onGoHome}
        />
      )}

      {actionToast && (
        <div className="fixed bottom-24 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-stone-900/90 dark:bg-white/90 text-white dark:text-stone-900 text-xs font-semibold shadow-lg pointer-events-none">
          {actionToast}
        </div>
      )}

      {forwardTarget && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setForwardTarget(null)}
        >
          <div
            className="w-full sm:max-w-md max-h-[80vh] flex flex-col rounded-t-3xl sm:rounded-3xl bg-white dark:bg-[#1E182B] border border-stone-200 dark:border-white/15 shadow-2xl p-4 space-y-3 safe-bottom"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold">Forward message to…</h2>
                <p className="text-xs text-stone-500 dark:text-stone-400 truncate max-w-[260px]">
                  {forwardTarget.type === 'media' ? 'Media message' : forwardTarget.body}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setForwardTarget(null)}
                className="p-1 text-stone-400"
              >
                <CloseIcon className="w-5 h-5" />
              </button>
            </div>

            <input
              type="search"
              autoFocus
              value={forwardSearch}
              onChange={(e) => setForwardSearch(e.target.value)}
              placeholder="Search chats or groups..."
              className="w-full min-h-[40px] px-3.5 rounded-2xl bg-stone-100 dark:bg-surface-elevated text-sm focus:outline-none focus:ring-2 focus:ring-accent"
            />

            {forwardError && (
              <p className="text-xs text-red-500 px-1">{forwardError}</p>
            )}

            <div className="flex-1 overflow-y-auto space-y-1 min-h-[160px]">
              {forwardRooms
                .filter((r) => {
                  const q = forwardSearch.trim().toLowerCase();
                  if (!q) return true;
                  const hay = `${r.name} ${r.savedContactName || ''} ${r.partnerEmail || ''} ${r.partnerName || ''}`.toLowerCase();
                  return hay.includes(q);
                })
                .map((r) => {
                  const isGrp = Boolean(r.isGroup ?? r.memberCount > 2);
                  const title = isGrp
                    ? r.name
                    : r.savedContactName || r.partnerEmail || r.partnerName || r.name;
                  const busy = forwardBusySlug === r.slug;
                  return (
                    <button
                      key={r.slug}
                      type="button"
                      disabled={Boolean(forwardBusySlug)}
                      onClick={() => handleConfirmForward(r)}
                      className="w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-2xl hover:bg-black/5 dark:hover:bg-white/10 text-left disabled:opacity-60"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span
                          className={`w-10 h-10 flex items-center justify-center font-semibold text-sm shrink-0 ${
                            isGrp
                              ? 'rounded-2xl bg-violet-500/20 text-violet-600 dark:text-violet-300'
                              : 'rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          }`}
                        >
                          {isGrp ? (
                            <UsersIcon className="w-4 h-4" />
                          ) : (
                            title.slice(0, 1).toUpperCase()
                          )}
                        </span>
                        <div className="min-w-0">
                          <div className="text-sm font-medium truncate">
                            {title}
                            {r.slug === slug ? ' (This chat)' : ''}
                          </div>
                          <div className="text-[11px] text-stone-500 dark:text-stone-400">
                            {isGrp ? `Group · ${r.memberCount} members` : '1-to-1 chat'}
                          </div>
                        </div>
                      </div>
                      <span className="text-xs font-semibold text-accent shrink-0">
                        {busy ? 'Sending...' : 'Send'}
                      </span>
                    </button>
                  );
                })}
              {forwardRooms.length === 0 && (
                <p className="text-xs text-stone-500 dark:text-stone-400 text-center py-6">
                  No chats found.
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function DaySeparator({ label }: { label: string }) {
  return (
    <div className="py-3 flex justify-center">
      <span className="px-3 py-1 rounded-full text-xs font-medium text-stone-700 dark:text-stone-400 bg-white/85 dark:bg-surface-card/90 shadow-sm dark:shadow-none">
        {label}
      </span>
    </div>
  );
}

function ChatWallpaper() {
  return (
    <svg
      className="pointer-events-none absolute inset-0 w-full h-full text-violet-950/[0.08] dark:text-purple-200/[0.055]"
      aria-hidden="true"
    >
      <defs>
        <pattern
          id="duo-chat-doodles"
          width="168"
          height="168"
          patternUnits="userSpaceOnUse"
        >
          {/* Heart */}
          <path
            d="M28 31c-2.5-3.2-7.5-2.6-9.2 1-1.6 3.5.3 7.5 9.2 13 8.9-5.5 10.8-9.5 9.2-13-1.7-3.6-6.7-4.2-9.2-1z"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            transform="rotate(-12 28 36)"
          />
          {/* Speech bubble */}
          <path
            d="M84 22h18a5 5 0 0 1 5 5v10a5 5 0 0 1-5 5H91l-6 5v-5h-1a5 5 0 0 1-5-5V27a5 5 0 0 1 5-5z"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            transform="rotate(8 93 34)"
          />
          {/* Sparkle star */}
          <path
            d="M142 26l2.4 5.6 5.6 2.4-5.6 2.4-2.4 5.6-2.4-5.6-5.6-2.4 5.6-2.4z"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
          {/* Crescent moon */}
          <path
            d="M34 86a10 10 0 1 0 11 11 8 8 0 0 1-11-11z"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {/* Paper plane */}
          <path
            d="M82 94l22-9-8 21-4-8-10-4z"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
          {/* Music note */}
          <path
            d="M140 106V88l12-3v17"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="136.5" cy="107" r="3.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <circle cx="148.5" cy="103" r="3.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
          {/* Coffee cup */}
          <path
            d="M22 138h16v9a7 7 0 0 1-7 7h-2a7 7 0 0 1-7-7v-9zm16 2h3a3 3 0 0 1 0 6h-3"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {/* Double rings (duo) */}
          <circle cx="88" cy="144" r="7" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <circle cx="98" cy="144" r="7" fill="none" stroke="currentColor" strokeWidth="1.5" />
          {/* Camera */}
          <rect
            x="130"
            y="134"
            width="22"
            height="16"
            rx="3.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
          />
          <circle cx="141" cy="142" r="4" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill="url(#duo-chat-doodles)" />
    </svg>
  );
}
