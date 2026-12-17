import { mkdir, mkdtemp, readdir, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { expect, it } from 'vitest';
import { migrateDatabase } from '../src/database/migrate-database.js';
import { openDatabase } from '../src/database/open-database.js';
import { registerHealthRoutes } from '../src/modules/health/health.routes.js';

it('distinguishes process liveness from storage readiness and recovers when storage becomes available', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'work-msg-health-'));
  const attachments = join(directory, 'attachments');
  const database = openDatabase(':memory:');
  const app = Fastify();
  try {
    registerHealthRoutes(app, database, attachments, false);
    const unavailableDatabase = await app.inject('/health/ready');
    expect(unavailableDatabase.statusCode).toBe(503);
    expect(unavailableDatabase.json()).toEqual({ status: 'not_ready', dependency: 'database' });

    migrateDatabase(database);
    const unavailableStorage = await app.inject('/health/ready');
    expect(unavailableStorage.statusCode).toBe(503);
    expect(unavailableStorage.json()).toEqual({ status: 'not_ready', dependency: 'attachments' });
    expect((await app.inject('/health/live')).statusCode).toBe(200);
    expect(await readdir(directory)).toEqual([]);

    await mkdir(attachments);
    const ready = await app.inject('/health/ready');
    expect(ready.statusCode).toBe(200);
    expect(ready.json()).toEqual({ status: 'ready' });
    expect(ready.headers['cache-control']).toBe('no-store');
    expect(await readdir(attachments)).toEqual([]);
  } finally {
    await app.close();
    database.close();
    await rmdir(attachments).catch(() => undefined);
    await rmdir(directory);
  }
});
