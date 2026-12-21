import React, { useLayoutEffect, useRef, useState } from 'react';
import { formatMessageTime, isEmojiOnly } from '../lib/format';
import { ChatMessage } from '../lib/types';
import { CheckIcon, ClockIcon, CopyIcon, DoubleCheckIcon, EditIcon, MoreIcon, ReplyIcon, SendIcon, TrashIcon } from './Icons';
import { MessageContent } from './MessageContent';

const QUICK_REACTIONS = ['❤️', '😂', '😮', '😢', '👍', '🔥'];

interface MessageBubbleProps {
  message: ChatMessage;
  isOwn: boolean;
  myId: number;
  partnerName: string;
  myName: string;
  senderName?: string;
  showSenderName?: boolean;
  aiName?: string;
  replyAuthorName?: string;
  groupedWithPrev: boolean;
  groupedWithNext: boolean;
  highlighted?: boolean;
  activeMenu: boolean;
  onOpenMenu: (messageId: number | null) => void;
  onToggleReaction: (messageId: number, emoji: string) => void;
  onReply: (message: ChatMessage) => void;
  onCopy?: (text: string) => void;
  onForward?: (message: ChatMessage) => void;
  onEdit: (message: ChatMessage) => void;
  onDelete: (message: ChatMessage) => void;
  onRetry: (message: ChatMessage) => void;
  onOpenLightbox: (src: string) => void;
  onScrollToMessage?: (messageId: number) => void;
}

