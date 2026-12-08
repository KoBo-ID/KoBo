import { DISCOUNT_LABEL, leaseQuote } from '@kobo/shared/domain';
import { useQuery } from '@tanstack/react-query';
import { Calendar, ClipboardList, GraduationCap, ShieldCheck } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import type { WaitlistStatusResult } from '../../../../../backend/src/trpc/router';
import { formatRupiah } from '../../../lib/format';
import { useSession } from '../../../lib/session';
import { useTRPC } from '../../../lib/trpc';
import { Kos, Room } from '../../../types';
import { PartnerCampusLink, useMyDiscountStatus } from '../../booking/CampusDiscountCard';
import { StudentOnlyNote, useNeedsVerification, VerifyPrompt } from '../../booking/VerifyPrompt';
import { Button, ButtonLink } from '../../ui/Button';
import { JoinCard, OfferBanner, QueuedCard } from './WaitlistBox';

interface StickyBookingSidebarProps {
  kos: Kos;
  selectedRoom: Room;
  leaseMonths: number;
  onSelectLeaseMonths: (months: number) => void;
  onGoToCheckout: () => void;
  onOpenSurveyModal: () => void;
  waitlist: {
    status: WaitlistStatusResult | undefined;
    joinType: string | null | undefined;
    onBookOffer: (roomId: string) => void;
    onBackToBooking: () => void;
  };
  demoBlocked?: boolean;
}

interface FeeRowProps {
  label: React.ReactNode;
  note?: React.ReactNode;
  value: string;
  isAccent?: boolean;
  isStrong?: boolean;
  testId?: string;
}

const LEASE_DURATION_OPTIONS = [1, 3, 12] as const;
const ANNUAL_LEASE_MONTHS = 12;
const DEFAULT_HEADER_HEIGHT_PX = 72;
const DEFAULT_ROOT_FONT_SIZE_PX = 16;
const STICKY_GAP_REM = 1.5;

const FeeRow: React.FC<FeeRowProps> = ({ label, note, value, isAccent, isStrong, testId }) => (
  <div
    className={`booking-fee-row${isStrong ? ' booking-fee-row--strong' : ''}`}
    style={isAccent ? { fontSize: '0.8125rem' } : undefined}
  >
    <span style={{ minWidth: 0 }}>{label}</span>
    <span
      className="booking-fee-row__value"
      data-testid={testId}
      style={isAccent ? { color: 'var(--accent-strong)', fontWeight: 600 } : undefined}
    >
      {value}
    </span>
    {note && <span className="booking-fee-row__note">{note}</span>}
  </div>
);

