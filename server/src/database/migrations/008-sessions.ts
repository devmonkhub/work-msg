import type { Migration } from './migration.types.js';

export const sessionsMigration: Migration = {
  version: 8,
  name: 'sessions',
  sql: `
    CREATE TABLE user_sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX user_sessions_user_idx ON user_sessions(user_id);
    CREATE INDEX user_sessions_expiry_idx ON user_sessions(expires_at);
  `,
};
