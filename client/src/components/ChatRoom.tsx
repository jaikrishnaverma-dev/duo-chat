import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { io, Socket } from 'socket.io-client';
import { api, RoomInfoResponse } from '../lib/api';
import {
  formatDayLabel,
  formatLastSeen,
  formatMessageTime,
  getDayKey,
  isEmojiOnly,
  makeClientId,
} from '../lib/format';
import {
  dequeueOfflineMessage,
  enqueueOfflineMessage,
  loadDraft,
  loadOfflineQueue,
  saveDraft,
} from '../lib/offlineQueue';
import { ChatMessage, MemberSummary } from '../lib/types';
import { Lightbox } from './Lightbox';
import { extractMessageMediaItems, MessageContent } from './MessageContent';
import {
  CheckIcon,
  ChevronDownIcon,
  ClockIcon,
  CopyIcon,
  DoubleCheckIcon,
  MicIcon,
  MoonIcon,
  MoreIcon,
  PaperclipIcon,
  SendIcon,
  SunIcon,
  TrashIcon,
} from './Icons';

interface ChatRoomProps {
  slug: string;
  initialInfo: RoomInfoResponse;
  dark: boolean;
  onToggleTheme: () => void;
  onRoomDeleted: () => void;
}

const GROUP_WINDOW_MS = 2 * 60 * 1000;

