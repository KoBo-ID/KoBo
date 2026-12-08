import type { PartnerConnectionView, PartnerMessageView } from '@kobo/shared/types';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Flag, MessageCircle } from 'lucide-react';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';

import { messageForError } from '../../lib/errors';
import {
  formatChatTime,
  MATCH_BASE,
  refusalMessage,
  useInvalidateMatching,
  usePageActive,
} from '../../lib/matching';
import { useTRPC } from '../../lib/trpc';
import { Button } from '../ui/Button';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { Notice } from '../ui/Notice';
import { ErrorState } from '../ui/QueryState';
import { Skeleton } from '../ui/Skeleton';
import { BlockButton } from './BlockButton';
import { MatchEmptyState } from './EmptyState';
import { ReportDialog } from './ReportDialog';

import '../../styles/matching-chat.css';
import '../../styles/matching.css';

const MAX_MESSAGE_LENGTH = 1000;
const POLL_INTERVAL_MS = 10_000;
const NEAR_BOTTOM_PX = 80;

const getEndedNotice = (connection: PartnerConnectionView): string => {
  if (connection.endReason === 'BLOCKED') {
    return 'Kamu sudah memblokir pengguna ini. Obrolan hanya bisa dibaca.';
  }

  if (connection.endReason === 'PROFILE_DELETED') {
    return 'Obrolan ini hanya bisa dibaca karena profil lawan bicara sudah dihapus.';
  }

  return 'Koneksi ini sudah berakhir, jadi obrolan hanya bisa dibaca.';
};

