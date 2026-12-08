import type { CampusVerifyMethod } from '@kobo/shared/types';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GraduationCap, Mail, MailCheck, ShieldCheck } from 'lucide-react';
import React, { useEffect, useId, useState } from 'react';
import { Link } from 'react-router-dom';

import { messageForError } from '../../lib/errors';
import {
  DOCUMENT_IMAGE_ACCEPT,
  prepareDocumentImage,
  putToStorage,
  UploadError,
} from '../../lib/imageUpload';
import { useSession } from '../../lib/session';
import { useTRPC } from '../../lib/trpc';
import { useAppStore } from '../../store/AppContext';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { Notice } from '../ui/Notice';
import { OtpInput } from '../ui/OtpInput';
import { SheerIdPanel } from './SheerIdPanel';

const KTM_MAX_BYTES = 3_000_000;
const MAX_KTM_ATTEMPTS = 3;
const CAMPUS_SEARCH_DEBOUNCE_MS = 250;
const OTP_LENGTH = 6;
const VIA_LABEL: Record<CampusVerifyMethod, string> = {
  EMAIL: 'email kampus',
  MICROSOFT: 'akun Microsoft kampus',
  GOOGLE: 'akun Google kampus',
  KTM: 'KTM',
  SHEERID: 'SheerID (mode uji)',
};

const BOX_STYLE: React.CSSProperties = {
  backgroundColor: 'var(--bg-surface)',
  border: '1px solid var(--border-subtle)',
  borderRadius: 'var(--radius-md)',
  padding: '0.85rem 1rem',
  display: 'flex',
  flexDirection: 'column',
  gap: '0.75rem',
};
const MUTED_TEXT_STYLE: React.CSSProperties = {
  fontSize: 'var(--step--1)',
  color: 'var(--text-muted)',
};

const formatUntil = (iso: string) =>
  new Date(iso).toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Jakarta',
  });

async function postAuth(path: string, body: unknown): Promise<string | null> {
  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    if (response.ok) {
      return null;
    }

    const data = (await response.json().catch(() => ({}))) as { code?: string };

    return messageForError({ status: response.status, code: data.code });
  } catch (error) {
    return messageForError(error);
  }
}

