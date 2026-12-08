import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Clock, FileCheck2, Mail, ShieldCheck, Upload } from 'lucide-react';
import React, { useEffect, useId, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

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

const KTM_MAX_BYTES = 3_000_000;
const MAX_ATTEMPTS = 3;
const DRAFT_KEY = 'kobo.signup.ktm';
const CODE_LENGTH = 6;
const SEARCH_DEBOUNCE_MS = 250;
const CAMPUS_RESULT_LIMIT = 8;
const MIN_CAMPUS_QUERY_LENGTH = 2;
const MIN_NAME_LENGTH = 2;
const MIN_NIM_LENGTH = 3;
const AFFILIATIONS_STALE_MS = 5 * 60_000;
const MEGABYTE = 1_000_000;
const KILOBYTE = 1024;
const JAKARTA_TIME_ZONE = 'Asia/Jakarta';

const SURFACE_BUTTON_STYLE: React.CSSProperties = { backgroundColor: 'var(--bg-surface)' };
const COLUMN_FORM_STYLE: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '0.75rem',
};

interface Draft {
  campus: { id: string; name: string } | null;
  nameOnCard: string;
  nim: string;
  program: string;
  validUntil: string;
}

const EMPTY_DRAFT: Draft = { campus: null, nameOnCard: '', nim: '', program: '', validUntil: '' };

function readDraft(): Draft {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY);

    return raw ? { ...EMPTY_DRAFT, ...(JSON.parse(raw) as Partial<Draft>) } : EMPTY_DRAFT;
  } catch {
    return EMPTY_DRAFT;
  }
}

export function clearKtmDraft(): void {
  try {
    sessionStorage.removeItem(DRAFT_KEY);
  } catch {
  }
}

export const searchTarget = (next: string): string => (next === '/' ? '/search' : next);

const formatFileSize = (bytes: number): string =>
  bytes < MEGABYTE
    ? `${Math.max(1, Math.round(bytes / KILOBYTE))} KB`
    : `${(bytes / MEGABYTE).toFixed(1)} MB`;

async function postAuth(path: string, body: unknown): Promise<string | null> {
  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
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

interface StudentPendingCardProps {
  slaText: string;
  next: string;
}

export const StudentPendingCard: React.FC<StudentPendingCardProps> = ({ slaText, next }) => {
  const navigate = useNavigate();

  return (
    <div className="auth-step__card" role="status" data-testid="ktm-pending">
      <p
        style={{
          display: 'flex',
          gap: '0.5rem',
          alignItems: 'flex-start',
          margin: 0,
          fontWeight: 700,
        }}
      >
        <Clock
          size={18}
          color="var(--primary)"
          aria-hidden="true"
          style={{ flexShrink: 0, marginTop: '0.15rem' }}
        />
        <span>
          Dokumen sedang diperiksa · {slaText}. Anda tidak perlu menunggu di sini; kami kirim
          email.
        </span>
      </p>
      <Button variant="primary" fullWidth onClick={() => navigate(searchTarget(next))}>
        Cari kos sambil menunggu
      </Button>
    </div>
  );
};

function useCampusEmailCode() {
  const { addToast } = useAppStore();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState<'request' | 'confirm' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const request = async (email: string) => {
    setBusy('request');
    setError(null);

    const target = email.trim();
    const requestError = await postAuth('/api/auth/campus-email/request', { email: target });

    setBusy(null);

    if (requestError) {
      setError(requestError);
      return;
    }

    setSentTo(target.toLowerCase());
    setCode('');
  };

  const confirm = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy('confirm');
    setError(null);

    const confirmError = await postAuth('/api/auth/campus-email/confirm', { code: code.trim() });

    setBusy(null);

    if (confirmError) {
      setCode('');
      setError(confirmError);
      return;
    }

    setSentTo(null);
    addToast('Status mahasiswa Anda terverifikasi.', 'success');
    await queryClient.invalidateQueries({ queryKey: trpc.auth.me.queryKey() });
  };

  const reset = () => {
    setSentTo(null);
    setError(null);
  };

  return { sentTo, code, setCode, busy, error, request, confirm, reset };
}

