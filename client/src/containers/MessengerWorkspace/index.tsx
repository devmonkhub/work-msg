import { useEffect, useMemo, useRef, useState } from 'react';
import { AddComment, ArrowBack, Call, GroupAdd, Link as LinkIcon, Logout, NotificationsNone, NotificationsOffOutlined, PeopleAltOutlined, PushPinOutlined, Search, SettingsVoice, Videocam } from '@mui/icons-material';
import {
  Alert,
  Box,
  Button,
  Divider,
  IconButton,
  InputAdornment,
  Paper,
  Snackbar,
  TextField,
  Typography,
  useMediaQuery,
} from '@mui/material';

import { ConnectionStatus } from '@components/ConnectionStatus';
import { ConversationList } from '@components/ConversationList';
import { ConversationDetailsPanel } from '@components/ConversationDetailsPanel';
import { ConversationSearch } from '@components/ConversationSearch';
import { MessageComposer } from '@components/MessageComposer';
import { MessageList } from '@components/MessageList';
import { PresenceIndicator } from '@components/PresenceIndicator';
import { UserAvatar } from '@components/UserAvatar';
import { UserProfilePopover } from '@components/UserProfilePopover';
import { CreateConversationDialog } from '@containers/CreateConversationDialog';
import { CallDialog } from '@containers/CallDialog';
import { CallDevicesDialog } from '@containers/CallDevicesDialog';
import { GroupMembersDialog } from '@containers/GroupMembersDialog';
import { GroupCallDialog } from '@containers/GroupCallDialog';
import { ForwardMessageDialog } from '@containers/ForwardMessageDialog';
import { ChangeMessageDialog } from '@containers/ChangeMessageDialog';
import { PinnedMessagesDialog } from '@containers/PinnedMessagesDialog';
import { useCreateDirectMutation, useDeleteSessionMutation, useGetPinnedMessagesQuery } from '@services/api/messenger';
import type { Message, User } from '@/types/messenger';
import { apiErrorMessage } from '@utils/apiError';
import { defaultCallDevices } from '@utils/callDevices';
import { useMessenger } from '@utils/hooks/useMessenger';
import { useDirectCall } from '@utils/hooks/useDirectCall';
import { useGroupCall } from '@utils/hooks/useGroupCall';
import { useChatNotifications } from '@utils/hooks/useChatNotifications';
import styles from './index.module.scss';

type DialogKind = 'direct' | 'group' | null;

