import type { Migration } from './migration.types.js';

export const messageLifecycleMigration: Migration = {
  version: 6,
  name: 'message_lifecycle',
  sql: `
    ALTER TABLE messages ADD COLUMN kind TEXT NOT NULL DEFAULT 'text'
      CHECK (kind IN ('text', 'call', 'pin', 'member-added', 'member-removed', 'owner-changed'));
    ALTER TABLE messages ADD COLUMN edited_at TEXT;
    ALTER TABLE messages ADD COLUMN deleted_at TEXT;
    ALTER TABLE messages ADD COLUMN original_command_body_hash TEXT;
    ALTER TABLE messages ADD COLUMN forward_author_snapshot TEXT;
    ALTER TABLE messages ADD COLUMN forward_body_snapshot TEXT;
    UPDATE messages SET kind = 'call' WHERE client_message_id LIKE 'call-summary:%';
    UPDATE messages AS notice SET kind = 'pin'
      WHERE notice.body = '📌 Закреплено сообщение'
        AND EXISTS (
          SELECT 1 FROM conversation_pins pin
          WHERE pin.conversation_id = notice.conversation_id
            AND pin.message_id = notice.reply_to_message_id
            AND pin.pinned_by_id = notice.sender_id
            AND pin.pinned_at <= notice.created_at
        );
  `,
};
