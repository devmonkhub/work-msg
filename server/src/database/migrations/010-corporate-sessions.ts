import type { Migration } from './migration.types.js';

export const corporateSessionsMigration: Migration = {
  version: 10,
  name: 'corporate_sessions',
  sql: `
    ALTER TABLE user_sessions ADD COLUMN oidc_issuer TEXT;
    ALTER TABLE user_sessions ADD COLUMN oidc_subject TEXT;
    ALTER TABLE user_sessions ADD COLUMN oidc_sid TEXT;
    ALTER TABLE user_sessions ADD COLUMN oidc_issued_at INTEGER;
    DELETE FROM user_sessions WHERE user_id IN (SELECT user_id FROM external_identities);
    CREATE INDEX user_sessions_oidc_sid_idx ON user_sessions(oidc_issuer, oidc_sid);
    CREATE INDEX user_sessions_oidc_subject_idx ON user_sessions(oidc_issuer, oidc_subject);
    CREATE TABLE oidc_logout_events (
      issuer TEXT NOT NULL,
      event_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      subject TEXT,
      sid TEXT,
      issued_at INTEGER NOT NULL,
      PRIMARY KEY (issuer, event_id)
    );
    CREATE INDEX oidc_logout_events_expiry_idx ON oidc_logout_events(expires_at);
  `,
};
