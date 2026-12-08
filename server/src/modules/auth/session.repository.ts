import { createHash, randomBytes } from 'node:crypto';
import type { SqliteDatabase } from '../../database/database.types.js';
import { errors } from '../../shared/errors/errors.js';
import type { UserRepository } from '../users/user.repository.js';

export const sessionLifetimeSeconds = 12 * 60 * 60;
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
export type Session = { id: string; userId: string; expiresAt: number };

export class SessionRepository {
  constructor(private readonly database: SqliteDatabase, private readonly users: UserRepository) {}

  create(userId: string): string {
    this.users.requireActive(userId);
    const now = Date.now();
    this.database.prepare('DELETE FROM user_sessions WHERE expires_at <= ?').run(now);
    const token = randomBytes(32).toString('base64url');
    this.database.prepare('INSERT INTO user_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .run(digest(token), userId, now + sessionLifetimeSeconds * 1000);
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
}
