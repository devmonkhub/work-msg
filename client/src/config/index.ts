export const API_URL =
  (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') ??
  (import.meta.env.DEV ? 'http://localhost:4100' : window.location.origin);

export const MESSAGE_MAX_LENGTH = 8000;
