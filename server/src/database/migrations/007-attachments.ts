import type { Migration } from './migration.types.js';

export const attachmentsMigration: Migration = {
  version: 7,
  name: 'attachments',
  sql: `
    CREATE TABLE message_attachments (
      message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      storage_key TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      size INTEGER NOT NULL,
      content_type TEXT NOT NULL,
      digest TEXT NOT NULL
    );
  `,
};
