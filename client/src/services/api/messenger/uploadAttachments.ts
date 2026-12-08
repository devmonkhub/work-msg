import { API_URL } from '@config/index';
import type { Message } from '@/types/messenger';

export function uploadAttachments(
  request: XMLHttpRequest,
  conversationId: string,
  files: File[],
  command: { clientMessageId: string; caption: string; replyToMessageId?: string },
  onProgress: (progress: number) => void
): Promise<Message> {
  const manifest = new TextEncoder().encode(JSON.stringify({
    ...command, files: files.map(({ name, size }) => ({ name, size })),
  }));
  const header = new DataView(new ArrayBuffer(4));
  header.setUint32(0, manifest.length);

  return new Promise((resolve, reject) => {
    request.open('POST', `${API_URL}/api/v1/conversations/${conversationId}/attachment-batch`);
    request.withCredentials = true;
    request.timeout = 120_000;
    request.setRequestHeader('Content-Type', 'application/octet-stream');
    request.upload.onprogress = ({ lengthComputable, loaded, total }) => {
      if (lengthComputable) onProgress(Math.round(loaded * 100 / total));
    };
    request.onload = () => {
      if (request.status === 401) window.dispatchEvent(new Event('messenger:session-ended'));
      const fallback = 'Не удалось отправить вложения';
      try {
        const result = JSON.parse(request.responseText) as { message?: Message; error?: { message?: string } };
        if (request.status >= 200 && request.status < 300 && result.message) resolve(result.message);
        else reject(new Error(result.error?.message ?? fallback));
      } catch {
        reject(new Error(fallback));
      }
    };
    request.onerror = () => reject(new Error('Соединение прервано. Можно повторить отправку.'));
    request.ontimeout = () => reject(new Error('Сервер не подтвердил отправку. Можно повторить.'));
    request.onabort = () => reject(new Error('Загрузка остановлена. Если сервер сохранил сообщение, оно появится в истории.'));
    request.send(new Blob([header, manifest, ...files]));
  });
}
