export interface QueuedOutgoingMessage {
  clientId: string;
  body: string;
  type: 'text' | 'media';
  replyTo: number | null;
  createdAt: string;
}

const queueKey = (slug: string) => `duo_queue_${slug}`;
const draftKey = (slug: string) => `duo_draft_${slug}`;

export function loadDraft(slug: string): string {
  try {
    return localStorage.getItem(draftKey(slug)) || '';
  } catch {
    return '';
  }
}

export function saveDraft(slug: string, text: string): void {
  try {
    if (text) {
      localStorage.setItem(draftKey(slug), text);
    } else {
      localStorage.removeItem(draftKey(slug));
    }
  } catch {
    // ignore storage quota errors
  }
}

export function loadOfflineQueue(slug: string): QueuedOutgoingMessage[] {
  try {
    const raw = localStorage.getItem(queueKey(slug));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveOfflineQueue(slug: string, items: QueuedOutgoingMessage[]): void {
  try {
    if (items.length === 0) {
      localStorage.removeItem(queueKey(slug));
    } else {
      localStorage.setItem(queueKey(slug), JSON.stringify(items));
    }
  } catch {
    // ignore
  }
}

export function enqueueOfflineMessage(slug: string, item: QueuedOutgoingMessage): void {
  const existing = loadOfflineQueue(slug);
  if (existing.some((m) => m.clientId === item.clientId)) return;
  saveOfflineQueue(slug, [...existing, item]);
}

export function dequeueOfflineMessage(slug: string, clientId: string): void {
  const existing = loadOfflineQueue(slug);
  saveOfflineQueue(
    slug,
    existing.filter((m) => m.clientId !== clientId)
  );
}
