import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Send, ShieldCheck, Star } from 'lucide-react';
import React, { useEffect, useMemo, useState } from 'react';

import type { OwnerReview } from '../../../../backend/src/trpc/router';
import { OwnerPageHeader } from '../../components/owner/OwnerPageHeader';
import { Avatar } from '../../components/ui/Avatar';
import { Button } from '../../components/ui/Button';
import { ErrorState } from '../../components/ui/QueryState';
import { Skeleton } from '../../components/ui/Skeleton';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { messageForError } from '../../lib/errors';
import { useOwnerWorkspace } from '../../lib/ownerWorkspace';
import { useTRPC } from '../../lib/trpc';
import { useAppStore } from '../../store/AppContext';
import { formatLongDate } from '../../utils/kosDetail';
import '../../styles/owner-reviews.css';

const SUB_LABELS: { key: keyof OwnerReview['subRatings']; label: string }[] = [
  { key: 'cleanliness', label: 'Kebersihan' },
  { key: 'wifi', label: 'Wi-Fi' },
  { key: 'owner', label: 'Respon pemilik' },
  { key: 'quietness', label: 'Ketenangan' },
];

type Filter = 'all' | 'unanswered' | 1 | 2 | 3 | 4 | 5;
const PAGE_SIZE = 10;
const CLAMP_CHARS = 220;
const MAX_RATING = 5;
const REPLY_MAX_LENGTH = 1000;
const SKELETON_ROW_COUNT = 4;
const RATING_LEVELS = [5, 4, 3, 2, 1] as const;

const formatRating = (value: number) =>
  value.toLocaleString('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

const emptyText = (filter: Filter): string => {
  if (filter === 'unanswered') {
    return 'Semua ulasan sudah dibalas.';
  }
  if (filter === 'all') {
    return 'Belum ada ulasan.';
  }
  return `Belum ada ulasan bintang ${filter}.`;
};

const matchesFilter = (review: OwnerReview, filter: Filter): boolean => {
  if (filter === 'all') {
    return true;
  }
  if (filter === 'unanswered') {
    return !review.ownerReply;
  }
  return review.rating === filter;
};

const ReviewRow: React.FC<{
  review: OwnerReview;
  editing: boolean;
  replyText: string;
  setReplyText: (text: string) => void;
  onStart: () => void;
  onCancel: () => void;
  onSend: () => void;
  sending: boolean;
}> = ({ review, editing, replyText, setReplyText, onStart, onCancel, onSend, sending }) => {
  const [isExpanded, setIsExpanded] = useState(false);
  const isLongComment = review.comment.length > CLAMP_CHARS;
  const populatedSubRatings = SUB_LABELS.filter(({ key }) => review.subRatings[key] !== null);
  const fieldId = `reply-${review.id}`;

  return (
    <li className="rv-row" data-testid="owner-review">
      <Avatar src={review.authorAvatar} name={review.authorName} size={40} />
      <div className="rv-main">
        <div className="rv-head">
          <div className="rv-who">
            <span className="rv-name">{review.authorName}</span>
            {review.verified && (
              <span className="rv-verified" title="Mahasiswa terverifikasi">
                <ShieldCheck size={13} aria-hidden="true" />
                <span>Mahasiswa terverifikasi</span>
              </span>
            )}
            <span className="rv-meta">
              {review.authorCampus ?? 'Penyewa KoBo'}, {formatLongDate(review.createdAt)}
            </span>
          </div>
          <span className="rv-stars" aria-label={`Rating ${review.rating} dari 5`}>
            <Star size={14} fill="currentColor" aria-hidden="true" />
            {review.rating}
          </span>
        </div>

        <p className={`rv-quote${isLongComment && !isExpanded ? ' is-clamped' : ''}`}>
          {review.comment}
        </p>
        {isLongComment && (
          <button
            type="button"
            className="rv-link"
            aria-expanded={isExpanded}
            onClick={() => setIsExpanded((current) => !current)}
          >
            {isExpanded ? 'Tampilkan lebih sedikit' : 'Selengkapnya'}
          </button>
        )}

        {populatedSubRatings.length > 0 && (
          <p className="rv-subs">
            {populatedSubRatings.map(({ key, label }) => (
              <span key={key}>
                {label} <span className="rv-num">{review.subRatings[key]}</span>
              </span>
            ))}
          </p>
        )}

        {review.ownerReply && !editing && (
          <div className="rv-reply">
            <p className="rv-reply__label">
              Tanggapan Anda
              {review.ownerReply.at ? (
                <span className="rv-meta">, {formatLongDate(review.ownerReply.at)}</span>
              ) : null}
            </p>
            <p className="rv-reply__text">{review.ownerReply.text}</p>
          </div>
        )}

        {editing && (
          <div
            className="rv-form"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                onCancel();
              }
            }}
          >
            <label htmlFor={fieldId}>Tanggapan Anda</label>
            <textarea
              id={fieldId}
              rows={3}
              autoFocus
              value={replyText}
              maxLength={REPLY_MAX_LENGTH}
              onChange={(event) => setReplyText(event.target.value)}
              placeholder="Tulis tanggapan yang santun untuk ulasan ini"
            />
            <div className="rv-form__actions">
              <Button variant="ghost" size="sm" onClick={onCancel}>
                Batal
              </Button>
              <Button
                variant="primary"
                size="sm"
                isLoading={sending}
                disabled={!replyText.trim()}
                onClick={onSend}
                icon={<Send size={14} />}
              >
                Kirim
              </Button>
            </div>
          </div>
        )}
      </div>

      {!editing && (
        <div className="rv-action">
          <Button variant="outline" size="sm" onClick={onStart}>
            {review.ownerReply ? 'Ubah tanggapan' : 'Balas'}
          </Button>
        </div>
      )}
    </li>
  );
};

