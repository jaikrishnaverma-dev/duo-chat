export type MediaKind = 'image' | 'image-maybe' | 'video' | 'youtube' | 'link';

export interface ParsedSegment {
  type: 'text' | 'url';
  value: string;
  href?: string;
  mediaKind?: MediaKind;
  youtubeId?: string;
}

export interface LightboxItem {
  id: string;
  messageId: number;
  kind: 'image' | 'video';
  src: string;
  poster?: string;
  filename?: string;
}

const URL_REGEX =
  /(?:https?:\/\/[^\s<>"'`)\]]+|www\.[^\s<>"'`)\]]+|(?<![/@.\w-])(?:[a-z0-9-]+\.)+(?:com|in|org|net|io|ai|co|dev|app|edu|gov|me|xyz|info)(?::\d+)?(?:\/[^\s<>"'`)\]]*)?)/gi;
const IMAGE_EXT_REGEX = /\.(jpe?g|png|gif|webp|avif)(?:[?#].*)?$/i;
const VIDEO_EXT_REGEX = /\.(mp4|webm|mov)(?:[?#].*)?$/i;
const NON_IMAGE_DOC_EXT_REGEX =
  /\.(html?|php|aspx?|jsp|pdf|zip|tar|gz|rar|7z|txt|md|json|xml|csv|docx?|xlsx?|pptx?|mp3|wav|ogg|m4a|flac|aac)(?:[?#].*)?$/i;

export function extractYouTubeId(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.replace(/^www\./, '').toLowerCase();
    if (host === 'youtu.be') {
      const id = u.pathname.split('/').filter(Boolean)[0];
      return id && /^[A-Za-z0-9_-]{6,20}$/.test(id) ? id : null;
    }
    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
      if (u.pathname === '/watch') {
        const v = u.searchParams.get('v');
        return v && /^[A-Za-z0-9_-]{6,20}$/.test(v) ? v : null;
      }
      const parts = u.pathname.split('/').filter(Boolean);
      if ((parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live') && parts[1]) {
        return /^[A-Za-z0-9_-]{6,20}$/.test(parts[1]) ? parts[1] : null;
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function classifyUrl(rawUrl: string): { kind: MediaKind; youtubeId?: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { kind: 'link' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { kind: 'link' };
  }

  const ytId = extractYouTubeId(rawUrl);
  if (ytId) {
    return { kind: 'youtube', youtubeId: ytId };
  }

  if (IMAGE_EXT_REGEX.test(parsed.pathname + parsed.search)) {
    return { kind: 'image' };
  }

  if (VIDEO_EXT_REGEX.test(parsed.pathname + parsed.search)) {
    return { kind: 'video' };
  }

  // Extension-less URL (e.g., Unsplash, CDN image URLs without .jpg suffix):
  // Try <img> only for explicit http(s) URLs that aren't known web app/doc domains.
  const lastSegment = parsed.pathname.split('/').filter(Boolean).pop() || '';
  const hasKnownNonImageExt = NON_IMAGE_DOC_EXT_REGEX.test(parsed.pathname);
  const hasAnyExtension = /\.[a-z0-9]{1,8}$/i.test(lastSegment);
  const isKnownWebHost = /\b(apptiva\.in|google\.com|github\.com|chatgpt\.com|openai\.com)\b/i.test(
    parsed.hostname
  );
  if (!isKnownWebHost && !hasKnownNonImageExt && !hasAnyExtension && parsed.pathname !== '/') {
    return { kind: 'image-maybe' };
  }

  return { kind: 'link' };
}

export function normalizeUrlHref(rawUrl: string): string {
  return /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
}

export function parseMessageSegments(text: string): ParsedSegment[] {
  const segments: ParsedSegment[] = [];
  let lastIndex = 0;

  for (const match of text.matchAll(URL_REGEX)) {
    const idx = match.index ?? 0;
    let rawUrl = match[0];

    // Trim trailing punctuation commonly attached in prose
    while (/[.,!?;:]+$/.test(rawUrl)) {
      rawUrl = rawUrl.slice(0, -1);
    }
    if (!rawUrl) continue;

    if (idx > lastIndex) {
      segments.push({ type: 'text', value: text.slice(lastIndex, idx) });
    }

    const href = normalizeUrlHref(rawUrl);
    const hasExplicitScheme = /^https?:\/\//i.test(rawUrl);
    const classified = hasExplicitScheme ? classifyUrl(href) : { kind: 'link' as MediaKind };
    segments.push({
      type: 'url',
      value: rawUrl,
      href,
      mediaKind: classified.kind,
      youtubeId: classified.youtubeId,
    });

    lastIndex = idx + rawUrl.length;
  }

  if (lastIndex < text.length) {
    segments.push({ type: 'text', value: text.slice(lastIndex) });
  }

  return segments;
}
