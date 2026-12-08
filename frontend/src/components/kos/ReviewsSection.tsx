import { useQuery } from '@tanstack/react-query';
import { CornerDownRight, MessageSquare, ShieldCheck, Star } from 'lucide-react';
import React, { useMemo, useRef, useState } from 'react';

import { useSession } from '../../lib/session';
import { useTRPC } from '../../lib/trpc';
import { Review } from '../../types';
import { Avatar } from '../ui/Avatar';
import { Button } from '../ui/Button';
import { ReviewFormModal } from './ReviewFormModal';

interface ReviewsSectionProps {
  kosId: string;
  ratingOverall: number | null;
  reviewCount: number;
  subRatings: {
    cleanliness: number | null;
    wifi: number | null;
    owner: number | null;
    quietness: number | null;
  };
  reviews: Review[];
}

const INITIAL_VISIBLE_REVIEWS = 5;
const STAR_INDICES = [0, 1, 2, 3, 4] as const;
const STAR_FILL_SCALE = 10;

const RATING_FORMAT = new Intl.NumberFormat('id-ID', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

const SUB_RATING_ROWS = [
  { key: 'cleanliness', label: 'Kebersihan Kamar & Gedung' },
  { key: 'wifi', label: 'Kecepatan & Stabilitas Wi-Fi' },
  { key: 'owner', label: 'Respon & Keramahan Pemilik' },
  { key: 'quietness', label: 'Ketenangan Jam Belajar' },
] as const;

const ReviewItem: React.FC<{ review: Review }> = ({ review }) => (
  <div className="kos-reviews__item">
    <div className="kos-reviews__review-header">
      <div className="kos-reviews__author">
        <Avatar src={review.authorAvatar} name={review.authorName} size={38} />
        <div>
          <div className="kos-reviews__author-name">
            <h3>{review.authorName}</h3>
            {review.verifiedStudent && (
              <span
                className="kos-reviews__verified"
                title="Status mahasiswa telah diverifikasi saat ulasan ditulis."
              >
                <ShieldCheck size={12} aria-hidden="true" />
                Mahasiswa terverifikasi
              </span>
            )}
          </div>
          <p>{[review.authorCampus, review.date].filter(Boolean).join(' · ')}</p>
        </div>
      </div>
      <div className="kos-reviews__rating">
        <Star size={13} fill="currentColor" aria-hidden="true" />
        <span>{review.ratingOverall}</span>
      </div>
    </div>
    <p className="kos-reviews__comment">{review.comment}</p>
    {review.ownerReply && (
      <div className="kos-reviews__reply">
        <CornerDownRight size={16} color="var(--primary)" aria-hidden="true" />
        <div>
          <div className="kos-reviews__reply-title">
            <strong>Tanggapan Pemilik Kos</strong>
            <span>· {review.ownerReply.date}</span>
          </div>
          <p>{review.ownerReply.text}</p>
        </div>
      </div>
    )}
  </div>
);

export const ReviewsSection: React.FC<ReviewsSectionProps> = ({
  kosId,
  ratingOverall,
  reviewCount,
  subRatings,
  reviews: serverReviews,
}) => {
  const trpc = useTRPC();
  const { me } = useSession();
  const kosReviews = useMemo(
    () => [...serverReviews].sort((first, second) => second.ratingOverall - first.ratingOverall),
    [serverReviews],
  );
  const initialReviews = kosReviews.slice(0, INITIAL_VISIBLE_REVIEWS);
  const extraReviews = kosReviews.slice(INITIAL_VISIBLE_REVIEWS);
  const myBookingsQuery = useQuery({ ...trpc.booking.mine.queryOptions(), enabled: Boolean(me) });
  const tenancies = (myBookingsQuery.data ?? []).filter((tenancy) => tenancy.kos.id === kosId);
  const writableTenancy = tenancies.find((tenancy) => tenancy.canReview);
  const editableTenancy = tenancies.find((tenancy) => tenancy.review?.editable);
  const [activeFormMode, setActiveFormMode] = useState<'create' | 'edit' | null>(null);
  const [isShowingAllReviews, setIsShowingAllReviews] = useState(false);
  const moreReviewsButtonRef = useRef<HTMLButtonElement>(null);
  const extraReviewsId = `kos-extra-reviews-${kosId}`;

  const resolveFormTenancy = () => {
    if (activeFormMode === 'create') {
      return writableTenancy;
    }

    if (activeFormMode === 'edit') {
      return editableTenancy;
    }

    return undefined;
  };

  const activeFormTenancy = resolveFormTenancy();

  const handleToggleReviews = () => {
    const isCollapsing = isShowingAllReviews;

    setIsShowingAllReviews(!isShowingAllReviews);

    if (!isCollapsing) {
      return;
    }

    requestAnimationFrame(() => {
      const button = moreReviewsButtonRef.current;

      if (!button) {
        return;
      }

      const rect = button.getBoundingClientRect();

      if (rect.top < 0 || rect.bottom > window.innerHeight) {
        button.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      }
    });
  };

  return (
    <section className="kos-reviews detail-card">
      <h2 className="sr-only">Ulasan</h2>
      {(writableTenancy || editableTenancy) && (
        <div className="section-head" style={{ justifyContent: 'flex-end' }}>
          <Button
            variant="outline"
            size="sm"
            icon={<MessageSquare size={15} />}
            onClick={() => setActiveFormMode(writableTenancy ? 'create' : 'edit')}
          >
            {writableTenancy ? 'Tulis ulasan kos' : 'Ubah ulasan saya'}
          </Button>
        </div>
      )}

      <div className="kos-reviews__summary">
        <div className="kos-reviews__score">
          <div>
            <strong>{ratingOverall === null ? '-' : RATING_FORMAT.format(ratingOverall)}</strong>
            <span>/ 5,0</span>
          </div>
          <p>{reviewCount > 0 ? `Berdasarkan ${reviewCount} ulasan` : 'Belum ada ulasan'}</p>
        </div>

        <div className="kos-reviews__aspects">
          {SUB_RATING_ROWS.map(({ key, label }) => {
            const value = subRatings[key];

            return (
              <div key={key} className="kos-reviews__aspect">
                <span className="kos-reviews__aspect-label">{label}</span>
                {value === null ? (
                  <span className="kos-reviews__unrated">Belum dinilai</span>
                ) : (
                  <div
                    className="kos-reviews__star-meter"
                    role="img"
                    aria-label={`${label}: ${RATING_FORMAT.format(value)} dari 5 bintang`}
                  >
                    <span className="kos-reviews__stars" aria-hidden="true">
                      {STAR_INDICES.map((starIndex) => {
                        const scaledFill =
                          Math.round(value * STAR_FILL_SCALE) - starIndex * STAR_FILL_SCALE;
                        const clampedFill = Math.max(0, Math.min(STAR_FILL_SCALE, scaledFill));
                        const fillPercent = clampedFill * STAR_FILL_SCALE;

                        return (
                          <span className="kos-reviews__star" key={starIndex}>
                            <Star size={16} className="kos-reviews__star-outline" />
                            <span
                              className="kos-reviews__star-fill"
                              style={{ width: `${fillPercent}%` }}
                            >
                              <Star size={16} fill="currentColor" />
                            </span>
                          </span>
                        );
                      })}
                    </span>
                    <span className="kos-reviews__aspect-score" aria-hidden="true">
                      {RATING_FORMAT.format(value)} / 5
                    </span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {activeFormMode && activeFormTenancy && (
        <ReviewFormModal
          onClose={() => setActiveFormMode(null)}
          tenancyId={activeFormTenancy.id}
          kosName={activeFormTenancy.kos.name}
          existing={activeFormMode === 'edit' ? activeFormTenancy.review : null}
        />
      )}

      <div className="kos-reviews__list">
        {initialReviews.map((review) => (
          <ReviewItem key={review.id} review={review} />
        ))}
        <div id={extraReviewsId} hidden={!isShowingAllReviews} className="kos-reviews__extra">
          {extraReviews.map((review) => (
            <ReviewItem key={review.id} review={review} />
          ))}
        </div>
      </div>
      {kosReviews.length > INITIAL_VISIBLE_REVIEWS && (
        <button
          ref={moreReviewsButtonRef}
          type="button"
          className="kos-reviews__more"
          aria-expanded={isShowingAllReviews}
          aria-controls={extraReviewsId}
          onClick={handleToggleReviews}
        >
          {isShowingAllReviews
            ? 'Lihat lebih sedikit ulasan'
            : `Lihat ulasan lainnya (${kosReviews.length - INITIAL_VISIBLE_REVIEWS})`}
        </button>
      )}
    </section>
  );
};
