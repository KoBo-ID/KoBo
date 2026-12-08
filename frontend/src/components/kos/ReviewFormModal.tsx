import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Send, Star } from 'lucide-react';
import React, { useRef, useState } from 'react';

import type { MyReview } from '../../../../backend/src/trpc/router';
import { messageForError } from '../../lib/errors';
import { useTRPC } from '../../lib/trpc';
import { useAppStore } from '../../store/AppContext';
import { Button } from '../ui/Button';
import { Modal } from '../ui/Modal';
import { Notice } from '../ui/Notice';

interface ReviewFormModalProps {
  onClose: () => void;
  tenancyId: string;
  kosName: string;
  existing?: MyReview | null;
}

type SubKey = 'cleanliness' | 'wifi' | 'owner' | 'quietness';

interface StarsProps {
  label: string;
  groupLabel?: string;
  value: number | null;
  onChange: (ratingValue: number) => void;
  firstRef?: React.Ref<HTMLButtonElement>;
}

const RATING_OPTIONS = [1, 2, 3, 4, 5] as const;
const MAX_COMMENT_LENGTH = 1500;
const EMPTY_SUB_RATINGS: Record<SubKey, number | null> = {
  cleanliness: null,
  wifi: null,
  owner: null,
  quietness: null,
};

const SUB_RATING_FIELDS: { key: SubKey; label: string }[] = [
  { key: 'cleanliness', label: 'Kebersihan Kamar & Gedung' },
  { key: 'wifi', label: 'Kecepatan & Stabilitas Wi-Fi' },
  { key: 'owner', label: 'Respon & Keramahan Pemilik' },
  { key: 'quietness', label: 'Ketenangan Jam Belajar' },
];

const Stars: React.FC<StarsProps> = ({ label, groupLabel, value, onChange, firstRef }) => (
  <div
    role="group"
    aria-label={groupLabel ?? label}
    style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}
  >
    {RATING_OPTIONS.map((score) => {
      const isFilled = value !== null && value >= score;

      return (
        <button
          key={score}
          ref={score === 1 ? firstRef : undefined}
          type="button"
          aria-label={`${label}: ${score} bintang`}
          aria-pressed={value === score}
          onClick={() => onChange(score)}
          className="interactive-tap"
          style={{
            backgroundColor: 'var(--bg-surface)',
            border: `1px solid ${isFilled ? 'var(--accent)' : 'var(--border-subtle)'}`,
            borderRadius: 'var(--radius-sm)',
            padding: '0.3rem 0.6rem',
            display: 'flex',
            alignItems: 'center',
            gap: '0.2rem',
            color: isFilled ? 'var(--accent)' : 'var(--text-muted)',
            fontWeight: 700,
          }}
        >
          <Star size={14} fill={isFilled ? 'var(--accent)' : 'none'} />
          <span>{score}</span>
        </button>
      );
    })}
  </div>
);

