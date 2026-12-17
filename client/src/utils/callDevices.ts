import type { CallMode } from '@/types/messenger';

export type CallDevices = { microphoneId: string; cameraId: string };
export const defaultCallDevices: CallDevices = { microphoneId: '', cameraId: '' };

export function callMediaConstraints(mode: CallMode, devices?: CallDevices): MediaStreamConstraints {
  return {
    audio: devices?.microphoneId ? { deviceId: { exact: devices.microphoneId } } : true,
    video: mode === 'video' && (devices?.cameraId ? { deviceId: { exact: devices.cameraId } } : true),
  };
}

export function callDeviceError(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError') {
      return 'Устройство недоступно. Проверьте микрофон и камеру в настройках звонка.';
    }
    if (error.name === 'NotAllowedError') return 'Разрешите браузеру доступ к устройствам для звонка.';
    if (error.name === 'NotReadableError') return 'Не удалось открыть устройство. Проверьте, не занято ли оно.';
  }
  return 'Не удалось подключить микрофон или камеру';
}
