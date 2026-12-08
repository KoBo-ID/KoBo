import {
  addDays,
  computeCheckoutTotal,
  DISCOUNT_LABEL,
  MAX_LEASE_MONTHS,
  todayWIB,
} from '@kobo/shared/domain';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Footprints, Send, ShieldCheck } from 'lucide-react';
import React, { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';

import type { KosDetail } from '../../../backend/src/trpc/router';
import {
  CampusDiscountCard,
  PartnerCampusLink,
  useMyDiscountStatus,
} from '../components/booking/CampusDiscountCard';
import { VerifyPrompt } from '../components/booking/VerifyPrompt';
import { DemoListingBanner } from '../components/kos/DemoListingBanner';
import { BackButton } from '../components/ui/BackButton';
import { Button, ButtonLink } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { Notice } from '../components/ui/Notice';
import { ErrorState, NotFoundState } from '../components/ui/QueryState';
import { SafeImage } from '../components/ui/SafeImage';
import { Skeleton } from '../components/ui/Skeleton';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { isStudentGateError, messageForError } from '../lib/errors';
import { formatRupiah } from '../lib/format';
import { errorCode } from '../lib/queryErrors';
import { useSession } from '../lib/session';
import { useTRPC } from '../lib/trpc';
import { useAppStore } from '../store/AppContext';

const START_WINDOW_DAYS = 120;
const MAX_SEMESTER = 14;
const NOTE_MAX_LENGTH = 500;
const PROGRAM_MAX_LENGTH = 80;

const card: React.CSSProperties = {
  backgroundColor: 'var(--bg-surface)',
  borderRadius: 'var(--radius-lg)',
  border: '1px solid var(--border-subtle)',
  padding: '1.5rem',
  boxShadow: 'var(--shadow-sm)',
};

const Row: React.FC<{
  label: React.ReactNode;
  value: React.ReactNode;
  tone?: 'primary';
}> = ({ label, value, tone }) => (
  <div className="booking-fee-row" style={{ color: tone ? 'var(--primary)' : 'var(--text-muted)' }}>
    <span>{label}</span>
    <span
      className="booking-fee-row__value"
      style={{
        fontWeight: 600,
        color: tone ? 'var(--primary)' : 'var(--text-main)',
        textAlign: 'right',
      }}
    >
      {value}
    </span>
  </div>
);

export const Checkout: React.FC = () => {
  const { id = '' } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const trpc = useTRPC();
  const { data: kos, isPending, error, refetch } = useQuery(trpc.kos.detail.queryOptions({ id }));

  if (isPending) {
    return (
      <div
        className="app-container"
        role="status"
        aria-busy="true"
        aria-label="Memuat formulir pengajuan"
        style={{ maxWidth: '960px', paddingTop: '1.5rem', minHeight: '60vh' }}
      >
        <Skeleton height="2.4rem" width="min(26rem, 80%)" borderRadius="var(--radius-md)" />
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(18rem, 1fr))',
            gap: '1.5rem',
            marginTop: '1.5rem',
          }}
        >
          <Skeleton height="22rem" borderRadius="var(--radius-card)" />
          <Skeleton height="16rem" borderRadius="var(--radius-card)" />
        </div>
      </div>
    );
  }

  if (error) {
    if (errorCode(error) === 'NOT_FOUND') {
      return (
        <NotFoundState
          title="Kos tidak ditemukan"
          text="Kos yang ingin Anda ajukan tidak ada atau sudah tidak tersedia."
          linkTo="/search"
          linkLabel="Cari Kos Lain"
        />
      );
    }

    return (
      <div className="app-container" style={{ paddingTop: '2rem' }}>
        <ErrorState
          message="Gagal memuat formulir pengajuan. Periksa koneksi Anda lalu coba lagi."
          onRetry={() => void refetch()}
        />
      </div>
    );
  }

  const roomId = searchParams.get('room');
  const room = kos.rooms.find((item) => item.id === roomId);
  const parsedDuration = Math.trunc(Number(searchParams.get('duration'))) || 1;
  const duration = Math.min(MAX_LEASE_MONTHS, Math.max(1, parsedDuration));

  return (
    <ApplicationForm
      key={`${kos.id}:${room?.id}`}
      kos={kos}
      room={room ?? null}
      initialDuration={duration}
    />
  );
};

