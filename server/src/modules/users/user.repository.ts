import { randomUUID } from 'node:crypto';
import { AppError } from '../../shared/errors/app-error.js';
import { errors } from '../../shared/errors/errors.js';
import type { SqliteDatabase } from '../../database/database.types.js';
import { toUserDto } from './user.mapper.js';
import { seedUsers } from './seed-users.js';
import type { UserDto, UserRow } from './user.types.js';

export class UserRepository {
  constructor(private readonly database: SqliteDatabase) {}

  seed(): void {
    seedUsers(this.database);
  }

  list(): UserDto[] {
    const rows = this.database
      .prepare('SELECT id, login, display_name, avatar_color, status FROM users ORDER BY display_name')
      .all() as UserRow[];
    return rows.map(toUserDto);
  }

  findById(id: string): UserDto | null {
    const row = this.database
      .prepare('SELECT id, login, display_name, avatar_color, status FROM users WHERE id = ?')
      .get(id) as UserRow | undefined;
    return row ? toUserDto(row) : null;
  }

  resolveExternalIdentity(issuer: string, subject: string, login: string, displayName: string): UserDto {
    return this.database.transaction(() => {
      const identity = this.database.prepare(
        'SELECT user_id FROM external_identities WHERE provider = ? AND subject = ?'
      ).get(issuer, subject) as { user_id: string } | undefined;
      const now = new Date().toISOString();
      const id = identity?.user_id ?? randomUUID();
      const owner = this.database.prepare('SELECT id FROM users WHERE login = ?').get(login) as { id: string } | undefined;
      if (owner && owner.id !== id) {
        throw new AppError('IDENTITY_CONFLICT', 'Корпоративный логин уже связан с другой учётной записью', 409);
      }

      if (identity) {
        this.requireActive(id);
        this.database.prepare('UPDATE users SET login = ?, display_name = ?, updated_at = ? WHERE id = ?')
          .run(login, displayName, now, id);
      } else {
        this.database.prepare(
          "INSERT INTO users (id, login, display_name, avatar_color, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?)"
        ).run(id, login, displayName, '#3357a4', now, now);
        this.database.prepare(
          'INSERT INTO external_identities (id, user_id, provider, subject, login_snapshot) VALUES (?, ?, ?, ?, ?)'
        ).run(randomUUID(), id, issuer, subject, login);
      }
      return this.requireActive(id);
    })();
  }

  requireActive(id: string): UserDto {
    const user = this.findById(id);
    if (!user) throw errors.unauthenticated();
    if (user.status !== 'ACTIVE') throw new AppError('USER_DISABLED', 'Пользователь отключён', 403);
    return user;
  }

  setAccess(id: string, active: boolean): void {
    this.database.transaction(() => {
      const { changes } = this.database.prepare('UPDATE users SET status = ?, updated_at = ? WHERE id = ?')
        .run(active ? 'ACTIVE' : 'DISABLED', new Date().toISOString(), id);
      if (!changes) throw errors.notFound('Пользователь не найден');
      if (!active) this.database.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(id);
    })();
  }
}

