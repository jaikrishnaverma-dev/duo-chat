import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyUrl, extractYouTubeId, parseMessageSegments } from '../src/lib/media.ts';

test('Media auto-detect classifies image, video, YouTube, extension-less, and plain links', () => {
  assert.equal(classifyUrl('https://example.com/photo.jpg').kind, 'image');
  assert.equal(classifyUrl('https://example.com/pic.webp?w=800').kind, 'image');
  assert.equal(classifyUrl('https://example.com/clip.mp4').kind, 'video');
  assert.equal(classifyUrl('https://example.com/clip.MOV').kind, 'video');

  const yt1 = classifyUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(yt1.kind, 'youtube');
  assert.equal(yt1.youtubeId, 'dQw4w9WgXcQ');

  const yt2 = classifyUrl('https://youtu.be/dQw4w9WgXcQ?t=42');
  assert.equal(yt2.kind, 'youtube');
  assert.equal(yt2.youtubeId, 'dQw4w9WgXcQ');

  assert.equal(extractYouTubeId('https://youtube.com/shorts/abcDEF12345'), 'abcDEF12345');

  // Extension-less URL -> image-maybe (tries <img> and falls back on onerror)
  assert.equal(classifyUrl('https://images.unsplash.com/photo-1234567890').kind, 'image-maybe');

  // Root URL or html doc -> link
  assert.equal(classifyUrl('https://example.com/').kind, 'link');
  assert.equal(classifyUrl('https://example.com/article.html').kind, 'link');

  const segs = parseMessageSegments('Look at https://example.com/a.png! So cool');
  assert.equal(segs.length, 3);
  assert.equal(segs[1].mediaKind, 'image');
  assert.equal(segs[1].value, 'https://example.com/a.png');
});
