import { readdir, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { SqliteDatabase } from '../../database/database.types.js';
import { uuidSchema } from '../../shared/validation/common-schemas.js';

const hour = 60 * 60 * 1000;

export function scheduleAttachmentCleanup(app: FastifyInstance, database: SqliteDatabase, directory: string) {
  const activeFile = database.prepare(`
    SELECT 1 FROM message_attachments a JOIN messages m ON m.id = a.message_id
    WHERE a.storage_key = ? AND m.deleted_at IS NULL
  `);
  let running: Promise<void> | undefined;
  let stopped = false;
  const sweep = () => {
    if (running || stopped) return;
    running = (async () => {
      const entries = await readdir(directory, { withFileTypes: true });
      for (const entry of entries) {
        if (stopped) return;
        if (!entry.isFile() || !uuidSchema.safeParse(entry.name).success) continue;
        const path = join(directory, entry.name);
        const info = await stat(path).catch(() => undefined);
        // A recent file may have been written by an upload that is still in progress.
        if (!info || Date.now() - info.mtimeMs < 24 * hour || activeFile.get(entry.name)) continue;
        await unlink(path).catch(() => app.log.warn('Attachment cleanup could not remove a file'));
      }
    })().catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') app.log.warn('Attachment storage could not be swept');
    }).finally(() => { running = undefined; });
  };
  app.addHook('onReady', () => { sweep(); return Promise.resolve(); });
  const timer = setInterval(sweep, hour);
  timer.unref();
  app.addHook('onClose', async () => {
    stopped = true;
    clearInterval(timer);
    await running;
  });
}