const CodeConfirmForm: React.FC<{ flow: ReturnType<typeof useCampusEmailCode> }> = ({ flow }) => (
  <form onSubmit={(event) => void flow.confirm(event)} style={COLUMN_FORM_STYLE}>
    <p className="auth-step__muted" role="status">
      Kode dikirim ke <strong>{flow.sentTo}</strong>.
    </p>
    <OtpInput
      label="Kode 6 digit"
      value={flow.code}
      onChange={flow.setCode}
      helperText="Kode berlaku 10 menit."
      autoFocus
      describedBy="auth-step-heading"
    />
    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
      <Button type="button" variant="ghost" size="sm" onClick={flow.reset}>
        Gunakan email lain
      </Button>
      <Button
        type="submit"
        variant="primary"
        size="sm"
        isLoading={flow.busy === 'confirm'}
        disabled={flow.code.length !== CODE_LENGTH || flow.busy !== null}
      >
        Verifikasi
      </Button>
    </div>
  </form>
);

const FastPathCard: React.FC<{ email: string }> = ({ email }) => {
  const flow = useCampusEmailCode();

  return (
    <div className="auth-step__card" data-testid="campus-fast-path">
      {flow.error && <Notice tone="error">{flow.error}</Notice>}
      {flow.sentTo ? (
        <CodeConfirmForm flow={flow} />
      ) : (
        <>
          <div>
            <p style={{ margin: 0, fontWeight: 700 }}>Email akun Anda adalah email kampus</p>
            <p
              className="auth-step__muted"
              style={{ margin: '0.25rem 0 0', overflowWrap: 'anywhere' }}
            >
              {email} · verifikasi dalam satu menit dengan kode 6 digit.
            </p>
          </div>
          <Button
            type="button"
            variant="primary"
            fullWidth
            isLoading={flow.busy === 'request'}
            disabled={flow.busy !== null}
            onClick={() => void flow.request(email)}
          >
            Kirim kode ke {email}
          </Button>
        </>
      )}
    </div>
  );
};

const OtherWays: React.FC<{ defaultOpen: boolean }> = ({ defaultOpen }) => {
  const { me } = useSession();
  const flow = useCampusEmailCode();
  const [email, setEmail] = useState('');
  const { sentTo, busy, error } = flow;
  const providers = me?.studentVerification.providers;

  const startCampusLogin = (provider: 'microsoft' | 'google') => {
    window.location.assign(`/api/auth/campus-idp/start?provider=${provider}`);
  };

  const handleEmailSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    void flow.request(email);
  };

  return (
    <details className="auth-step__other" open={defaultOpen}>
      <summary>
        <span>
          Cara lain
          <span className="auth-step__muted" style={{ fontWeight: 400, marginLeft: '0.4rem' }}>
            · email atau akun kampus
          </span>
        </span>
        <ChevronDown size={16} aria-hidden="true" className="auth-step__other-chevron" />
      </summary>
      <div className="auth-step__other-body">
        {error && <Notice tone="error">{error}</Notice>}
        {sentTo ? (
          <CodeConfirmForm flow={flow} />
        ) : (
          <form onSubmit={handleEmailSubmit} style={COLUMN_FORM_STYLE}>
            <Input
              label="Email kampus"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="nama@kampus.ac.id"
              helperText="Kami kirim kode 6 digit ke email mahasiswa Anda."
              iconLeft={<Mail size={16} />}
              autoComplete="email"
              required
            />
            <Button
              type="submit"
              variant="outline"
              size="sm"
              isLoading={busy === 'request'}
              disabled={busy !== null}
              style={{ alignSelf: 'flex-end', backgroundColor: 'var(--bg-surface)' }}
            >
              Kirim kode
            </Button>
          </form>
        )}
        {(providers?.microsoft || providers?.google) && (
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            {providers.microsoft && (
              <Button
                variant="outline"
                size="sm"
                style={SURFACE_BUTTON_STYLE}
                onClick={() => startCampusLogin('microsoft')}
              >
                Masuk dengan Microsoft kampus
              </Button>
            )}
            {providers.google && (
              <Button
                variant="outline"
                size="sm"
                style={SURFACE_BUTTON_STYLE}
                onClick={() => startCampusLogin('google')}
              >
                Masuk dengan Google kampus
              </Button>
            )}
          </div>
        )}
      </div>
    </details>
  );
};

