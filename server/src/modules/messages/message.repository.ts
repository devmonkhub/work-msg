import { createHash, randomUUID } from 'node:crypto';

import type { SqliteDatabase } from '../../database/database.types.js';
import { errors } from '../../shared/errors/errors.js';
import type { ConversationRepository } from '../conversations/conversation.repository.js';
import { toMessageDto } from './message.mapper.js';
import type { MessageCursor, MessageDto, MessageKind, MessageReactionDto, MessageReactionRow, MessageRow } from './message.types.js';

const messageSelect = `
  SELECT
    m.*,
    (SELECT json_group_array(json_object('id', storage_key, 'name', name, 'size', size, 'contentType', content_type))
     FROM (SELECT storage_key, name, size, content_type FROM message_attachments
           WHERE message_id = m.id ORDER BY position)) AS attachments_json,
    u.display_name AS sender_display_name,
    u.login AS sender_login,
    u.avatar_color AS sender_avatar_color,
    u.status AS sender_status,
    reply.sequence AS reply_sequence,
    reply_user.display_name AS reply_sender_display_name,
    CASE WHEN reply.deleted_at IS NOT NULL THEN 'Сообщение удалено' ELSE reply.body END AS reply_body,
    forwarded_user.display_name AS forwarded_sender_display_name,
    forwarded.body AS forwarded_body,
    EXISTS(
      SELECT 1 FROM conversation_pins pin
      WHERE pin.conversation_id = m.conversation_id AND pin.message_id = m.id
    ) AS is_pinned
  FROM messages m
  JOIN users u ON u.id = m.sender_id
  LEFT JOIN messages reply ON reply.id = m.reply_to_message_id
  LEFT JOIN users reply_user ON reply_user.id = reply.sender_id
  LEFT JOIN messages forwarded ON forwarded.id = m.forwarded_from_message_id
  LEFT JOIN users forwarded_user ON forwarded_user.id = forwarded.sender_id
`;

const hashBody = (body: string) => createHash('sha256').update(body).digest('hex');

export class MessageRepository {
  constructor(
    private readonly database: SqliteDatabase,
    private readonly conversations: ConversationRepository
  ) {}

