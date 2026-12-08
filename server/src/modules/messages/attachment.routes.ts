import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { SqliteDatabase } from '../../database/database.types.js';
import { errors } from '../../shared/errors/errors.js';
import { uuidSchema, idParamsSchema } from '../../shared/validation/common-schemas.js';
import type { MessageRepository } from './message.repository.js';
import type { MessageService } from './message.service.js';
import { attachmentContentType } from './attachment-format.js';

const limit = 25 * 1024 * 1024;
const uploadQuery = z.object({
  name: z.string().trim().min(1).max(180).refine((name) =>
    !/[\p{Cc}\p{Cs}/\\]/u.test(name), 'Недопустимое имя файла'),
  clientMessageId: uuidSchema,
});

export async function registerAttachmentRoutes(
  app: FastifyInstance,
  database: SqliteDatabase,
  directory: string,
  repository: MessageRepository,
  messages: MessageService
) {
  await app.register((routes, _options, done) => {
    routes.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: limit }, (_request, body, next) => {
      next(null, body);
    });

    routes.post('/api/v1/conversations/:id/attachments', { bodyLimit: limit }, async (request, reply) => {
      const { id } = idParamsSchema.parse(request.params);
      const { name, clientMessageId } = uploadQuery.parse(request.query);
      if (!Buffer.isBuffer(request.body) || !request.body.length) throw errors.validation('Файл пуст');
      const data = request.body;
      const type = attachmentContentType(name, data);
      const digest = createHash('sha256').update(data).digest('hex');
      const userId = request.currentUserId;
      repository.list(id, userId, { limit: 1 });
      const storageKey = randomUUID();
      const path = join(directory, storageKey);
      await mkdir(directory, { recursive: true });
      const file = await open(path, 'wx', 0o600);
      let result: ReturnType<MessageRepository['append']>;
      try {
        try {
          await file.writeFile(data);
          await file.sync();
        } finally {
          await file.close();
        }
        result = database.transaction(() => {
          const saved = repository.append(userId, id, clientMessageId, name, undefined, undefined, 'text', true);
          if (saved.deduplicated) {
            const existing = database.prepare('SELECT digest FROM message_attachments WHERE message_id = ?')
              .get(saved.message.id) as { digest: string } | undefined;
            if (existing?.digest !== digest) throw errors.conflict('Этот идентификатор уже использован для другой команды');
            return saved;
          }
          database.prepare(`
            INSERT INTO message_attachments (message_id, storage_key, name, size, content_type, digest)
            VALUES (?, ?, ?, ?, ?, ?)
          `).run(saved.message.id, storageKey, name, data.length, type, digest);
          const message = repository.findVisibleById(saved.message.id, userId);
          if (!message) throw errors.notFound('Сообщение не найдено');
          return { ...saved, message };
        })();
      } catch (error) {
        await unlink(path).catch(() => undefined);
        throw error;
      }
      if (result.deduplicated) await unlink(path).catch(() => undefined);
      messages.publishPersisted(result);
      return reply.code(result.deduplicated ? 200 : 201).send({ message: result.message });
    });

    routes.get('/api/v1/messages/:id/attachment', async (request, reply) => {
      const { id } = idParamsSchema.parse(request.params);
      const message = repository.findVisibleById(id, request.currentUserId);
      if (!message?.attachment) throw errors.notFound('Вложение не найдено');
      const file = database.prepare('SELECT storage_key FROM message_attachments WHERE message_id = ?')
        .get(id) as { storage_key: string } | undefined;
      if (!file) throw errors.notFound('Вложение не найдено');
      const image = message.attachment.contentType.startsWith('image/');
      const preview = z.object({ preview: z.literal('1').optional() }).parse(request.query).preview;
      const filename = encodeURIComponent(message.attachment.name).replace(/['()*]/g, (char) =>
        `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
      return reply
        .header('Cache-Control', 'private, no-store')
        .header('X-Content-Type-Options', 'nosniff')
        .header('Content-Disposition', `${image && preview ? 'inline' : 'attachment'}; filename*=UTF-8''${filename}`)
        .type(message.attachment.contentType)
        .send(createReadStream(join(directory, file.storage_key)));
    });
    done();
  });
}