export function ChatRoom({
  slug,
  initialInfo,
  dark,
  onToggleTheme,
  onRoomDeleted,
}: ChatRoomProps) {
  const me = initialInfo.me!;
  const [partner, setPartner] = useState<MemberSummary | null>(initialInfo.partner ?? null);
  const [partnerOnline, setPartnerOnline] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingInitial, setLoadingInitial] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [connected, setConnected] = useState(false);
  const [draft, setDraft] = useState(() => loadDraft(slug));
  const [unreadCount, setUnreadCount] = useState(0);
  const [nearBottom, setNearBottom] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [viewportHeight, setViewportHeight] = useState<number | null>(null);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);

  const mediaItems = useMemo(() => extractMessageMediaItems(messages), [messages]);

  const socketRef = useRef<Socket | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const topSentinelRef = useRef<HTMLDivElement | null>(null);
  const nearBottomRef = useRef(true);
  const prevScrollHeightRef = useRef<number | null>(null);
  const shouldScrollToBottomRef = useRef(false);
  const maxServerIdRef = useRef<number>(0);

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

  // Persist draft
  useEffect(() => {
    saveDraft(slug, draft);
  }, [slug, draft]);

  // Auto-resize composer textarea (max ~5 lines)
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
        if (!existing) {
          byClientId.set(msg.clientId, msg);
        } else {
          // Prefer confirmed server message (id > 0) over optimistic (id < 0)
          if (msg.id > 0 || existing.id < 0) {
            byClientId.set(msg.clientId, msg);
          }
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
        mergeServerMessages([...res.messages, ...queued]);
        setHasMore(res.hasMore);
      })
      .finally(() => {
        if (active) setLoadingInitial(false);
      });
    return () => {
      active = false;
    };
  }, [slug, initialInfo.room.id, me.id, mergeServerMessages]);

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

  // Socket.io connection & reconnect resync
  useEffect(() => {
    const socket = io({
      withCredentials: true,
      auth: { slug },
      transports: ['websocket', 'polling'],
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
      const focused = document.visibilityState === 'visible' && document.hasFocus();
      socket.emit('join_room', { focused }, (ack?: {
        ok: boolean;
        onlineMemberIds?: number[];
        partner?: MemberSummary | null;
      }) => {
        if (!ack?.ok) return;
        setConnected(true);
        if (ack.partner) {
          setPartner(ack.partner);
          setPartnerOnline(Boolean(ack.onlineMemberIds?.includes(ack.partner.id)));
        }
        // Resync any missed messages since last known server id
        if (maxServerIdRef.current > 0) {
          api
            .getMessages(slug, { after: maxServerIdRef.current, limit: 100 })
            .then((res) => {
              if (res.messages.length > 0) {
                mergeServerMessages(res.messages);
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
      mergeServerMessages([message]);
    });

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
      setPartnerOnline(data.online);
      setPartner((prev) =>
        prev ? { ...prev, lastSeenAt: data.lastSeenAt ?? prev.lastSeenAt } : prev
      );
    });

    socket.on('partner:joined', (data: { partner: MemberSummary }) => {
      setPartner(data.partner);
      setPartnerOnline(true);
    });

    socket.on('room:deleted', () => {
      onRoomDeleted();
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [slug, me.id, mergeServerMessages, sendViaSocket, onRoomDeleted]);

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
  }, [messages]);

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

  // Upward infinite scroll observer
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
    if (isNear && unreadCount > 0) {
      setUnreadCount(0);
    }
  };

  const jumpToLatest = () => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    setUnreadCount(0);
  };

  const handleSend = () => {
    const trimmed = draft.trim();
    if (!trimmed) return;

    const clientId = makeClientId();
    const nowIso = new Date().toISOString();
    const optimistic: ChatMessage = {
      id: -Math.floor(Math.random() * 1_000_000_000) - 1,
      roomId: initialInfo.room.id || 0,
      memberId: me.id,
      clientId,
      body: trimmed,
      type: 'text',
      replyTo: null,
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
    setDraft('');
    enqueueOfflineMessage(slug, {
      clientId,
      body: trimmed,
      type: 'text',
      replyTo: null,
      createdAt: nowIso,
    });
    sendViaSocket({ clientId, body: trimmed, type: 'text', replyTo: null });
    navigator.vibrate?.(10);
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
    setMenuOpen(false);
  };

  const handleDeleteRoom = async () => {
    setMenuOpen(false);
    if (!window.confirm('Delete this room and all messages permanently?')) return;
    await api.deleteRoom(slug);
    onRoomDeleted();
  };

  return (
    <div
      className="flex flex-col w-full max-w-2xl mx-auto bg-surface-light dark:bg-surface-dark relative overflow-hidden"
      style={{ height: viewportHeight ? `${viewportHeight}px` : '100dvh' }}
    >
      {/* Minimal Header */}
      <header className="safe-top shrink-0 z-20 px-3 py-2 border-b border-stone-200/80 dark:border-white/10 bg-surface-lightCard/90 dark:bg-surface-card/90 backdrop-blur-md flex items-center justify-between">
        <div className="flex items-center gap-3 min-w-0">
          <div className="relative w-10 h-10 rounded-full bg-accent/15 text-accent flex items-center justify-center font-semibold text-sm shrink-0">
            {(partner?.name || initialInfo.room.name).slice(0, 1).toUpperCase()}
            {partner && (
              <span
                className={`absolute bottom-0 right-0 w-3 h-3 rounded-full border-2 border-surface-lightCard dark:border-surface-card ${
                  partnerOnline ? 'bg-emerald-500' : 'bg-stone-400 dark:bg-stone-600'
                }`}
              />
            )}
          </div>
          <div className="min-w-0">
            <h1 className="font-semibold text-base leading-tight truncate">
              {partner ? partner.name : initialInfo.room.name}
            </h1>
            <p className="text-xs text-stone-500 dark:text-stone-400 truncate">
              {!connected
                ? 'Reconnecting...'
                : !partner
                  ? 'Waiting for partner to join'
                  : partnerOnline
                    ? 'online'
                    : formatLastSeen(partner.lastSeenAt)}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-0.5 relative">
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
            onClick={() => setMenuOpen((o) => !o)}
            aria-label="Room options"
            aria-expanded={menuOpen}
            className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center text-stone-600 dark:text-stone-300 hover:bg-black/5 dark:hover:bg-white/10"
          >
            <MoreIcon />
          </button>

          {menuOpen && (
            <div className="absolute right-0 top-12 w-56 rounded-2xl bg-surface-lightCard dark:bg-surface-elevated shadow-xl border border-stone-200/80 dark:border-white/10 py-1.5 z-30">
              <button
                type="button"
                onClick={handleCopyInvite}
                className="w-full min-h-[44px] px-4 flex items-center gap-3 text-sm hover:bg-black/5 dark:hover:bg-white/5 text-left"
              >
                <CopyIcon className="w-4 h-4 text-stone-500" />
                <span>{copiedLink ? 'Copied link' : 'Copy invite link'}</span>
              </button>
              <button
                type="button"
                onClick={handleDeleteRoom}
                className="w-full min-h-[44px] px-4 flex items-center gap-3 text-sm text-red-500 hover:bg-red-500/10 text-left"
              >
                <TrashIcon className="w-4 h-4" />
                <span>Delete room &amp; data</span>
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Message List */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto px-3 py-3 space-y-1"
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
                return (
                  <React.Fragment key={msg.clientId}>
                    {showDay && <DaySeparator label={formatDayLabel(msg.createdAt)} />}
                    <div className="py-2 text-center">
                      <span className="inline-block px-3 py-1 rounded-full text-xs text-stone-500 dark:text-stone-400 bg-stone-200/60 dark:bg-surface-card">
                        {msg.body}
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

              const emojiOnly = !msg.deletedAt && msg.type === 'text' && isEmojiOnly(msg.body);

              return (
                <React.Fragment key={msg.clientId}>
                  {showDay && <DaySeparator label={formatDayLabel(msg.createdAt)} />}
                  <div
                    className={`flex flex-col ${isOwn ? 'items-end' : 'items-start'} ${
                      groupedWithPrev ? 'mt-0.5' : 'mt-2.5'
                    }`}
                  >
                    {emojiOnly ? (
                      <div className="px-1 py-0.5">
                        <div className="text-4xl leading-snug select-text">{msg.body}</div>
                        <div
                          className={`flex items-center gap-1 mt-0.5 text-[11px] text-stone-500 dark:text-stone-400 ${
                            isOwn ? 'justify-end' : 'justify-start'
                          }`}
                        >
                          <span>{formatMessageTime(msg.createdAt)}</span>
                          {isOwn && <MessageStatusTick message={msg} />}
                        </div>
                      </div>
                    ) : (
                      <div
                        className={`max-w-[78%] rounded-[18px] px-3.5 py-2 text-[15px] leading-snug break-words whitespace-pre-wrap ${
                          isOwn
                            ? `bg-accent text-white ${groupedWithNext ? '' : 'rounded-br-[5px]'}`
                            : `bg-surface-lightPartner text-stone-900 dark:bg-surface-partner dark:text-stone-100 ${
                                groupedWithNext ? '' : 'rounded-bl-[5px]'
                              }`
                        }`}
                      >
                        <MessageContent
                          message={msg}
                          isOwn={isOwn}
                          onOpenLightbox={(src) => {
                            const found = mediaItems.findIndex((item) => item.src === src);
                            if (found >= 0) setLightboxIndex(found);
                          }}
                        />
                        <span
                          className={`inline-flex items-center gap-1 float-right ml-2.5 mt-1 text-[11px] leading-none ${
                            isOwn ? 'text-white/80' : 'text-stone-500 dark:text-stone-400'
                          }`}
                        >
                          {msg.editedAt && !msg.deletedAt && <span>edited</span>}
                          <span>{formatMessageTime(msg.createdAt)}</span>
                          {isOwn && <MessageStatusTick message={msg} />}
                        </span>
                      </div>
                    )}

                    {msg.localStatus === 'failed' && (
                      <button
                        type="button"
                        onClick={() => handleRetry(msg)}
                        className="mt-1 text-xs font-medium text-red-500 hover:underline min-h-[32px] px-2"
                      >
                        Failed to send · Tap to retry
                      </button>
                    )}
                  </div>
                </React.Fragment>
              );
            })}
          </>
        )}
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
      <footer className="safe-bottom shrink-0 px-3 py-2 border-t border-stone-200/80 dark:border-white/10 bg-surface-lightCard/90 dark:bg-surface-card/90 backdrop-blur-md">
        <div className="flex items-end gap-1.5">
          <button
            type="button"
            aria-label="Attach media"
            className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center text-stone-500 dark:text-stone-400 hover:bg-black/5 dark:hover:bg-white/10 shrink-0"
          >
            <PaperclipIcon />
          </button>

          <textarea
            ref={textareaRef}
            rows={1}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !isTouchDevice) {
                e.preventDefault();
                handleSend();
              }
            }}
            placeholder="Message"
            aria-label="Message input"
            className="flex-1 resize-none min-h-[44px] max-h-[128px] px-4 py-2.5 rounded-3xl bg-stone-100 dark:bg-surface-elevated text-[16px] leading-snug focus:outline-none focus:ring-2 focus:ring-accent/50"
          />

          {draft.trim().length > 0 ? (
            <button
              type="button"
              onClick={handleSend}
              aria-label="Send message"
              className="min-w-[44px] min-h-[44px] rounded-full bg-accent hover:bg-accent-hover text-white flex items-center justify-center shrink-0 transition-transform active:scale-95"
            >
              <SendIcon className="w-5 h-5" />
            </button>
          ) : (
            <button
              type="button"
              aria-label="Record voice note"
              className="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center text-stone-500 dark:text-stone-400 hover:bg-black/5 dark:hover:bg-white/10 shrink-0"
            >
              <MicIcon />
            </button>
          )}
        </div>
      </footer>

      {lightboxIndex !== null && (
        <Lightbox
          items={mediaItems}
          initialIndex={lightboxIndex}
          onClose={() => setLightboxIndex(null)}
        />
      )}
    </div>
  );
}

function DaySeparator({ label }: { label: string }) {
  return (
    <div className="py-3 flex justify-center">
      <span className="px-3 py-1 rounded-full text-xs font-medium text-stone-600 dark:text-stone-400 bg-stone-200/70 dark:bg-surface-card">
        {label}
      </span>
    </div>
  );
}

function MessageStatusTick({ message }: { message: ChatMessage }) {
  if (message.id < 0 || message.localStatus === 'sending') {
    return <ClockIcon className="w-3.5 h-3.5" />;
  }
  if (message.localStatus === 'failed') {
    return null;
  }
  if (message.receipt.readAt) {
    return <DoubleCheckIcon className="w-4 h-4 text-sky-200" />;
  }
  if (message.receipt.deliveredAt) {
    return <DoubleCheckIcon className="w-4 h-4" />;
  }
  return <CheckIcon className="w-3.5 h-3.5" />;
}
