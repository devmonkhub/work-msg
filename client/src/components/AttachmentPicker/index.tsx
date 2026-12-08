import { Close, InsertDriveFileOutlined } from '@mui/icons-material';
import { Box, IconButton, Typography } from '@mui/material';
import styles from './index.module.scss';

export function AttachmentPicker({ files, disabled, onRemove }: {
  files: File[];
  disabled: boolean;
  onRemove: (index: number) => void;
}) {
  return (
    <Box component="ul" className={styles.files} aria-label="Выбранные вложения">
      {files.map((file, index) => (
        <Box component="li" key={index} className={styles.file}>
          <InsertDriveFileOutlined fontSize="small" color="primary" />
          <Box className={styles.fileDetails} title={file.name}>
            <Typography variant="body2" noWrap>{file.name}</Typography>
            <Typography variant="caption" color="text.secondary">
              {file.size >= 1024 * 1024 ? `${(file.size / (1024 * 1024)).toFixed(1)} МБ` : `${Math.ceil(file.size / 1024)} КБ`}
            </Typography>
          </Box>
          <IconButton size="small" disabled={disabled} onClick={() => onRemove(index)} aria-label={`Убрать ${file.name}`}>
            <Close fontSize="small" />
          </IconButton>
        </Box>
      ))}
    </Box>
  );
}
