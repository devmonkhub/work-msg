import { randomUUID } from 'node:crypto';

import type { EventPublisher } from '../../application/event-publisher.js';
import { errors } from '../../shared/errors/errors.js';
import type { MessageRepository } from './message.repository.js';
import type { MessageCursor, MessageKind, SendMessageCommand } from './message.types.js';

export class MessageService {
  constructor(
    private readonly messages: MessageRepository,
    private readonly events: EventPublisher,
    private readonly maxLength: number
  ) {}

  list(userId: string, conversationId: string, cursor: MessageCursor) {
    return this.messages.list(conversationId, userId, cursor);
  }

  search(userId: string, conversationId: string, query: string, limit: number, before?: number) {
    return this.messages.search(conversationId, userId, query, limit, before);
  }

  send(userId: string, command: SendMessageCommand, kind: MessageKind = 'text') {
    const result = this.persist(userId, command, kind);
    this.publishPersisted(result);
    return { ok: true as const, ...result };
  }

  persist(userId: string, command: SendMessageCommand, kind: MessageKind = 'text') {
    const body = command.body.trim();
    if (!body || body.length > this.maxLength) {
      throw errors.validation(`Сообщение должно содержать от 1 до ${this.maxLength} символов`);
    }

    const result = this.messages.append(
      userId,
      command.conversationId,
      command.clientMessageId,
      body,
      command.replyToMessageId,
      command.forwardedFromMessageId,
      kind
    );
    return result;
  }

  publishPersisted(result: ReturnType<MessageRepository['append']>): void {
    if (!result.deduplicated) this.events.messageCreated(result.message);
  }

  toggleReaction(userId: string, messageId: string, emoji: string) {
    const message = this.messages.toggleReaction(messageId, userId, emoji);
    this.events.messageChanged(message);
    return { message };
  }

  listPinned(userId: string, conversationId: string) {
    return this.messages.listPinned(conversationId, userId);
  }

  changeOwnMessage(userId: string, messageId: string, body: string | null) {
    const text = body?.trim() ?? null;
    if (text !== null && (!text || text.length > this.maxLength)) {
      throw errors.validation(`Сообщение должно содержать от 1 до ${this.maxLength} символов`);
    }
    const message = this.messages.changeOwnMessage(messageId, userId, text);
    this.events.messageChanged(message);
    return { message };
  }

  togglePin(userId: string, messageId: string) {
    const notices: ReturnType<MessageRepository['append']>[] = [];
    const message = this.messages.togglePin(messageId, userId, (pinned) => {
      notices.push(this.persist(userId, {
        conversationId: pinned.conversationId,
        clientMessageId: randomUUID(),
        body: '📌 Закреплено сообщение',
        replyToMessageId: pinned.id,
      }, 'pin'));
    });
    this.events.messageChanged(message);
    for (const notice of notices) this.publishPersisted(notice);
    return { message };
  }

  markRead(userId: string, conversationId: string, sequence: number) {
    const persistedSequence = this.messages.updateRead(conversationId, userId, sequence);
    this.events.readChanged(conversationId, userId, persistedSequence);
    return { conversationId, lastReadSequence: persistedSequence };
  }
}
