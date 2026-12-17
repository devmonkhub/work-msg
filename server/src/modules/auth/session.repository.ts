import { createHash, randomBytes } from 'node:crypto';
import type { SqliteDatabase } from '../../database/database.types.js';
import { errors } from '../../shared/errors/errors.js';
import type { UserRepository } from '../users/user.repository.js';

export const sessionLifetimeSeconds = 12 * 60 * 60;
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
export type Session = { id: string; userId: string; expiresAt: number };
type CorporateSession = { issuer: string; subject: string; sid?: string; issuedAt: number };
type CorporateLogout = {
  issuer: string; subject: string | null; sid: string | null; issuedAt: number; eventId: string; expiresAt: number;
};

export class SessionRepository {
  constructor(private readonly database: SqliteDatabase, private readonly users: UserRepository) {}

  create(userId: string, corporate?: CorporateSession): string {
    this.users.requireActive(userId);
    const now = Date.now();
    if (corporate && this.database.prepare(`
      SELECT 1 FROM oidc_logout_events
      WHERE issuer = ? AND expires_at >= ? AND issued_at >= ?
        AND (sid IS NULL OR sid = ?) AND (subject IS NULL OR subject = ?)
      LIMIT 1
    `).get(corporate.issuer, Math.floor(now / 1000), corporate.issuedAt, corporate.sid ?? null, corporate.subject)) {
      throw errors.unauthenticated();
    }
    this.database.prepare('DELETE FROM user_sessions WHERE expires_at <= ?').run(now);
    const token = randomBytes(32).toString('base64url');
    this.database.prepare(`
      INSERT INTO user_sessions (token_hash, user_id, expires_at, oidc_issuer, oidc_subject, oidc_sid, oidc_issued_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(digest(token), userId, now + sessionLifetimeSeconds * 1000,
      corporate?.issuer ?? null, corporate?.subject ?? null, corporate?.sid ?? null, corporate?.issuedAt ?? null);
    return token;
  }

  require(id: string): Session {
    const row = this.database.prepare('SELECT user_id, expires_at FROM user_sessions WHERE token_hash = ? AND expires_at > ?')
      .get(id, Date.now()) as { user_id: string; expires_at: number } | undefined;
    if (!row) throw errors.unauthenticated();
    const user = this.users.findById(row.user_id);
    if (user?.status !== 'ACTIVE') {
      this.database.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(row.user_id);
      throw errors.unauthenticated();
    }
    return { id, userId: row.user_id, expiresAt: row.expires_at };
  }

  fromToken(token: string): Session { return this.require(digest(token)); }

  revoke(id: string): void {
    this.database.prepare('DELETE FROM user_sessions WHERE token_hash = ?').run(id);
  }

  revokeCorporate(event: CorporateLogout): string[] {
    return this.database.transaction(() => {
      this.database.prepare('DELETE FROM oidc_logout_events WHERE expires_at < ?').run(Math.floor(Date.now() / 1000));
      const recorded = this.database.prepare(`
        INSERT OR IGNORE INTO oidc_logout_events (issuer, event_id, expires_at, subject, sid, issued_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(event.issuer, event.eventId, event.expiresAt, event.subject, event.sid, event.issuedAt);
      if (!recorded.changes) return [];
      const { issuer, sid, subject, issuedAt } = event;
      const revoked = this.database.prepare(`
        DELETE FROM user_sessions
        WHERE oidc_issuer = ? AND oidc_issued_at <= ?
          AND (? IS NULL OR oidc_sid = ?) AND (? IS NULL OR oidc_subject = ?)
        RETURNING token_hash
      `).all(issuer, issuedAt, sid, sid, subject, subject) as { token_hash: string }[];
      return revoked.map(({ token_hash }) => token_hash);
    })();
  }
}
