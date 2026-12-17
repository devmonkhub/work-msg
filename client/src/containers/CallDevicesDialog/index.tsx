import { useEffect, useState } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, Stack, TextField } from '@mui/material';
import { callDeviceError, callMediaConstraints, type CallDevices } from '@utils/callDevices';
import styles from './index.module.scss';

type Props = {
  devices: CallDevices;
  onChange: (devices: CallDevices) => void;
  onClose: () => void;
};

export function CallDevicesDialog({ devices, onChange, onClose }: Props) {
  const [inputs, setInputs] = useState<MediaDeviceInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const [revision, setRevision] = useState(0);
  const media = navigator.mediaDevices;

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const list = await media.enumerateDevices();
        if (active) setInputs(list.filter(({ kind, deviceId }) =>
          deviceId && deviceId !== 'default' && (kind === 'audioinput' || kind === 'videoinput')));
      } catch {
        if (active) setError('Не удалось получить список устройств');
      } finally {
        if (active) setLoading(false);
      }
    };
    if (!media?.enumerateDevices) {
      setLoading(false);
      return;
    }
    const onDeviceChange = () => { void refresh(); };
    void refresh();
    media.addEventListener('devicechange', onDeviceChange);
    return () => {
      active = false;
      media.removeEventListener('devicechange', onDeviceChange);
    };
  }, [media, revision]);

  const requestLabels = async (kind: 'audio' | 'video') => {
    setReading(true);
    setError('');
    try {
      const constraints = kind === 'audio' ? callMediaConstraints('audio') : { video: true };
      const stream = await media.getUserMedia(constraints);
      stream.getTracks().forEach((track) => track.stop());
      setRevision((value) => value + 1);
    } catch (failure) {
      setError(callDeviceError(failure));
    } finally {
      setReading(false);
    }
  };

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="xs" aria-labelledby="call-devices-title">
      <DialogTitle id="call-devices-title">Устройства для звонков</DialogTitle>
      <DialogContent>
        <Stack spacing={2} className={styles.fields!}>
          {!media?.enumerateDevices && <Alert severity="warning">Браузер не предоставляет список устройств.</Alert>}
          {error && <Alert severity="warning">{error}</Alert>}
          {([['microphoneId', 'audioinput', 'Микрофон'], ['cameraId', 'videoinput', 'Камера']] as const)
            .map(([key, kind, label]) => {
              const options = inputs.filter((input) => input.kind === kind);
              const selected = devices[key];
              return (
                <TextField key={key} select label={label} value={selected} disabled={loading || !media?.enumerateDevices}
                  onChange={(event) => onChange({ ...devices, [key]: event.target.value })}>
                  <MenuItem value="">По умолчанию</MenuItem>
                  {selected && !options.some(({ deviceId }) => deviceId === selected) && (
                    <MenuItem value={selected} disabled>Ранее выбранное устройство недоступно</MenuItem>
                  )}
                  {options.map(({ deviceId, label: name }, index) => (
                    <MenuItem key={deviceId} value={deviceId}>{name || `${label} ${index + 1}`}</MenuItem>
                  ))}
                </TextField>
              );
            })}
        </Stack>
      </DialogContent>
      <DialogActions className={styles.actions!}>
        <Button size="small" disabled={reading || !media?.getUserMedia} onClick={() => void requestLabels('audio')}>
          Доступ к микрофонам
        </Button>
        <Button size="small" disabled={reading || !media?.getUserMedia} onClick={() => void requestLabels('video')}>
          Доступ к камерам
        </Button>
        <Button onClick={onClose}>Готово</Button>
      </DialogActions>
    </Dialog>
  );
}
