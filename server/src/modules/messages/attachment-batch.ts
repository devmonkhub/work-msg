import { z } from 'zod';
import { errors } from '../../shared/errors/errors.js';
import { uuidSchema } from '../../shared/validation/common-schemas.js';

export const attachmentLimit = 25 * 1024 * 1024;
export const attachmentBatchLimit = 4;
const manifestLimit = 256 * 1024;
export const attachmentRequestLimit = attachmentBatchLimit * attachmentLimit + manifestLimit + 4;

export const attachmentName = z.string().trim().min(1).max(180).refine((name) =>
  !/[\p{Cc}\p{Cs}/\\]/u.test(name), 'Недопустимое имя файла');

const manifestSchema = z.object({
  clientMessageId: uuidSchema,
  caption: z.string().trim(),
  replyToMessageId: uuidSchema.optional(),
  files: z.array(z.object({
    name: attachmentName,
    size: z.number().int().min(1).max(attachmentLimit),
  })).min(1).max(attachmentBatchLimit),
});

export function readAttachmentBatch(body: Buffer) {
  if (body.length < 4) throw errors.validation('Файлы не получены');
  const length = body.readUInt32BE();
  if (length > manifestLimit || length > body.length - 4) throw errors.validation('Некорректный список файлов');
  let manifest: unknown;
  try {
    manifest = JSON.parse(body.toString('utf8', 4, 4 + length));
  } catch {
    throw errors.validation('Некорректный список файлов');
  }
  const { files, ...command } = manifestSchema.parse(manifest);
  let offset = 4 + length;
  const parts = files.map(({ name, size }) => {
    const data = body.subarray(offset, offset + size);
    offset += size;
    return { name, data };
  });
  if (offset !== body.length) throw errors.validation('Получены не все файлы');
  return { ...command, files: parts };
}
