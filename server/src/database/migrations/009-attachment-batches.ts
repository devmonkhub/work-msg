import type { Migration } from './migration.types.js';

export const attachmentBatchesMigration: Migration = {
  version: 9,
  name: 'attachment_batches',
  sql: `
    ALTER TABLE messages ADD COLUMN attachment_has_caption INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE message_attachments RENAME TO single_message_attachments;
    CREATE TABLE message_attachments (
      message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      storage_key TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      size INTEGER NOT NULL,
      content_type TEXT NOT NULL,
      digest TEXT NOT NULL,
      position INTEGER NOT NULL,
      PRIMARY KEY (message_id, position)
    );
    INSERT INTO message_attachments (message_id, storage_key, name, size, content_type, digest, position)
      SELECT message_id, storage_key, name, size, content_type, digest, 0 FROM single_message_attachments;
    DROP TABLE single_message_attachments;
  `,
};
