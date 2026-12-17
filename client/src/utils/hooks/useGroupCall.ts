import { useCallback, useEffect, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import { callDeviceError, callMediaConstraints, type CallDevices } from '@utils/callDevices';

import type {
  CallMode,
  Conversation,
  GroupCallSession,
  GroupRemoteStream,
  User,
} from '@/types/messenger';

type GroupCallAck =
  | { ok: true; mode: CallMode; participants: User[] }
  | { ok: false; error: { message: string } };

type UseGroupCallOptions = {
  socket: Socket | null;
  currentUser: User;
  devices?: CallDevices;
  selectedGroupId?: string | undefined;
};

type GroupCallStatus = { conversationId: string; call: { id: string; mode: CallMode; participantCount: number } | null };
const mediaReconnectTimeoutMs = 15_000;

export function useGroupCall({ socket, currentUser, devices, selectedGroupId }: UseGroupCallOptions) {
  const [session, setSession] = useState<GroupCallSession | null>(null);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStreams, setRemoteStreams] = useState<GroupRemoteStream[]>([]);
  const [muted, setMuted] = useState(false);
  const [cameraOff, setCameraOff] = useState(false);
  const [reconnectingPeers, setReconnectingPeers] = useState<ReadonlySet<string>>(() => new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const [callStatus, setCallStatus] = useState<GroupCallStatus | null>(null);
  const sessionRef = useRef<GroupCallSession | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const connectionsRef = useRef(new Map<string, RTCPeerConnection>());
  const reconnectTimers = useRef(new Map<string, number>());
  const candidatesRef = useRef(new Map<string, RTCIceCandidateInit[]>());
  const generationRef = useRef(0);
  const joiningRef = useRef(false);

  const updateSession = useCallback((value: GroupCallSession | null) => {
    sessionRef.current = value;
    setSession(value);
  }, []);

  const clearPeerRecovery = useCallback((userId: string) => {
    const timer = reconnectTimers.current.get(userId);
    if (timer === undefined) return;
    window.clearTimeout(timer);
    reconnectTimers.current.delete(userId);
    setReconnectingPeers((current) => new Set([...current].filter((id) => id !== userId)));
  }, []);

  const closePeerMedia = useCallback((userId: string) => {
    const connection = connectionsRef.current.get(userId);
    connectionsRef.current.delete(userId);
    connection?.close();
    clearPeerRecovery(userId);
    candidatesRef.current.delete(userId);
    setRemoteStreams((items) => items.filter(({ user }) => user.id !== userId));
  }, [clearPeerRecovery]);

  const removePeer = useCallback((userId: string) => {
    closePeerMedia(userId);
    const current = sessionRef.current;
    if (current) updateSession({
      ...current,
      participants: current.participants.filter((user) => user.id !== userId),
    });
  }, [closePeerMedia, updateSession]);

  const cleanup = useCallback(() => {
    generationRef.current += 1;
    joiningRef.current = false;
    const connections = [...connectionsRef.current.values()];
    connectionsRef.current.clear();
    connections.forEach((connection) => connection.close());
    reconnectTimers.current.forEach((timer) => window.clearTimeout(timer));
    reconnectTimers.current.clear();
    candidatesRef.current.clear();
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
    localStreamRef.current = null;
    setLocalStream(null);
    setRemoteStreams([]);
    setMuted(false);
    setCameraOff(false);
    setReconnectingPeers(new Set());
    updateSession(null);
  }, [updateSession]);

  const createConnection = useCallback((conversationId: string, peer: User) => {
    const existing = connectionsRef.current.get(peer.id);
    if (existing) return existing;

    const connection = new RTCPeerConnection();
    connectionsRef.current.set(peer.id, connection);
    localStreamRef.current?.getTracks().forEach((track) => {
      connection.addTrack(track, localStreamRef.current!);
    });
    connection.onicecandidate = ({ candidate }) => {
      if (candidate && socket) {
        socket.emit('group-call:ice', {
          conversationId,
          targetUserId: peer.id,
          candidate: candidate.toJSON(),
        });
      }
    };
    connection.ontrack = ({ streams, track }) => {
      if (connectionsRef.current.get(peer.id) !== connection) return;
      const stream = streams[0] ?? new MediaStream([track]);
      setRemoteStreams((items) => [
        ...items.filter(({ user }) => user.id !== peer.id),
        { user: peer, stream },
      ]);
    };
    connection.onconnectionstatechange = () => {
      if (connectionsRef.current.get(peer.id) !== connection) return;
      if (connection.connectionState === 'connected') clearPeerRecovery(peer.id);
      if (connection.connectionState === 'failed' || connection.connectionState === 'closed') {
        closePeerMedia(peer.id);
        setNotice(`Потеряна связь с участником ${peer.displayName}`);
      }
      if (connection.connectionState === 'disconnected' && !reconnectTimers.current.has(peer.id)) {
        setReconnectingPeers((current) => new Set([...current, peer.id]));
        reconnectTimers.current.set(peer.id, window.setTimeout(() => {
          if (connectionsRef.current.get(peer.id) !== connection) return;
          closePeerMedia(peer.id);
          setNotice(`Не удалось восстановить связь с участником ${peer.displayName}`);
        }, mediaReconnectTimeoutMs));
      }
    };
    return connection;
  }, [clearPeerRecovery, closePeerMedia, socket]);

  const flushCandidates = useCallback(async (userId: string, connection: RTCPeerConnection) => {
    const candidates = candidatesRef.current.get(userId) ?? [];
    candidatesRef.current.delete(userId);
    for (const candidate of candidates) await connection.addIceCandidate(candidate);
  }, []);

  const joinCall = useCallback(async (conversation: Conversation, mode: CallMode, audioOnly = false, expectedCallId?: string) => {
    if (!socket?.connected || conversation.type !== 'GROUP' || sessionRef.current || joiningRef.current) return;
    const generation = generationRef.current;
    joiningRef.current = true;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error();
      const stream = await navigator.mediaDevices.getUserMedia(callMediaConstraints(audioOnly ? 'audio' : mode, devices));
      if (generation !== generationRef.current || !socket.connected) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      localStreamRef.current = stream;
      setLocalStream(stream);
      setCameraOff(mode === 'video' && audioOnly);
      socket.timeout(8000).emit(
        'group-call:join',
        { conversationId: conversation.id, mode, ...(expectedCallId ? { expectedCallId } : {}) },
        async (timeoutError: Error | null, result?: GroupCallAck) => {
          if (generation !== generationRef.current || !socket.connected) return;
          joiningRef.current = false;
          if (timeoutError || !result?.ok) {
            if (timeoutError) socket.emit('group-call:leave', { conversationId: conversation.id });
            setNotice(result && !result.ok ? result.error.message : 'Сервер не ответил на запрос звонка');
            cleanup();
            return;
          }
          const nextSession: GroupCallSession = {
            conversationId: conversation.id,
            title: conversation.displayTitle,
            mode: result.mode,
            participants: [currentUser, ...result.participants],
            startedAt: Date.now(),
          };
          updateSession(nextSession);
          try {
            for (const peer of result.participants) {
              const connection = createConnection(conversation.id, peer);
              if (result.mode === 'video' && audioOnly) connection.addTransceiver('video', { direction: 'recvonly' });
              const offer = await connection.createOffer();
              if (generation !== generationRef.current) return;
              await connection.setLocalDescription(offer);
              if (generation !== generationRef.current) return;
              socket.emit('group-call:offer', {
                conversationId: conversation.id,
                targetUserId: peer.id,
                description: offer,
              });
            }
          } catch {
            if (generation !== generationRef.current) return;
            socket.emit('group-call:leave', { conversationId: conversation.id });
            setNotice('Не удалось подключить медиа к групповому звонку');
            cleanup();
          }
        }
      );
    } catch (error) {
      if (generation !== generationRef.current) return;
      setNotice(callDeviceError(error));
      cleanup();
    }
  }, [cleanup, createConnection, currentUser, devices, socket, updateSession]);

  const leaveCall = useCallback(() => {
    const current = sessionRef.current;
    if (current) socket?.emit('group-call:leave', { conversationId: current.conversationId });
    cleanup();
  }, [cleanup, socket]);

  const toggleMute = useCallback(() => {
    const track = localStreamRef.current?.getAudioTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    setMuted(!track.enabled);
  }, []);

  const toggleCamera = useCallback(() => {
    const track = localStreamRef.current?.getVideoTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    setCameraOff(!track.enabled);
  }, []);

  useEffect(() => {
    if (!socket) return;

    const onJoined = ({ conversationId, mode, user }: { conversationId: string; mode: CallMode; user: User }) => {
      const current = sessionRef.current;
      if (!current && conversationId !== selectedGroupId) {
        setNotice(`${user.displayName} · групповой ${mode === 'video' ? 'видеозвонок' : 'аудиозвонок'}`);
      }
      if (current?.conversationId !== conversationId) return;
      updateSession({ ...current, participants: [...current.participants.filter(({ id }) => id !== user.id), user] });
    };
    const onOffer = async ({ conversationId, fromUser, description }: {
      conversationId: string;
      fromUser: User;
      description: RTCSessionDescriptionInit;
    }) => {
      const current = sessionRef.current;
      if (!current || current.conversationId !== conversationId) return;
      updateSession({ ...current, participants: [...current.participants.filter(({ id }) => id !== fromUser.id), fromUser] });
      const connection = createConnection(conversationId, fromUser);
      const isCurrent = () => connectionsRef.current.get(fromUser.id) === connection;
      try {
        await connection.setRemoteDescription(description);
        if (!isCurrent()) return;
        await flushCandidates(fromUser.id, connection);
        const answer = await connection.createAnswer();
        if (!isCurrent()) return;
        await connection.setLocalDescription(answer);
        if (!isCurrent()) return;
        socket.emit('group-call:answer', { conversationId, targetUserId: fromUser.id, description: answer });
      } catch {
        if (!isCurrent()) return;
        closePeerMedia(fromUser.id);
        setNotice('Не удалось подключить медиа участника');
      }
    };
    const onAnswer = async ({ conversationId, fromUserId, description }: {
      conversationId: string;
      fromUserId: string;
      description: RTCSessionDescriptionInit;
    }) => {
      if (sessionRef.current?.conversationId !== conversationId) return;
      const connection = connectionsRef.current.get(fromUserId);
      if (!connection) return;
      try {
        await connection.setRemoteDescription(description);
        if (connectionsRef.current.get(fromUserId) !== connection) return;
        await flushCandidates(fromUserId, connection);
      } catch {
        if (connectionsRef.current.get(fromUserId) !== connection) return;
        closePeerMedia(fromUserId);
        setNotice('Не удалось подключить медиа участника');
      }
    };
    const onIce = async ({ conversationId, fromUserId, candidate }: {
      conversationId: string;
      fromUserId: string;
      candidate: RTCIceCandidateInit;
    }) => {
      if (sessionRef.current?.conversationId !== conversationId) return;
      const connection = connectionsRef.current.get(fromUserId);
      if (connection?.remoteDescription) await connection.addIceCandidate(candidate);
      else candidatesRef.current.set(fromUserId, [...(candidatesRef.current.get(fromUserId) ?? []), candidate]);
    };
    const onLeft = ({ conversationId, userId }: { conversationId: string; userId: string }) => {
      if (sessionRef.current?.conversationId === conversationId) removePeer(userId);
    };
    const onAccessRevoked = ({ conversationId }: { conversationId: string }) => {
      if (sessionRef.current?.conversationId === conversationId) {
        cleanup();
        setNotice('Ваш доступ к групповому звонку отозван');
      }
    };
    const onDisconnect = () => {
      const active = Boolean(sessionRef.current) || joiningRef.current;
      cleanup();
      if (active) setNotice('Групповой звонок завершён из-за потери связи');
    };

    socket.on('group-call:user-joined', onJoined);
    socket.on('group-call:offer', onOffer);
    socket.on('group-call:answer', onAnswer);
    socket.on('group-call:ice', onIce);
    socket.on('group-call:user-left', onLeft);
    socket.on('group-call:access-revoked', onAccessRevoked);
    socket.on('disconnect', onDisconnect);
    return () => {
      socket.off('group-call:user-joined', onJoined);
      socket.off('group-call:offer', onOffer);
      socket.off('group-call:answer', onAnswer);
      socket.off('group-call:ice', onIce);
      socket.off('group-call:user-left', onLeft);
      socket.off('group-call:access-revoked', onAccessRevoked);
      socket.off('disconnect', onDisconnect);
    };
  }, [cleanup, closePeerMedia, createConnection, flushCandidates, removePeer, selectedGroupId, socket, updateSession]);

  useEffect(() => () => cleanup(), [cleanup]);

  useEffect(() => {
    setCallStatus(null);
    if (!socket || !selectedGroupId) return;
    let active = true;
    let revision = 0;
    const update = (status: GroupCallStatus) => {
      if (status.conversationId !== selectedGroupId) return;
      revision += 1;
      setCallStatus(status);
    };
    const refresh = () => {
      const request = ++revision;
      socket.timeout(5000).emit('group-call:get-status', { conversationId: selectedGroupId },
        (error: Error | null, result?: GroupCallStatus & { ok: boolean }) => {
          if (active && request === revision && !error && result?.ok) update(result);
        });
    };
    const reset = () => {
      revision += 1;
      setCallStatus(null);
    };
    const onMembership = ({ conversationId, active }: { conversationId: string; active: boolean }) => {
      if (conversationId === selectedGroupId && !active) reset();
    };
    socket.on('group-call:status', update);
    socket.on('connection:ready', refresh);
    socket.on('disconnect', reset);
    socket.on('membership:updated', onMembership);
    if (socket.connected) refresh();
    return () => {
      active = false;
      socket.off('group-call:status', update);
      socket.off('connection:ready', refresh);
      socket.off('disconnect', reset);
      socket.off('membership:updated', onMembership);
    };
  }, [selectedGroupId, socket]);

  return {
    session,
    localStream,
    remoteStreams,
    muted,
    cameraOff,
    reconnectingPeers,
    notice,
    setNotice,
    availableCall: callStatus?.conversationId === selectedGroupId ? callStatus?.call : null,
    joinCall,
    leaveCall,
    toggleMute,
    toggleCamera,
  };
}
