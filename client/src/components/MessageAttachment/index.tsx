import { Box, Link, Typography } from '@mui/material';
import { API_URL } from '@config/index';
import type { Message } from '@/types/messenger';
import styles from './index.module.scss';

export function MessageAttachment({ message }: { message: Message }) {
  const file = message.attachment;
  if (!file || message.deletedAt) return null;
  const url = `${API_URL}/api/v1/messages/${message.id}/attachment`;
  return (
    <Box>
      {file.contentType.startsWith('image/') && (
        <Box component="img" src={`${url}?preview=1`} alt={file.name} loading="lazy"
          className={styles.preview} />
      )}
      <Link href={url}>{file.name}</Link>
      <Typography variant="caption" component="span"> · {(file.size / 1024).toFixed(1)} КБ</Typography>
    </Box>
  );
}
