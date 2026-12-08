import { useRef, useState } from 'react';
import { Close, Reply, Send } from '@mui/icons-material';
import { Box, IconButton, TextField, Typography } from '@mui/material';

import type { Message } from '@/types/messenger';
import { MESSAGE_MAX_LENGTH } from '@config/index';
import styles from './index.module.scss';

type MessageComposerProps = {
  draftKey: string;
  replyTo: Message | null;
  onCancelReply: () => void;
  onSend: (body: string) => Promise<boolean>;
};

export function MessageComposer({ draftKey, replyTo, onCancelReply, onSend }: MessageComposerProps) {
  const [body, setBody] = useState(() => {
    try { return localStorage.getItem(draftKey) ?? ''; } catch { return ''; }
  });
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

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
    if (!cleanBody || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      if (await onSend(cleanBody)) updateBody('');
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
          <IconButton size="small" onClick={onCancelReply} aria-label="Отменить ответ"><Close fontSize="small" /></IconButton>
        </Box>
      )}
      <Box className={styles.composer}>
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
        <IconButton color="primary" disabled={saving || !body.trim()} onClick={() => void send()} aria-label="Отправить сообщение">
          <Send />
        </IconButton>
      </Box>
    </Box>
  );
}
