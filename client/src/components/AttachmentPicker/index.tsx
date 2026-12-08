import { Alert, Button, LinearProgress, Stack, Typography } from '@mui/material';
import { useEffect, useRef, useState } from 'react';
import { API_URL } from '@config/index';
import type { Message } from '@/types/messenger';
import styles from './index.module.scss';

type Props = { conversationId: string; connected: boolean; onSent: (message: Message) => void };
type Selection = { file: File; id: string };

export function AttachmentPicker({ conversationId, connected, onSent }: Props) {
  const [selected, setSelected] = useState<Selection | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<XMLHttpRequest | null>(null);

  useEffect(() => () => {
    const active = request.current;
    request.current = null;
    active?.abort();
  }, []);

  function upload() {
    if (!selected || !connected || request.current) return;
    setError(null);
    setProgress(0);
    const xhr = new XMLHttpRequest();
    request.current = xhr;
    const params = new URLSearchParams({ name: selected.file.name, clientMessageId: selected.id });
    xhr.open('POST', `${API_URL}/api/v1/conversations/${conversationId}/attachments?${params}`);
    xhr.withCredentials = true;
    xhr.timeout = 120_000;
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) setProgress(Math.round(event.loaded * 100 / event.total));
    };
    const finish = (failure?: string) => {
      if (request.current !== xhr) return;
      request.current = null;
      setProgress(null);
      setError(failure ?? null);
    };
    xhr.onload = () => {
      if (request.current !== xhr) return;
      if (xhr.status === 401) window.dispatchEvent(new Event('messenger:session-ended'));
      try {
        const result = JSON.parse(xhr.responseText) as { message?: Message; error?: { message?: string } };
        if (xhr.status >= 200 && xhr.status < 300 && result.message) {
          finish();
          setSelected(null);
          onSent(result.message);
        } else finish(result.error?.message ?? 'Не удалось отправить файл');
      } catch {
        finish('Не удалось получить подтверждение отправки');
      }
    };
    xhr.onerror = () => finish('Соединение прервано. Можно повторить отправку.');
    xhr.ontimeout = () => finish('Сервер не подтвердил отправку. Можно повторить.');
    xhr.onabort = () => finish('Загрузка остановлена. Если сервер уже сохранил файл, он появится в истории.');
    xhr.send(selected.file);
  }

  return (
    <Stack spacing={0.5} alignItems="flex-start">
      {error && <Alert severity="warning">{error}</Alert>}
      {selected && (
        <Typography variant="caption" className={styles.fileName!}>
          {selected.file.name} · {(selected.file.size / 1024).toFixed(1)} КБ
        </Typography>
      )}
      {progress !== null && <LinearProgress variant="determinate" value={progress} className={styles.progress!} />}
      <Stack direction="row" flexWrap="wrap">
        <Button component="label" size="small" disabled={progress !== null}>
          Выбрать файл
          <input hidden type="file" accept=".png,.jpg,.jpeg,.pdf,.docx,.xlsx,.pptx" onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (!file) return;
            if (file.size === 0 || file.size > 25 * 1024 * 1024) {
              setError('Выберите непустой файл размером до 25 МБ');
              return;
            }
            setError(null);
            setSelected({ file, id: crypto.randomUUID() });
          }} />
        </Button>
        {selected && progress === null && <Button size="small" disabled={!connected} onClick={upload}>{error ? 'Повторить' : 'Отправить файл'}</Button>}
        {selected && <Button size="small" onClick={() => {
          if (request.current) request.current.abort();
          else { setSelected(null); setError(null); }
        }}>Отмена</Button>}
      </Stack>
    </Stack>
  );
}
