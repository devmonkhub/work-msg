// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import type { Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation, User } from '@/types/messenger';
import { useDirectCall } from './useDirectCall';
import { useGroupCall } from './useGroupCall';

const user: User = { id: 'one', login: 'one', displayName: 'One', avatarColor: '#123', status: 'ACTIVE' };
const peer: User = { ...user, id: 'two', login: 'two' };
const conversation: Conversation = {
  id: 'chat', type: 'DIRECT', title: null, displayTitle: 'Chat', directKey: 'one:two',
  lastSequence: 0, lastReadSequence: 0, unreadCount: 0, role: 'MEMBER', lastMessage: null, updatedAt: '',
  members: [user, peer].map(person => ({ user: person, role: 'MEMBER', joinedAt: '', visibleFromSequence: 1, lastReadSequence: 0 })),
};
const group = { ...conversation, type: 'GROUP' as const };

function transport() {
  const handlers = new Map<string, (data?: unknown) => void>();
  const socket = {
    connected: true,
    on: (event: string, handler: (data?: unknown) => void) => { handlers.set(event, handler); },
    off: (event: string) => { handlers.delete(event); },
    timeout: vi.fn(), emit: vi.fn(),
  };
  socket.timeout.mockReturnValue(socket);
  socket.emit.mockImplementation((event: string, ...args: unknown[]) => {
    if (event === 'call:start') (args[1] as (error: null, result: { ok: true }) => void)(null, { ok: true });
    if (event === 'group-call:join') (args[1] as (error: null, result: unknown) => void)(null, { ok: true, mode: 'video', participants: [peer] });
  });
  return { raw: socket, socket: socket as unknown as Socket, handlers };
}
function media() {
  const audio = { enabled: true, stop: vi.fn() };
  const video = { enabled: true, stop: vi.fn() };
  const stream = { getTracks: () => [audio, video], getAudioTracks: () => [audio], getVideoTracks: () => [video] } as unknown as MediaStream;
  return { stream, audio, video };
}
class PeerConnection {
  static instances: PeerConnection[] = [];
  connectionState: RTCPeerConnectionState = 'new';
  onconnectionstatechange?: () => void;
  close = vi.fn();
  addTrack = vi.fn();
  addTransceiver = vi.fn();
  createOffer = vi.fn(() => Promise.resolve({ type: 'offer', sdp: 'synthetic' }));
  createAnswer = vi.fn(() => Promise.resolve({ type: 'answer', sdp: 'synthetic' }));
  setLocalDescription = vi.fn(() => Promise.resolve());
  setRemoteDescription = vi.fn(() => Promise.resolve());
  addIceCandidate = vi.fn(() => Promise.resolve());
  constructor() { PeerConnection.instances.push(this); }
}
beforeEach(() => {
  PeerConnection.instances = [];
  vi.stubGlobal('RTCPeerConnection', PeerConnection);
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('call media lifecycle (synthetic tracks and peer connections)', () => {
  it('loads the active group call on open and ignores an older status after the call ends', () => {
    const io = transport();
    const requests: Array<(error: null, status: unknown) => void> = [];
    io.raw.emit.mockImplementation((event: string, ...args: unknown[]) => {
      if (event === 'group-call:get-status') requests.push(args[1] as typeof requests[number]);
    });
    const call = { id: 'ongoing', mode: 'video', participantCount: 2 };
    const { result } = renderHook(() => useGroupCall({ socket: io.socket, currentUser: user, selectedGroupId: group.id }));
    expect(io.raw.emit).toHaveBeenCalledWith('group-call:get-status', { conversationId: group.id }, expect.any(Function));
    act(() => requests[0]?.(null, { ok: true, conversationId: group.id, call }));
    expect(result.current.availableCall).toEqual(call);
    act(() => io.handlers.get('connection:ready')?.());
    act(() => io.handlers.get('group-call:status')?.({ conversationId: group.id, call: null }));
    act(() => requests[1]?.(null, { ok: true, conversationId: group.id, call }));
    expect(result.current.availableCall).toBeNull();
  });
  it('accepts a video invitation using only the microphone', async () => {
    const io = transport();
    const audio = { enabled: true, stop: vi.fn() };
    const stream = { getTracks: () => [audio], getVideoTracks: () => [] };
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    const { result } = renderHook(() => useDirectCall({
      socket: io.socket, currentUser: user, devices: { microphoneId: 'desk-mic', cameraId: 'desk-camera' },
    }));
    act(() => io.handlers.get('call:incoming')?.({
      callId: 'incoming', conversationId: conversation.id, mode: 'video', offer: { type: 'offer' }, caller: peer,
    }));
    await act(() => result.current.acceptCall(true));
    expect(getUserMedia).toHaveBeenCalledWith({ audio: { deviceId: { exact: 'desk-mic' } }, video: false });
    expect(result.current.cameraOff).toBe(true);
    expect(io.raw.emit).toHaveBeenCalledWith('call:answer', expect.objectContaining({ callId: 'incoming' }), expect.any(Function));
  });

  it('preserves the call start time when WebRTC reconnects', async () => {
    const io = transport();
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
      getUserMedia: vi.fn().mockResolvedValue(media().stream),
    } });
    const { result } = renderHook(() => useDirectCall({ socket: io.socket, currentUser: user }));
    await act(() => result.current.startCall(conversation, 'audio'));
    const connection = PeerConnection.instances[0]!;
    const changeState = (state: RTCPeerConnectionState) => act(() => {
      connection.connectionState = state;
      connection.onconnectionstatechange?.();
    });
    changeState('connected');
    const startedAt = result.current.session?.startedAt;
    expect(startedAt).toEqual(expect.any(Number));
    changeState('disconnected');
    expect(result.current.session?.status).toBe('reconnecting');
    changeState('connected');
    expect(result.current.session).toMatchObject({ status: 'active', startedAt });
  });

  it('ends a call and releases devices when media cannot recover', async () => {
    vi.useFakeTimers();
    const io = transport();
    const tracks = media();
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
      getUserMedia: vi.fn().mockResolvedValue(tracks.stream),
    } });
    const { result } = renderHook(() => useDirectCall({ socket: io.socket, currentUser: user }));
    await act(() => result.current.startCall(conversation, 'video'));
    const callId = result.current.session?.callId;
    const connection = PeerConnection.instances[0]!;
    act(() => {
      connection.connectionState = 'connected';
      connection.onconnectionstatechange?.();
      connection.connectionState = 'disconnected';
      connection.onconnectionstatechange?.();
      vi.advanceTimersByTime(15_000);
    });
    expect(io.raw.emit).toHaveBeenCalledWith('call:end', { callId });
    expect(result.current.session).toBeNull();
    expect(tracks.audio.stop).toHaveBeenCalledOnce();
    expect(tracks.video.stop).toHaveBeenCalledOnce();
  });

  it('starts direct video signaling and releases tracks and peers on disconnect', async () => {
    const io = transport();
    const tracks = media();
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn().mockResolvedValue(tracks.stream) } });
    const { result } = renderHook(() => useDirectCall({ socket: io.socket, currentUser: user }));
    await act(() => result.current.startCall(conversation, 'video'));
    expect(io.raw.emit).toHaveBeenCalledWith('call:start', expect.objectContaining({ mode: 'video' }), expect.any(Function));
    act(() => { result.current.toggleMute(); result.current.toggleCamera(); });
    expect(tracks.audio.enabled).toBe(false);
    expect(tracks.video.enabled).toBe(false);
    act(() => { io.raw.connected = false; io.handlers.get('disconnect')?.(); });
    expect(tracks.audio.stop).toHaveBeenCalledOnce();
    expect(tracks.video.stop).toHaveBeenCalledOnce();
    expect(PeerConnection.instances[0]?.close).toHaveBeenCalledOnce();
    expect(result.current.session).toBeNull();
  });

  it('stops a late direct media stream if the caller cancelled while permission was pending', async () => {
    const io = transport();
    const tracks = media();
    let resolve!: (stream: MediaStream) => void;
    const pending = new Promise<MediaStream>(ok => { resolve = ok; });
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: () => pending } });
    const { result } = renderHook(() => useDirectCall({ socket: io.socket, currentUser: user }));
    let start!: Promise<void>;
    act(() => { start = result.current.startCall(conversation, 'audio'); });
    act(() => result.current.endCall());
    await act(async () => { resolve(tracks.stream); await start; });
    expect(result.current.session).toBeNull();
    expect(tracks.audio.stop).toHaveBeenCalledOnce();
    expect(io.raw.emit.mock.calls.filter(([event]) => event === 'call:start')).toHaveLength(0);
  });

  it('cleans up the rejected second group tab without keeping microphone tracks', async () => {
    const io = transport();
    const tracks = media();
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn().mockResolvedValue(tracks.stream) } });
    io.raw.emit.mockImplementation((event: string, ...args: unknown[]) => {
      if (event === 'group-call:join') (args[1] as (error: null, result: unknown) => void)(null, { ok: false, error: { message: 'Звонок уже открыт в другой вкладке' } });
    });
    const { result } = renderHook(() => useGroupCall({ socket: io.socket, currentUser: user }));
    await act(() => result.current.joinCall(group, 'video'));
    expect(result.current.notice).toContain('другой вкладке');
    expect(result.current.session).toBeNull();
    expect(tracks.audio.stop).toHaveBeenCalledOnce();
    expect(tracks.video.stop).toHaveBeenCalledOnce();
  });

  it('joins a group video call without requesting the camera and keeps incoming video enabled', async () => {
    const io = transport();
    const audio = { enabled: true, stop: vi.fn() };
    const getUserMedia = vi.fn().mockResolvedValue({ getTracks: () => [audio], getVideoTracks: () => [] });
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    const { result } = renderHook(() => useGroupCall({ socket: io.socket, currentUser: user }));
    await act(() => result.current.joinCall(group, 'video', true));
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true, video: false });
    expect(result.current.session?.mode).toBe('video');
    expect(result.current.cameraOff).toBe(true);
    expect(PeerConnection.instances[0]?.addTransceiver).toHaveBeenCalledWith('video', { direction: 'recvonly' });
  });

  it('isolates a failed group peer connection while keeping other call participants and local media', async () => {
    vi.useFakeTimers();
    const io = transport();
    const tracks = media();
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
      getUserMedia: vi.fn().mockResolvedValue(tracks.stream),
    } });
    const { result } = renderHook(() => useGroupCall({ socket: io.socket, currentUser: user }));
    await act(() => result.current.joinCall(group, 'video'));
    const connection = PeerConnection.instances[0]!;
    const changeState = (state: RTCPeerConnectionState) => act(() => {
      connection.connectionState = state;
      connection.onconnectionstatechange?.();
    });
    changeState('disconnected');
    expect(result.current.reconnectingPeers.has(peer.id)).toBe(true);
    changeState('connected');
    expect(result.current.reconnectingPeers.has(peer.id)).toBe(false);
    changeState('disconnected');
    act(() => { vi.advanceTimersByTime(15_000); });
    expect(connection.close).toHaveBeenCalledOnce();
    expect(result.current.session?.participants).toContain(peer);
    expect(result.current.reconnectingPeers.size).toBe(0);
    expect(tracks.audio.stop).not.toHaveBeenCalled();
    expect(io.raw.emit).not.toHaveBeenCalledWith('group-call:leave', expect.anything());
  });

  it('releases group media and peers when membership is revoked', async () => {
    const io = transport();
    const tracks = media();
    const getUserMedia = vi.fn().mockResolvedValue(tracks.stream);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    const { result } = renderHook(() => useGroupCall({
      socket: io.socket, currentUser: user, devices: { microphoneId: 'meeting-mic', cameraId: 'meeting-camera' },
    }));
    await act(() => result.current.joinCall(group, 'video'));
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: { deviceId: { exact: 'meeting-mic' } }, video: { deviceId: { exact: 'meeting-camera' } },
    });
    expect(result.current.session?.participants).toHaveLength(2);
    expect(io.raw.emit.mock.calls.some(([event]) => event === 'group-call:offer')).toBe(true);
    act(() => io.handlers.get('group-call:access-revoked')?.({ conversationId: group.id }));
    expect(result.current.session).toBeNull();
    expect(tracks.audio.stop).toHaveBeenCalledOnce();
    expect(tracks.video.stop).toHaveBeenCalledOnce();
    expect(PeerConnection.instances[0]?.close).toHaveBeenCalledOnce();
  });

  it('prevents double group join and cancels pending capture after disconnect', async () => {
    const io = transport();
    const tracks = media();
    let resolve!: (stream: MediaStream) => void;
    const pending = new Promise<MediaStream>(ok => { resolve = ok; });
    const getUserMedia = vi.fn(() => pending);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    const { result } = renderHook(() => useGroupCall({ socket: io.socket, currentUser: user }));
    let first!: Promise<void>;
    act(() => { first = result.current.joinCall(group, 'video'); void result.current.joinCall(group, 'video'); });
    expect(getUserMedia).toHaveBeenCalledOnce();
    act(() => { io.raw.connected = false; io.handlers.get('disconnect')?.(); });
    await act(async () => { resolve(tracks.stream); await first; });
    expect(result.current.session).toBeNull();
    expect(tracks.audio.stop).toHaveBeenCalledOnce();
    expect(io.raw.emit.mock.calls.filter(([event]) => event === 'group-call:join')).toHaveLength(0);
  });
});