export const MessageBubble: React.FC<MessageBubbleProps> = ({
  message,
  isOwn: isOwnProp,
  myId,
  partnerName,
  myName,
  senderName,
  showSenderName = false,
  aiName = 'Duo AI',
  replyAuthorName,
  groupedWithPrev,
  groupedWithNext,
  highlighted = false,
  activeMenu,
  onOpenMenu,
  onToggleReaction,
  onReply,
  onCopy,
  onForward,
  onEdit,
  onDelete,
  onRetry,
  onOpenLightbox,
  onScrollToMessage,
}) => {
  const [swipeX, setSwipeX] = useState(0);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null);
  const swipeRef = useRef<{ startX: number; startY: number; swiping: boolean } | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const lastTapRef = useRef<number>(0);
  const bubbleRowRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const isAiReply = message.clientId.startsWith('ai-') && message.type === 'text';
  // AI replies always appear on the left (other side), never on the user's side
  const isOwn = isOwnProp && !isAiReply;
  const emojiOnly = !isAiReply && !message.deletedAt && message.type === 'text' && isEmojiOnly(message.body);
  const canInteract = message.id > 0 && !message.deletedAt;

  useLayoutEffect(() => {
    if (!activeMenu) {
      setMenuPos(null);
      return;
    }

    const computePos = () => {
      const bubbleEl = bubbleRowRef.current;
      const menuEl = menuRef.current;
      if (!bubbleEl || !menuEl) return;

      const rect = bubbleEl.getBoundingClientRect();
      const menuRect = menuEl.getBoundingClientRect();
      const menuW = menuRect.width || 272;
      const menuH = menuRect.height || 185;

      const vw = window.innerWidth;
      const vh = window.visualViewport?.height || window.innerHeight;
      const topSafe = 68;
      const bottomSafe = vh - 76;

      let top: number;
      if (rect.bottom + 8 + menuH <= bottomSafe) {
        // Fits cleanly below the message
        top = rect.bottom + 8;
      } else if (rect.top - 8 - menuH >= topSafe) {
        // Near bottom (e.g. last message): place above the message
        top = rect.top - menuH - 8;
      } else {
        // Very tall message: place over the middle of the visible message area
        const idealMid = rect.top + rect.height / 2 - menuH / 2;
        top = Math.max(topSafe, Math.min(bottomSafe - menuH, idealMid));
      }

      const rawLeft = isOwn ? rect.right - menuW : rect.left;
      const left = Math.max(12, Math.min(vw - menuW - 12, rawLeft));

      setMenuPos({ top, left });
    };

    computePos();
    window.addEventListener('resize', computePos);
    return () => window.removeEventListener('resize', computePos);
  }, [activeMenu, isOwn]);

  // Group reactions by emoji
  const reactionGroups = React.useMemo(() => {
    const map = new Map<string, { emoji: string; count: number; mine: boolean }>();
    for (const r of message.reactions) {
      const curr = map.get(r.emoji) || { emoji: r.emoji, count: 0, mine: false };
      curr.count += 1;
      if (r.memberId === myId) curr.mine = true;
      map.set(r.emoji, curr);
    }
    return Array.from(map.values());
  }, [message.reactions, myId]);

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (!canInteract || e.touches.length !== 1) return;
    const t = e.touches[0];
    swipeRef.current = { startX: t.clientX, startY: t.clientY, swiping: false };

    clearLongPress();
    longPressTimerRef.current = window.setTimeout(() => {
      navigator.vibrate?.(15);
      onOpenMenu(message.id);
    }, 420);
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (!swipeRef.current || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - swipeRef.current.startX;
    const dy = t.clientY - swipeRef.current.startY;

    if (Math.abs(dx) > 10 || Math.abs(dy) > 10) {
      clearLongPress();
    }

    if (!swipeRef.current.swiping && dx > 12 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      swipeRef.current.swiping = true;
    }

    if (swipeRef.current.swiping) {
      setSwipeX(Math.min(72, Math.max(0, dx)));
    }
  };

  const handleTouchEnd = () => {
    clearLongPress();
    if (swipeRef.current?.swiping && swipeX >= 48) {
      navigator.vibrate?.(10);
      onReply(message);
    }
    swipeRef.current = null;
    setSwipeX(0);
  };

  const handleTap = (e: React.MouseEvent) => {
    if (!canInteract) return;
    const target = e.target as HTMLElement;
    if (target.closest('a, button, audio, video, iframe')) return;

    const now = Date.now();
    if (now - lastTapRef.current < 280) {
      navigator.vibrate?.(12);
      onToggleReaction(message.id, '❤️');
      lastTapRef.current = 0;
    } else {
      lastTapRef.current = now;
    }
  };

  const replyAuthor =
    replyAuthorName ?? (message.replyPreview?.memberId === myId ? myName : partnerName);

  return (
    <div
      id={`msg-${message.id}`}
      className={`group relative flex flex-col transition-colors duration-500 rounded-2xl ${
        isOwn ? 'items-end' : 'items-start'
      } ${groupedWithPrev ? 'mt-0.5' : 'mt-2.5'} ${
        highlighted ? 'bg-accent/20 dark:bg-accent/25 ring-2 ring-accent/60 -mx-1.5 px-1.5 py-1' : ''
      }`}
    >
      {/* Swipe reply indicator */}
      {swipeX > 8 && (
        <div
          className="absolute left-1 top-1/2 -translate-y-1/2 text-accent transition-opacity"
          style={{ opacity: Math.min(1, swipeX / 48) }}
        >
          <ReplyIcon className="w-5 h-5" />
        </div>
      )}

      <div
        ref={bubbleRowRef}
        className={`relative flex items-center gap-1 max-w-[82%] ${
          isOwn ? 'flex-row-reverse' : 'flex-row'
        }`}
        style={{
          transform: swipeX > 0 ? `translateX(${swipeX}px)` : undefined,
          transition: swipeX === 0 ? 'transform 180ms ease-out' : undefined,
        }}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onClick={handleTap}
      >
        {/* Bubble or large emoji */}
        {emojiOnly ? (
          <div className="px-1 py-0.5">
            {showSenderName && !isOwn && senderName && !groupedWithPrev && (
              <div className="text-[11px] font-semibold text-accent mb-0.5">{senderName}</div>
            )}
            <div className="text-4xl leading-snug select-text">{message.body}</div>
            <div
              className={`flex items-center gap-1 mt-0.5 text-[11px] text-stone-500 dark:text-stone-400 ${
                isOwn ? 'justify-end' : 'justify-start'
              }`}
            >
              <span>{formatMessageTime(message.createdAt)}</span>
              {isOwn && <StatusTick message={message} />}
            </div>
          </div>
        ) : (
          <div
            className={`max-w-full rounded-[18px] px-3.5 py-2 text-[15px] leading-snug break-words whitespace-pre-wrap ${
              isAiReply
                ? `bg-emerald-100 text-emerald-950 border border-emerald-500/35 dark:bg-emerald-900/65 dark:text-emerald-50 dark:border-emerald-500/35 shadow-sm ${groupedWithNext ? '' : 'rounded-bl-[5px]'}`
                : isOwn
                  ? `bg-accent text-white shadow-sm dark:shadow-none ${groupedWithNext ? '' : 'rounded-br-[5px]'}`
                  : `bg-surface-lightPartner text-stone-900 shadow-sm dark:shadow-none dark:bg-surface-partner dark:text-stone-100 ${
                      groupedWithNext ? '' : 'rounded-bl-[5px]'
                    }`
            }`}
          >
            {isAiReply && (
              <div className="inline-flex items-center gap-1 px-1.5 py-0.5 mb-1 rounded-md bg-emerald-600/20 text-emerald-800 dark:bg-emerald-500/25 dark:text-emerald-200 text-[10px] font-bold uppercase tracking-wide">
                <span>✨ {aiName}</span>
              </div>
            )}
            {showSenderName && !isOwn && !isAiReply && senderName && !groupedWithPrev && (
              <div className="text-[11px] font-semibold text-accent mb-0.5">{senderName}</div>
            )}
            {message.replyPreview && !message.deletedAt && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onScrollToMessage?.(message.replyPreview!.id);
                }}
                className={`w-full text-left mb-1.5 px-2.5 py-1.5 rounded-xl border-l-2 text-xs block ${
                  isAiReply
                    ? 'bg-emerald-950/10 dark:bg-black/25 border-emerald-500 text-emerald-900 dark:text-emerald-100'
                    : isOwn
                      ? 'bg-black/15 border-white/80 text-white/90'
                      : 'bg-black/5 dark:bg-white/5 border-accent text-stone-700 dark:text-stone-300'
                }`}
              >
                <div className="font-semibold truncate">{replyAuthor}</div>
                <div className="truncate opacity-85">
                  {message.replyPreview.deletedAt
                    ? 'Deleted message'
                    : message.replyPreview.type === 'media'
                      ? 'Media attachment'
                      : message.replyPreview.body}
                </div>
              </button>
            )}

            <MessageContent
              message={message}
              isOwn={isOwn}
              isAiReply={isAiReply}
              onOpenLightbox={onOpenLightbox}
            />

            <span
              className={`inline-flex items-center gap-1 float-right ml-2.5 mt-1 text-[11px] leading-none ${
                isOwn ? 'text-white/80' : 'text-stone-500 dark:text-stone-400'
              }`}
            >
              {message.editedAt && !message.deletedAt && <span>edited</span>}
              <span>{formatMessageTime(message.createdAt)}</span>
              {isOwn && <StatusTick message={message} />}
            </span>
          </div>
        )}

        {/* Desktop quick action trigger */}
        {canInteract && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenMenu(activeMenu ? null : message.id);
            }}
            aria-label="Message actions"
            className="opacity-0 group-hover:opacity-100 focus:opacity-100 min-w-[36px] min-h-[36px] rounded-full flex items-center justify-center text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 hover:bg-black/5 dark:hover:bg-white/10 transition-opacity shrink-0"
          >
            <MoreIcon className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Reaction chips */}
      {reactionGroups.length > 0 && (
        <div
          className={`flex flex-wrap gap-1 mt-1 ${
            isOwn ? 'justify-end pr-1' : 'justify-start pl-1'
          }`}
        >
          {reactionGroups.map((rg) => (
            <button
              key={rg.emoji}
              type="button"
              onClick={() => {
                navigator.vibrate?.(10);
                onToggleReaction(message.id, rg.emoji);
              }}
              aria-label={`Toggle ${rg.emoji} reaction`}
              className={`animate-pop-spring min-h-[28px] px-2 rounded-full text-xs flex items-center gap-1 border transition-colors ${
                rg.mine
                  ? 'bg-accent/20 border-accent/60 text-stone-900 dark:text-white'
                  : 'bg-surface-lightCard dark:bg-surface-elevated border-stone-200 dark:border-white/10'
              }`}
            >
              <span>{rg.emoji}</span>
              {rg.count > 1 && <span className="font-medium">{rg.count}</span>}
            </button>
          ))}
        </div>
      )}

      {/* Floating context menu + reaction picker */}
      {activeMenu && canInteract && (
        <>
          <div
            className="fixed inset-0 z-30"
            onClick={(e) => {
              e.stopPropagation();
              onOpenMenu(null);
            }}
          />
          <div
            ref={menuRef}
            onClick={(e) => e.stopPropagation()}
            style={
              menuPos
                ? { top: `${menuPos.top}px`, left: `${menuPos.left}px` }
                : { top: '-9999px', left: '-9999px', opacity: 0 }
            }
            className={`fixed z-40 rounded-2xl bg-surface-lightCard dark:bg-surface-elevated shadow-2xl border border-stone-200 dark:border-white/10 p-1.5 ${
              menuPos ? 'animate-pop-spring' : ''
            }`}
          >
          <div className="flex items-center gap-1 pb-1.5 mb-1 border-b border-stone-200/80 dark:border-white/10">
            {QUICK_REACTIONS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                onClick={() => {
                  navigator.vibrate?.(12);
                  onToggleReaction(message.id, emoji);
                  onOpenMenu(null);
                }}
                aria-label={`React with ${emoji}`}
                className="min-w-[40px] min-h-[40px] rounded-full hover:bg-black/5 dark:hover:bg-white/10 text-xl flex items-center justify-center transition-transform active:scale-110"
              >
                {emoji}
              </button>
            ))}
          </div>
          <div className="flex flex-col">
            <button
              type="button"
              onClick={() => {
                onReply(message);
                onOpenMenu(null);
              }}
              className="min-h-[42px] px-3 rounded-xl flex items-center gap-2.5 text-sm hover:bg-black/5 dark:hover:bg-white/5 text-left"
            >
              <ReplyIcon className="w-4 h-4 text-stone-500" />
              <span>Reply</span>
            </button>
            {(() => {
              let copyText = '';
              if (message.type === 'text') {
                copyText = message.body;
              } else if (message.type === 'media') {
                try {
                  const p = JSON.parse(message.body) as { caption?: string; url?: string };
                  copyText = p.caption || p.url || '';
                } catch {
                  copyText = '';
                }
              }
              if (!copyText.trim()) return null;
              return (
                <button
                  type="button"
                  onClick={() => {
                    onCopy?.(copyText);
                    onOpenMenu(null);
                  }}
                  className="min-h-[42px] px-3 rounded-xl flex items-center gap-2.5 text-sm hover:bg-black/5 dark:hover:bg-white/5 text-left"
                >
                  <CopyIcon className="w-4 h-4 text-stone-500" />
                  <span>Copy</span>
                </button>
              );
            })()}
            {onForward && (message.type === 'text' || message.type === 'media') && (
              <button
                type="button"
                onClick={() => {
                  onForward(message);
                  onOpenMenu(null);
                }}
                className="min-h-[42px] px-3 rounded-xl flex items-center gap-2.5 text-sm hover:bg-black/5 dark:hover:bg-white/5 text-left"
              >
                <SendIcon className="w-4 h-4 text-stone-500" />
                <span>Forward</span>
              </button>
            )}
            {isOwn && message.type === 'text' && (
              <button
                type="button"
                onClick={() => {
                  onEdit(message);
                  onOpenMenu(null);
                }}
                className="min-h-[42px] px-3 rounded-xl flex items-center gap-2.5 text-sm hover:bg-black/5 dark:hover:bg-white/5 text-left"
              >
                <EditIcon className="w-4 h-4 text-stone-500" />
                <span>Edit</span>
              </button>
            )}
            {isOwn && (
              <button
                type="button"
                onClick={() => {
                  onDelete(message);
                  onOpenMenu(null);
                }}
                className="min-h-[42px] px-3 rounded-xl flex items-center gap-2.5 text-sm text-red-500 hover:bg-red-500/10 text-left"
              >
                <TrashIcon className="w-4 h-4" />
                <span>Delete</span>
              </button>
            )}
          </div>
        </div>
        </>
      )}

      {message.localStatus === 'failed' && (
        <button
          type="button"
          onClick={() => onRetry(message)}
          className="mt-1 text-xs font-medium text-red-500 hover:underline min-h-[32px] px-2"
        >
          Failed to send · Tap to retry
        </button>
      )}
    </div>
  );
};

function StatusTick({ message }: { message: ChatMessage }) {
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
