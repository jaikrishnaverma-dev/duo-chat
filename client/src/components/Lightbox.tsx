import React, { useCallback, useEffect, useRef, useState } from 'react';
import { LightboxItem } from '../lib/media';
import { CloseIcon, DownloadIcon, ExternalLinkIcon } from './Icons';

interface LightboxProps {
  items: LightboxItem[];
  initialIndex: number;
  onClose: () => void;
}

export const Lightbox: React.FC<LightboxProps> = ({ items, initialIndex, onClose }) => {
  const [index, setIndex] = useState(initialIndex);
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragY, setDragY] = useState(0);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const itemsLenRef = useRef(items.length);
  itemsLenRef.current = items.length;

  const touchStateRef = useRef<{
    startX: number;
    startY: number;
    startDist: number;
    startScale: number;
    lastTap: number;
    panning: boolean;
    swipingDown: boolean;
    swipingHoriz: boolean;
  }>({
    startX: 0,
    startY: 0,
    startDist: 0,
    startScale: 1,
    lastTap: 0,
    panning: false,
    swipingDown: false,
    swipingHoriz: false,
  });

  const current = items[index];

  const handleClose = useCallback(() => {
    if (window.history.state?.duoLightbox) {
      window.history.back();
      return;
    }
    onCloseRef.current();
  }, []);

  // Support browser back-button & keyboard navigation without StrictMode/re-render auto-close
  useEffect(() => {
    if (!window.history.state?.duoLightbox) {
      window.history.pushState({ ...(window.history.state || {}), duoLightbox: true }, '');
    }

    const onPopState = () => {
      if (!window.history.state?.duoLightbox) {
        onCloseRef.current();
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleClose();
      } else if (e.key === 'ArrowLeft') {
        setIndex((i) => Math.max(0, i - 1));
        setScale(1);
        setOffset({ x: 0, y: 0 });
      } else if (e.key === 'ArrowRight') {
        setIndex((i) => Math.min(itemsLenRef.current - 1, i + 1));
        setScale(1);
        setOffset({ x: 0, y: 0 });
      }
    };

    window.addEventListener('popstate', onPopState);
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [handleClose]);

  if (!current) return null;

  const goTo = (nextIdx: number) => {
    if (nextIdx < 0 || nextIdx >= items.length) return;
    setIndex(nextIdx);
    setScale(1);
    setOffset({ x: 0, y: 0 });
    setDragY(0);
  };

  const getTouchDist = (touches: React.TouchList) => {
    const dx = touches[0].clientX - touches[1].clientX;
    const dy = touches[0].clientY - touches[1].clientY;
    return Math.hypot(dx, dy);
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      touchStateRef.current.startDist = getTouchDist(e.touches);
      touchStateRef.current.startScale = scale;
      return;
    }
    if (e.touches.length === 1) {
      const now = Date.now();
      if (current.kind === 'image' && now - touchStateRef.current.lastTap < 280) {
        if (scale > 1) {
          setScale(1);
          setOffset({ x: 0, y: 0 });
        } else {
          setScale(2.4);
        }
        touchStateRef.current.lastTap = 0;
        return;
      }
      touchStateRef.current.lastTap = now;
      touchStateRef.current.startX = e.touches[0].clientX;
      touchStateRef.current.startY = e.touches[0].clientY;
      touchStateRef.current.panning = scale > 1;
      touchStateRef.current.swipingDown = false;
      touchStateRef.current.swipingHoriz = false;
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2 && current.kind === 'image') {
      const dist = getTouchDist(e.touches);
      const nextScale = Math.min(
        4,
        Math.max(1, touchStateRef.current.startScale * (dist / touchStateRef.current.startDist))
      );
      setScale(nextScale);
      if (nextScale <= 1.02) {
        setOffset({ x: 0, y: 0 });
      }
      return;
    }

    if (e.touches.length === 1) {
      const dx = e.touches[0].clientX - touchStateRef.current.startX;
      const dy = e.touches[0].clientY - touchStateRef.current.startY;

      if (scale > 1 && touchStateRef.current.panning) {
        setOffset({ x: dx, y: dy });
        return;
      }

      if (!touchStateRef.current.swipingDown && !touchStateRef.current.swipingHoriz) {
        if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) {
          touchStateRef.current.swipingDown = true;
        } else if (Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy)) {
          touchStateRef.current.swipingHoriz = true;
        }
      }

      if (touchStateRef.current.swipingDown && dy > 0) {
        setDragY(dy);
      }
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (touchStateRef.current.swipingDown) {
      if (dragY > 110) {
        handleClose();
      } else {
        setDragY(0);
      }
      touchStateRef.current.swipingDown = false;
      return;
    }

    if (touchStateRef.current.swipingHoriz && e.changedTouches[0]) {
      const dx = e.changedTouches[0].clientX - touchStateRef.current.startX;
      if (dx < -55 && index < items.length - 1) {
        goTo(index + 1);
      } else if (dx > 55 && index > 0) {
        goTo(index - 1);
      }
      touchStateRef.current.swipingHoriz = false;
    }
  };

  const bgOpacity = Math.max(0.35, 1 - dragY / 320);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Media lightbox"
      className="fixed inset-0 z-50 flex flex-col select-none touch-none"
      style={{ backgroundColor: `rgba(0, 0, 0, ${bgOpacity})` }}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
    >
      {/* Top Bar */}
      <div className="safe-top flex items-center justify-between px-3 py-2 text-white z-10">
        <button
          type="button"
          onClick={handleClose}
          aria-label="Close lightbox"
          className="min-w-[44px] min-h-[44px] rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center"
        >
          <CloseIcon />
        </button>

        <span className="text-xs font-medium text-white/80">
          {items.length > 1 ? `${index + 1} / ${items.length}` : ''}
        </span>

        <div className="flex items-center gap-1.5">
          <a
            href={current.src}
            download={current.filename || true}
            aria-label="Download media"
            className="min-w-[44px] min-h-[44px] rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center"
          >
            <DownloadIcon />
          </a>
          <a
            href={current.src}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Open original media in new tab"
            className="min-w-[44px] min-h-[44px] rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center"
          >
            <ExternalLinkIcon className="w-5 h-5" />
          </a>
        </div>
      </div>

      {/* Media Stage */}
      <div
        className="flex-1 flex items-center justify-center overflow-hidden p-3 transition-transform duration-150 ease-out"
        style={{ transform: `translateY(${dragY}px)` }}
        onClick={(e) => {
          if (e.target === e.currentTarget && scale <= 1) {
            handleClose();
          }
        }}
      >
        {current.kind === 'image' ? (
          <img
            src={current.src}
            alt={current.filename || 'Full-screen image'}
            referrerPolicy="no-referrer"
            onDoubleClick={() => {
              if (scale > 1) {
                setScale(1);
                setOffset({ x: 0, y: 0 });
              } else {
                setScale(2.2);
              }
            }}
            className="max-w-full max-h-full object-contain transition-transform duration-150 ease-out"
            style={{
              transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
            }}
          />
        ) : (
          <video
            src={current.src}
            poster={current.poster}
            controls
            autoPlay
            playsInline
            className="max-w-full max-h-full rounded-lg"
          />
        )}
      </div>

      {/* Desktop Prev / Next controls */}
      {items.length > 1 && (
        <div className="hidden sm:flex items-center justify-between px-4 pb-6 pointer-events-none">
          <button
            type="button"
            disabled={index === 0}
            onClick={() => goTo(index - 1)}
            aria-label="Previous media"
            className="pointer-events-auto min-w-[44px] min-h-[44px] rounded-full bg-white/15 hover:bg-white/25 disabled:opacity-30 text-white flex items-center justify-center"
          >
            &lsaquo;
          </button>
          <button
            type="button"
            disabled={index === items.length - 1}
            onClick={() => goTo(index + 1)}
            aria-label="Next media"
            className="pointer-events-auto min-w-[44px] min-h-[44px] rounded-full bg-white/15 hover:bg-white/25 disabled:opacity-30 text-white flex items-center justify-center"
          >
            &rsaquo;
          </button>
        </div>
      )}
    </div>
  );
};
