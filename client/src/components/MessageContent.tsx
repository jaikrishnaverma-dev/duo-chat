import React, { useState } from 'react';
import { LightboxItem, parseMessageSegments } from '../lib/media';
import { ChatMessage, UploadMediaPayload } from '../lib/types';
import { ExternalLinkIcon } from './Icons';

interface MessageContentProps {
  message: ChatMessage;
  isOwn: boolean;
  isAiReply?: boolean;
  onOpenLightbox: (src: string) => void;
}

export function extractMessageMediaItems(messages: ChatMessage[]): LightboxItem[] {
  const items: LightboxItem[] = [];
  for (const msg of messages) {
    if (msg.deletedAt || msg.type === 'system') continue;
    if (msg.type === 'media') {
      try {
        const parsed = JSON.parse(msg.body) as UploadMediaPayload;
        if (parsed.kind === 'upload' && (parsed.mediaType === 'image' || parsed.mediaType === 'video')) {
          items.push({
            id: `${msg.id}-upload`,
            messageId: msg.id,
            kind: parsed.mediaType,
            src: parsed.url,
            poster: parsed.thumbUrl,
            filename: parsed.filename,
          });
        }
      } catch {
        // ignore malformed media JSON
      }
      continue;
    }

    const segs = parseMessageSegments(msg.body);
    segs.forEach((seg, idx) => {
      if (seg.type === 'url' && (seg.mediaKind === 'image' || seg.mediaKind === 'image-maybe')) {
        items.push({
          id: `${msg.id}-${idx}`,
          messageId: msg.id,
          kind: 'image',
          src: seg.value,
        });
      } else if (seg.type === 'url' && seg.mediaKind === 'video') {
        items.push({
          id: `${msg.id}-${idx}`,
          messageId: msg.id,
          kind: 'video',
          src: seg.value,
        });
      }
    });
  }
  return items;
}

export const MessageContent: React.FC<MessageContentProps> = ({
  message,
  isOwn,
  isAiReply = false,
  onOpenLightbox,
}) => {
  if (message.deletedAt) {
    return <span className="italic opacity-70 text-sm">This message was deleted</span>;
  }

  if (message.type === 'media') {
    let payload: UploadMediaPayload | null = null;
    try {
      payload = JSON.parse(message.body) as UploadMediaPayload;
    } catch {
      payload = null;
    }
    if (!payload || payload.kind !== 'upload') {
      return <span>{message.body}</span>;
    }

    if (payload.mediaType === 'image') {
      return (
        <div className="space-y-1.5">
          <InlineImage
            src={payload.thumbUrl || payload.url}
            fullSrc={payload.url}
            alt={payload.filename || 'Shared photo'}
            initialWidth={payload.width}
            initialHeight={payload.height}
            isOwn={isOwn}
            onOpen={() => onOpenLightbox(payload!.url)}
          />
          {payload.caption && (
            <p className="text-[15px] leading-snug">
              <LinkedText text={payload.caption} isOwn={isOwn} isAiReply={isAiReply} />
            </p>
          )}
        </div>
      );
    }

    if (payload.mediaType === 'video') {
      return (
        <div className="space-y-1.5">
          <InlineVideo
            src={payload.url}
            poster={payload.thumbUrl}
            onOpen={() => onOpenLightbox(payload!.url)}
          />
          {payload.caption && (
            <p className="text-[15px] leading-snug">
              <LinkedText text={payload.caption} isOwn={isOwn} isAiReply={isAiReply} />
            </p>
          )}
        </div>
      );
    }

    if (payload.mediaType === 'audio') {
      return (
        <div className="min-w-[210px] py-1">
          <audio
            controls
            preload="metadata"
            src={payload.url}
            className="w-full h-9"
          />
        </div>
      );
    }
  }

  const segments = parseMessageSegments(message.body);
  const hasOnlyText = segments.every((s) => s.type === 'text');
  if (hasOnlyText) {
    return <span>{message.body}</span>;
  }

  return (
    <div className="space-y-1.5">
      <div className="whitespace-pre-wrap break-words">
        {segments.map((seg, i) => {
          if (seg.type === 'text') {
            return <React.Fragment key={i}>{seg.value}</React.Fragment>;
          }
          if (seg.mediaKind === 'image' || seg.mediaKind === 'image-maybe') {
            return (
              <div key={i} className="my-1.5">
                <InlineImage
                  src={seg.value}
                  fullSrc={seg.value}
                  alt="Shared image"
                  isOwn={isOwn}
                  onOpen={() => onOpenLightbox(seg.value)}
                />
              </div>
            );
          }
          if (seg.mediaKind === 'video') {
            return (
              <div key={i} className="my-1.5">
                <InlineVideo src={seg.value} onOpen={() => onOpenLightbox(seg.value)} />
              </div>
            );
          }
          if (seg.mediaKind === 'youtube' && seg.youtubeId) {
            return (
              <div key={i} className="my-1.5">
                <YouTubeEmbed videoId={seg.youtubeId} url={seg.value} isOwn={isOwn} />
              </div>
            );
          }
          return (
            <PlainLink
              key={i}
              href={seg.href || seg.value}
              label={seg.value}
              isOwn={isOwn}
              isAiReply={isAiReply}
            />
          );
        })}
      </div>
    </div>
  );
};