export function MessengerWorkspace({ currentUser, onUserChange }: { currentUser: User; onUserChange: (user: User | null) => void }) {
  const messenger = useMessenger(currentUser);
  const notifications = useChatNotifications(messenger.socket, currentUser.id, messenger.selectedId, messenger.conversations);
  const [callDevices, setCallDevices] = useState(defaultCallDevices);
  const [callDevicesOpen, setCallDevicesOpen] = useState(false);
  const call = useDirectCall({ socket: messenger.socket, currentUser, devices: callDevices });
  const selectedGroup = messenger.selectedConversation?.type === 'GROUP' ? messenger.selectedConversation : null;
  const groupCall = useGroupCall({
    socket: messenger.socket, currentUser, devices: callDevices, selectedGroupId: selectedGroup?.id,
  });
  const activeGroupCall = groupCall.availableCall;
  const [dialogKind, setDialogKind] = useState<DialogKind>(null);
  const [membersOpen, setMembersOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [replyingTo, setReplyingTo] = useState<Message | null>(null);
  const [focusMessage, setFocusMessage] = useState<{ id: string; sequence: number; requestId: number } | null>(null);
  const [historyView, setHistoryView] = useState(0);
  const wideLayout = useMediaQuery('(min-width:1200px)');
  const [detailsOpen, setDetailsOpen] = useState(wideLayout);
  const [pinnedAnchorEl, setPinnedAnchorEl] = useState<HTMLElement | null>(null);
  const [forwardingMessage, setForwardingMessage] = useState<Message | null>(null);
  const [messageChange, setMessageChange] = useState<{ message: Message; mode: 'edit' | 'delete' } | null>(null);
  const [profileUser, setProfileUser] = useState<User | null>(null);
  const [profileAnchorEl, setProfileAnchorEl] = useState<HTMLElement | null>(null);
  const focusRequestRef = useRef(0);
  const requestedChat = useRef(new URLSearchParams(window.location.search).get('chat'));
  const [logout] = useDeleteSessionMutation();
  const [createDirect] = useCreateDirectMutation();
  const { data: pinnedMessages = [] } = useGetPinnedMessagesQuery(
    messenger.selectedConversation?.id ?? '',
    { skip: !messenger.selectedConversation }
  );

  const directPeer = useMemo(
    () => messenger.selectedConversation?.type === 'DIRECT'
      ? messenger.selectedConversation.members.find(({ user }) => user.id !== currentUser.id)?.user ?? null
      : null,
    [currentUser.id, messenger.selectedConversation]
  );

  const filteredConversations = useMemo(() => {
    const query = search.trim().toLocaleLowerCase('ru');
    if (!query) return messenger.conversations;
    return messenger.conversations.filter(({ displayTitle, lastMessage }) =>
      `${displayTitle} ${lastMessage?.body ?? ''}`.toLocaleLowerCase('ru').includes(query)
    );
  }, [messenger.conversations, search]);

  const directPeerOnline = Boolean(directPeer && messenger.onlineUserIds.has(directPeer.id));
  const { conversations, selectConversation } = messenger;

  useEffect(() => {
    const target = conversations.find(({ id }) => id === requestedChat.current);
    if (!target) return;
    requestedChat.current = null;
    void selectConversation(target);
  }, [conversations, selectConversation]);

  useEffect(() => {
    const openNotice = (event: Event) => {
      const id: unknown = (event as CustomEvent<unknown>).detail;
      const target = conversations.find((conversation) => conversation.id === id);
      if (target) void selectConversation(target);
    };
    window.addEventListener('messenger:open-notice', openNotice);
    return () => window.removeEventListener('messenger:open-notice', openNotice);
  }, [conversations, selectConversation]);
  const callDisabled = !directPeerOnline || messenger.connection !== 'online' || Boolean(call.session) || Boolean(groupCall.session);
  const groupCallDisabled = messenger.connection !== 'online' || Boolean(call.session) || Boolean(groupCall.session);

  useEffect(() => {
    setReplyingTo(null);
    setFocusMessage(null);
    setPinnedAnchorEl(null);
    setForwardingMessage(null);
    setMessageChange(null);
    setProfileUser(null);
    setProfileAnchorEl(null);
  }, [messenger.selectedId]);

  useEffect(() => {
    setDetailsOpen(wideLayout);
  }, [messenger.selectedId, wideLayout]);

  const handleLogout = async () => {
    try {
      await logout().unwrap();
      onUserChange(null);
    } catch (requestError) {
      messenger.setError(apiErrorMessage(requestError));
    }
  };

  const copyConversationLink = async (id: string) => {
    const url = new URL('/', window.location.origin);
    url.searchParams.set('chat', id);
    try {
      await navigator.clipboard.writeText(url.href);
    } catch {
      messenger.setError('Не удалось скопировать ссылку на беседу');
    }
  };

  const openDirectFromMessage = async (userId: string) => {
    try {
      const conversation = await createDirect(userId).unwrap();
      messenger.openCreatedConversation(conversation);
    } catch (requestError) {
      messenger.setError(apiErrorMessage(requestError));
    }
  };

  const callUser = async (userId: string) => {
    try {
      const conversation = await createDirect(userId).unwrap();
      messenger.openCreatedConversation(conversation);
      await call.startCall(conversation, 'audio');
    } catch (requestError) {
      messenger.setError(apiErrorMessage(requestError));
    }
  };

  const focusFoundMessage = (message: Message) => {
    focusRequestRef.current += 1;
    setFocusMessage({ id: message.id, sequence: message.sequence, requestId: focusRequestRef.current });
  };
  const activeConversation = messenger.selectedConversation;
  const firstSequence = messenger.messages[0]?.sequence;
  const showUnreadJump = activeConversation && firstSequence !== undefined
    && activeConversation.unreadCount > 0 && firstSequence > activeConversation.lastReadSequence + 1;

  return (
    <Box className={styles.workspace}>
      <Paper
        square
        className={`${styles.sidebar!} ${messenger.selectedConversation ? styles.sidebarHidden! : ''}`}
      >
        <Box className={styles.sidebarHeader}>
          <Typography variant="h5" className={styles.brand!}>Экспертиза</Typography>
          <Typography variant="body2" className={styles.subtitle!}>Корпоративный мессенджер</Typography>
          <Box className={styles.actions}>
            <Button fullWidth variant="contained" startIcon={<AddComment />} onClick={() => setDialogKind('direct')}>Новый чат</Button>
            <IconButton color="primary" onClick={() => setDialogKind('group')} aria-label="Создать группу"><GroupAdd /></IconButton>
          </Box>
          <TextField
            fullWidth
            size="small"
            placeholder="Поиск"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            className={styles.search!}
            InputProps={{ startAdornment: <InputAdornment position="start"><Search /></InputAdornment> }}
          />
        </Box>
        <Divider />
        <Box className={styles.conversationArea}>
          <ConversationList conversations={filteredConversations} selectedId={messenger.selectedId} onSelect={(conversation) => void messenger.selectConversation(conversation)} />
        </Box>
        <Divider />
        <Box className={styles.profile}>
          <Box className={styles.notificationSettings}>
            <Button size="small" aria-pressed={notifications.settings.sound} onClick={notifications.toggleSound}>
              {notifications.settings.sound ? 'Выключить звук' : 'Включить звук'}
            </Button>
            {notifications.permission === 'default' && (
              <Button size="small" onClick={() => void notifications.requestPermission().catch(() => undefined)}>
                Уведомления браузера
              </Button>
            )}
          </Box>
          <Box className={styles.profileRow}>
            <UserAvatar user={currentUser} size={38} />
            <Box className={styles.profileText}>
              <Typography className={styles.profileName!} noWrap>{currentUser.displayName}</Typography>
              <ConnectionStatus state={messenger.connection} onRetry={() => void messenger.retrySynchronization()} />
            </Box>
            <IconButton size="small" onClick={() => void handleLogout()} aria-label="Сменить пользователя"><Logout /></IconButton>
            <IconButton size="small" title="Устройства для звонков" aria-label="Устройства для звонков"
              onClick={() => setCallDevicesOpen(true)}><SettingsVoice /></IconButton>
          </Box>
        </Box>
      </Paper>

      <Paper
        square
        className={styles.content!}
      >
        {messenger.selectedConversation ? (
          <>
            <Box className={styles.contentHeader}>
              <IconButton className={styles.backButton!} onClick={messenger.closeConversation} aria-label="Назад к беседам">
                <ArrowBack />
              </IconButton>
              <Box>
                <Typography variant="h6" className={styles.conversationTitle!}>{messenger.selectedConversation.displayTitle}</Typography>
                {messenger.selectedConversation.type === 'GROUP' ? (
                  <Button
                    size="small"
                    variant="text"
                    color="inherit"
                    aria-label="Показать участников группы"
                    onClick={() => setMembersOpen(true)}
                    className={styles.membersButton!}
                  >
                    {messenger.selectedConversation.members.length} участников
                  </Button>
                ) : (
                  <PresenceIndicator online={directPeerOnline} />
                )}
              </Box>
              {messenger.selectedConversation.type === 'DIRECT' && (
                <ConversationSearch
                  key={messenger.selectedConversation.id}
                  onSearch={messenger.searchConversationMessages}
                  revision={messenger.searchRevision}
                  onSelect={focusFoundMessage}
                />
              )}
              <Box className={styles.headerActions}>
                <IconButton title="Скопировать ссылку на беседу" aria-label="Скопировать ссылку на беседу"
                  onClick={() => void copyConversationLink(messenger.selectedConversation!.id)}>
                  <LinkIcon />
                </IconButton>
                <IconButton aria-label="Приглушить уведомления" title="Приглушить уведомления"
                  aria-pressed={notifications.settings.muted.includes(messenger.selectedConversation.id)}
                  onClick={() => notifications.toggleMute(messenger.selectedConversation!.id)}>
                  {notifications.settings.muted.includes(messenger.selectedConversation.id)
                    ? <NotificationsOffOutlined />
                    : <NotificationsNone />}
                </IconButton>
                {messenger.selectedConversation.type === 'GROUP' && (
                  <IconButton
                    color={detailsOpen ? 'primary' : 'default'}
                    onClick={() => setDetailsOpen((open) => !open)}
                    aria-label={detailsOpen ? 'Скрыть участников' : 'Показать участников'}
                  >
                    <PeopleAltOutlined />
                  </IconButton>
                )}
                <IconButton
                  color={pinnedMessages.length > 0 ? 'primary' : 'default'}
                  onClick={(event) => setPinnedAnchorEl(event.currentTarget)}
                  aria-label="Закреплённые сообщения"
                >
                  <PushPinOutlined />
                </IconButton>
                {messenger.selectedConversation.type === 'DIRECT' && (
                  <Box className={styles.callActions}>
                  <IconButton
                    color="primary"
                    disabled={callDisabled}
                    onClick={() => void call.startCall(messenger.selectedConversation!, 'audio')}
                    aria-label="Начать аудиозвонок"
                  >
                    <Call />
                  </IconButton>
                  <IconButton
                    color="primary"
                    disabled={callDisabled}
                    onClick={() => void call.startCall(messenger.selectedConversation!, 'video')}
                    aria-label="Начать видеозвонок"
                  >
                    <Videocam />
                  </IconButton>
                  </Box>
                )}
                {selectedGroup && !activeGroupCall && (
                  <Box className={styles.callActions}>
                    <IconButton
                      color="primary"
                      disabled={groupCallDisabled}
                      onClick={() => void groupCall.joinCall(messenger.selectedConversation!, 'audio')}
                      aria-label="Начать групповой аудиозвонок"
                    >
                      <Call />
                    </IconButton>
                    <IconButton
                      color="primary"
                      disabled={groupCallDisabled}
                      onClick={() => void groupCall.joinCall(messenger.selectedConversation!, 'video')}
                      aria-label="Начать групповой видеозвонок"
                    >
                      <Videocam />
                    </IconButton>
                  </Box>
                )}
              </Box>
            </Box>
            {selectedGroup && activeGroupCall && !groupCall.session && (
              <Box className={styles.groupCallBanner}>
                <Typography variant="body2">
                  {activeGroupCall.mode === 'video' ? 'Групповой видеозвонок' : 'Групповой аудиозвонок'}
                  {' · '}{activeGroupCall.participantCount}
                </Typography>
                <Button size="small" variant="contained" disabled={groupCallDisabled}
                  onClick={() => void groupCall.joinCall(selectedGroup, activeGroupCall.mode, false, activeGroupCall.id)}>
                  Войти
                </Button>
                {activeGroupCall.mode === 'video' && (
                  <Button size="small" disabled={groupCallDisabled}
                    onClick={() => void groupCall.joinCall(selectedGroup, 'video', true, activeGroupCall.id)}>
                    Только звук
                  </Button>
                )}
              </Box>
            )}
            <Box className={styles.conversationShell}>
              <Box className={styles.chatColumn}>
                <MessageList
                  key={`${messenger.selectedConversation.id}:${historyView}`}
                  messages={messenger.messages}
                  pending={messenger.pending}
                  members={messenger.selectedConversation.members}
                  currentUserId={currentUser.id}
                  onlineUserIds={messenger.onlineUserIds}
                  groupLayout={messenger.selectedConversation.type === 'GROUP'}
                  loading={messenger.historyLoading}
                  loadingOlder={messenger.olderLoading}
                  loadingNewer={messenger.newerLoading}
                  canLoadOlder={messenger.hasOlder}
                  canLoadNewer={messenger.hasNewer}
                  onLoadOlder={() => void messenger.loadOlder()}
                  onLoadNewer={() => void messenger.loadNewer()}
                  {...(showUnreadJump && activeConversation ? {
                    onLoadUnread: () => void messenger.loadUnread(activeConversation).then((message) => {
                      if (message) focusFoundMessage(message);
                    }),
                  } : {})}
                  onRetry={(id) => void messenger.retryMessage(id)}
                  onDiscard={(id) => void messenger.discardMessage(id)}
                  onReply={setReplyingTo}
                  onToggleReaction={(messageId, emoji) => void messenger.toggleReaction(messageId, emoji)}
                  onWriteDirect={(userId) => void openDirectFromMessage(userId)}
                  onOpenProfile={(user, anchorEl) => {
                    setProfileUser(user);
                    setProfileAnchorEl(anchorEl);
                  }}
                  onEnsureMessage={messenger.ensureMessage}
                  focusMessage={focusMessage}
                  onTogglePin={(messageId) => void messenger.togglePin(messageId)}
                  onForward={setForwardingMessage}
                  onEdit={(message) => setMessageChange({ message, mode: 'edit' })}
                  onDelete={(message) => setMessageChange({ message, mode: 'delete' })}
                  onReadThrough={messenger.markVisibleRead}
                  readEnabled={messenger.connection === 'online'}
                  onLatest={() => {
                    if (!messenger.selectedConversation) return;
                    setFocusMessage(null);
                    setHistoryView((view) => view + 1);
                    void messenger.selectConversation(messenger.selectedConversation);
                  }}
                />
                <MessageComposer
                  key={`${currentUser.id}:${messenger.selectedConversation.id}`}
                  draftKey={`ems-messenger:draft:${currentUser.id}:${messenger.selectedConversation.id}`}
                  replyTo={replyingTo}
                  onCancelReply={() => setReplyingTo(null)}
                  conversationId={messenger.selectedConversation.id}
                  connected={messenger.connection === 'online'}
                  onAttachmentsSent={(message) => {
                    messenger.acceptAttachment(message);
                    setReplyingTo((current) => current === replyingTo ? null : current);
                  }}
                  onSend={async (body) => {
                    const saved = await messenger.sendMessage(body, replyingTo ?? undefined);
                    if (saved) setReplyingTo((current) => current === replyingTo ? null : current);
                    return saved;
                  }}
                />
              </Box>
              {messenger.selectedConversation.type === 'GROUP' && detailsOpen && (
                <ConversationDetailsPanel
                  key={messenger.selectedConversation.id}
                  conversation={messenger.selectedConversation}
                  currentUserId={currentUser.id}
                  onlineUserIds={messenger.onlineUserIds}
                  onSearch={messenger.searchConversationMessages}
                  searchRevision={messenger.searchRevision}
                  onSelectMessage={focusFoundMessage}
                  onOpenProfile={(user, anchorEl) => {
                    setProfileUser(user);
                    setProfileAnchorEl(anchorEl);
                  }}
                  onManageMembers={() => setMembersOpen(true)}
                />
              )}
            </Box>
          </>
        ) : (
          <Box className={styles.emptyContent}>
            <Box className={styles.emptyText}>
              <Typography variant="h5" className={styles.emptyTitle!}>Выберите беседу</Typography>
              <Typography className={styles.emptyDescription!}>Или создайте новый личный чат или группу.</Typography>
            </Box>
          </Box>
        )}
      </Paper>

      <CreateConversationDialog
        kind={dialogKind}
        users={messenger.users}
        currentUserId={currentUser.id}
        onClose={() => setDialogKind(null)}
        onCreated={(conversation) => {
          setDialogKind(null);
          messenger.openCreatedConversation(conversation);
        }}
      />
      <GroupMembersDialog
        conversation={
          messenger.selectedConversation?.type === 'GROUP'
            ? messenger.selectedConversation
            : null
        }
        currentUserId={currentUser.id}
        onlineUserIds={messenger.onlineUserIds}
        users={messenger.users}
        open={membersOpen && messenger.selectedConversation?.type === 'GROUP'}
        onClose={() => setMembersOpen(false)}
        onOpenConversation={(conversation) => {
          setMembersOpen(false);
          messenger.openCreatedConversation(conversation);
        }}
        onConversationUpdated={(conversation) => messenger.openCreatedConversation(conversation)}
        onLeave={() => {
          setMembersOpen(false);
          messenger.closeConversation();
        }}
      />
      <PinnedMessagesDialog
        conversationId={messenger.selectedConversation?.id ?? null}
        anchorEl={pinnedAnchorEl}
        open={Boolean(pinnedAnchorEl)}
        onClose={() => setPinnedAnchorEl(null)}
        onSelect={focusFoundMessage}
        onTogglePin={(messageId) => void messenger.togglePin(messageId)}
      />
      {messageChange && (
        <ChangeMessageDialog
          key={messageChange.message.id}
          {...messageChange}
          onClose={() => setMessageChange(null)}
          onSaved={(message) => {
            messenger.applyMessageUpdate(message);
            setReplyingTo((current) => current?.id === message.id ? (message.deletedAt ? null : message) : current);
            setMessageChange((current) => current === messageChange ? null : current);
          }}
        />
      )}
      <ForwardMessageDialog
        message={forwardingMessage}
        conversations={messenger.conversations}
        onClose={() => setForwardingMessage(null)}
        onForward={messenger.forwardMessage}
      />
      <UserProfilePopover
        user={profileUser}
        anchorEl={profileAnchorEl}
        online={Boolean(profileUser && messenger.onlineUserIds.has(profileUser.id))}
        own={profileUser?.id === currentUser.id}
        onClose={() => {
          setProfileUser(null);
          setProfileAnchorEl(null);
        }}
        onWrite={(userId) => void openDirectFromMessage(userId)}
        onCall={(userId) => void callUser(userId)}
      />
      <CallDialog
        session={call.session}
        localStream={call.localStream}
        remoteStream={call.remoteStream}
        muted={call.muted}
        cameraOff={call.cameraOff}
        onAccept={(audioOnly) => void call.acceptCall(audioOnly)}
        onOpenDevices={() => setCallDevicesOpen(true)}
        notice={call.notice}
        onReject={call.rejectCall}
        onEnd={call.endCall}
        onToggleMute={call.toggleMute}
        onToggleCamera={call.toggleCamera}
      />
      <GroupCallDialog
        session={groupCall.session}
        currentUser={currentUser}
        localStream={groupCall.localStream}
        remoteStreams={groupCall.remoteStreams}
        muted={groupCall.muted}
        cameraOff={groupCall.cameraOff}
        reconnectingPeers={groupCall.reconnectingPeers}
        onLeave={groupCall.leaveCall}
        onToggleMute={groupCall.toggleMute}
        onToggleCamera={groupCall.toggleCamera}
      />
      {callDevicesOpen && <CallDevicesDialog devices={callDevices} onChange={setCallDevices}
        onClose={() => setCallDevicesOpen(false)} />}
      <Snackbar open={Boolean(notifications.notice)} autoHideDuration={5000} onClose={notifications.dismiss}
        message={notifications.notice ? `${notifications.notice.title} · ${notifications.notice.body}` : ''}
        action={<Button color="inherit" onClick={() => {
          window.dispatchEvent(new CustomEvent('messenger:open-notice', { detail: notifications.notice?.conversationId }));
          notifications.dismiss();
        }}>Открыть</Button>}
      />
      <Snackbar open={Boolean(messenger.error)} autoHideDuration={5000} onClose={() => messenger.setError(null)}>
        <Alert severity="error" onClose={() => messenger.setError(null)}>{messenger.error}</Alert>
      </Snackbar>
      <Snackbar open={Boolean(call.notice) && call.session?.status !== 'ringing'} autoHideDuration={5000} onClose={() => call.setNotice(null)}>
        <Alert severity="info" onClose={() => call.setNotice(null)}>{call.notice}</Alert>
      </Snackbar>
      <Snackbar open={Boolean(groupCall.notice)} autoHideDuration={5000} onClose={() => groupCall.setNotice(null)}>
        <Alert severity="info" onClose={() => groupCall.setNotice(null)}>{groupCall.notice}</Alert>
      </Snackbar>
    </Box>
  );
}