interface ApplicationFormProps {
  kos: KosDetail;
  room: KosDetail['rooms'][number] | null;
  initialDuration: number;
}

const ApplicationForm: React.FC<ApplicationFormProps> = ({ kos, room, initialDuration }) => {
  useDocumentTitle('Pengajuan sewa');
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { me } = useSession();
  const { openAuthModal } = useAppStore();
  const today = todayWIB(new Date());
  const [startDate, setStartDate] = useState(() => addDays(today, 1));
  const [duration, setDuration] = useState(initialDuration);
  const [program, setProgram] = useState('');
  const [semester, setSemester] = useState('');
  const [note, setNote] = useState('');
  const [isSubmitted, setIsSubmitted] = useState(false);

  const create = useMutation(
    trpc.application.create.mutationOptions({
      onSuccess: () => {
        setIsSubmitted(true);
        void queryClient.invalidateQueries({ queryKey: trpc.application.mine.queryKey() });
        void queryClient.invalidateQueries({ queryKey: trpc.waitlist.pathKey() });
      },
    }),
  );

  const discountStatus = useMyDiscountStatus();
  const isRoomUnavailable = !room || room.status !== 'vacant' || room.reservedForWaitlist;
  const breakdown = room
    ? computeCheckoutTotal({
        monthlyRent: room.priceMonthly,
        applicationFee: kos.applicationFee,
        discountAmount: kos.studentDiscountAmount,
        discountEligible: !!discountStatus.data?.affiliated,
      })
    : null;
  const isNotAffiliated =
    kos.studentDiscountAmount > 0 &&
    !!discountStatus.data?.verified &&
    !discountStatus.data.affiliated;

  const isMissingProfile =
    !!me && me.profileConsentsRequired && (!me.emergencyContact || !me.termsCurrent);
  const isMissingEmergencyContact = !!me && me.profileConsentsRequired && !me.emergencyContact;
  const isMissingTerms = !!me && me.profileConsentsRequired && !me.termsCurrent;
  const acceptTerms = useMutation(
    trpc.auth.acceptTerms.mutationOptions({
      onSuccess: () => queryClient.invalidateQueries({ queryKey: trpc.auth.me.queryKey() }),
    }),
  );

  const submit = (event: React.FormEvent) => {
    event.preventDefault();

    if (!me) {
      return openAuthModal();
    }
    if (isMissingProfile) {
      return;
    }
    if (!room) {
      return;
    }

    create.mutate({
      roomId: room.id,
      startDate,
      durationMonths: duration,
      program: program.trim() || undefined,
      semester: semester ? Number(semester) : undefined,
      note: note.trim() || undefined,
    });
  };

  const acceptLatestTerms = () => {
    if (!me) {
      return;
    }
    acceptTerms.mutate({ version: me.termsVersion });
  };

  if (isSubmitted) {
    return (
      <div
        className="app-container"
        style={{
          maxWidth: '640px',
          paddingTop: '3rem',
          paddingBottom: '4rem',
          textAlign: 'center',
        }}
      >
        <div style={{ ...card, padding: '2.5rem 1.5rem' }} role="status">
          <CheckCircle2 size={48} color="var(--status-paid)" style={{ margin: '0 auto 1rem' }} />
          <h1 style={{ fontSize: 'var(--step-2)', fontWeight: 800 }}>Pengajuan Terkirim</h1>
          <p style={{ color: 'var(--text-muted)', margin: '0.5rem auto 0', maxWidth: '430px' }}>
            Pemilik {kos.name} akan meninjau rencana sewa Anda. Kamar belum ditahan dan Anda belum perlu membayar sebelum pengajuan diterima.
          </p>
          <div
            style={{
              display: 'flex',
              gap: '0.75rem',
              justifyContent: 'center',
              flexWrap: 'wrap',
              marginTop: '1.75rem',
            }}
          >
            <ButtonLink to="/my-kos" variant="primary" size="md">
              Pantau Pengajuan
            </ButtonLink>
            <ButtonLink to={`/kos/${kos.id}`} variant="outline" size="md">
              Kembali ke Detail Kos
            </ButtonLink>
          </div>
        </div>
      </div>
    );
  }

  const renderContent = () => {
    if (kos.demoBlocked) {
      return (
        <DemoListingBanner
          mirror={!kos.isDemoListing}
          campusId={me?.studentVerification.campusId ?? kos.nearestCampus?.id}
          campusLabel={me?.studentVerification.campusName ?? kos.nearestCampus?.shortName}
        />
      );
    }

    if (!room) {
      return (
        <div
          style={{ ...card, textAlign: 'center', padding: '2.5rem 1.5rem' }}
          role="status"
          data-testid="checkout-pick-room"
        >
          <h2 style={{ fontSize: 'var(--step-1)', fontWeight: 700 }}>
            Pilih kamar terlebih dahulu
          </h2>
          <p
            style={{
              color: 'var(--text-muted)',
              margin: '0.4rem auto 1.25rem',
              maxWidth: '380px',
            }}
          >
            Pengajuan sewa dibuat untuk satu kamar. Buka halaman kos, pilih kamar yang kosong, lalu ajukan sewa.
          </p>
          <ButtonLink to={`/kos/${kos.id}`} variant="primary" size="md">
            Pilih Kamar di {kos.name}
          </ButtonLink>
        </div>
      );
    }

    if (isRoomUnavailable) {
      return (
        <div style={{ ...card, textAlign: 'center', padding: '2.5rem 1.5rem' }} role="alert">
          <h2 style={{ fontSize: 'var(--step-1)', fontWeight: 700 }}>
            Kamar ini sudah tidak tersedia
          </h2>
          <p
            style={{
              color: 'var(--text-muted)',
              margin: '0.4rem auto 1.25rem',
              maxWidth: '380px',
            }}
          >
            Pilih kamar lain sebelum mengirim pengajuan.
          </p>
          <ButtonLink to={`/kos/${kos.id}`} variant="primary" size="md">
            Pilih Kamar Lain
          </ButtonLink>
        </div>
      );
    }

    const leaseMonthOptions = Array.from({ length: MAX_LEASE_MONTHS }, (_, index) => index + 1);

    return (
      <form onSubmit={submit}>
        <div className="checkout-split-layout">
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            <VerifyPrompt what="mengajukan sewa" />
            {kos.studentDiscountAmount > 0 && (
              <CampusDiscountCard studentDiscountAmount={kos.studentDiscountAmount} />
            )}
            <section style={card} aria-labelledby="rental-plan-title">
              <h2
                id="rental-plan-title"
                style={{ fontSize: 'var(--step-1)', fontWeight: 700, marginBottom: '1rem' }}
              >
                Rencana Sewa
              </h2>
              <div className="application-form-grid">
                <Input
                  label="Tanggal Mulai Sewa"
                  type="date"
                  value={startDate}
                  min={today}
                  max={addDays(today, START_WINDOW_DAYS)}
                  onChange={(event) => setStartDate(event.target.value)}
                  required
                />
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                  <label
                    htmlFor="application-duration"
                    style={{ fontSize: 'var(--step--1)', fontWeight: 600 }}
                  >
                    Durasi Sewa
                  </label>
                  <select
                    id="application-duration"
                    value={duration}
                    onChange={(event) => setDuration(Number(event.target.value))}
                    style={{
                      height: 'var(--control-height)',
                      borderRadius: 'var(--radius-md)',
                      border: '1px solid var(--border-strong)',
                      padding: '0 0.75rem',
                      backgroundColor: 'var(--bg-surface)',
                      fontSize: 'var(--step-0)',
                    }}
                  >
                    {leaseMonthOptions.map((months) => (
                      <option key={months} value={months}>
                        {months} bulan
                      </option>
                    ))}
                  </select>
                </div>
                <Input
                  label="Jurusan (opsional)"
                  value={program}
                  onChange={(event) => setProgram(event.target.value)}
                  placeholder="Contoh: Teknik Informatika"
                  maxLength={PROGRAM_MAX_LENGTH}
                />
                <Input
                  label="Semester (opsional)"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={MAX_SEMESTER}
                  step={1}
                  value={semester}
                  onChange={(event) => setSemester(event.target.value)}
                  placeholder="1-14"
                />
                <p
                  style={{
                    gridColumn: '1 / -1',
                    fontSize: 'var(--step--1)',
                    color: 'var(--text-muted)',
                    margin: 0,
                  }}
                >
                  Kampus:{' '}
                  <strong style={{ color: 'var(--text-main)' }}>
                    {me?.studentVerification.campus ?? me?.user.campus ?? '-'}
                  </strong>
                </p>
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.35rem',
                    gridColumn: '1 / -1',
                  }}
                >
                  <label
                    htmlFor="application-note"
                    style={{ fontSize: 'var(--step--1)', fontWeight: 600 }}
                  >
                    Catatan untuk pemilik{' '}
                    <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(opsional)</span>
                  </label>
                  <textarea
                    id="application-note"
                    value={note}
                    onChange={(event) => setNote(event.target.value)}
                    maxLength={NOTE_MAX_LENGTH}
                    rows={4}
                    placeholder="Perkenalkan kebutuhan atau rencana tinggal Anda"
                    style={{
                      resize: 'vertical',
                      minHeight: '96px',
                      borderRadius: 'var(--radius-md)',
                      border: '1px solid var(--border-strong)',
                      padding: '0.75rem',
                      backgroundColor: 'var(--bg-surface)',
                      color: 'var(--text-main)',
                      font: 'inherit',
                    }}
                  />
                </div>
              </div>
              {me && (
                <p
                  style={{
                    fontSize: 'var(--step--1)',
                    color: 'var(--text-muted)',
                    marginTop: '0.85rem',
                  }}
                >
                  Pengaju: <strong>{me.user.name}</strong> ({me.user.email})
                </p>
              )}
            </section>
          </div>

          <aside
            style={{
              position: 'sticky',
              top: 'calc(var(--header-height) + 20px)',
              backgroundColor: 'var(--bg-surface)',
              borderRadius: 'var(--radius-card)',
              border: '1.5px solid var(--border-strong)',
              boxShadow: 'var(--shadow-md)',
              padding: '1.5rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '1.15rem',
            }}
          >
            <div
              style={{
                display: 'flex',
                gap: '1rem',
                paddingBottom: '1rem',
                borderBottom: '1px solid var(--border-subtle)',
              }}
            >
              {kos.images[0] && (
                <SafeImage
                  src={kos.images[0]}
                  alt=""
                  iconSize={20}
                  style={{
                    width: '72px',
                    height: '72px',
                    borderRadius: 'var(--radius-md)',
                    objectFit: 'cover',
                  }}
                />
              )}
              <div>
                <h2 style={{ fontSize: 'var(--step-0)', fontWeight: 700, lineHeight: 1.3 }}>
                  {kos.name}
                </h2>
                <p
                  style={{
                    fontSize: 'var(--step--1)',
                    color: 'var(--text-muted)',
                    marginTop: '0.2rem',
                  }}
                >
                  Kamar {room.roomNumber} ({room.type}) · Lt. {room.floor}
                </p>
                {kos.nearestCampus && kos.nearestCampusMeters !== null && (
                  <p
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.3rem',
                      fontSize: 'var(--step--2)',
                      color: 'var(--primary)',
                      fontWeight: 600,
                      marginTop: '0.2rem',
                    }}
                  >
                    <Footprints size={12} /> {kos.nearestCampusMeters}m ke{' '}
                    {kos.nearestCampus.shortName}
                  </p>
                )}
              </div>
            </div>

            {breakdown && (
              <div>
                <span
                  style={{
                    fontSize: 'var(--step--1)',
                    fontWeight: 700,
                    color: 'var(--text-muted)',
                    display: 'block',
                    marginBottom: '0.75rem',
                  }}
                >
                  Perkiraan pembayaran setelah disetujui
                </span>
                <div style={{ fontSize: 'var(--step--1)' }}>
                  <Row label="Sewa bulan pertama" value={formatRupiah(breakdown.rent)} />
                  {breakdown.discount > 0 && (
                    <>
                      <Row
                        tone="primary"
                        label={DISCOUNT_LABEL}
                        value={`- ${formatRupiah(breakdown.discount)}`}
                      />
                      <p
                        style={{
                          fontSize: 'var(--step--2)',
                          color: 'var(--text-muted)',
                          margin: '-0.25rem 0 0.5rem',
                        }}
                      >
                        Diskon dikonfirmasi saat pemilik menyetujui.
                      </p>
                    </>
                  )}
                  {isNotAffiliated && (
                    <div
                      style={{
                        fontSize: 'var(--step--1)',
                        color: 'var(--text-muted)',
                        margin: '0 0 0.5rem',
                      }}
                      data-testid="discount-not-affiliated"
                    >
                      {DISCOUNT_LABEL} tidak berlaku untuk{' '}
                      {discountStatus.data?.campusName ?? 'kampus Anda'}. <PartnerCampusLink />
                    </div>
                  )}
                  {breakdown.applicationFee > 0 && (
                    <Row
                      label="Biaya layanan KoBo"
                      value={formatRupiah(breakdown.applicationFee)}
                    />
                  )}
                  <Row
                    label={<strong>Total perkiraan</strong>}
                    value={formatRupiah(breakdown.total)}
                    tone="primary"
                  />
                </div>
              </div>
            )}

            {isMissingEmergencyContact && (
              <Notice tone="error">
                Sebelum mengajukan sewa, lengkapi{' '}
                <Link
                  to="/profile/kontak-darurat"
                  style={{ color: 'var(--primary)', fontWeight: 700 }}
                >
                  kontak darurat
                </Link>{' '}
                Anda.
              </Notice>
            )}
            {isMissingTerms && (
              <Notice tone="error">
                <span
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: '0.5rem 0.75rem',
                  }}
                >
                  <span>
                    Setujui{' '}
                    <Link
                      to="/syarat"
                      target="_blank"
                      rel="noreferrer"
                      style={{ color: 'var(--primary)', fontWeight: 700 }}
                    >
                      Syarat
                    </Link>{' '}
                    dan{' '}
                    <Link
                      to="/privasi"
                      target="_blank"
                      rel="noreferrer"
                      style={{ color: 'var(--primary)', fontWeight: 700 }}
                    >
                      Kebijakan Privasi
                    </Link>{' '}
                    versi terbaru untuk mengajukan sewa.
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    isLoading={acceptTerms.isPending}
                    onClick={acceptLatestTerms}
                  >
                    Saya menyetujui
                  </Button>
                </span>
                {acceptTerms.isError && (
                  <span style={{ display: 'block', marginTop: '0.35rem' }}>
                    {messageForError(acceptTerms.error)}
                  </span>
                )}
              </Notice>
            )}
            {create.isError && (
              <Notice tone="error">
                {messageForError(create.error)}
                {isStudentGateError(create.error) && (
                  <>
                    {' '}
                    <Link
                      to="/profile/verifikasi"
                      style={{ color: 'var(--primary)', fontWeight: 700 }}
                    >
                      Verifikasi sekarang
                    </Link>
                  </>
                )}
              </Notice>
            )}
            <Button
              type="submit"
              variant="primary"
              size="lg"
              fullWidth
              isLoading={create.isPending}
              disabled={isMissingProfile}
              icon={<Send size={16} />}
            >
              {me ? 'Kirim Pengajuan' : 'Masuk untuk Mengajukan'}
            </Button>
            <div
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: '0.45rem',
                fontSize: 'var(--step--2)',
                color: 'var(--text-muted)',
              }}
            >
              <ShieldCheck size={15} color="var(--primary)" style={{ flexShrink: 0 }} />
              <span>Pengajuan tidak menahan kamar dan tidak memindahkan uang.</span>
            </div>
          </aside>
        </div>
      </form>
    );
  };

  return (
    <div
      className="app-container"
      style={{ maxWidth: '960px', paddingTop: '1.5rem', paddingBottom: '4rem' }}
    >
      <div style={{ marginBottom: '2rem' }}>
        <BackButton style={{ marginBottom: '0.5rem' }} />
        <h1 className="page-title">Pengajuan Sewa</h1>
        <p style={{ fontSize: 'var(--step-0)', color: 'var(--text-muted)', marginTop: '0.25rem' }}>
          Kirim rencana sewa untuk ditinjau pemilik. Pembayaran baru tersedia setelah pengajuan diterima.
        </p>
      </div>

      {renderContent()}
    </div>
  );
};
