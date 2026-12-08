import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, TextField } from '@mui/material';
import { useState } from 'react';

import type { Message } from '@/types/messenger';
import { MESSAGE_MAX_LENGTH } from '@config/index';
import { useChangeOwnMessageMutation } from '@services/api/messenger';
import { apiErrorMessage } from '@utils/apiError';

type Props = {
  message: Message;
  mode: 'edit' | 'delete';
  onClose: () => void;
  onSaved: (message: Message) => void;
};

export function ChangeMessageDialog({ message, mode, onClose, onSaved }: Props) {
  const [body, setBody] = useState(message.body);
  const [changeMessage, { isLoading, error }] = useChangeOwnMessageMutation();
  const deleting = mode === 'delete';

  const save = async () => {
    try {
      const updated = await changeMessage({
        messageId: message.id,
        conversationId: message.conversationId,
        body: deleting ? null : body.trim(),
      }).unwrap();
      onSaved(updated);
    } catch {
      // The mutation error is rendered inside the dialog.
    }
  };

  return (
    <Dialog open onClose={() => { if (!isLoading) onClose(); }} fullWidth maxWidth="sm">
      <DialogTitle>{deleting ? 'Удалить сообщение?' : 'Редактировать сообщение'}</DialogTitle>
      <DialogContent>
        {error && <Alert severity="error">{apiErrorMessage(error)}</Alert>}
        {deleting ? 'На месте сообщения останется отметка об удалении.' : (
          <TextField fullWidth multiline autoFocus label="Сообщение" margin="dense" value={body}
            inputProps={{ maxLength: MESSAGE_MAX_LENGTH }} onChange={(event) => setBody(event.target.value)} />
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={isLoading}>Отмена</Button>
        <Button color={deleting ? 'error' : 'primary'} onClick={() => void save()}
          disabled={isLoading || (!deleting && (!body.trim() || body.trim() === message.body))}>
          {deleting ? 'Удалить' : 'Сохранить'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