function LinkedText({
  text,
  isOwn,
  isAiReply,
}: {
  text: string;
  isOwn: boolean;
  isAiReply?: boolean;
}) {
  const segs = parseMessageSegments(text);
  return (
    <>
      {segs.map((seg, i) =>
        seg.type === 'url' ? (
          <PlainLink
            key={i}
            href={seg.href || seg.value}
            label={seg.value}
            isOwn={isOwn}
            isAiReply={isAiReply}
          />
        ) : (
          <React.Fragment key={i}>{seg.value}</React.Fragment>
        )
      )}
    </>
  );
}

function PlainLink({
  href,
  label,
  isOwn,
  isAiReply = false,
}: {
  href: string;
  label?: string;
  isOwn: boolean;
  isAiReply?: boolean;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => e.stopPropagation()}
      className={`underline underline-offset-2 font-medium break-all ${
        isAiReply
          ? 'text-emerald-800 dark:text-emerald-200 decoration-emerald-600/70'
          : isOwn
            ? 'text-white decoration-white/75'
            : 'text-accent dark:text-violet-300 decoration-accent/60'
      }`}
    >
      {label || href}
    </a>
  );
}

function InlineImage({
  src,
  fullSrc,
  alt,
  initialWidth,
  initialHeight,
  isOwn,
  onOpen,
}: {
  src: string;
  fullSrc: string;
  alt: string;
  initialWidth?: number;
  initialHeight?: number;
  isOwn: boolean;
  onOpen: () => void;
}) {
  const [status, setStatus] = useState<'loading' | 'loaded' | 'error'>('loading');
  const [dims, setDims] = useState<{ w: number; h: number } | null>(
    initialWidth && initialHeight ? { w: initialWidth, h: initialHeight } : null
  );

  if (status === 'error') {
    return <PlainLink href={fullSrc} isOwn={isOwn} />;
  }

  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label="Open image in full screen"
      style={
        status === 'loading'
          ? { aspectRatio: dims ? `${dims.w} / ${dims.h}` : '4 / 3' }
          : undefined
      }
      className={`block relative max-w-[280px] rounded-xl overflow-hidden bg-black/10 dark:bg-black/25 focus:outline-none focus:ring-2 focus:ring-white/60 ${
        status === 'loading' ? 'w-[240px]' : 'w-auto'
      }`}
    >
      {status === 'loading' && (
        <div className="absolute inset-0 animate-pulse bg-stone-300/40 dark:bg-white/10" />
      )}
      <img
        src={src}
        alt={alt}
        loading="lazy"
        referrerPolicy="no-referrer"
        onLoad={(e) => {
          const img = e.currentTarget;
          if (img.naturalWidth && img.naturalHeight) {
            setDims({ w: img.naturalWidth, h: img.naturalHeight });
          }
          setStatus('loaded');
        }}
        onError={() => setStatus('error')}
        className={`block max-w-full max-h-[340px] w-auto h-auto object-contain transition-opacity duration-200 ${
          status === 'loaded' ? 'opacity-100' : 'opacity-0'
        }`}
      />
    </button>
  );
}

function InlineVideo({
  src,
  poster,
  onOpen,
}: {
  src: string;
  poster?: string;
  onOpen: () => void;
}) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <a
        href={src}
        target="_blank"
        rel="noopener noreferrer"
        className="underline break-all text-sm"
      >
        {src}
      </a>
    );
  }

  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label="Play video in full screen"
      className="block relative w-full min-w-[210px] max-w-[280px] aspect-video rounded-xl overflow-hidden bg-black group focus:outline-none focus:ring-2 focus:ring-white/60"
    >
      <video
        src={src}
        poster={poster}
        playsInline
        muted
        preload="metadata"
        onError={() => setFailed(true)}
        className="w-full h-full object-cover pointer-events-none"
      />
      <span className="absolute inset-0 flex items-center justify-center bg-black/25 group-hover:bg-black/35 transition-colors">
        <span className="w-12 h-12 rounded-full bg-black/65 text-white flex items-center justify-center backdrop-blur-sm">
          <svg className="w-5 h-5 translate-x-0.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M8 5v14l11-7z" />
          </svg>
        </span>
      </span>
    </button>
  );
}

function YouTubeEmbed({
  videoId,
  url,
  isOwn,
}: {
  videoId: string;
  url: string;
  isOwn: boolean;
}) {
  return (
    <div className="space-y-1 min-w-[220px] max-w-[300px]">
      <div className="relative w-full aspect-video rounded-xl overflow-hidden bg-black">
        <iframe
          src={`https://www.youtube-nocookie.com/embed/${videoId}`}
          title="YouTube video"
          loading="lazy"
          referrerPolicy="strict-origin-when-cross-origin"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
          allowFullScreen
          className="absolute inset-0 w-full h-full border-0"
        />
      </div>
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className={`inline-flex items-center gap-1 text-xs underline underline-offset-2 ${
          isOwn ? 'text-white/85' : 'text-stone-500 dark:text-stone-400'
        }`}
      >
        <span>YouTube</span>
        <ExternalLinkIcon className="w-3 h-3" />
      </a>
    </div>
  );
}
