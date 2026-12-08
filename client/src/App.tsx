import { useEffect, useState } from 'react';
import { Alert, Box, Button, CircularProgress, Stack, Typography } from '@mui/material';

import { API_URL } from '@config/index';
import { DevLogin } from '@containers/DevLogin';
import { messengerApi, useGetAuthModeQuery, useLazyGetMeQuery } from '@services/api/messenger';
import { useAppDispatch } from '@store/index';
import type { User } from '@/types/messenger';
import { MessengerPage } from '@pages/Messenger';
import styles from './App.module.scss';

export default function App() {
  const dispatch = useAppDispatch();
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [getMe, { isLoading }] = useLazyGetMeQuery();
  const [bootstrapped, setBootstrapped] = useState(false);
  const { data: auth, isFetching: authLoading, isError: authError, refetch } = useGetAuthModeQuery();
  const [sessionEnded, setSessionEnded] = useState(false);

  useEffect(() => {
    let active = true;
    const request = getMe();
    void request
      .unwrap()
      .then((user) => { if (active) setCurrentUser(user); })
      .catch(() => { if (active) setCurrentUser(null); })
      .finally(() => { if (active) setBootstrapped(true); });
    return () => {
      active = false;
    };
  }, [getMe]);

  useEffect(() => {
    if (!currentUser) return;
    const endSession = () => {
      setCurrentUser(null);
      setSessionEnded(true);
      for (const query of dispatch(messengerApi.util.getRunningQueriesThunk())) query.abort();
      for (const mutation of dispatch(messengerApi.util.getRunningMutationsThunk())) mutation.abort();
      dispatch(messengerApi.util.resetApiState());
    };
    window.addEventListener('messenger:session-ended', endSession);
    return () => window.removeEventListener('messenger:session-ended', endSession);
  }, [currentUser, dispatch]);

  if (!bootstrapped || isLoading || (!currentUser && authLoading)) {
    return (
      <Box className={styles.loader}>
        <CircularProgress aria-label="Загрузка мессенджера" />
      </Box>
    );
  }

  if (currentUser) return (
    <MessengerPage key={currentUser.id} currentUser={currentUser} onUserChange={(user) => {
      if (!user) {
        for (const query of dispatch(messengerApi.util.getRunningQueriesThunk())) query.abort();
        for (const mutation of dispatch(messengerApi.util.getRunningMutationsThunk())) mutation.abort();
        dispatch(messengerApi.util.resetApiState());
      }
      setSessionEnded(false);
      setCurrentUser(user);
    }} />
  );

  if (auth?.mode === 'demo') return <DevLogin onLogin={setCurrentUser} />;
  const parameters = new URLSearchParams(window.location.search);
  const loginUrl = new URL('/api/v1/auth/login', API_URL);
  const chat = parameters.get('chat');
  if (chat) loginUrl.searchParams.set('chat', chat);
  return (
    <Box className={styles.loader}>
      <Stack className={styles.signIn!} spacing={2}>
        <Typography variant="h5" component="h1">EMS Мессенджер</Typography>
        {sessionEnded && <Alert severity="info">Сессия завершилась. Войдите снова.</Alert>}
        {parameters.get('login') === 'failed' && <Alert severity="error">Корпоративный вход не выполнен.</Alert>}
        {auth?.mode === 'keycloak' && <Button variant="contained" href={loginUrl.href}>Войти через Keycloak</Button>}
        {auth?.mode === 'disabled' && <Alert severity="warning">Вход отключён.</Alert>}
        {authError && <Button onClick={() => void refetch()}>Повторить подключение</Button>}
      </Stack>
    </Box>
  );
}
