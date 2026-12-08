import { useEffect, useRef, useState } from 'react';
import { AttachFile, Close, Reply, Send } from '@mui/icons-material';
import { Alert, Box, Button, IconButton, LinearProgress, TextField, Tooltip, Typography } from '@mui/material';

import type { Message } from '@/types/messenger';
import { MESSAGE_MAX_LENGTH } from '@config/index';
import { AttachmentPicker } from '@components/AttachmentPicker';
import { uploadAttachments } from '@services/api/messenger/uploadAttachments';
import styles from './index.module.scss';

const fileLimit = 25 * 1024 * 1024;
const maxFiles = 4;

type MessageComposerProps = {
  draftKey: string;
  replyTo: Message | null;
  onCancelReply: () => void;
  onSend: (body: string) => Promise<boolean>;
  conversationId: string;
  connected: boolean;
  onAttachmentsSent: (message: Message) => void;
};

export function MessageComposer({
  draftKey, replyTo, onCancelReply, onSend, conversationId, connected, onAttachmentsSent,
}: MessageComposerProps) {
  const [body, setBody] = useState(() => {
    try { return localStorage.getItem(draftKey) ?? ''; } catch { return ''; }
  });
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [files, setFiles] = useState<File[]>([]);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const requestRef = useRef<XMLHttpRequest | null>(null);
  const batch = useRef<{ id: string; caption: string; reply: string | undefined; files: File[] } | null>(null);

  useEffect(() => () => {
    const request = requestRef.current;
    requestRef.current = null;
    request?.abort();
  }, []);

  const updateBody = (value: string) => {
    setBody(value);
    try {
      if (value) localStorage.setItem(draftKey, value);
      else localStorage.removeItem(draftKey);
    } catch {
      // The form still holds the text if browser storage is unavailable.
    }
  };

  const send = async () => {
    const cleanBody = body.trim();
    if ((!cleanBody && !files.length) || savingRef.current || (files.length && !connected)) return;
    savingRef.current = true;
    setSaving(true);
    try {
      if (!files.length) {
        if (await onSend(cleanBody)) updateBody('');
        return;
      }

      const request = new XMLHttpRequest();
      const reply = replyTo?.id;
      if (!batch.current || batch.current.files !== files || batch.current.caption !== cleanBody || batch.current.reply !== reply) {
        batch.current = { id: crypto.randomUUID(), files, caption: cleanBody, reply };
      }
      requestRef.current = request;
      setProgress(0);
      setError(null);
      try {
        const message = await uploadAttachments(request, conversationId, files, {
          clientMessageId: batch.current.id, caption: cleanBody, ...(reply ? { replyToMessageId: reply } : {}),
        }, setProgress);
        if (requestRef.current !== request) return;
        updateBody('');
        setFiles([]);
        batch.current = null;
        onAttachmentsSent(message);
      } catch (failure) {
        if (requestRef.current === request) {
          setError(failure instanceof Error ? failure.message : 'Не удалось отправить вложения');
        }
      } finally {
        if (requestRef.current === request) {
          requestRef.current = null;
          setProgress(null);
        }
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <Box className={styles.wrapper}>
      {replyTo && (
        <Box className={styles.replyBar}>
          <Reply color="primary" fontSize="small" />
          <Box className={styles.replyText}>
            <Typography variant="caption" className={styles.replyAuthor!}>Ответ для {replyTo.senderDisplayName}</Typography>
            <Typography variant="body2" noWrap>{replyTo.body}</Typography>
          </Box>
          <IconButton size="small" disabled={saving} onClick={onCancelReply} aria-label="Отменить ответ"><Close fontSize="small" /></IconButton>
        </Box>
      )}
      {(files.length > 0 || error) && (
        <Box className={styles.attachments}>
          {error && <Alert severity="warning">{error}</Alert>}
          {files.length > 0 && <AttachmentPicker files={files} disabled={saving} onRemove={(index) => {
            setFiles((current) => current.filter((_, position) => position !== index));
            setError(null);
          }} />}
          {progress !== null && (
            <Box className={styles.uploadProgress}>
              <LinearProgress variant="determinate" value={progress} aria-label="Загрузка вложений" />
              <Button size="small" onClick={() => requestRef.current?.abort()}>Отменить загрузку</Button>
            </Box>
          )}
          {files.length > 0 && !connected && (
            <Typography variant="caption" color="text.secondary">Подключитесь к сети, чтобы отправить вложения</Typography>
          )}
        </Box>
      )}
      <Box className={styles.composer}>
        <input hidden ref={inputRef} type="file" multiple accept=".png,.jpg,.jpeg,.pdf,.docx,.xlsx,.pptx"
          onChange={(event) => {
            const selected = Array.from(event.target.files ?? []);
            event.target.value = '';
            if (!selected.length) return;
            const valid = selected.filter(({ size }) => size > 0 && size <= fileLimit);
            const room = maxFiles - files.length;
            if (valid.length) setFiles([...files, ...valid.slice(0, room)]);
            setError(valid.length > room ? 'К одному сообщению можно прикрепить до четырёх файлов'
              : valid.length < selected.length ? 'Пустые файлы и файлы больше 25 МБ пропущены' : null);
          }} />
        <Tooltip title="Прикрепить файлы">
          <span>
            <IconButton color="primary" disabled={saving || files.length >= maxFiles} onClick={() => inputRef.current?.click()}
              aria-label="Прикрепить файлы">
              <AttachFile />
            </IconButton>
          </span>
        </Tooltip>
        <TextField
          fullWidth
          multiline
          maxRows={6}
          value={body}
          disabled={saving}
          placeholder={replyTo ? 'Написать ответ…' : 'Написать сообщение…'}
          inputProps={{ maxLength: MESSAGE_MAX_LENGTH }}
          onChange={(event) => updateBody(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void send();
            }
          }}
        />
        <IconButton color="primary" disabled={saving || (!body.trim() && !files.length) || (files.length > 0 && !connected)}
          onClick={() => void send()} aria-label="Отправить сообщение">
          <Send />
        </IconButton>
      </Box>
    </Box>
  );
}
