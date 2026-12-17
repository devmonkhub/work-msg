import { randomUUID } from 'node:crypto';
import { mkdir, open, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';

import type { SqliteDatabase } from '../../database/database.types.js';

async function checkAttachmentStorage(directory: string, createDirectory: boolean): Promise<void> {
  if (createDirectory) await mkdir(directory, { recursive: true });
  const path = join(directory, `.readiness-${randomUUID()}`);
  const file = await open(path, 'wx', 0o600);
  try {
    await file.writeFile('ok');
  } finally {
    try {
      await file.close();
    } finally {
      await unlink(path);
    }
  }
}

export function registerHealthRoutes(
  app: FastifyInstance,
  database: SqliteDatabase,
  attachmentDirectory: string,
  createAttachmentDirectory: boolean
): void {
  let probe: Promise<'database' | 'attachments' | null> | undefined;
  const checkDependencies = async () => {
    try {
      if (!database.prepare('SELECT version FROM schema_migrations LIMIT 1').get()) return 'database' as const;
    } catch {
      return 'database' as const;
    }
    try {
      await checkAttachmentStorage(attachmentDirectory, createAttachmentDirectory);
    } catch {
      return 'attachments' as const;
    }
    return null;
  };
  app.get('/health/live', { config: { public: true } }, (_request, reply) => {
    void reply.header('Cache-Control', 'no-store');
    return { status: 'ok' };
  });
  app.get('/health/ready', { config: { public: true } }, async (request, reply) => {
    probe ??= checkDependencies().finally(() => { probe = undefined; });
    const dependency = await probe;
    void reply.header('Cache-Control', 'no-store');
    if (dependency) {
      request.log.warn({ dependency }, 'Readiness check failed');
      return reply.code(503).send({ status: 'not_ready', dependency });
    }
    return reply.send({ status: 'ready' });
  });
}

