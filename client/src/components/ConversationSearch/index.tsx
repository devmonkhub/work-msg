import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Close, KeyboardArrowDown, KeyboardArrowUp, Search } from '@mui/icons-material';
import { Box, CircularProgress, IconButton, InputAdornment, TextField, Tooltip, Typography } from '@mui/material';

import type { Message } from '@/types/messenger';
import styles from './index.module.scss';

type ConversationSearchProps = {
  onSearch: (query: string, before?: number) => Promise<Message[]>;
  onSelect: (message: Message) => void;
  compact?: boolean;
  revision: number;
};

export function ConversationSearch({ onSearch, onSelect, compact = false, revision }: ConversationSearchProps) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Message[]>([]);
  const [currentIndex, setCurrentIndex] = useState(-1);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [submittedQuery, setSubmittedQuery] = useState('');
  const [hasMore, setHasMore] = useState(false);
  const requestId = useRef(0);
  const previousRevision = useRef(revision);

  useEffect(() => {
    if (previousRevision.current === revision) return;
    previousRevision.current = revision;
    if (!submittedQuery) return;
    const id = ++requestId.current;
    void onSearch(submittedQuery).then((found) => {
      if (id !== requestId.current) return;
      setHasMore(found.length > 50);
      setResults(found.slice(0, 50));
      setCurrentIndex(found.length ? 0 : -1);
      setLoading(false);
    });
  }, [onSearch, revision, submittedQuery]);

  const selectIndex = (index: number, messages = results) => {
    if (messages.length === 0) return;
    setCurrentIndex(index);
    const message = messages[index];
    if (message) onSelect(message);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const cleanQuery = query.trim();
    if (!cleanQuery) return;
    const id = ++requestId.current;
    setLoading(true);
    const found = await onSearch(cleanQuery);
    if (id !== requestId.current) return;
    setSubmittedQuery(cleanQuery);
    setHasMore(found.length > 50);
    setResults(found.slice(0, 50));
    setSearched(true);
    setCurrentIndex(found.length > 0 ? 0 : -1);
    if (found[0]) onSelect(found[0]);
    setLoading(false);
  };

  const next = async () => {
    if (currentIndex + 1 < results.length) {
      selectIndex(currentIndex + 1);
      return;
    }
    const before = results.at(-1)?.sequence;
    if (!hasMore || before === undefined) return;
    const id = ++requestId.current;
    setLoading(true);
    const found = await onSearch(submittedQuery, before);
    if (id !== requestId.current) return;
    const merged = [...results, ...found.slice(0, 50)];
    setHasMore(found.length > 50);
    setResults(merged);
    if (found.length) selectIndex(results.length, merged);
    setLoading(false);
  };

  const clear = () => {
    requestId.current += 1;
    setLoading(false);
    setHasMore(false);
    setQuery('');
    setResults([]);
    setCurrentIndex(-1);
    setSearched(false);
  };

  return (
    <Box
      component="form"
      className={`${styles.search!} ${compact ? styles.compact! : ''}`}
      onSubmit={(event) => void submit(event)}
    >
      <TextField
        size="small"
        value={query}
        placeholder="Поиск в беседе"
        onChange={(event) => setQuery(event.target.value)}
        className={styles.field!}
        InputProps={{
          startAdornment: (
            <InputAdornment position="start">
              <IconButton type="submit" size="small" aria-label="Найти в беседе"><Search fontSize="small" /></IconButton>
            </InputAdornment>
          ),
          endAdornment: query && (
            <InputAdornment position="end">
              <IconButton size="small" onClick={clear} aria-label="Очистить поиск"><Close fontSize="small" /></IconButton>
            </InputAdornment>
          ),
        }}
      />
      {loading ? (
        <CircularProgress size={20} />
      ) : results.length > 0 ? (
        <>
          <Typography variant="caption" className={styles.counter!}>{currentIndex + 1}/{results.length}{hasMore ? '+' : ''}</Typography>
          <Tooltip title="Предыдущее совпадение">
            <IconButton size="small" disabled={currentIndex <= 0} onClick={() => selectIndex(currentIndex - 1)} aria-label="Предыдущее совпадение">
              <KeyboardArrowUp />
            </IconButton>
          </Tooltip>
          <Tooltip title="Следующее совпадение">
            <IconButton size="small" disabled={!hasMore && currentIndex >= results.length - 1} onClick={() => void next()} aria-label="Следующее совпадение">
              <KeyboardArrowDown />
            </IconButton>
          </Tooltip>
        </>
      ) : searched ? (
        <Typography variant="caption" className={styles.counter!}>0</Typography>
      ) : null}
    </Box>
  );
}
