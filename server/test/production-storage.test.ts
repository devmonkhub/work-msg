import { mkdtemp, readdir, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/database/open-database.js';

const production = {
  NODE_ENV: 'production',
  CLIENT_ORIGIN: 'https://work-msg.example.test',
  KEYCLOAK_ISSUER: 'https://keycloak.example.test/realms/staff',
  KEYCLOAK_CLIENT_ID: 'messenger',
  KEYCLOAK_CLIENT_SECRET: 'test-secret',
  KEYCLOAK_ALLOWED_GROUP: '/messenger',
  SESSION_SECRET: 'test-session-secret-that-is-long-enough',
} as const;

it('rejects relative paths for production storage', () => {
  expect(() => loadConfig({
    ...production, DATABASE_PATH: './data/messenger.sqlite', ATTACHMENT_DIRECTORY: join(tmpdir(), 'attachments'),
  })).toThrow('absolute DATABASE_PATH and ATTACHMENT_DIRECTORY');
});

it('refuses to create a production database on startup and migrates an explicitly provisioned file', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'work-msg-provisioning-'));
  const database = join(directory, 'messenger.sqlite');
  const config = loadConfig({ ...production, DATABASE_PATH: database, ATTACHMENT_DIRECTORY: join(directory, 'attachments') });
  try {
    await expect(buildApp(config)).rejects.toMatchObject({ code: 'SQLITE_CANTOPEN' });
    expect(await readdir(directory)).toEqual([]);
    openDatabase(database).close();
    const built = await buildApp(config);
    try {
      expect(built.database.prepare('SELECT version FROM schema_migrations LIMIT 1').get()).toBeDefined();
      expect(built.repositories.users.list()).toEqual([]);
    } finally {
      await built.app.close();
    }
  } finally {
    for (const file of await readdir(directory)) await unlink(join(directory, file));
    await rmdir(directory);
  }
});
