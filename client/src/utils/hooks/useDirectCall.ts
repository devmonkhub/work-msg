import { useCallback, useEffect, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';

import type { CallAck, CallMode, CallSession, Conversation, User } from '@/types/messenger';
import { callDeviceError, callMediaConstraints, type CallDevices } from '@utils/callDevices';

type IncomingCall = {
  callId: string;
  conversationId: string;
  mode: CallMode;
  offer: RTCSessionDescriptionInit;
  caller: User;
};

type UseDirectCallOptions = {
  socket: Socket | null;
  currentUser: User;
  devices?: CallDevices;
};

const mediaReconnectTimeoutMs = 15_000;

export function useDirectCall({ socket, currentUser, devices }: UseDirectCallOptions) {
  const [session, setSession] = useState<CallSession | null>(null);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [muted, setMuted] = useState(false);
  const [cameraOff, setCameraOff] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const sessionRef = useRef<CallSession | null>(null);
  const peerConnectionRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const incomingOfferRef = useRef<RTCSessionDescriptionInit | null>(null);
  const remoteCandidatesRef = useRef<RTCIceCandidateInit[]>([]);
  const localCandidatesRef = useRef<RTCIceCandidateInit[]>([]);
  const signalingReadyRef = useRef(false);
  const generationRef = useRef(0);
  const reconnectTimerRef = useRef<number | null>(null);

  const clearReconnectTimer = useCallback(() => {
    if (reconnectTimerRef.current !== null) window.clearTimeout(reconnectTimerRef.current);
    reconnectTimerRef.current = null;
  }, []);

  const updateSession = useCallback((value: CallSession | null) => {
    sessionRef.current = value;
    setSession(value);
  }, []);

  const cleanup = useCallback(() => {
    generationRef.current += 1;
    clearReconnectTimer();
    const connection = peerConnectionRef.current;
    peerConnectionRef.current = null;
    connection?.close();
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
    localStreamRef.current = null;
    incomingOfferRef.current = null;
    remoteCandidatesRef.current = [];
    localCandidatesRef.current = [];
    signalingReadyRef.current = false;
    setLocalStream(null);
    setRemoteStream(null);
    setMuted(false);
    setCameraOff(false);
    updateSession(null);
  }, [clearReconnectTimer, updateSession]);

  const flushRemoteCandidates = useCallback(async (connection: RTCPeerConnection) => {
    const candidates = remoteCandidatesRef.current;
    remoteCandidatesRef.current = [];
    for (const candidate of candidates) await connection.addIceCandidate(candidate);
  }, []);

  const waitForMedia = useCallback((connection: RTCPeerConnection, callId: string, failure: string) => {
    clearReconnectTimer();
    reconnectTimerRef.current = window.setTimeout(() => {
      if (peerConnectionRef.current !== connection || sessionRef.current?.callId !== callId) return;
      socket?.emit('call:end', { callId });
      cleanup();
      setNotice(failure);
    }, mediaReconnectTimeoutMs);
  }, [cleanup, clearReconnectTimer, socket]);

  const createConnection = useCallback((callId: string) => {
    const connection = new RTCPeerConnection();
    peerConnectionRef.current = connection;

    connection.onicecandidate = ({ candidate }) => {
      if (!candidate || !socket) return;
      const serialized = candidate.toJSON();
      if (signalingReadyRef.current) socket.emit('call:ice', { callId, candidate: serialized });
      else localCandidatesRef.current.push(serialized);
    };
    connection.ontrack = ({ streams, track }) => {
      const stream = streams[0] ?? new MediaStream([track]);
      setRemoteStream(stream);
    };
    connection.onconnectionstatechange = () => {
      if (peerConnectionRef.current !== connection) return;
      if (connection.connectionState === 'connected') {
        clearReconnectTimer();
        const current = sessionRef.current;
        if (current?.callId === callId) {
          updateSession({ ...current, status: 'active', startedAt: current.startedAt ?? Date.now() });
        }
      }
      if (connection.connectionState === 'disconnected') {
        const current = sessionRef.current;
        if (current?.callId === callId && current.status === 'active') {
          updateSession({ ...current, status: 'reconnecting' });
          waitForMedia(connection, callId, 'Не удалось восстановить связь');
        }
      }
      if (connection.connectionState === 'failed') {
        setNotice('Не удалось установить соединение');
        const current = sessionRef.current;
        if (current?.callId === callId) socket?.emit('call:end', { callId });
        cleanup();
      }
    };

    return connection;
  }, [cleanup, clearReconnectTimer, socket, updateSession, waitForMedia]);

  const acquireMedia = useCallback(async (mode: CallMode, generation: number) => {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Браузер не поддерживает доступ к микрофону');
    const stream = await navigator.mediaDevices.getUserMedia(callMediaConstraints(mode, devices));
    if (generation !== generationRef.current || !socket?.connected) {
      stream.getTracks().forEach((track) => track.stop());
      return null;
    }
    localStreamRef.current = stream;
    setLocalStream(stream);
    return stream;
  }, [devices, socket]);

  const startCall = useCallback(async (conversation: Conversation, mode: CallMode) => {
    if (!socket?.connected || conversation.type !== 'DIRECT' || sessionRef.current) return;
    const peer = conversation.members.find(({ user }) => user.id !== currentUser.id)?.user;
    if (!peer) return;

    setNotice(null);
    const callId = crypto.randomUUID();
    const generation = generationRef.current;
    const nextSession: CallSession = {
      callId,
      conversationId: conversation.id,
      peer,
      mode,
      direction: 'outgoing',
      status: 'ringing',
      startedAt: null,
    };
    updateSession(nextSession);

    try {
      const stream = await acquireMedia(mode, generation);
      if (!stream) return;
      const connection = createConnection(callId);
      stream.getTracks().forEach((track) => connection.addTrack(track, stream));
      const offer = await connection.createOffer();
      await connection.setLocalDescription(offer);
      if (generation !== generationRef.current || !socket.connected) return;
      socket.timeout(8000).emit(
        'call:start',
        { callId, conversationId: conversation.id, mode, offer },
        (timeoutError: Error | null, result?: CallAck) => {
          if (generation !== generationRef.current) return;
          if (timeoutError || !result?.ok) {
            if (timeoutError && socket.connected) socket.emit('call:end', { callId });
            setNotice(result && !result.ok ? result.error.message : 'Сервер не ответил на запрос звонка');
            cleanup();
            return;
          }
          signalingReadyRef.current = true;
          const candidates = localCandidatesRef.current;
          localCandidatesRef.current = [];
          candidates.forEach((candidate) => socket.emit('call:ice', { callId, candidate }));
        }
      );
    } catch (error) {
      if (generation !== generationRef.current) return;
      setNotice(callDeviceError(error));
      cleanup();
    }
  }, [acquireMedia, cleanup, createConnection, currentUser.id, socket, updateSession]);

  const acceptCall = useCallback(async (audioOnly = false) => {
    const current = sessionRef.current;
    const offer = incomingOfferRef.current;
    if (!socket?.connected || !current || current.direction !== 'incoming' || current.status !== 'ringing' || !offer) return;
    const generation = generationRef.current;
    setNotice(null);
    updateSession({ ...current, status: 'connecting' });

    try {
      const stream = await acquireMedia(audioOnly ? 'audio' : current.mode, generation);
      if (!stream) return;
      setCameraOff(current.mode === 'video' && stream.getVideoTracks().length === 0);
      const connection = createConnection(current.callId);
      stream.getTracks().forEach((track) => connection.addTrack(track, stream));
      await connection.setRemoteDescription(offer);
      await flushRemoteCandidates(connection);
      signalingReadyRef.current = true;
      const answer = await connection.createAnswer();
      await connection.setLocalDescription(answer);
      if (generation !== generationRef.current || !socket.connected) return;
      if (connection.connectionState !== 'connected') {
        waitForMedia(connection, current.callId, 'Не удалось установить соединение');
      }
      socket.timeout(8000).emit('call:answer', { callId: current.callId, answer }, (timeoutError: Error | null, result?: CallAck) => {
        if (generation !== generationRef.current) return;
        if (timeoutError || !result?.ok) {
          if (timeoutError && socket.connected) socket.emit('call:end', { callId: current.callId });
          setNotice(result && !result.ok ? result.error.message : 'Сервер не подтвердил ответ на звонок');
          cleanup();
        }
      });
    } catch (error) {
      if (generation !== generationRef.current) return;
      if (localStreamRef.current) {
        socket.emit('call:reject', { callId: current.callId });
        cleanup();
        setNotice('Не удалось установить соединение');
      } else {
        updateSession(current);
        setNotice(callDeviceError(error));
      }
    }
  }, [acquireMedia, cleanup, createConnection, flushRemoteCandidates, socket, updateSession, waitForMedia]);

  const rejectCall = useCallback(() => {
    const current = sessionRef.current;
    if (current?.direction === 'incoming') socket?.emit('call:reject', { callId: current.callId });
    cleanup();
  }, [cleanup, socket]);

  const endCall = useCallback(() => {
    const current = sessionRef.current;
    if (current) socket?.emit('call:end', { callId: current.callId });
    cleanup();
  }, [cleanup, socket]);

  const toggleMute = useCallback(() => {
    const audioTrack = localStreamRef.current?.getAudioTracks()[0];
    if (!audioTrack) return;
    audioTrack.enabled = !audioTrack.enabled;
    setMuted(!audioTrack.enabled);
  }, []);

  const toggleCamera = useCallback(() => {
    const videoTrack = localStreamRef.current?.getVideoTracks()[0];
    if (!videoTrack) return;
    videoTrack.enabled = !videoTrack.enabled;
    setCameraOff(!videoTrack.enabled);
  }, []);

  useEffect(() => {
    if (!socket) return;

    const onIncoming = (incoming: IncomingCall) => {
      if (sessionRef.current) {
        socket.emit('call:reject', { callId: incoming.callId });
        return;
      }
      incomingOfferRef.current = incoming.offer;
      setNotice(null);
      remoteCandidatesRef.current = [];
      updateSession({
        callId: incoming.callId,
        conversationId: incoming.conversationId,
        peer: incoming.caller,
        mode: incoming.mode,
        direction: 'incoming',
        status: 'ringing',
        startedAt: null,
      });
    };
    const onAnswered = async ({ callId, answer }: { callId: string; answer: RTCSessionDescriptionInit }) => {
      const current = sessionRef.current;
      const connection = peerConnectionRef.current;
      if (current?.callId !== callId || !connection) return;
      if (current.status === 'ringing') updateSession({ ...current, status: 'connecting' });
      if (connection.connectionState !== 'connected') {
        waitForMedia(connection, callId, 'Не удалось установить соединение');
      }
      try {
        await connection.setRemoteDescription(answer);
        if (peerConnectionRef.current !== connection) return;
        await flushRemoteCandidates(connection);
      } catch {
        if (peerConnectionRef.current !== connection) return;
        socket.emit('call:end', { callId });
        cleanup();
        setNotice('Не удалось установить соединение');
      }
    };
    const onIce = async ({ callId, candidate }: { callId: string; candidate: RTCIceCandidateInit }) => {
      if (sessionRef.current?.callId !== callId) return;
      const connection = peerConnectionRef.current;
      if (connection?.remoteDescription) await connection.addIceCandidate(candidate);
      else remoteCandidatesRef.current.push(candidate);
    };
    const onRejected = ({ callId }: { callId: string }) => {
      if (sessionRef.current?.callId !== callId) return;
      setNotice('Собеседник отклонил звонок');
      cleanup();
    };
    const onEnded = ({ callId, reason }: { callId: string; reason: string }) => {
      if (sessionRef.current?.callId !== callId) return;
      const notices: Record<string, string> = {
        'peer-offline': 'Собеседник отключился',
        'no-answer': 'На звонок не ответили',
        'answered-elsewhere': 'Звонок принят в другой вкладке',
        rejected: 'Звонок отклонён в другой вкладке',
      };
      setNotice(notices[reason] ?? 'Звонок завершён');
      cleanup();
    };
    const onDisconnect = () => {
      if (!sessionRef.current) return;
      cleanup();
      setNotice('Звонок завершён из-за потери связи');
    };

    socket.on('call:incoming', onIncoming);
    socket.on('call:answered', onAnswered);
    socket.on('call:ice', onIce);
    socket.on('call:rejected', onRejected);
    socket.on('call:ended', onEnded);
    socket.on('disconnect', onDisconnect);
    return () => {
      socket.off('call:incoming', onIncoming);
      socket.off('call:answered', onAnswered);
      socket.off('call:ice', onIce);
      socket.off('call:rejected', onRejected);
      socket.off('call:ended', onEnded);
      socket.off('disconnect', onDisconnect);
    };
  }, [cleanup, flushRemoteCandidates, socket, updateSession, waitForMedia]);

  useEffect(() => () => cleanup(), [cleanup]);

  return {
    session,
    localStream,
    remoteStream,
    muted,
    cameraOff,
    notice,
    setNotice,
    startCall,
    acceptCall,
    rejectCall,
    endCall,
    toggleMute,
    toggleCamera,
  };
}
