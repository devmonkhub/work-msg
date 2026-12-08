import type { Message } from '@/types/messenger';

export const MESSAGE_WINDOW_LIMIT = 500;

export function mergeMessages(current: Message[], incoming: Message[]): Message[] {
  const byId = new Map<string, Message>();
  const byClientId = new Map<string, string>();

  for (const message of [...current, ...incoming]) {
    const key = `${message.senderId}:${message.clientMessageId}`;
    const previousId = byClientId.get(key);
    if (previousId && previousId !== message.id) byId.delete(previousId);
    byId.set(message.id, message);
    byClientId.set(key, message.id);
  }

  return [...byId.values()].sort((left, right) => left.sequence - right.sequence);
}

export function limitMessageWindow(
  messages: Message[],
  keep: 'oldest' | 'newest',
  limit = MESSAGE_WINDOW_LIMIT
): { messages: Message[]; trimmed: boolean } {
  if (messages.length <= limit) return { messages, trimmed: false };
  return {
    messages: keep === 'oldest' ? messages.slice(0, limit) : messages.slice(-limit),
    trimmed: true,
  };
}

type RecoverMessagePagesOptions = {
  after: number;
  limit: number;
  isCurrent: () => boolean;
  loadPage: (after: number, limit: number) => Promise<Message[]>;
  acceptPage: (messages: Message[], recoveredThrough: number) => void;
};

export async function recoverMessagePages({
  after,
  limit,
  isCurrent,
  loadPage,
  acceptPage,
}: RecoverMessagePagesOptions): Promise<{ recoveredThrough: number; completed: boolean }> {
  let recoveredThrough = after;
  while (isCurrent()) {
    const page = await loadPage(recoveredThrough, limit);
    if (!isCurrent()) return { recoveredThrough, completed: false };
    const pageEnd = page.at(-1)?.sequence;
    if (pageEnd !== undefined) recoveredThrough = pageEnd;
    acceptPage(page, recoveredThrough);
    if (page.length < limit) return { recoveredThrough, completed: true };
  }
  return { recoveredThrough, completed: false };
}

type RetryTaskOptions = {
  attempts: number;
  isActive: () => boolean;
  task: () => Promise<boolean>;
  wait: (delayMs: number) => Promise<void>;
  delayMs?: (attempt: number) => number;
};

export async function retryTask({
  attempts,
  isActive,
  task,
  wait,
  delayMs = (attempt) => 500 * (2 ** attempt),
}: RetryTaskOptions): Promise<boolean> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (!isActive()) return false;
    if (await task()) return true;
    if (attempt < attempts - 1 && isActive()) await wait(delayMs(attempt));
  }
  return false;
}