interface StudentVerifyStepProps {
  next: string;
  onContinue: () => void;
  onLater: () => void;
}

type FieldKey = 'campus' | 'name' | 'nim' | 'file' | 'consent' | 'form';

export const StudentVerifyStep: React.FC<StudentVerifyStepProps> = ({
  next,
  onContinue,
  onLater,
}) => {
  const { me } = useSession();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const idPrefix = useId();
  const listId = `${idPrefix}-campus`;

  const [draft, setDraft] = useState<Draft>(() => readDraft());
  const restored = useMemo(() => !!(draft.campus || draft.nim || draft.nameOnCard), []); // eslint-disable-line react-hooks/exhaustive-deps -- only the first render matters
  const [campusQuery, setCampusQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [listOpen, setListOpen] = useState(true);
  const [active, setActive] = useState(-1);
  const [file, setFile] = useState<File | null>(null);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<FieldKey, string>>>({});

  const updateDraft = (patch: Partial<Draft>) =>
    setDraft((current) => ({ ...current, ...patch }));

  useEffect(() => {
    try {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    } catch {
    }
  }, [draft]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(campusQuery.trim()), SEARCH_DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [campusQuery]);

  useEffect(() => {
    if (me && !draft.nameOnCard) {
      updateDraft({ nameOnCard: me.user.name });
    }
  }, [me]); // eslint-disable-line react-hooks/exhaustive-deps -- prefill once the session is known

  const campuses = useQuery({
    ...trpc.campus.search.queryOptions({
      q: debouncedQuery,
      limit: CAMPUS_RESULT_LIMIT,
      scope: 'institution',
    }),
    enabled: !draft.campus && debouncedQuery.length >= MIN_CAMPUS_QUERY_LENGTH,
  });
  const affiliations = useQuery({
    ...trpc.campus.affiliations.queryOptions(),
    staleTime: AFFILIATIONS_STALE_MS,
  });
  const mitra = useMemo(
    () => new Set((affiliations.data ?? []).map((affiliation) => affiliation.campusId)),
    [affiliations.data],
  );
  const presign = useMutation(trpc.studentVerification.ktmPresign.mutationOptions());
  const confirmKtm = useMutation(trpc.studentVerification.ktmConfirm.mutationOptions());

  if (!me) {
    return null;
  }

  const studentVerification = me.studentVerification;
  const today = new Date().toLocaleDateString('en-CA', { timeZone: JAKARTA_TIME_ZONE });
  const used = Math.min(MAX_ATTEMPTS, MAX_ATTEMPTS - studentVerification.attemptsLeft);
  const exhausted =
    studentVerification.state !== 'PENDING' && studentVerification.attemptsLeft <= 0;
  const results = campuses.data ?? [];
  const listVisible = listOpen && !draft.campus && results.length > 0;
  const isSelectedCampusMitra = !!draft.campus && mitra.has(draft.campus.id);
  const fail = (key: FieldKey, message: string) => setErrors({ [key]: message });

  const pick = (campus: { id: string; name: string }) => {
    updateDraft({ campus: { id: campus.id, name: campus.name } });
    setActive(-1);
  };

  if (me.campusVerified || studentVerification.state === 'VERIFIED') {
    return (
      <div className="auth-step">
        <div className="auth-step__card" role="status">
          <p style={{ display: 'flex', gap: '0.5rem', margin: 0, fontWeight: 700 }}>
            <ShieldCheck
              size={18}
              color="var(--primary)"
              aria-hidden="true"
              style={{ flexShrink: 0, marginTop: '0.15rem' }}
            />
            Status mahasiswa Anda sudah terverifikasi
            {studentVerification.campus ? ` (${studentVerification.campus})` : ''}.
          </p>
        </div>
        <Button variant="primary" fullWidth onClick={onContinue}>
          Lanjut
        </Button>
      </div>
    );
  }

  if (me.user.isDemo) {
    return (
      <div className="auth-step">
        <p className="auth-step__muted">Akun demo tidak perlu verifikasi mahasiswa.</p>
        <Button variant="primary" fullWidth onClick={onLater}>
          Cari kos
        </Button>
      </div>
    );
  }

  if (studentVerification.state === 'PENDING') {
    return (
      <div className="auth-step">
        <StudentPendingCard slaText={studentVerification.slaText} next={next} />
      </div>
    );
  }

  const sendKtm = async (campusId: string, ktmFile: File, nim: string, name: string) => {
    setBusy(true);

    try {
      const prepared = await prepareDocumentImage(ktmFile, KTM_MAX_BYTES);
      const presigned = await presign.mutateAsync({
        contentType: prepared.contentType,
        contentLength: prepared.blob.size,
      });

      await putToStorage(presigned.url, presigned.headers, prepared.blob);
      await confirmKtm.mutateAsync({
        key: presigned.key,
        campusId,
        nim,
        nameOnCard: name,
        consent: true,
        ...(draft.validUntil ? { validUntil: draft.validUntil } : {}),
        ...(draft.program.trim() ? { program: draft.program.trim() } : {}),
      });
      await queryClient.invalidateQueries({ queryKey: trpc.auth.me.queryKey() });
      clearKtmDraft();
      setFile(null);
      onContinue();
    } catch (error) {
      fail('form', error instanceof UploadError ? error.message : messageForError(error));
    } finally {
      setBusy(false);
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setErrors({});

    const nim = draft.nim.trim();
    const name = draft.nameOnCard.trim();

    if (!draft.campus) {
      fail('campus', 'Pilih kampus Anda dari daftar.');
      return;
    }

    if (name.length < MIN_NAME_LENGTH) {
      fail('name', 'Isi nama lengkap sesuai KTM.');
      return;
    }

    if (nim.length < MIN_NIM_LENGTH) {
      fail('nim', 'Isi NIM sesuai KTM (minimal 3 karakter).');
      return;
    }

    if (draft.validUntil && draft.validUntil < today) {
      fail(
        'form',
        'Masa berlaku KTM sudah lewat. Gunakan KTM yang masih berlaku atau kartu rencana studi semester ini.',
      );
      return;
    }

    if (!file) {
      fail('file', restored ? 'Unggah ulang foto KTM Anda.' : 'Pilih foto KTM.');
      return;
    }

    if (!consent) {
      fail('consent', 'Centang persetujuan penyimpanan foto KTM.');
      return;
    }

    await sendKtm(draft.campus.id, file, nim, name);
  };

  const handleCampusKeyDown = (event: React.KeyboardEvent) => {
    if (!listVisible) {
      return;
    }

    const resultCount = results.length;

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive((index) => (index + 1) % resultCount);
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((index) => (index <= 0 ? resultCount - 1 : index - 1));
      return;
    }

    if (event.key === 'Enter' && active >= 0) {
      event.preventDefault();

      const highlighted = results[active];

      if (highlighted) {
        pick(highlighted);
      }

      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      setListOpen(false);
      setActive(-1);
    }
  };

  const errorId = (key: FieldKey) => (errors[key] ? `${idPrefix}-err-${key}` : undefined);

  const fieldError = (key: FieldKey) =>
    errors[key] && (
      <span
        id={errorId(key)}
        role="alert"
        style={{ fontSize: 'var(--step--1)', color: 'var(--status-overdue-text)' }}
      >
        {errors[key]}
      </span>
    );

  const fastEmail = !exhausted ? studentVerification.accountCampusEmail : null;

  const wrapKtm = (form: React.ReactNode) =>
    fastEmail ? (
      <details className="auth-step__other">
        <summary>
          <span>Tidak bisa membuka email kampus? Unggah KTM</span>
          <ChevronDown size={16} aria-hidden="true" className="auth-step__other-chevron" />
        </summary>
        <div className="auth-step__other-body">{form}</div>
      </details>
    ) : (
      form
    );

  const dropzoneClassName = [
    'auth-step__dropzone',
    file ? 'is-filled' : '',
    errors.file ? 'is-error' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const ktmForm = (
    <form
      onSubmit={(event) => void submit(event)}
      noValidate
      className="auth-step__card"
      aria-label="Verifikasi mahasiswa dengan KTM"
    >
      {errors.form && <Notice tone="error">{errors.form}</Notice>}
      {restored && (
        <p className="auth-step__muted" role="status">
          Data Anda dipulihkan. Unggah ulang foto KTM.
        </p>
      )}

      <div className="auth-step__field">
        <Input
          label="Kampus"
          value={draft.campus ? draft.campus.name : campusQuery}
          onChange={(event) => {
            updateDraft({ campus: null });
            setCampusQuery(event.target.value);
            setListOpen(true);
            setActive(-1);
          }}
          onKeyDown={handleCampusKeyDown}
          placeholder="Cari nama kampus (mis. BINUS University)"
          autoComplete="off"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={listVisible}
          aria-controls={listId}
          aria-activedescendant={listVisible && active >= 0 ? `${listId}-${active}` : undefined}
          aria-invalid={errors.campus ? true : undefined}
          aria-describedby={errorId('campus')}
        />
        <div
          id={listId}
          role="listbox"
          aria-label="Hasil pencarian kampus"
          hidden={!listVisible}
          className="auth-step__listbox"
        >
          {listVisible &&
            results.map((campus, index) => (
              <div
                role="option"
                id={`${listId}-${index}`}
                aria-selected={index === active}
                key={campus.id}
                className="auth-step__option"
                style={index === active ? { backgroundColor: 'var(--primary-light)' } : undefined}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(campus)}
              >
                <span style={{ fontWeight: 600 }}>{campus.name}</span>
                {campus.city && <span className="auth-step__muted">· {campus.city}</span>}
                {mitra.has(campus.id) && <span className="auth-step__tag">Kampus Mitra</span>}
              </div>
            ))}
        </div>
        {isSelectedCampusMitra && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
            <span className="auth-step__tag" style={{ marginLeft: 0 }}>
              Kampus Mitra
            </span>
            <span className="auth-step__caption">Berhak mendapat Diskon Kampus Mitra</span>
          </div>
        )}
        {!draft.campus &&
          debouncedQuery.length >= MIN_CAMPUS_QUERY_LENGTH &&
          !campuses.isFetching &&
          results.length === 0 && (
            <span role="status" className="auth-step__muted">
              Kampus tidak ditemukan.
            </span>
          )}
        {fieldError('campus')}
        {!isSelectedCampusMitra && (
          <p className="auth-step__caption">
            Kampus lain tetap bisa menyewa, tanpa Diskon Kampus Mitra.
          </p>
        )}
      </div>

      <div className="auth-step__grid">
        <Input
          label="Nama lengkap sesuai KTM"
          value={draft.nameOnCard}
          onChange={(event) => updateDraft({ nameOnCard: event.target.value })}
          maxLength={80}
          autoComplete="name"
          error={errors.name}
        />
        <Input
          label="NIM"
          value={draft.nim}
          onChange={(event) => updateDraft({ nim: event.target.value })}
          inputMode="numeric"
          maxLength={30}
          autoComplete="off"
          error={errors.nim}
        />
      </div>

      <div className="auth-step__grid">
        <Input
          label="Program studi (opsional)"
          value={draft.program}
          onChange={(event) => updateDraft({ program: event.target.value })}
          maxLength={80}
          autoComplete="off"
        />
        <Input
          label="Masa berlaku KTM"
          type="date"
          value={draft.validUntil}
          min={today}
          onChange={(event) => updateDraft({ validUntil: event.target.value })}
          helperText="Boleh dikosongkan."
        />
      </div>

      <div className="auth-step__field">
        <label htmlFor={`${idPrefix}-file`} className={dropzoneClassName}>
          <input
            id={`${idPrefix}-file`}
            type="file"
            className="sr-only"
            accept={DOCUMENT_IMAGE_ACCEPT}
            aria-invalid={errors.file ? true : undefined}
            aria-describedby={errorId('file')}
            onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          />
          <span className="auth-step__dropicon" aria-hidden="true">
            {file ? <FileCheck2 size={18} /> : <Upload size={18} />}
          </span>
          <span className="auth-step__droptext">
            <span className="auth-step__droptitle">
              {file ? `Foto KTM · ${file.name}` : 'Unggah Foto KTM'}
            </span>
            <span className="auth-step__caption">
              {file
                ? `${formatFileSize(file.size)} · klik untuk ganti foto`
                : 'JPG, PNG, WebP, HEIC, atau format gambar lain · maks. 3 MB'}
            </span>
          </span>
        </label>
        {fieldError('file')}
      </div>

      <div className="auth-step__field">
        <label className="auth-step__consent">
          <input
            type="checkbox"
            checked={consent}
            onChange={(event) => setConsent(event.target.checked)}
            aria-invalid={errors.consent ? true : undefined}
            aria-describedby={errorId('consent')}
          />
          <span>
            Saya setuju foto KTM disimpan secara privat hanya untuk verifikasi status mahasiswa dan
            dihapus 30 hari setelah keputusan.
          </span>
        </label>
        {fieldError('consent')}
      </div>

      <Button type="submit" variant="primary" fullWidth isLoading={busy} disabled={busy}>
        Kirim untuk diperiksa
      </Button>
    </form>
  );

  return (
    <div className="auth-step">
      {fastEmail && <FastPathCard email={fastEmail} />}
      {studentVerification.state === 'REJECTED' && !exhausted && (
        <Notice tone="error">
          <strong>
            Percobaan {used} dari {MAX_ATTEMPTS}.
          </strong>{' '}
          {studentVerification.reason ?? 'KTM belum dapat diterima.'} Unggah ulang foto yang sudah
          diperbaiki.
        </Notice>
      )}
      {studentVerification.state === 'EXPIRED' && (
        <Notice tone="error">
          Verifikasi Anda kedaluwarsa. Verifikasi ulang dengan KTM terbaru.
        </Notice>
      )}

      {exhausted ? (
        <>
          <Notice tone="error">
            <strong>Batas percobaan tercapai.</strong> Gunakan "Cara lain" di bawah (email kampus
            atau akun kampus), atau{' '}
            <Link to="/kontak" style={{ color: 'var(--primary)', fontWeight: 700 }}>
              hubungi kami
            </Link>
            .
          </Notice>
          <OtherWays defaultOpen />
        </>
      ) : (
        wrapKtm(ktmForm)
      )}

      {!exhausted && <OtherWays defaultOpen={false} />}

      <div className="auth-step__later">
        <p className="auth-step__caption">
          Belum sempat verifikasi sekarang? Anda tetap bisa mencari kos terlebih dahulu.
        </p>
        <Button type="button" variant="primary" fullWidth disabled={busy} onClick={onLater}>
          Nanti saja
        </Button>
      </div>
    </div>
  );
};
