import { Box, Link, Typography } from '@mui/material';
import { API_URL } from '@config/index';
import type { Message } from '@/types/messenger';
import styles from './index.module.scss';

export function MessageAttachment({ message }: { message: Message }) {
  const files = message.attachments ?? (message.attachment ? [message.attachment] : []);
  if (!files.length || message.deletedAt) return null;
  return (
    <Box className={styles.files}>
      {files.map((file) => {
        const url = new URL(`${API_URL}/api/v1/messages/${message.id}/attachment`);
        if (file.id) url.searchParams.set('fileId', file.id);
        const preview = new URL(url);
        preview.searchParams.set('preview', '1');
        return (
          <Box key={file.id ?? file.name} className={styles.file}>
            {file.contentType.startsWith('image/') && (
              <Box component="img" src={preview.href} alt={file.name} loading="lazy" className={styles.preview} />
            )}
            <Link href={url.href}>{file.name}</Link>
            <Typography variant="caption" component="span"> · {(file.size / 1024).toFixed(1)} КБ</Typography>
          </Box>
        );
      })}
    </Box>
  );
}