  append(
    senderId: string,
    conversationId: string,
    clientMessageId: string,
    body: string,
    replyToMessageId?: string,
    forwardedFromMessageId?: string,
    kind: MessageKind = 'text',
    attachmentCommand = false
  ): { message: MessageDto; deduplicated: boolean } {
    const { member } = this.conversations.requireMember(conversationId, senderId);

    const existing = this.database
      .prepare(`${messageSelect} WHERE m.sender_id = ? AND m.client_message_id = ?`)
      .get(senderId, clientMessageId) as MessageRow | undefined;
    if (existing) {
      if (existing.conversation_id !== conversationId || existing.kind !== kind
        || (existing.attachments_json !== '[]') !== attachmentCommand
        || (existing.original_command_body_hash ?? hashBody(existing.body)) !== hashBody(body)
        || existing.reply_to_message_id !== (replyToMessageId ?? null)
        || existing.forwarded_from_message_id !== (forwardedFromMessageId ?? null)) {
        throw errors.conflict('Этот идентификатор уже использован для другой команды отправки');
      }
      return { message: this.requireVisibleById(existing.id, senderId), deduplicated: true };
    }

    if (replyToMessageId) {
      const replyTarget = this.database
        .prepare('SELECT id FROM messages WHERE id = ? AND conversation_id = ? AND sequence >= ?')
        .get(replyToMessageId, conversationId, member.visible_from_sequence);
      if (!replyTarget) throw errors.validation('Сообщение для ответа не найдено в этой беседе');
    }

    const source = forwardedFromMessageId ? this.findVisibleById(forwardedFromMessageId, senderId) : null;
    if (forwardedFromMessageId && (!source || source.deletedAt || source.attachment || source.kind !== 'text')) {
      throw errors.validation('Пересылаемое сообщение недоступно');
    }

    const appendMessage = this.database.transaction(() => {
      const now = new Date().toISOString();
      const allocated = this.database
        .prepare(`
          UPDATE conversations
          SET next_message_sequence = next_message_sequence + 1, updated_at = ?
          WHERE id = ? AND status = 'ACTIVE'
          RETURNING next_message_sequence - 1 AS sequence
        `)
        .get(now, conversationId) as { sequence: number } | undefined;
      if (!allocated) throw errors.conflict('Беседа удалена');

      const id = randomUUID();
      this.database
        .prepare(`
          INSERT INTO messages(
            id, conversation_id, sender_id, client_message_id, sequence, body,
            reply_to_message_id, forwarded_from_message_id, created_at, kind,
            original_command_body_hash, forward_author_snapshot, forward_body_snapshot
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          id,
          conversationId,
          senderId,
          clientMessageId,
          allocated.sequence,
          source?.body ?? body,
          replyToMessageId ?? null,
          forwardedFromMessageId ?? null,
          now,
          kind,
          source ? hashBody(body) : null,
          source?.senderDisplayName ?? null,
          source?.body ?? null
        );

      return { message: this.requireVisibleById(id, senderId), deduplicated: false };
    });

    return appendMessage();
  }

  list(conversationId: string, userId: string, cursor: MessageCursor): MessageDto[] {
    const { member } = this.conversations.requireMember(conversationId, userId);
    const clauses = ['m.conversation_id = ?', 'm.sequence >= ?'];
    const parameters: Array<string | number> = [conversationId, member.visible_from_sequence];

    if (cursor.before !== undefined) {
      clauses.push('m.sequence < ?');
      parameters.push(cursor.before);
    }
    if (cursor.after !== undefined) {
      clauses.push('m.sequence > ?');
      parameters.push(cursor.after);
    }
    parameters.push(cursor.limit);

    const direction = cursor.after === undefined ? 'DESC' : 'ASC';
    const rows = this.database
      .prepare(`
        ${messageSelect}
        WHERE ${clauses.join(' AND ')}
        ORDER BY m.sequence ${direction}
        LIMIT ?
      `)
      .all(...parameters) as MessageRow[];
    const reactions = this.reactionsByMessage(rows.map(({ id }) => id));
    const messages = rows.map((row) => this.toViewerMessage(row, userId, member.visible_from_sequence, reactions.get(row.id) ?? []));
    return cursor.after === undefined ? messages.reverse() : messages;
  }

  search(conversationId: string, userId: string, query: string, limit: number, before?: number): MessageDto[] {
    const { member } = this.conversations.requireMember(conversationId, userId);
    const rows = this.database
      .prepare(`
        ${messageSelect}
        WHERE m.conversation_id = ?
          AND m.sequence >= ?
          AND m.sequence < ?
          AND m.deleted_at IS NULL AND instr(fold_search_text(m.body), fold_search_text(?)) > 0
        ORDER BY m.sequence DESC
        LIMIT ?
      `)
      .all(conversationId, member.visible_from_sequence, before ?? Number.MAX_SAFE_INTEGER, query, limit) as MessageRow[];
    const reactions = this.reactionsByMessage(rows.map(({ id }) => id));
    return rows.map((row) => this.toViewerMessage(row, userId, member.visible_from_sequence, reactions.get(row.id) ?? []));
  }

  listPinned(conversationId: string, userId: string): MessageDto[] {
    const { member } = this.conversations.requireMember(conversationId, userId);
    const rows = this.database
      .prepare(`
        ${messageSelect}
        JOIN conversation_pins selected_pin
          ON selected_pin.conversation_id = m.conversation_id AND selected_pin.message_id = m.id
        WHERE m.conversation_id = ? AND m.sequence >= ?
        ORDER BY selected_pin.pinned_at DESC
      `)
      .all(conversationId, member.visible_from_sequence) as MessageRow[];
    const reactions = this.reactionsByMessage(rows.map(({ id }) => id));
    return rows.map((row) => this.toViewerMessage(row, userId, member.visible_from_sequence, reactions.get(row.id) ?? []));
  }

  findVisibleById(messageId: string, userId: string): MessageDto | null {
    const row = this.database
      .prepare(`${messageSelect} WHERE m.id = ?`)
      .get(messageId) as MessageRow | undefined;
    if (!row) return null;
    const member = this.conversations.findActiveMember(row.conversation_id, userId);
    if (!member || row.sequence < member.visible_from_sequence || this.conversations.findRow(row.conversation_id)?.status !== 'ACTIVE') return null;
    return this.toViewerMessage(
      row,
      userId,
      member.visible_from_sequence,
      this.reactionsByMessage([row.id]).get(row.id) ?? []
    );
  }

  findVisibleForViewers(
    messageId: string,
    viewers: Array<{ userId: string; visibleFromSequence: number }>
  ): Map<string, MessageDto> {
    const result = new Map<string, MessageDto>();
    if (viewers.length === 0) return result;

    const row = this.database
      .prepare(`${messageSelect} WHERE m.id = ?`)
      .get(messageId) as MessageRow | undefined;
    if (!row) return result;

    const eligibleViewers = viewers.filter(({ visibleFromSequence }) => row.sequence >= visibleFromSequence);
    if (eligibleViewers.length === 0) return result;

    const reactions = this.reactionsByMessage([row.id]).get(row.id) ?? [];
    let forwardViewerIds = new Set<string>();
    if (row.forwarded_from_message_id && row.forward_author_snapshot === null) {
      const placeholders = eligibleViewers.map(() => '?').join(', ');
      const rows = this.database
        .prepare(`
          SELECT cm.user_id
          FROM messages source
          JOIN conversation_members cm
            ON cm.conversation_id = source.conversation_id
            AND cm.left_at IS NULL
            AND source.sequence >= cm.visible_from_sequence
          JOIN conversations c ON c.id = source.conversation_id AND c.status = 'ACTIVE'
          WHERE source.id = ? AND source.deleted_at IS NULL AND cm.user_id IN (${placeholders})
        `)
        .all(row.forwarded_from_message_id, ...eligibleViewers.map(({ userId }) => userId)) as Array<{ user_id: string }>;
      forwardViewerIds = new Set(rows.map(({ user_id }) => user_id));
    }

    for (const { userId, visibleFromSequence } of eligibleViewers) {
      const message = toMessageDto(row, reactions);
      if (message.replyTo && message.replyTo.sequence < visibleFromSequence) message.replyTo = null;
      if (message.forwardedFrom && row.forward_author_snapshot === null && !forwardViewerIds.has(userId)) message.forwardedFrom = null;
      result.set(userId, message);
    }
    return result;
  }

  changeOwnMessage(messageId: string, userId: string, body: string | null): MessageDto {
    return this.conversations.inTransaction(() => {
      const current = this.requireVisibleById(messageId, userId);
      if (current.senderId !== userId || current.kind !== 'text') throw errors.forbidden();
      if (current.deletedAt) {
        if (body === null) return current;
        throw errors.conflict('Сообщение уже удалено');
      }
      const now = new Date().toISOString();
      if (body === null) {
        this.database.prepare(`
          UPDATE messages SET deleted_at = ?, original_command_body_hash = COALESCE(original_command_body_hash, ?),
            body = 'Сообщение удалено', forward_author_snapshot = NULL, forward_body_snapshot = NULL WHERE id = ?
        `).run(now, hashBody(current.body), messageId);
        this.database.prepare('DELETE FROM conversation_pins WHERE message_id = ?').run(messageId);
        this.database.prepare('DELETE FROM message_reactions WHERE message_id = ?').run(messageId);
      } else {
        const forwarded = this.database.prepare('SELECT forwarded_from_message_id FROM messages WHERE id = ? AND forwarded_from_message_id IS NOT NULL').get(messageId);
        if (forwarded || current.attachment) throw errors.conflict('Это сообщение нельзя редактировать');
        if (current.body === body) return current;
        this.database.prepare(`
          UPDATE messages SET edited_at = ?, original_command_body_hash = COALESCE(original_command_body_hash, ?), body = ? WHERE id = ?
        `).run(now, hashBody(current.body), body, messageId);
      }
      return this.requireVisibleById(messageId, userId);
    });
  }

  togglePin(messageId: string, userId: string, onPinned: (message: MessageDto) => void): MessageDto {
    const toggle = this.database.transaction(() => {
      const message = this.database
        .prepare('SELECT conversation_id, sequence FROM messages WHERE id = ? AND deleted_at IS NULL')
        .get(messageId) as { conversation_id: string; sequence: number } | undefined;
      if (!message) throw errors.notFound('Сообщение не найдено');
      const { member } = this.conversations.requireMember(message.conversation_id, userId);
      if (message.sequence < member.visible_from_sequence) throw errors.notFound('Сообщение не найдено');

      const existing = this.database
        .prepare('SELECT 1 FROM conversation_pins WHERE conversation_id = ? AND message_id = ?')
        .get(message.conversation_id, messageId);
      if (existing) {
        this.database
          .prepare('DELETE FROM conversation_pins WHERE conversation_id = ? AND message_id = ?')
          .run(message.conversation_id, messageId);
      } else {
        this.database
          .prepare('INSERT INTO conversation_pins(conversation_id, message_id, pinned_by_id, pinned_at) VALUES (?, ?, ?, ?)')
          .run(message.conversation_id, messageId, userId, new Date().toISOString());
      }
      const updated = this.requireVisibleById(messageId, userId);
      if (updated.isPinned) onPinned(updated);
      return updated;
    });
    return toggle();
  }

  toggleReaction(messageId: string, userId: string, emoji: string): MessageDto {
    const toggle = this.database.transaction(() => {
      const message = this.database
        .prepare('SELECT conversation_id, sequence FROM messages WHERE id = ? AND deleted_at IS NULL')
        .get(messageId) as { conversation_id: string; sequence: number } | undefined;
      if (!message) throw errors.notFound('Сообщение не найдено');

      const { member } = this.conversations.requireMember(message.conversation_id, userId);
      if (message.sequence < member.visible_from_sequence) throw errors.notFound('Сообщение не найдено');

      const existing = this.database
        .prepare('SELECT 1 FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?')
        .get(messageId, userId, emoji);
      if (existing) {
        this.database
          .prepare('DELETE FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?')
          .run(messageId, userId, emoji);
      } else {
        this.database
          .prepare('INSERT INTO message_reactions(message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)')
          .run(messageId, userId, emoji, new Date().toISOString());
      }

      return this.requireVisibleById(messageId, userId);
    });

    return toggle();
  }

  private requireVisibleById(messageId: string, userId: string): MessageDto {
    const message = this.findVisibleById(messageId, userId);
    if (!message) throw errors.notFound('Сообщение не найдено');
    return message;
  }

  private toViewerMessage(
    row: MessageRow,
    userId: string,
    visibleFromSequence: number,
    reactions: MessageReactionDto[]
  ): MessageDto {
    const message = toMessageDto(row, reactions);
    if (message.replyTo && message.replyTo.sequence < visibleFromSequence) message.replyTo = null;
    if (message.forwardedFrom && row.forward_author_snapshot === null && !this.canViewMessage(userId, message.forwardedFrom.id)) message.forwardedFrom = null;
    return message;
  }

  private canViewMessage(userId: string, messageId: string): boolean {
    return Boolean(this.database
      .prepare(`
        SELECT 1
        FROM messages m
        JOIN conversation_members cm
          ON cm.conversation_id = m.conversation_id
          AND cm.user_id = ?
          AND cm.left_at IS NULL
          AND m.sequence >= cm.visible_from_sequence
        JOIN conversations c ON c.id = m.conversation_id AND c.status = 'ACTIVE'
        WHERE m.id = ? AND m.deleted_at IS NULL
      `)
      .get(userId, messageId));
  }

  private reactionsByMessage(messageIds: string[]): Map<string, MessageReactionDto[]> {
    const result = new Map<string, MessageReactionDto[]>();
    if (messageIds.length === 0) return result;

    const placeholders = messageIds.map(() => '?').join(', ');
    const rows = this.database
      .prepare(`
        SELECT message_id, user_id, emoji
        FROM message_reactions
        WHERE message_id IN (${placeholders})
        ORDER BY created_at ASC
      `)
      .all(...messageIds) as MessageReactionRow[];

    for (const row of rows) {
      const messageReactions = result.get(row.message_id) ?? [];
      const reaction = messageReactions.find(({ emoji }) => emoji === row.emoji);
      if (reaction) {
        reaction.count += 1;
        reaction.userIds.push(row.user_id);
      } else {
        messageReactions.push({ emoji: row.emoji, count: 1, userIds: [row.user_id] });
        result.set(row.message_id, messageReactions);
      }
    }
    return result;
  }

  updateRead(conversationId: string, userId: string, requestedSequence: number): number {
    const { conversation, member } = this.conversations.requireMember(conversationId, userId);
    const lastSequence = conversation.next_message_sequence - 1;
    if (requestedSequence > lastSequence) throw errors.validation('Read cursor больше последнего сообщения');

    const nextSequence = Math.max(member.last_read_sequence, requestedSequence);
    this.database
      .prepare('UPDATE conversation_members SET last_read_sequence = ? WHERE id = ?')
      .run(nextSequence, member.id);
    return nextSequence;
  }

  count(senderId?: string, clientMessageId?: string): number {
    if (senderId && clientMessageId) {
      const result = this.database
        .prepare('SELECT COUNT(*) AS count FROM messages WHERE sender_id = ? AND client_message_id = ?')
        .get(senderId, clientMessageId) as { count: number };
      return result.count;
    }

    const result = this.database.prepare('SELECT COUNT(*) AS count FROM messages').get() as { count: number };
    return result.count;
  }
}