export const StickyBookingSidebar: React.FC<StickyBookingSidebarProps> = ({
  kos,
  selectedRoom,
  leaseMonths,
  onSelectLeaseMonths,
  onGoToCheckout,
  onOpenSurveyModal,
  waitlist,
  demoBlocked = false,
}) => {
  const navigate = useNavigate();
  const trpc = useTRPC();
  const { me } = useSession();
  const myApplications = useQuery({
    ...trpc.application.mine.queryOptions(),
    enabled: Boolean(me) && !demoBlocked,
  });
  const hasPendingApplication = Boolean(
    myApplications.data?.some(
      (application) => application.kos.id === kos.id && application.status === 'PENDING',
    ),
  );
  const discountStatus = useMyDiscountStatus();
  const isAffiliated = Boolean(discountStatus.data?.affiliated);
  const isNotAffiliated = Boolean(discountStatus.data?.verified) && !isAffiliated;
  const shouldVerifyStudent = useNeedsVerification();
  const isVacant = selectedRoom.status === 'vacant' && !selectedRoom.reservedForWaitlist;
  const hasDiscount = kos.studentDiscountAmount > 0;
  const quote = leaseQuote({
    monthlyRent: selectedRoom.priceMonthly,
    applicationFee: kos.applicationFee,
    discountAmount: kos.studentDiscountAmount,
    discountEligible: isAffiliated,
    months: leaseMonths,
  });

  const { status } = waitlist;
  const myWaitlistEntry = demoBlocked ? null : (status?.mine ?? null);
  const offerEntry = myWaitlistEntry?.status === 'OFFERED' ? myWaitlistEntry : null;
  const queuedEntry = myWaitlistEntry?.status === 'WAITING' ? myWaitlistEntry : null;
  const isFull = status?.full ?? false;
  const shouldShowJoin =
    !demoBlocked &&
    Boolean(status) &&
    !offerEntry &&
    !queuedEntry &&
    (isFull || waitlist.joinType !== undefined);
  const shouldShowBooking = !shouldShowJoin && !(queuedEntry && isFull);

  const asideRef = useRef<HTMLElement>(null);
  const [isBoxOffscreen, setIsBoxOffscreen] = useState(false);
  const [stickyTop, setStickyTop] = useState<string>('var(--sticky-top)');

  useEffect(() => {
    const asideElement = asideRef.current;

    if (!asideElement) {
      return;
    }

    const updateStickyTop = () => {
      const rootStyle = getComputedStyle(document.documentElement);
      const headerHeightPx =
        parseFloat(rootStyle.getPropertyValue('--header-height')) || DEFAULT_HEADER_HEIGHT_PX;
      const rootFontSizePx = parseFloat(rootStyle.fontSize) || DEFAULT_ROOT_FONT_SIZE_PX;
      const stickyGapPx = rootFontSizePx * STICKY_GAP_REM;
      const normalTopPx = headerHeightPx + stickyGapPx;
      const asideHeight = asideElement.getBoundingClientRect().height;
      const fittedTopPx = window.innerHeight - asideHeight - stickyGapPx;
      const nextTop =
        fittedTopPx >= normalTopPx ? 'var(--sticky-top)' : `${Math.round(fittedTopPx)}px`;
      setStickyTop(nextTop);
    };

    updateStickyTop();
    const resizeObserver =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updateStickyTop);
    resizeObserver?.observe(asideElement);
    window.addEventListener('resize', updateStickyTop);

    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener('resize', updateStickyTop);
    };
  }, []);

  const isPhoneBarEligible =
    shouldShowBooking && !offerEntry && isVacant && !demoBlocked && !hasPendingApplication;

  useEffect(() => {
    const asideElement = asideRef.current;

    if (!asideElement || !isPhoneBarEligible || typeof IntersectionObserver === 'undefined') {
      setIsBoxOffscreen(false);
      return;
    }

    const observer = new IntersectionObserver(([entry]) => {
      setIsBoxOffscreen(!entry.isIntersecting);
    });
    observer.observe(asideElement);

    return () => observer.disconnect();
  }, [isPhoneBarEligible]);

  const handleGoToVerification = () => {
    navigate(`/profile/verifikasi?next=${encodeURIComponent(window.location.pathname)}`);
  };

  return (
    <>
      <aside
        ref={asideRef}
        className="booking-sidebar"
        style={{
          position: 'sticky',
          top: stickyTop,
          zIndex: 'var(--z-sticky)',
          width: '100%',
          maxWidth: '384px',
          padding: '0 0 0.5rem',
        }}
      >
        <div
          className="booking-card"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderRadius: 'var(--radius-card)',
            border: '1px solid var(--border-subtle)',
            boxShadow: 'var(--shadow-md)',
            padding: '1.5rem',
            display: 'flex',
            flexDirection: 'column',
            gap: '1.25rem',
            lineHeight: 1.4,
          }}
        >
          {offerEntry && <OfferBanner entry={offerEntry} onBook={waitlist.onBookOffer} />}
          {queuedEntry && <QueuedCard entry={queuedEntry} />}
          {shouldShowJoin && status && (
            <>
              <VerifyPrompt what="masuk daftar tunggu" />
              <JoinCard
                key={String(waitlist.joinType)}
                kosId={kos.id}
                status={status}
                initialType={waitlist.joinType ?? null}
                onBack={isFull ? undefined : waitlist.onBackToBooking}
              />
            </>
          )}

          {shouldShowBooking && (
            <>
              <div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'baseline',
                    gap: '0.35rem',
                    flexWrap: 'wrap',
                  }}
                >
                  <span
                    style={{
                      fontSize: '1.65rem',
                      fontWeight: 800,
                      lineHeight: 1.1,
                      color: 'var(--text-main)',
                      letterSpacing: '-0.02em',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {formatRupiah(selectedRoom.priceMonthly)}
                  </span>
                  <span
                    style={{
                      color: 'var(--text-muted)',
                      fontSize: '0.85rem',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    / bulan
                  </span>
                </div>
                <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                  Kamar {selectedRoom.roomNumber} ({selectedRoom.roomType})
                </span>
                {hasDiscount && isAffiliated && Boolean(me) && quote.discount > 0 && (
                  <p
                    data-testid="sidebar-price-eligible"
                    style={{
                      margin: '0.35rem 0 0',
                      fontSize: '0.8rem',
                      color: 'var(--accent-strong)',
                      fontWeight: 600,
                    }}
                  >
                    Bulan pertama Anda: {formatRupiah(selectedRoom.priceMonthly - quote.discount)} (
                    {DISCOUNT_LABEL}).
                  </p>
                )}
                {hasDiscount && !isAffiliated && !isNotAffiliated && (
                  <p
                    data-testid="sidebar-price-discount-hint"
                    style={{
                      margin: '0.35rem 0 0',
                      fontSize: '0.8rem',
                      color: 'var(--text-muted)',
                    }}
                  >
                    Mahasiswa kampus mitra hemat {formatRupiah(kos.studentDiscountAmount)} di bulan
                    pertama setelah verifikasi.
                  </p>
                )}
              </div>

              <div
                role="group"
                aria-label="Durasi sewa"
                style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '0.5rem' }}
              >
                {LEASE_DURATION_OPTIONS.map((months) => {
                  const isSelected = leaseMonths === months;
                  const borderColor = isSelected ? 'var(--primary)' : 'var(--border-subtle)';

                  return (
                    <button
                      key={months}
                      type="button"
                      onClick={() => onSelectLeaseMonths(months)}
                      className="interactive-tap"
                      aria-pressed={isSelected}
                      style={{
                        minHeight: '44px',
                        padding: '0.5rem 0.25rem',
                        borderRadius: 'var(--radius-btn)',
                        fontSize: '0.8125rem',
                        fontWeight: isSelected ? 700 : 500,
                        backgroundColor: isSelected ? 'var(--primary-light)' : 'var(--bg-page)',
                        color: isSelected ? 'var(--primary)' : 'var(--text-main)',
                        border: `1.5px solid ${borderColor}`,
                      }}
                    >
                      {months === ANNUAL_LEASE_MONTHS ? '1 Tahun' : `${months} Bulan`}
                    </button>
                  );
                })}
              </div>

              {!offerEntry && (
                <div className="booking-lines">
                  <div className="booking-lines__rows">
                    <FeeRow label="Sewa bulan pertama" value={formatRupiah(quote.rent)} />
                    {quote.discount > 0 && (
                      <FeeRow
                        isAccent
                        label={
                          <span
                            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
                          >
                            <GraduationCap size={14} aria-hidden="true" />
                            {DISCOUNT_LABEL}
                          </span>
                        }
                        note="Diskon dikonfirmasi saat pemilik menyetujui."
                        value={`-${formatRupiah(quote.discount)}`}
                      />
                    )}
                    {hasDiscount && isNotAffiliated && (
                      <div
                        data-testid="sidebar-discount-not-affiliated"
                        style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}
                      >
                        {DISCOUNT_LABEL} tidak berlaku untuk{' '}
                        {discountStatus.data?.campusName ?? 'kampus Anda'}. <PartnerCampusLink />
                      </div>
                    )}
                    {quote.applicationFee > 0 && (
                      <FeeRow
                        label="Biaya layanan KoBo"
                        note="sekali, di pembayaran pertama"
                        value={formatRupiah(quote.applicationFee)}
                      />
                    )}
                  </div>

                  <div className="booking-lines__total" aria-live="polite">
                    <div className="booking-lines__total-main">
                      <span style={{ fontWeight: 700, color: 'var(--text-main)' }}>Total</span>
                      <strong
                        data-testid="sidebar-lease-total"
                        style={{
                          fontSize: '1.25rem',
                          fontWeight: 800,
                          color: 'var(--text-main)',
                          whiteSpace: 'nowrap',
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        {formatRupiah(quote.leaseTotal)}
                      </strong>
                    </div>
                    <small>
                      {leaseMonths > 1
                        ? `pembayaran pertama + ${quote.laterMonths} × ${formatRupiah(quote.rent)}`
                        : 'pembayaran pertama'}
                    </small>
                  </div>
                </div>
              )}
            </>
          )}

          {demoBlocked ? (
            <p
              data-testid="sidebar-demo-blocked"
              style={{ margin: 0, fontSize: 'var(--step--1)', color: 'var(--text-muted)' }}
            >
              Tidak tersedia untuk akun Anda
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              {shouldShowBooking && !offerEntry && hasPendingApplication && (
                <div
                  data-testid="sidebar-application-pending"
                  style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}
                >
                  <p
                    role="status"
                    style={{
                      margin: 0,
                      fontSize: 'var(--step--1)',
                      color: 'var(--text-main)',
                      lineHeight: 1.5,
                    }}
                  >
                    Anda sudah mengajukan sewa kos ini. Pemilik sedang meninjau pengajuan Anda.
                  </p>
                  <ButtonLink
                    to="/my-kos?tab=applications"
                    variant="primary"
                    size="lg"
                    fullWidth
                    style={{ minHeight: '44px' }}
                  >
                    Lihat pengajuan
                  </ButtonLink>
                </div>
              )}
              {shouldShowBooking &&
                !offerEntry &&
                !hasPendingApplication &&
                shouldVerifyStudent &&
                isVacant && (
                  <Button
                    variant="primary"
                    size="lg"
                    fullWidth
                    onClick={handleGoToVerification}
                    icon={<GraduationCap size={18} />}
                    style={{ minHeight: '44px', padding: '0.65rem 1.25rem' }}
                  >
                    Verifikasi status mahasiswa
                  </Button>
                )}
              {shouldShowBooking &&
                !offerEntry &&
                !hasPendingApplication &&
                !(shouldVerifyStudent && isVacant) && (
                  <Button
                    variant="primary"
                    size="lg"
                    fullWidth
                    disabled={!isVacant}
                    onClick={onGoToCheckout}
                    icon={<ClipboardList size={18} />}
                    style={{ minHeight: '44px', padding: '0.65rem 1.25rem' }}
                  >
                    {isVacant ? 'Ajukan Sewa' : 'Kamar Saat Ini Terisi'}
                  </Button>
                )}

              <Button
                variant="outline"
                size="md"
                fullWidth
                onClick={onOpenSurveyModal}
                icon={<Calendar size={16} />}
                style={{ minHeight: '44px' }}
              >
                Jadwalkan Survey Gratis
              </Button>
            </div>
          )}

          {!demoBlocked && <StudentOnlyNote />}

          {!demoBlocked &&
            !hasPendingApplication &&
            shouldShowBooking &&
            !offerEntry &&
            isVacant && (
              <p
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: '0.45rem',
                  margin: '-0.25rem 0 0',
                  fontSize: '0.75rem',
                  color: 'var(--text-muted)',
                }}
              >
                <ShieldCheck
                  size={15}
                  color="var(--primary)"
                  style={{ flexShrink: 0 }}
                  aria-hidden="true"
                />
                <span>
                  Mengajukan sewa tidak menahan kamar dan tidak memindahkan uang. Anda membayar
                  setelah pemilik menyetujui.
                </span>
              </p>
            )}
        </div>
      </aside>

      {isPhoneBarEligible && isBoxOffscreen && (
        <div
          className="booking-phone-bar"
          role="region"
          aria-label="Ringkasan pengajuan sewa"
        >
          <div className="booking-phone-bar__price">
            <span className="booking-phone-bar__label">Pembayaran pertama · perkiraan</span>
            <strong>{formatRupiah(quote.firstPayment)}</strong>
          </div>
          <Button
            variant="outline"
            size="md"
            onClick={onOpenSurveyModal}
            style={{ minHeight: '44px' }}
          >
            Survey
          </Button>
          {shouldVerifyStudent ? (
            <Button
              variant="primary"
              size="md"
              onClick={handleGoToVerification}
              style={{ minHeight: '44px' }}
            >
              Verifikasi
            </Button>
          ) : (
            <Button
              variant="primary"
              size="md"
              onClick={onGoToCheckout}
              style={{ minHeight: '44px' }}
            >
              Ajukan
            </Button>
          )}
        </div>
      )}
    </>
  );
};