export const ChatThread: React.FC<{ connection: PartnerConnectionView }> = ({ connection }) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const invalidate = useInvalidateMatching();
  const isPageActive = usePageActive();
  const id = connection.id;
  const partner = connection.partner;

  const query = useInfiniteQuery({
    ...trpc.matching.message.list.infiniteQueryOptions(
      { connectionId: id, limit: 30 },
      { getNextPageParam: (last) => last.nextCursor ?? undefined },
    ),
    refetchInterval: isPageActive ? POLL_INTERVAL_MS : false,
    retry: false,
  });
  const messages: PartnerMessageView[] = [];
  const seen = new Set<string>();
  const reversedPages = [...(query.data?.pages ?? [])].reverse();

  for (const page of reversedPages) {
    for (const message of page.items) {
      if (!seen.has(message.id)) {
        seen.add(message.id);
        messages.push(message);
      }
    }
  }

  const canSend = (query.data?.pages[0]?.canSend ?? false) && !connection.endedAt;
  const reversedMessages = [...messages].reverse();
  const latestIncoming = reversedMessages.find((message) => !message.mine)?.id ?? null;

  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const restore = useRef<{ height: number; top: number } | null>(null);

  const onScroll = () => {
    const element = scroller.current;

    if (element) {
      const distanceFromBottom = element.scrollHeight - element.scrollTop - element.clientHeight;
      pinned.current = distanceFromBottom < NEAR_BOTTOM_PX;
    }
  };

  useLayoutEffect(() => {
    const element = scroller.current;

    if (!element) {
      return;
    }

    if (restore.current) {
      element.scrollTop = element.scrollHeight - restore.current.height + restore.current.top;
      restore.current = null;
    } else if (pinned.current) {
      element.scrollTop = element.scrollHeight;
    }
  }, [messages.length]);

  const loadOlder = () => {
    const element = scroller.current;

    if (element) {
      restore.current = { height: element.scrollHeight, top: element.scrollTop };
    }

    void query.fetchNextPage();
  };

  const lastMarked = useRef<string | null>(null);
  const firstRun = useRef(true);
  const markRead = useMutation({
    ...trpc.matching.message.markRead.mutationOptions(),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: trpc.matching.message.unreadCount.queryKey(),
      });
      void queryClient.invalidateQueries({ queryKey: trpc.matching.connection.list.queryKey() });
    },
  });
  const { mutate: markReadNow } = markRead;

  useEffect(() => {
    if (!isPageActive || !query.isSuccess) {
      return;
    }

    const isInitialRun = firstRun.current;
    firstRun.current = false;

    if (!latestIncoming || lastMarked.current === latestIncoming) {
      return;
    }

    if (isInitialRun && connection.unread === 0) {
      lastMarked.current = latestIncoming;
      return;
    }

    lastMarked.current = latestIncoming;
    markReadNow({ connectionId: id });
  }, [isPageActive, query.isSuccess, latestIncoming, connection.unread, id, markReadNow]);

  const known = useRef<Set<string> | null>(null);
  const [announce, setAnnounce] = useState('');

  useEffect(() => {
    if (!query.isSuccess) {
      return;
    }

    const knownIds = known.current;

    if (knownIds === null) {
      known.current = new Set(seen);
      return;
    }

    const fresh = messages.filter((message) => !knownIds.has(message.id) && !message.mine);

    for (const message of messages) {
      knownIds.add(message.id);
    }

    const latestFresh = fresh[fresh.length - 1];

    if (latestFresh) {
      setAnnounce(`Pesan baru dari ${partner.displayName}: ${latestFresh.body}`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages.length, query.isSuccess]);

  const [text, setText] = useState('');
  const [confirmBody, setConfirmBody] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const send = useMutation({
    ...trpc.matching.message.send.mutationOptions(),
    onSuccess: (result, variables) => {
      if (!result.sent) {
        setConfirmBody(variables.body);
        return;
      }

      setText('');
      setConfirmBody(null);
      setSendError(null);
      pinned.current = true;
      void query.refetch();
      void queryClient.invalidateQueries({ queryKey: trpc.matching.connection.list.queryKey() });
    },
    onError: (error) => {
      setConfirmBody(null);
      setSendError(refusalMessage(error));
    },
  });

  const submit = (confirmContact?: boolean) => {
    const body = (confirmBody ?? text).trim();

    if (!body || body.length > MAX_MESSAGE_LENGTH || send.isPending) {
      return;
    }

    setSendError(null);
    const payload = confirmContact
      ? { connectionId: id, body, confirmContact: true }
      : { connectionId: id, body };
    send.mutate(payload);
  };

  const [isEndDialogOpen, setIsEndDialogOpen] = useState(false);
  const [endError, setEndError] = useState<string | null>(null);
  const [report, setReport] = useState<{ messageId?: string } | null>(null);
  const end = useMutation({
    ...trpc.matching.connection.end.mutationOptions(),
    onSuccess: () => {
      setIsEndDialogOpen(false);
      void invalidate();
    },
    onError: (error) => setEndError(messageForError(error)),
  });
  const isLive = !connection.endedAt;
  const profileId = partner.profileId;
  const readonlyNotice = connection.endedAt
    ? getEndedNotice(connection)
    : 'Obrolan ini hanya bisa dibaca saat ini.';

  return (
    <section className="mc-thread" aria-label={`Obrolan dengan ${partner.displayName}`}>
      <header className="mc-thread__head">
        <h2 className="mc-thread__name">{partner.displayName}</h2>
        <div className="mt-row">
          {isLive && (
            <Link to={`${MATCH_BASE}/kos/${id}`} className="mc-link">
              Cari kos bersama
            </Link>
          )}
          {isLive && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setEndError(null);
                setIsEndDialogOpen(true);
              }}
            >
              Akhiri koneksi
            </Button>
          )}
          {profileId && (
            <Button
              size="sm"
              variant="ghost"
              icon={<Flag size={14} />}
              onClick={() => setReport({})}
            >
              Laporkan
            </Button>
          )}
          {profileId && connection.endReason !== 'BLOCKED' && (
            <BlockButton
              profileId={profileId}
              displayName={partner.displayName}
              variant="ghost"
            />
          )}
        </div>
      </header>

      <div
        className="mc-thread__body"
        ref={scroller}
        onScroll={onScroll}
        aria-busy={query.isFetching}
      >
        {query.isPending && (
          <div className="mt-stack" aria-label="Memuat pesan">
            <Skeleton height="2.5rem" width="60%" borderRadius="var(--radius-lg)" />
            <Skeleton
              height="2.5rem"
              width="45%"
              borderRadius="var(--radius-lg)"
              style={{ alignSelf: 'flex-end' }}
            />
            <Skeleton height="2.5rem" width="55%" borderRadius="var(--radius-lg)" />
          </div>
        )}
        {query.isError && (
          <ErrorState
            message={messageForError(query.error)}
            onRetry={() => void query.refetch()}
            minHeight="10rem"
          />
        )}
        {query.isSuccess && (
          <>
            {query.hasNextPage && (
              <div className="mc-older">
                <Button
                  size="sm"
                  variant="outline"
                  isLoading={query.isFetchingNextPage}
                  onClick={loadOlder}
                >
                  Pesan lebih lama
                </Button>
              </div>
            )}
            {messages.length === 0 && (
              <MatchEmptyState
                icon={<MessageCircle size={36} />}
                title="Sapa calon teman sekamarmu"
              >
                Mulai dengan perkenalan singkat: jurusan, jam kuliah, dan kebiasaan di kos. Jangan
                bagikan nomor atau tautan sebelum kamu nyaman.
              </MatchEmptyState>
            )}
            <ol className="mc-msgs">
              {messages.map((message) => (
                <li key={message.id} className="mc-msg" data-mine={message.mine}>
                  <p className="mc-msg__body">{message.body}</p>
                  <span className="mc-msg__meta">
                    {formatChatTime(message.createdAt)}
                    {!message.mine && profileId && (
                      <button
                        type="button"
                        className="mc-msg__report"
                        onClick={() => setReport({ messageId: message.id })}
                        aria-label={`Laporkan pesan dari ${partner.displayName}`}
                      >
                        Laporkan
                      </button>
                    )}
                  </span>
                </li>
              ))}
            </ol>
          </>
        )}
      </div>
      <div className="mc-sr" role="status" aria-live="polite">{announce}</div>

      {query.isSuccess && (canSend ? (
        <form
          className="mc-composer"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          {confirmBody && (
            <div className="mc-warn" role="alert">
              <p><strong>Yakin bagikan kontak?</strong> Bagikan hanya jika sudah nyaman.</p>
              <div className="mt-row">
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  isLoading={send.isPending}
                  onClick={() => submit(true)}
                >
                  Kirim
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={send.isPending}
                  onClick={() => setConfirmBody(null)}
                >
                  Batal
                </Button>
              </div>
            </div>
          )}
          {sendError && <Notice tone="error">{sendError}</Notice>}
          <label htmlFor={`chat-${id}`} className="mc-sr">Tulis pesan</label>
          <textarea
            id={`chat-${id}`}
            className="mt-textarea mc-input"
            rows={2}
            value={text}
            readOnly={send.isPending}
            maxLength={MAX_MESSAGE_LENGTH}
            placeholder="Tulis pesan. Enter untuk kirim, Shift+Enter untuk baris baru."
            aria-describedby={`chat-${id}-count`}
            onChange={(event) => {
              setText(event.target.value);

              if (confirmBody) {
                setConfirmBody(null);
              }

              if (sendError) {
                setSendError(null);
              }
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                submit();
              }
            }}
          />
          <div className="mc-composer__foot">
            <span id={`chat-${id}-count`} className="mt-counter" aria-live="off">
              {text.length}/{MAX_MESSAGE_LENGTH}
            </span>
            <Button
              type="submit"
              size="md"
              variant="primary"
              isLoading={send.isPending}
              disabled={send.isPending || !text.trim()}
            >
              Kirim
            </Button>
          </div>
        </form>
      ) : (
        <p className="mc-readonly" role="note">
          {readonlyNotice}
        </p>
      ))}

      {isEndDialogOpen && (
        <ConfirmDialog
          title="Akhiri koneksi?"
          message={
            <>
              Obrolan menjadi hanya-baca dan daftar kos bersama dibekukan. Kamu bisa mengajak orang
              lain lagi setelahnya.
              {endError && (
                <span style={{ display: 'block', marginTop: '0.75rem' }}>
                  <Notice tone="error">{endError}</Notice>
                </span>
              )}
            </>
          }
          confirmLabel="Akhiri koneksi"
          danger
          busy={end.isPending}
          onConfirm={() => {
            setEndError(null);
            end.mutate({ connectionId: id });
          }}
          onCancel={() => setIsEndDialogOpen(false)}
        />
      )}
      {report && profileId && (
        <ReportDialog
          profileId={profileId}
          displayName={partner.displayName}
          connectionId={id}
          messageId={report.messageId}
          onClose={() => setReport(null)}
        />
      )}
    </section>
  );
};