export const StudentVerificationCard: React.FC = () => {
  const { me } = useSession();
  const { addToast } = useAppStore();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const refreshMe = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: trpc.auth.me.queryKey() }),
      queryClient.invalidateQueries({ queryKey: trpc.campus.myDiscountStatus.queryKey() }),
    ]);

  const [email, setEmail] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState<'request' | 'confirm' | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);

  const isRejected = me?.studentVerification.state === 'REJECTED';
  const draft = isRejected ? me?.studentVerification.lastRejectedDraft ?? null : null;
  const initialSelectedCampus =
    draft?.campusId && draft.campusName ? { id: draft.campusId, name: draft.campusName } : null;
  const [isKtmOpen, setIsKtmOpen] = useState(isRejected);
  const [campusQuery, setCampusQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [selectedCampus, setSelectedCampus] = useState<{ id: string; name: string } | null>(
    initialSelectedCampus,
  );
  const [nim, setNim] = useState(draft?.nim ?? '');
  const [program, setProgram] = useState(draft?.program ?? '');
  const [nameOnCard, setNameOnCard] = useState(draft?.nameOnCard ?? '');
  const [file, setFile] = useState<File | null>(null);
  const [hasConsent, setHasConsent] = useState(false);
  const [isKtmBusy, setIsKtmBusy] = useState(false);
  const [ktmError, setKtmError] = useState<string | null>(null);
  const [ktmField, setKtmField] = useState<'campus' | 'file' | 'consent' | null>(null);
  const [isListOpen, setIsListOpen] = useState(true);
  const [activeIndex, setActiveIndex] = useState(-1);
  const fieldIdPrefix = useId();
  const listId = `${fieldIdPrefix}-campus-list`;
  const ktmErrorId = `${fieldIdPrefix}-ktm-error`;
  const failKtm = (field: 'campus' | 'file' | 'consent' | null, message: string) => {
    setKtmField(field);
    setKtmError(message);
  };

  useEffect(() => {
    const timer = setTimeout(
      () => setDebouncedQuery(campusQuery.trim()),
      CAMPUS_SEARCH_DEBOUNCE_MS,
    );

    return () => clearTimeout(timer);
  }, [campusQuery]);

  const campuses = useQuery({
    ...trpc.campus.search.queryOptions({ q: debouncedQuery, limit: 8, scope: 'institution' }),
    enabled: isKtmOpen && !selectedCampus && debouncedQuery.length >= 2,
  });
  const presign = useMutation(trpc.studentVerification.ktmPresign.mutationOptions());
  const confirmKtm = useMutation(trpc.studentVerification.ktmConfirm.mutationOptions());
  const withdraw = useMutation(trpc.studentVerification.ktmWithdraw.mutationOptions());
  const sheeridRefresh = useMutation(trpc.studentVerification.sheeridRefresh.mutationOptions());

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);

    if (params.get('sheerid') !== 'done') {
      return;
    }

    params.delete('sheerid');
    const searchSuffix = params.size ? `?${params}` : '';
    window.history.replaceState(
      null,
      '',
      `${window.location.pathname}${searchSuffix}${window.location.hash}`,
    );
    sheeridRefresh.mutate(undefined, {
      onSuccess: (statusResult) => {
        const isNowVerified = statusResult.state === 'VERIFIED';
        const message = isNowVerified
          ? 'Status mahasiswa Anda terverifikasi lewat SheerID.'
          : 'SheerID belum memberi hasil. Cek lagi nanti.';
        const tone = isNowVerified ? 'success' : 'info';
        addToast(message, tone);
        void refreshMe();
      },
      onError: (error) => addToast(messageForError(error), 'error'),
    });
  }, []);

  if (!me) {
    return null;
  }

  const verification = me.studentVerification;
  const isVerified = !!me.campusVerified;
  const isDemo = me.user.isDemo;

  const requestCode = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy('request');
    setEmailError(null);

    const target = email.trim();
    const requestError = await postAuth('/api/auth/campus-email/request', { email: target });
    setBusy(null);

    if (requestError) {
      return setEmailError(requestError);
    }

    setSentTo(target.toLowerCase());
    setCode('');
  };

  const confirmCode = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy('confirm');
    setEmailError(null);

    const confirmError = await postAuth('/api/auth/campus-email/confirm', { code: code.trim() });
    setBusy(null);

    if (confirmError) {
      setCode('');
      return setEmailError(confirmError);
    }

    setSentTo(null);
    addToast('Status mahasiswa Anda terverifikasi.', 'success');
    await refreshMe();
  };

  const submitKtm = async (event: React.FormEvent) => {
    event.preventDefault();
    setKtmError(null);
    setKtmField(null);

    if (!selectedCampus) {
      return failKtm('campus', 'Pilih kampus Anda dari daftar.');
    }

    if (!file) {
      return failKtm('file', 'Pilih foto KTM.');
    }

    if (!hasConsent) {
      return failKtm('consent', 'Centang persetujuan penyimpanan foto KTM.');
    }

    setIsKtmBusy(true);

    try {
      const prepared = await prepareDocumentImage(file, KTM_MAX_BYTES);
      const presigned = await presign.mutateAsync({
        contentType: prepared.contentType,
        contentLength: prepared.blob.size,
      });
      await putToStorage(presigned.url, presigned.headers, prepared.blob);
      const trimmedProgram = program.trim();
      const optionalProgram = trimmedProgram ? { program: trimmedProgram } : {};
      await confirmKtm.mutateAsync({
        key: presigned.key,
        campusId: selectedCampus.id,
        nim: nim.trim(),
        nameOnCard: nameOnCard.trim(),
        consent: true,
        ...optionalProgram,
      });
      await refreshMe();
      setIsKtmOpen(false);
      setFile(null);
      addToast('KTM terkirim dan sedang ditinjau.', 'success');
    } catch (error) {
      const message = error instanceof UploadError ? error.message : messageForError(error);
      failKtm(null, message);
    } finally {
      setIsKtmBusy(false);
    }
  };

  const handleWithdraw = async () => {
    try {
      await withdraw.mutateAsync();
      await refreshMe();
      addToast('Pengajuan KTM ditarik dan foto dihapus.', 'success');
    } catch (error) {
      addToast(messageForError(error), 'error');
    }
  };

  const campusResults = campuses.data ?? [];
  const isListVisible = isListOpen && !selectedCampus && campusResults.length > 0;
  const shouldShowActions = !isDemo && !isVerified && verification.state !== 'PENDING';
  const isKtmExhausted = verification.state !== 'PENDING' && verification.attemptsLeft <= 0;
  const hasEmptyCampusSearch =
    !selectedCampus &&
    debouncedQuery.length >= 2 &&
    !campuses.isFetching &&
    campuses.data?.length === 0;

  const handleCampusKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    const campusCount = campusResults.length;

    if (!isListVisible || campusCount === 0) {
      return;
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((index) => (index + 1) % campusCount);
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((index) => (index <= 0 ? campusCount - 1 : index - 1));
      return;
    }

    if (event.key === 'Enter' && activeIndex >= 0) {
      event.preventDefault();

      const highlightedCampus = campusResults[activeIndex];

      if (highlightedCampus) {
        setSelectedCampus({ id: highlightedCampus.id, name: highlightedCampus.name });
        setActiveIndex(-1);
      }

      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      setIsListOpen(false);
      setActiveIndex(-1);
    }
  };

  const renderKtmSection = (): React.ReactNode => {
    if (isKtmExhausted) {
      return (
        <Notice tone="error">
          <strong>Percobaan unggah KTM habis (0 tersisa).</strong> Gunakan email kampus atau akun
          kampus di atas, atau{' '}
          <Link to="/kontak" style={{ color: 'var(--primary)', fontWeight: 700 }}>
            hubungi KoBo
          </Link>
          .
        </Notice>
      );
    }

    if (!isKtmOpen) {
      return (
        <button
          type="button"
          className="student-verif__link"
          onClick={() => setIsKtmOpen(true)}
        >
          Tidak punya email atau akun kampus? Unggah KTM
        </button>
      );
    }

    return (
      <form onSubmit={(event) => void submitKtm(event)} style={BOX_STYLE} aria-label="Unggah KTM">
        {ktmError && (
          <div id={ktmErrorId}>
            <Notice tone="error">{ktmError}</Notice>
          </div>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
          <Input
            label="Kampus"
            value={selectedCampus ? selectedCampus.name : campusQuery}
            onChange={(event) => {
              setSelectedCampus(null);
              setCampusQuery(event.target.value);
              setIsListOpen(true);
              setActiveIndex(-1);
            }}
            onKeyDown={handleCampusKeyDown}
            placeholder="Cari nama kampus"
            autoComplete="off"
            required
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={isListVisible}
            aria-controls={listId}
            aria-activedescendant={
              isListVisible && activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined
            }
            aria-invalid={ktmField === 'campus' ? true : undefined}
            aria-describedby={ktmField === 'campus' && ktmError ? ktmErrorId : undefined}
          />
          <div
            id={listId}
            role="listbox"
            aria-label="Hasil pencarian kampus"
            hidden={!isListVisible}
            style={{
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
              overflow: 'hidden',
            }}
          >
            {isListVisible &&
              campusResults.map((campus, index) => (
                <div
                  role="option"
                  id={`${listId}-${index}`}
                  aria-selected={index === activeIndex}
                  key={campus.id}
                  className="student-verif__option"
                  style={
                    index === activeIndex
                      ? { backgroundColor: 'var(--primary-light)' }
                      : undefined
                  }
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    setSelectedCampus({ id: campus.id, name: campus.name });
                    setActiveIndex(-1);
                  }}
                >
                  {campus.name}
                  {campus.city ? (
                    <>
                      {' '}
                      <span style={MUTED_TEXT_STYLE}>· {campus.city}</span>
                    </>
                  ) : null}
                </div>
              ))}
          </div>
          {hasEmptyCampusSearch && (
            <span role="status" style={MUTED_TEXT_STYLE}>
              Kampus tidak ditemukan.
            </span>
          )}
        </div>
        <Input
          label="NIM"
          value={nim}
          onChange={(event) => setNim(event.target.value)}
          minLength={3}
          maxLength={30}
          required
        />
        <Input
          label="Nama di KTM"
          value={nameOnCard}
          onChange={(event) => setNameOnCard(event.target.value)}
          minLength={2}
          maxLength={80}
          required
        />
        <Input
          label="Program studi (opsional)"
          value={program}
          onChange={(event) => setProgram(event.target.value)}
          maxLength={80}
          autoComplete="off"
        />
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
          <label htmlFor="ktm-file" style={{ fontSize: 'var(--step--1)', fontWeight: 600 }}>
            Foto KTM (JPG, PNG, WebP, HEIC, maks. 3 MB)
          </label>
          <input
            id="ktm-file"
            type="file"
            accept={DOCUMENT_IMAGE_ACCEPT}
            aria-invalid={ktmField === 'file' ? true : undefined}
            aria-describedby={ktmField === 'file' && ktmError ? ktmErrorId : undefined}
            onChange={(event) => setFile(event.target.files?.[0] ?? null)}
            required
          />
        </div>
        <label
          style={{
            display: 'flex',
            gap: '0.5rem',
            alignItems: 'flex-start',
            fontSize: 'var(--step--1)',
          }}
        >
          <input
            type="checkbox"
            aria-invalid={ktmField === 'consent' ? true : undefined}
            aria-describedby={ktmField === 'consent' && ktmError ? ktmErrorId : undefined}
            checked={hasConsent}
            onChange={(event) => setHasConsent(event.target.checked)}
            style={{ marginTop: '0.2rem' }}
          />
          <span>
            Saya setuju foto KTM disimpan secara privat hanya untuk verifikasi status mahasiswa dan
            dihapus 30 hari setelah keputusan.
          </span>
        </label>
        <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end' }}>
          <Button type="button" variant="ghost" size="sm" onClick={() => setIsKtmOpen(false)}>
            Batal
          </Button>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            isLoading={isKtmBusy}
            disabled={isKtmBusy}
          >
            Kirim KTM
          </Button>
        </div>
      </form>
    );
  };

  let status: React.ReactNode = null;

  if (verification.state === 'VERIFIED' || isVerified) {
    const viaLabel = verification.via ? VIA_LABEL[verification.via] : 'verifikasi mahasiswa';
    status = (
      <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'flex-start' }}>
        <ShieldCheck
          size={18}
          color="var(--primary)"
          style={{ flexShrink: 0, marginTop: '0.1rem' }}
          aria-hidden="true"
        />
        <span
          role="status"
          style={{ fontSize: 'var(--step--1)', fontWeight: 700, overflowWrap: 'anywhere' }}
        >
          Terverifikasi lewat {viaLabel}
          {me.user.campusEmail && verification.via === 'EMAIL' ? ` ${me.user.campusEmail}` : ''}
          {verification.campus ? ` (${verification.campus})` : ''}
          {verification.until ? ` · berlaku sampai ${formatUntil(verification.until)}` : ''}
        </span>
      </div>
    );
  } else if (verification.state === 'PENDING') {
    status = <Notice tone="success">KTM sedang ditinjau</Notice>;
  } else if (verification.state === 'REJECTED') {
    const reason = (verification.reason ?? 'tidak ada alasan yang dicatat').trim();
    const usedAttempts = Math.min(MAX_KTM_ATTEMPTS, MAX_KTM_ATTEMPTS - verification.attemptsLeft);

    if (isKtmExhausted) {
      status = <Notice tone="error">Ditolak: {reason}</Notice>;
    } else {
      const punctuatedReason = /[.!?]$/.test(reason) ? reason : `${reason}.`;
      status = (
        <Notice tone="error">
          KTM ditolak: {punctuatedReason} Unggah ulang foto yang sudah diperbaiki. Percobaan{' '}
          {usedAttempts} dari {MAX_KTM_ATTEMPTS}.
        </Notice>
      );
    }
  } else if (verification.state === 'EXPIRED') {
    const expiryPrefix = verification.until
      ? `Verifikasi kedaluwarsa pada ${formatUntil(verification.until)}. `
      : 'Verifikasi kedaluwarsa. ';
    const renewalHint = isKtmExhausted
      ? 'Verifikasi ulang di bawah dengan email atau akun kampus aktif.'
      : 'Verifikasi ulang di bawah dengan email kampus aktif atau KTM terbaru.';
    status = (
      <Notice tone="error">
        {expiryPrefix}
        {renewalHint}
      </Notice>
    );
  }

  const cardStyle: React.CSSProperties = {
    backgroundColor: isVerified ? 'var(--primary-light)' : 'var(--bg-page)',
    border: `1.5px solid ${isVerified ? 'var(--primary)' : 'var(--border-strong)'}`,
    borderRadius: 'var(--radius-lg)',
    padding: '1.25rem',
    display: 'flex',
    flexDirection: 'column',
    gap: '1rem',
  };
  const badgeStyle: React.CSSProperties = {
    width: 40,
    height: 40,
    borderRadius: 'var(--radius-md)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    backgroundColor: isVerified ? 'var(--primary)' : 'var(--bg-muted)',
    color: isVerified ? 'white' : 'var(--text-muted)',
  };

  return (
    <section
      id="verifikasi"
      data-testid="student-verification"
      aria-labelledby="student-verif-title"
      style={cardStyle}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
        <div style={badgeStyle}>
          <GraduationCap size={22} />
        </div>
        <div>
          <h2 id="student-verif-title" style={{ fontSize: 'var(--step-0)', fontWeight: 700 }}>
            Verifikasi status mahasiswa
          </h2>
          <p style={MUTED_TEXT_STYLE}>
            KoBo khusus mahasiswa. Verifikasi sekali untuk mengajukan sewa, menjadwalkan survey,
            dan masuk daftar tunggu.
          </p>
        </div>
      </div>

      {status}
      {isDemo && !isVerified && (
        <p style={MUTED_TEXT_STYLE}>Akun demo tidak perlu verifikasi mahasiswa.</p>
      )}

      {verification.state === 'PENDING' && !isDemo && (
        <div>
          <Button
            variant="outline"
            size="sm"
            isLoading={withdraw.isPending}
            onClick={() => void handleWithdraw()}
          >
            Tarik pengajuan
          </Button>
        </div>
      )}

      {shouldShowActions && (
        <>
          {sentTo ? (
            <form onSubmit={(event) => void confirmCode(event)} style={BOX_STYLE}>
              <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-start' }}>
                <MailCheck
                  size={18}
                  color="var(--primary)"
                  style={{ flexShrink: 0, marginTop: '0.1rem' }}
                  aria-hidden="true"
                />
                <span
                  role="status"
                  style={{ fontSize: 'var(--step--1)', fontWeight: 700, overflowWrap: 'anywhere' }}
                >
                  Kode dikirim ke {sentTo}
                </span>
              </div>
              {emailError && <Notice tone="error">{emailError}</Notice>}
              <OtpInput
                label="Kode 6 digit"
                value={code}
                onChange={setCode}
                helperText="Kode berlaku 10 menit."
                autoFocus
              />
              <div
                style={{
                  display: 'flex',
                  gap: '0.75rem',
                  justifyContent: 'flex-end',
                  flexWrap: 'wrap',
                }}
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setSentTo(null);
                    setEmailError(null);
                  }}
                >
                  Gunakan email lain / kirim ulang
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  isLoading={busy === 'confirm'}
                  disabled={code.length !== OTP_LENGTH || busy !== null}
                >
                  Verifikasi
                </Button>
              </div>
            </form>
          ) : (
            <form onSubmit={(event) => void requestCode(event)} style={BOX_STYLE}>
              {emailError && <Notice tone="error">{emailError}</Notice>}
              <Input
                label="Email Kampus"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="nama@binus.ac.id"
                helperText="Email mahasiswa dari kampus Anda. Kami kirim kode 6 digit."
                iconLeft={<Mail size={16} />}
                autoComplete="email"
                required
              />
              <Button
                type="submit"
                variant="primary"
                size="sm"
                isLoading={busy === 'request'}
                disabled={busy !== null}
                style={{ alignSelf: 'flex-end' }}
              >
                Kirim kode
              </Button>
            </form>
          )}

          {(verification.providers.microsoft || verification.providers.google) && (
            <div className="student-verif__methods">
              {verification.providers.microsoft && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    window.location.assign('/api/auth/campus-idp/start?provider=microsoft')
                  }
                >
                  Verifikasi dengan Microsoft kampus
                </Button>
              )}
              {verification.providers.google && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    window.location.assign('/api/auth/campus-idp/start?provider=google')
                  }
                >
                  Verifikasi dengan Google kampus
                </Button>
              )}
            </div>
          )}

          {verification.providers.sheerid && <SheerIdPanel />}

          {renderKtmSection()}
        </>
      )}
    </section>
  );
};
