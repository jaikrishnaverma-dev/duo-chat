import test from 'node:test';
import assert from 'node:assert/strict';
import { formatSharedText } from '../src/lib/shareTarget.js';

test('formatSharedText combines text and non-duplicate URLs cleanly', () => {
  assert.equal(
    formatSharedText({ title: 'Article', text: 'Check this out', url: 'https://example.com' }),
    'Check this out\nhttps://example.com'
  );

  // Avoid appending URL twice if WhatsApp/Android already embedded it in text
  assert.equal(
    formatSharedText({
      title: 'Link',
      text: 'Look at https://example.com/photo.jpg',
      url: 'https://example.com/photo.jpg',
    }),
    'Look at https://example.com/photo.jpg'
  );

  // Fall back to title if only title + url are passed
  assert.equal(
    formatSharedText({ title: 'Cool Video', url: 'https://youtu.be/abc' }),
    'Cool Video\nhttps://youtu.be/abc'
  );
});
