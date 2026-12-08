import { useEffect, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import type { Conversation, Message, User } from '@/types/messenger';

type Settings = { sound: boolean; muted: string[] };
type IncomingCall = { callId: string; conversationId: string; caller: User };
type Notice = { conversationId: string; title: string; body: string };
const defaults: Settings = { sound: false, muted: [] };

function loadSettings(key: string): Settings {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<Settings> | null;
    return {
      sound: saved?.sound === true,
      muted: Array.isArray(saved?.muted) ? saved.muted.filter((id) => typeof id === 'string') : [],
    };
  } catch {
    return defaults;
  }
}

export function useChatNotifications(socket: Socket | null, userId: string, selectedId: string | null, conversations: Conversation[]) {
  const key = `ems-messenger:notifications:${userId}`;
  const [settings, setSettings] = useState(() => loadSettings(key));
  const [notice, setNotice] = useState<Notice | null>(null);
  const [permission, setPermission] = useState(() => typeof Notification === 'undefined' ? 'unsupported' : Notification.permission);
  const context = useRef({ settings, selectedId, conversations });
  const audio = useRef<AudioContext | null>(null);
  const seen = useRef(new Set<string>());
  useEffect(() => { context.current = { settings, selectedId, conversations }; }, [settings, selectedId, conversations]);

  useEffect(() => {
    const sync = (event: StorageEvent) => { if (event.key === key) setSettings(loadSettings(key)); };
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener('storage', sync);
      void audio.current?.close();
      audio.current = null;
    };
  }, [key]);

  const save = (next: Settings) => {
    setSettings(next);
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* Settings remain available in this tab. */ }
  };

  const toggleSound = () => {
    const sound = !settings.sound;
    if (sound && typeof AudioContext !== 'undefined') {
      audio.current ??= new AudioContext();
      void audio.current.resume().catch(() => undefined);
    }
    save({ ...settings, sound });
  };

  useEffect(() => {
    if (!socket) return;
    let active = true;
    const deliver = (id: string, notification: Notice, call = false) => {
      const current = context.current;
      if (current.settings.muted.includes(notification.conversationId) || seen.current.has(id)) return;
      if (!call && current.selectedId === notification.conversationId && document.hasFocus()) return;
      seen.current.add(id);
      if (seen.current.size > 200) seen.current.delete(seen.current.values().next().value!);

      const show = () => {
        if (!active) return;
        const dedupKey = `${key}:last-event`;
        try {
          const previous = JSON.parse(localStorage.getItem(dedupKey) ?? '[]') as string[];
          if (previous.includes(id)) return;
          localStorage.setItem(dedupKey, JSON.stringify([...previous.slice(-63), id]));
        } catch { /* This tab still keeps a bounded local deduplication set. */ }
        setNotice(notification);
        const device = audio.current;
        if (context.current.settings.sound && device?.state === 'running') {
          const tone = device.createOscillator();
          const volume = device.createGain();
          tone.frequency.value = 660;
          volume.gain.setValueAtTime(0.08, device.currentTime);
          volume.gain.exponentialRampToValueAtTime(0.001, device.currentTime + 0.18);
          tone.connect(volume).connect(device.destination);
          tone.start();
          tone.stop(device.currentTime + 0.18);
        }
        if (!document.hasFocus() && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          try {
            const popup = new Notification(notification.title, { body: notification.body, tag: id });
            popup.onclick = () => {
              window.focus();
              window.dispatchEvent(new CustomEvent('messenger:open-notice', { detail: notification.conversationId }));
              popup.close();
            };
          } catch { /* Some mobile browsers only support service-worker notifications. */ }
        }
      };
      if (navigator.locks) void navigator.locks.request(key, show).catch(() => undefined);
      else show();
    };
    const onMessage = (message: Message) => {
      if (message.senderId === userId || (message.kind && message.kind !== 'text')) return;
      const title = context.current.conversations.find(({ id }) => id === message.conversationId)?.displayTitle;
      deliver(message.id, { conversationId: message.conversationId, title: title ?? 'Мессенджер', body: 'Новое сообщение' });
    };
    const onCall = ({ callId, conversationId, caller }: IncomingCall) => {
      deliver(callId, { conversationId, title: 'Входящий звонок', body: caller.displayName }, true);
    };
    socket.on('message:new', onMessage);
    socket.on('call:incoming', onCall);
    return () => {
      active = false;
      socket.off('message:new', onMessage);
      socket.off('call:incoming', onCall);
    };
  }, [key, socket, userId]);

  return {
    notice, dismiss: () => setNotice(null), settings, toggleSound, permission,
    toggleMute: (id: string) => save({
      ...settings, muted: settings.muted.includes(id) ? settings.muted.filter((item) => item !== id) : [...settings.muted, id],
    }),
    requestPermission: async () => {
      if (typeof Notification !== 'undefined') setPermission(await Notification.requestPermission());
    },
  };
}