export const ReviewFormModal: React.FC<ReviewFormModalProps> = ({
  onClose,
  tenancyId,
  kosName,
  existing,
}) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { addToast } = useAppStore();
  const createReviewMutation = useMutation(trpc.review.create.mutationOptions());
  const updateReviewMutation = useMutation(trpc.review.update.mutationOptions());
  const [rating, setRating] = useState<number | null>(existing?.rating ?? null);
  const [hasRatingError, setHasRatingError] = useState(false);
  const firstStarButtonRef = useRef<HTMLButtonElement>(null);
  const [subRatingsState, setSubRatingsState] = useState<Record<SubKey, number | null>>(
    existing?.subRatings ?? EMPTY_SUB_RATINGS,
  );
  const [comment, setComment] = useState(existing?.comment ?? '');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setErrorMessage(null);

    if (rating === null) {
      setHasRatingError(true);
      firstStarButtonRef.current?.focus();
      return;
    }

    const filledEntries = Object.entries(subRatingsState).filter(([, value]) => value !== null);
    const filledSubRatings = Object.fromEntries(filledEntries) as Partial<Record<SubKey, number>>;

    try {
      if (existing) {
        await updateReviewMutation.mutateAsync({
          reviewId: existing.id,
          rating,
          subRatings: filledSubRatings,
          comment,
        });
      } else {
        await createReviewMutation.mutateAsync({
          tenancyId,
          rating,
          subRatings: filledSubRatings,
          comment,
        });
      }

      const toastMessage = existing
        ? 'Ulasan Anda diperbarui.'
        : 'Ulasan Anda berhasil dikirim! Terima kasih.';
      addToast(toastMessage, 'success');
      void queryClient.invalidateQueries({ queryKey: trpc.booking.mine.queryKey() });
      void queryClient.invalidateQueries({ queryKey: trpc.kos.pathKey() });
      void queryClient.invalidateQueries({ queryKey: trpc.owner.reviews.pathKey() });
      onClose();
    } catch (error) {
      setErrorMessage(messageForError(error));
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={existing ? 'Ubah Ulasan Anda' : 'Tulis Ulasan'}
      subtitle={kosName}
      maxWidth="md"
    >
      <form
        onSubmit={handleSubmit}
        style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}
      >
        <div>
          <span
            style={{
              fontSize: 'var(--step--1)',
              fontWeight: 600,
              display: 'block',
              marginBottom: '0.35rem',
            }}
          >
            Rating keseluruhan
          </span>
          <Stars
            label="Rating keseluruhan"
            groupLabel="Rating"
            value={rating}
            firstRef={firstStarButtonRef}
            onChange={(selectedRating) => {
              setRating(selectedRating);
              setHasRatingError(false);
            }}
          />
          {hasRatingError && (
            <p
              role="alert"
              style={{
                margin: '0.35rem 0 0',
                fontSize: 'var(--step--1)',
                color: 'var(--status-overdue-text)',
              }}
            >
              Pilih rating 1 sampai 5.
            </p>
          )}
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
            gap: '0.85rem',
          }}
        >
          {SUB_RATING_FIELDS.map(({ key, label }) => (
            <div key={key}>
              <span
                style={{
                  fontSize: 'var(--step--1)',
                  fontWeight: 600,
                  display: 'block',
                  marginBottom: '0.3rem',
                }}
              >
                {label} (opsional)
              </span>
              <Stars
                label={label}
                value={subRatingsState[key]}
                onChange={(selectedScore) =>
                  setSubRatingsState((previous) => ({ ...previous, [key]: selectedScore }))
                }
              />
            </div>
          ))}
        </div>

        <div>
          <label
            htmlFor="review-comment"
            style={{
              fontSize: 'var(--step--1)',
              fontWeight: 600,
              display: 'block',
              marginBottom: '0.35rem',
            }}
          >
            Ceritakan pengalaman tinggal Anda
          </label>
          <textarea
            id="review-comment"
            rows={4}
            value={comment}
            maxLength={MAX_COMMENT_LENGTH}
            onChange={(event) => setComment(event.target.value)}
            placeholder="Kondisi kamar, Wi-Fi saat tugas malam, interaksi dengan pemilik kos, dsb."
            required
            style={{
              width: '100%',
              padding: '0.75rem',
              borderRadius: 'var(--radius-md)',
              border: '1.5px solid var(--border-strong)',
              fontFamily: 'var(--font-sans)',
              fontSize: 'var(--step--1)',
              backgroundColor: 'var(--bg-surface)',
              color: 'var(--text-main)',
            }}
          />
        </div>

        {errorMessage && <Notice tone="error">{errorMessage}</Notice>}

        <p
          style={{
            margin: 0,
            fontSize: 'var(--step--1)',
            color: 'var(--text-muted)',
            textAlign: 'right',
          }}
        >
          Ulasan dapat diubah selama 14 hari setelah dikirim.
        </p>
        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            gap: '0.75rem',
            marginTop: '-0.5rem',
          }}
        >
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            Batal
          </Button>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            isLoading={createReviewMutation.isPending || updateReviewMutation.isPending}
            icon={<Send size={14} />}
          >
            {existing ? 'Simpan Perubahan' : 'Kirim Ulasan'}
          </Button>
        </div>
      </form>
    </Modal>
  );
};
