import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { SqliteDatabase } from '../../database/database.types.js';
import { errors } from '../../shared/errors/errors.js';
import { AppError } from '../../shared/errors/app-error.js';
import type { SessionRepository } from '../auth/session.repository.js';
import { uuidSchema, idParamsSchema } from '../../shared/validation/common-schemas.js';
import type { MessageRepository } from './message.repository.js';
import type { MessageService } from './message.service.js';
import { attachmentContentType } from './attachment-format.js';
import { attachmentLimit, attachmentName, attachmentRequestLimit, readAttachmentBatch } from './attachment-batch.js';

const uploadQuery = z.object({ name: attachmentName, clientMessageId: uuidSchema });

export async function registerAttachmentRoutes(
  app: FastifyInstance,
  database: SqliteDatabase,
  directory: string,
  repository: MessageRepository,
  messages: MessageService,
  messageMaxLength: number,
  sessions: SessionRepository,
  createDirectory: boolean
) {
  const activeUploads = new WeakSet<FastifyRequest>();
  const savingUploads = new WeakSet<FastifyRequest>();
  const maxConcurrentUploads = 2;
  let uploadCount = 0;
  const releaseUpload = (request: FastifyRequest) => {
    if (activeUploads.delete(request)) uploadCount -= 1;
  };
  const reserveUpload = async (request: FastifyRequest, reply: FastifyReply) => {
    if (uploadCount >= maxConcurrentUploads) {
      void reply.header('Retry-After', '5');
      throw new AppError('UPLOAD_BUSY', 'Сервер уже загружает файлы. Повторите отправку чуть позже.', 503, true);
    }
    uploadCount += 1;
    activeUploads.add(request);
    reply.raw.once('close', () => {
      if (!savingUploads.has(request)) releaseUpload(request);
    });
  };
  const uploadHooks = {
    onRequest: reserveUpload,
    onResponse: (request: FastifyRequest, _reply: FastifyReply, done: () => void) => {
      releaseUpload(request);
      done();
    },
  };
  const persist = async (
    conversationId: string,
    userId: string,
    command: ReturnType<typeof readAttachmentBatch>,
    sessionId: string
  ) => {
    const { files, caption, clientMessageId, replyToMessageId } = command;
    if (caption.length > messageMaxLength) throw errors.validation(`Подпись не должна превышать ${messageMaxLength} символов`);
    repository.list(conversationId, userId, { limit: 1 });
    const parts = files.map(({ name, data }) => ({
      name, data, type: attachmentContentType(name, data),
      digest: createHash('sha256').update(data).digest('hex'),
      key: randomUUID(),
    }));
    const createdPaths: string[] = [];
    let committed = false;
    try {
      if (createDirectory) await mkdir(directory, { recursive: true });
      for (const part of parts) {
        const path = join(directory, part.key);
        const file = await open(path, 'wx', 0o600);
        createdPaths.push(path);
        try {
          await file.writeFile(part.data);
          await file.sync();
        } finally {
          await file.close();
        }
      }
      const result = database.transaction(() => {
        sessions.require(sessionId);
        const body = caption || parts[0]!.name;
        const saved = repository.append(userId, conversationId, clientMessageId, body, replyToMessageId, undefined, 'text', true);
        if (saved.deduplicated) {
          const existing = database.prepare('SELECT name, digest FROM message_attachments WHERE message_id = ? ORDER BY position')
            .all(saved.message.id) as { name: string; digest: string }[];
          const stored = database.prepare('SELECT attachment_has_caption FROM messages WHERE id = ?')
            .get(saved.message.id) as { attachment_has_caption: number };
          if (Boolean(stored.attachment_has_caption) !== Boolean(caption) || existing.length !== parts.length
            || parts.some(({ name, digest }, index) => existing[index]?.name !== name || existing[index]?.digest !== digest)) {
            throw errors.conflict('Этот идентификатор уже использован для другой команды');
          }
          return saved;
        }
        const insert = database.prepare(`
          INSERT INTO message_attachments (message_id, storage_key, name, size, content_type, digest, position)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `);
        parts.forEach(({ key, name, data, type, digest }, position) =>
          insert.run(saved.message.id, key, name, data.length, type, digest, position));
        if (caption) database.prepare('UPDATE messages SET attachment_has_caption = 1 WHERE id = ?').run(saved.message.id);
        const message = repository.findVisibleById(saved.message.id, userId);
        if (!message) throw errors.notFound('Сообщение не найдено');
        return { ...saved, message };
      })();
      committed = !result.deduplicated;
      messages.publishPersisted(result);
      return result;
    } finally {
      if (!committed) await Promise.all(createdPaths.map((path) => unlink(path).catch(() => undefined)));
    }
  };

  const persistUpload = async (
    request: FastifyRequest, conversationId: string, command: ReturnType<typeof readAttachmentBatch>
  ) => {
    savingUploads.add(request);
    try {
      return await persist(conversationId, request.currentUserId, command, request.currentSessionId);
    } finally {
      savingUploads.delete(request);
      releaseUpload(request);
    }
  };

  await app.register((routes, _options, done) => {
    routes.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: attachmentRequestLimit },
      (_request, body, next) => next(null, body));

    routes.post('/api/v1/conversations/:id/attachments', { bodyLimit: attachmentLimit, ...uploadHooks }, async (request, reply) => {
      const { id } = idParamsSchema.parse(request.params);
      const { name, clientMessageId } = uploadQuery.parse(request.query);
      if (!Buffer.isBuffer(request.body) || !request.body.length) throw errors.validation('Файл пуст');
      const result = await persistUpload(request, id, { clientMessageId, caption: '', files: [{ name, data: request.body }] });
      return reply.code(result.deduplicated ? 200 : 201).send({ message: result.message });
    });

    routes.post('/api/v1/conversations/:id/attachment-batch', { bodyLimit: attachmentRequestLimit, ...uploadHooks }, async (request, reply) => {
      const { id } = idParamsSchema.parse(request.params);
      if (!Buffer.isBuffer(request.body)) throw errors.validation('Файлы не получены');
      const result = await persistUpload(request, id, readAttachmentBatch(request.body));
      return reply.code(result.deduplicated ? 200 : 201).send({ message: result.message });
    });

    routes.get('/api/v1/messages/:id/attachment', async (request, reply) => {
      const { id } = idParamsSchema.parse(request.params);
      const { preview, fileId } = z.object({ preview: z.literal('1').optional(), fileId: uuidSchema.optional() }).parse(request.query);
      const message = repository.findVisibleById(id, request.currentUserId);
      const file = fileId ? message?.attachments?.find(({ id }) => id === fileId) : message?.attachments?.[0];
      if (!file) throw errors.notFound('Вложение не найдено');
      const image = file.contentType.startsWith('image/');
      const filename = encodeURIComponent(file.name).replace(/['()*]/g, (char) =>
        `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
      return reply
        .header('Cache-Control', 'private, no-store')
        .header('X-Content-Type-Options', 'nosniff')
        .header('Content-Disposition', `${image && preview ? 'inline' : 'attachment'}; filename*=UTF-8''${filename}`)
        .type(file.contentType)
        .send(createReadStream(join(directory, file.id)));
    });
    done();
  });
}
