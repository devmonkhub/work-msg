import type { MessageAttachmentDto, MessageDto, MessageReactionDto, MessageRow } from './message.types.js';

export function toMessageDto(row: MessageRow, reactions: MessageReactionDto[] = []): MessageDto {
  const {
    id,
    conversation_id: conversationId,
    sender_id: senderId,
    sender_display_name: senderDisplayName,
    sender_login: senderLogin,
    sender_avatar_color: senderAvatarColor,
    sender_status: senderStatus,
    client_message_id: clientMessageId,
    sequence,
    body,
    reply_to_message_id: replyToMessageId,
    reply_sequence: replySequence,
    reply_sender_display_name: replySenderDisplayName,
    reply_body: replyBody,
    forwarded_from_message_id: forwardedFromMessageId,
    forwarded_sender_display_name: forwardedSenderDisplayName,
    forwarded_body: forwardedBody,
    is_pinned: isPinned,
    created_at: createdAt,
  } = row;
  const replyTo = replyToMessageId && typeof replySequence === 'number' && typeof replySenderDisplayName === 'string' && typeof replyBody === 'string'
    ? { id: replyToMessageId, sequence: replySequence, senderDisplayName: replySenderDisplayName, body: replyBody }
    : null;
  const forwardAuthor = row.forward_author_snapshot ?? forwardedSenderDisplayName;
  const forwardText = row.forward_body_snapshot ?? forwardedBody;
  const forwardedFrom = !row.deleted_at && forwardedFromMessageId && typeof forwardAuthor === 'string' && typeof forwardText === 'string'
    ? { id: forwardedFromMessageId, senderDisplayName: forwardAuthor, body: forwardText }
    : null;
  const sender = {
    id: senderId,
    login: senderLogin ?? '',
    displayName: senderDisplayName,
    avatarColor: senderAvatarColor ?? '#607d8b',
    status: senderStatus ?? 'ACTIVE',
  };
  const attachments = row.deleted_at || !row.attachments_json ? [] : JSON.parse(row.attachments_json) as MessageAttachmentDto[];
  const attachment = attachments[0];
  return {
    id, conversationId, senderId, senderDisplayName, sender, clientMessageId, sequence,
    body: row.deleted_at ? 'Сообщение удалено' : body,
    replyTo: row.deleted_at ? null : replyTo, forwardedFrom,
    reactions: row.deleted_at ? [] : reactions, isPinned: Boolean(isPinned), createdAt,
    kind: row.kind, editedAt: row.edited_at, deletedAt: row.deleted_at,
    ...(attachment
      ? { attachment, attachments, attachmentHasCaption: Boolean(row.attachment_has_caption) }
      : {}),
  };
}