export const ReviewsManager: React.FC = () => {
  useDocumentTitle('Ulasan');
  const { addToast } = useAppStore();
  const { selectedKos } = useOwnerWorkspace();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const kosId = selectedKos?.id ?? '';
  const reviews = useQuery({
    ...trpc.owner.reviews.queryOptions({ kosId }),
    enabled: !!selectedKos,
  });
  const reply = useMutation(trpc.review.reply.mutationOptions());

  const [filter, setFilter] = useState<Filter>('all');
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [activeReplyId, setActiveReplyId] = useState<string | null>(null);
  const [replyText, setReplyText] = useState('');

  useEffect(() => setVisible(PAGE_SIZE), [filter]);

  const all = useMemo(() => reviews.data ?? [], [reviews.data]);
  const stats = useMemo(() => {
    const counts: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    let sum = 0;
    let unanswered = 0;
    for (const item of all) {
      counts[item.rating] = (counts[item.rating] ?? 0) + 1;
      sum += item.rating;
      if (!item.ownerReply) {
        unanswered++;
      }
    }

    const aspects = SUB_LABELS.map(({ key, label }) => {
      const rawRatings = all.map((item) => item.subRatings[key]);
      const ratings = rawRatings.filter((rating): rating is number => rating !== null);
      const total = ratings.reduce((accumulator, rating) => accumulator + rating, 0);
      return { label, average: ratings.length ? total / ratings.length : null };
    });

    return {
      counts,
      unanswered,
      average: all.length ? sum / all.length : 0,
      aspects,
    };
  }, [all]);

  const filtered = all.filter((item) => matchesFilter(item, filter));
  const shown = filtered.slice(0, visible);
  const maxCount = Math.max(1, ...Object.values(stats.counts));

  const sendReply = async (reviewId: string) => {
    if (!replyText.trim() || !selectedKos) {
      return;
    }

    try {
      await reply.mutateAsync({ kosId: selectedKos.id, reviewId, text: replyText });
      addToast('Tanggapan pemilik berhasil dipublikasikan.', 'success');
      setReplyText('');
      setActiveReplyId(null);
      void queryClient.invalidateQueries({ queryKey: trpc.owner.reviews.pathKey() });
      void queryClient.invalidateQueries({ queryKey: trpc.kos.pathKey() });
    } catch (replyError) {
      addToast(messageForError(replyError), 'error');
    }
  };

  const filterItems: { id: Filter; label: string; count: number }[] = [
    { id: 'all', label: 'Semua', count: all.length },
    { id: 'unanswered', label: 'Belum dibalas', count: stats.unanswered },
    ...RATING_LEVELS.map((level) => ({
      id: level as Filter,
      label: String(level),
      count: stats.counts[level],
    })),
  ];

  return (
    <div className="app-container owner-page rv-page">
      <OwnerPageHeader title="Ulasan" />

      {!selectedKos && (
        <p className="rv-empty">
          Belum ada properti. Daftarkan kos pertama Anda di menu Kelola Kos.
        </p>
      )}

      {selectedKos && reviews.isError && (
        <ErrorState
          message="Gagal memuat ulasan."
          onRetry={() => void reviews.refetch()}
          minHeight="10rem"
        />
      )}

      {selectedKos && reviews.isPending && (
        <div role="status" aria-label="Memuat ulasan">
          <div className="rv-surface">
            {Array.from({ length: SKELETON_ROW_COUNT }, (_, index) => (
              <div key={index} className="rv-row rv-row--skeleton">
                <Skeleton width={40} height={40} borderRadius="50%" />
                <div className="rv-main">
                  <Skeleton width="40%" height="0.9rem" />
                  <Skeleton height="0.9rem" style={{ marginTop: '0.6rem' }} />
                  <Skeleton width="70%" height="0.9rem" style={{ marginTop: '0.4rem' }} />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {reviews.isSuccess && all.length === 0 && (
        <p className="rv-empty">Belum ada ulasan untuk {selectedKos?.name}.</p>
      )}

      {reviews.isSuccess && all.length > 0 && (
        <>
          <section className="rv-summary" aria-label="Ringkasan ulasan">
            <div className="rv-summary__col rv-avg">
              <p className="rv-avg__value">
                <span className="rv-num">{formatRating(stats.average)}</span>
                <Star size={22} fill="currentColor" aria-hidden="true" />
              </p>
              <p className="rv-avg__caption">dari {all.length} ulasan</p>
            </div>

            <div className="rv-summary__col">
              <h2 className="rv-summary__label">Sebaran rating</h2>
              <ol className="rv-dist" aria-label="Sebaran rating">
                {RATING_LEVELS.map((level) => (
                  <li key={level}>
                    <span className="rv-dist__label rv-num">{level}</span>
                    <span className="rv-track" aria-hidden="true">
                      <span
                        className="rv-track__fill rv-track__fill--accent"
                        style={{ width: `${(stats.counts[level] / maxCount) * 100}%` }}
                      />
                    </span>
                    <span className="rv-dist__count rv-num">{stats.counts[level]}</span>
                  </li>
                ))}
              </ol>
            </div>

            <div className="rv-summary__col">
              <h2 className="rv-summary__label">Per aspek</h2>
              <dl className="rv-subavg">
                {stats.aspects.map((aspect) => (
                  <div key={aspect.label}>
                    <dt>{aspect.label}</dt>
                    <dd className="rv-num">
                      {aspect.average === null ? '-' : formatRating(aspect.average)}
                    </dd>
                    <span className="rv-track" aria-hidden="true">
                      <span
                        className="rv-track__fill"
                        style={{ width: `${((aspect.average ?? 0) / MAX_RATING) * 100}%` }}
                      />
                    </span>
                  </div>
                ))}
              </dl>
            </div>
          </section>

          <div className="rv-filters" role="group" aria-label="Filter ulasan">
            {filterItems.map((item) => (
              <button
                key={String(item.id)}
                type="button"
                aria-pressed={filter === item.id}
                onClick={() => setFilter(item.id)}
              >
                {typeof item.id === 'number' && (
                  <Star size={12} fill="currentColor" aria-hidden="true" />
                )}
                {item.label}
                <span className="rv-num rv-filters__count">{item.count}</span>
              </button>
            ))}
          </div>

          {filtered.length === 0 ? (
            <p className="rv-empty">{emptyText(filter)}</p>
          ) : (
            <>
              <ul className="rv-surface">
                {shown.map((review) => (
                  <ReviewRow
                    key={review.id}
                    review={review}
                    editing={activeReplyId === review.id}
                    replyText={replyText}
                    setReplyText={setReplyText}
                    onStart={() => {
                      setActiveReplyId(review.id);
                      setReplyText(review.ownerReply?.text ?? '');
                    }}
                    onCancel={() => setActiveReplyId(null)}
                    onSend={() => void sendReply(review.id)}
                    sending={reply.isPending}
                  />
                ))}
              </ul>
              {filtered.length > shown.length && (
                <div className="rv-more">
                  <Button
                    variant="outline"
                    onClick={() => setVisible((current) => current + PAGE_SIZE)}
                  >
                    Tampilkan {Math.min(PAGE_SIZE, filtered.length - shown.length)} lagi
                  </Button>
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
};
