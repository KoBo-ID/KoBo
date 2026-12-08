import { useMutation } from '@tanstack/react-query';
import { ArrowLeft, Check } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';

import ownerPhoto from '../assets/room-living.webp';
import seekerPhoto from '../assets/room-survey.webp';
import {
  AuthForm,
  clearPendingGoogleTerms,
  clearSignup,
  readPendingGoogleTerms,
  readSignup,
  writeSignup,
} from '../components/auth/AuthForm';
import { OwnerDataStep } from '../components/auth/OwnerDataStep';
import { OwnerDocsStep } from '../components/auth/OwnerDocsStep';
import {
  clearKtmDraft,
  searchTarget,
  StudentPendingCard,
  StudentVerifyStep,
} from '../components/auth/StudentVerifyStep';
import { Button } from '../components/ui/Button';
import { Notice } from '../components/ui/Notice';
import { Stepper } from '../components/ui/Stepper';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { messageForError } from '../lib/errors';
import { safeNext } from '../lib/safeNext';
import {
  clearGoogleRoundTrip,
  GOOGLE_RETURN_FLAG,
  takeGoogleReturnError,
  useAuthActions,
  useSession,
} from '../lib/session';
import { useTRPC } from '../lib/trpc';
import '../styles/auth-page.css';

const OWNER_WORKSPACE = /^\/owner\/(dashboard|kos|reviews)(?:[/?#]|$)/;
const OWNER_DATA_STEP = 3;
const OWNER_DOCS_STEP = 4;
const STUDENT_VERIFY_STEP = 3;

type AuthRole = 'seeker' | 'owner';

const ASIDE: Record<AuthRole, { title: string; points: string[] }> = {
  seeker: {
    title: 'Temukan kos yang cocok, dekat kampus Anda.',
    points: [
      'Ajukan sewa, bayar setelah disetujui pemilik',
      'Harga dan fasilitas yang jelas',
      'Kuitansi digital untuk setiap pembayaran',
    ],
  },
  owner: {
    title: 'Kelola kos Anda dengan lebih tenang.',
    points: [
      'Papan okupansi dengan 5 status kamar',
      'Pengajuan sewa dan survey dari mahasiswa di satu tempat',
      'Kuitansi digital sekali klik',
    ],
  },
};

const STUDENT_STEPS = [
  { id: 'akun', label: 'Akun' },
  { id: 'kode', label: 'Kode email' },
  { id: 'mahasiswa', label: 'Verifikasi mahasiswa (bisa nanti)' },
];
const OWNER_STEPS = [
  { id: 'akun', label: 'Akun' },
  { id: 'kode', label: 'Kode email' },
  { id: 'pemilik', label: 'Data pemilik' },
  { id: 'dokumen', label: 'Dokumen (bisa nanti)' },
];

export const AuthPage: React.FC = () => {
  useDocumentTitle('Masuk');
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { me, isLoading } = useSession();
  const { refreshSession } = useAuthActions();
  const trpc = useTRPC();
  const acceptTerms = useMutation(trpc.auth.acceptTerms.mutationOptions());
  const [stored] = useState(() => readSignup());
  const [needsTerms, setNeedsTerms] = useState(false);
  const [termsChecked, setTermsChecked] = useState(false);
  const [termsError, setTermsError] = useState<string | null>(null);
  const [termsSaving, setTermsSaving] = useState(false);

  const urlStep = Math.max(0, Math.floor(Number(params.get('langkah'))) || 0);
  const storedRoleParam = urlStep > 0 && stored.role === 'owner' ? 'pemilik' : '';
  const roleParam = params.get('peran') ?? storedRoleParam;
  const role: AuthRole = roleParam === 'pemilik' ? 'owner' : 'seeker';
  const nextFallback = role === 'owner' ? '/owner/login' : '/';
  const next = safeNext(params.get('next') ?? (urlStep > 0 ? stored.next : null), nextFallback);
  const backTo = OWNER_WORKSPACE.test(next) ? '/' : next;
  const baseSteps = role === 'owner' ? OWNER_STEPS : STUDENT_STEPS;
  const studentVerificationState = me?.studentVerification.state;
  const isStudentVerifyOpen =
    role === 'seeker' &&
    !!me &&
    !me.campusVerified &&
    (studentVerificationState === 'PENDING' || studentVerificationState === 'REJECTED');
  const studentStepCaption =
    studentVerificationState === 'PENDING' ? 'Menunggu pemeriksaan' : 'Perlu diperbaiki';
  const markStudentStep = (baseStep: (typeof baseSteps)[number]) =>
    baseStep.id === 'mahasiswa'
      ? { ...baseStep, status: 'current' as const, caption: studentStepCaption }
      : baseStep;
  const steps: {
    id: string;
    label: string;
    status?: 'done' | 'current' | 'pending';
    caption?: string;
  }[] = isStudentVerifyOpen ? baseSteps.map(markStudentStep) : baseSteps;
  const isToCheckout = next.startsWith('/checkout/');
  const doneStepIndex = steps.length + 1;

  const [reached, setReached] = useState(stored.step ?? 0);
  function reachedFromSession(): number {
    if (!me) {
      return 0;
    }

    if (role === 'owner') {
      if (!me.isOwner) {
        return OWNER_DATA_STEP;
      }
      return me.ownerStatus === 'BELUM_KIRIM' ? OWNER_DOCS_STEP : doneStepIndex;
    }

    const isStudentSettled = me.campusVerified || me.studentVerification.state === 'PENDING';
    return isStudentSettled ? doneStepIndex : STUDENT_VERIFY_STEP;
  }
  const serverReached = reachedFromSession();
  const rawFurthest = me ? Math.max(reached, serverReached) : Math.min(reached, 2);
  const furthest = Math.min(rawFurthest, doneStepIndex);
  const step = urlStep === 0 ? 0 : Math.min(urlStep, Math.max(furthest, 1));

  const go = (stepNumber: number, historyMode: 'push' | 'replace' = 'push') =>
    setParams(
      (previous) => {
        const nextParams = new URLSearchParams(previous);
        if (stepNumber > 0) {
          nextParams.set('langkah', String(stepNumber));
        } else {
          nextParams.delete('langkah');
        }
        return nextParams;
      },
      { replace: historyMode === 'replace' },
    );
  const reach = (stepNumber: number) => {
    setReached((current) => Math.max(current, stepNumber));
    writeSignup({ step: Math.max(readSignup().step ?? 0, stepNumber) });
  };
  const advance = (stepNumber: number) => {
    reach(stepNumber);
    go(stepNumber, 'push');
  };

  useEffect(() => {
    if (isLoading || urlStep === step) {
      return;
    }

    go(step, 'replace');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoading, urlStep, step]);

  useEffect(() => {
    if (step > 0) {
      writeSignup({ role, next });
    }
  }, [step, role, next]);

  const setRole = (nextRole: AuthRole) =>
    setParams(
      (previous) => {
        const nextParams = new URLSearchParams(previous);
        if (nextRole === 'owner') {
          nextParams.set('peran', 'pemilik');
        } else {
          nextParams.delete('peran');
        }
        return nextParams;
      },
      { replace: true },
    );

  const [initialError] = useState(() =>
    new URLSearchParams(window.location.search).get(GOOGLE_RETURN_FLAG) === 'gagal'
      ? 'Masuk dengan Google belum berhasil. Silakan coba lagi.'
      : takeGoogleReturnError(),
  );
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has(GOOGLE_RETURN_FLAG)) {
      return;
    }
    for (const key of [GOOGLE_RETURN_FLAG, 'error', 'error_description']) {
      url.searchParams.delete(key);
    }
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  }, []);

  const ownerResume = (session: NonNullable<typeof me>): number | null => {
    if (session.user.isDemo) {
      return null;
    }
    if (!session.isOwner) {
      return OWNER_DATA_STEP;
    }
    return session.ownerStatus === 'BELUM_KIRIM' ? OWNER_DOCS_STEP : null;
  };

  const proceedSignedIn = (session: NonNullable<typeof me>) => {
    const resume = role === 'owner' ? ownerResume(session) : null;
    const isOnSeekerVerifyStep = role === 'seeker' && urlStep >= STUDENT_VERIFY_STEP;
    const shouldRedirect = !isOnSeekerVerifyStep && urlStep !== doneStepIndex;

    if (resume) {
      reach(resume);
      go(resume, 'replace');
    } else if (shouldRedirect) {
      const isOutsideOwnerArea = !/^\/owner(\/|$)/.test(next);
      const destination = session.isOwner && isOutsideOwnerArea ? '/owner/dashboard' : next;
      navigate(destination, { replace: true });
    }
  };

  const arrivedSignedIn = useRef<boolean | null>(null);
  const arrivalHandled = useRef(false);
  useEffect(() => {
    if (isLoading || arrivalHandled.current) {
      return;
    }
    arrivalHandled.current = true;
    if (arrivedSignedIn.current === null) {
      arrivedSignedIn.current = !!me;
      if (!me && (stored.step ?? 0) >= STUDENT_VERIFY_STEP) {
        clearSignup();
        clearKtmDraft();
        setReached(0);
      }
    }
    if (!arrivedSignedIn.current || !me) {
      return;
    }
    const pendingTerms = readPendingGoogleTerms();
    clearGoogleRoundTrip();
    if (!me.user.isDemo && !me.termsCurrent) {
      if (pendingTerms === me.termsVersion) {
        setTermsSaving(true);
        const acceptPendingTerms = async () => {
          try {
            await acceptTerms.mutateAsync({ version: me.termsVersion });
            await refreshSession();
            setTermsSaving(false);
            proceedSignedIn(me);
          } catch (error) {
            setTermsSaving(false);
            setTermsError(messageForError(error));
            setNeedsTerms(true);
          }
        };
        void acceptPendingTerms();
        return;
      }
      if (urlStep === 0) {
        setNeedsTerms(true);
        return;
      }
    }
    proceedSignedIn(me);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoading, me]);

  const wasSignedIn = useRef(false);
  useEffect(() => {
    if (me) {
      wasSignedIn.current = true;
    } else if (wasSignedIn.current) {
      wasSignedIn.current = false;
      clearSignup();
      clearKtmDraft();
      clearPendingGoogleTerms();
    }
  }, [me]);

  const firstStep = useRef(true);
  useEffect(() => {
    if (firstStep.current) {
      firstStep.current = false;
      return;
    }
    const panel = document.querySelector<HTMLElement>('.auth-shell__panel');
    const autofocusTarget = panel?.querySelector<HTMLElement>('[autofocus], [data-autofocus]');
    const target = autofocusTarget ?? panel?.querySelector<HTMLElement>('[data-step-heading]');
    target?.focus();
  }, [step]);

  useEffect(() => {
    if (step === doneStepIndex) {
      clearSignup();
      clearKtmDraft();
    }
  }, [step, doneStepIndex]);

  const afterSignIn = (session: typeof me | undefined): boolean => {
    const resume = session && role === 'owner' ? ownerResume(session) : null;
    if (!resume) {
      return false;
    }
    advance(resume);
    return true;
  };

  const finishOwnerStep = async (stepNumber: number) => {
    await refreshSession();
    advance(stepNumber);
  };
  const studentLater = () => {
    clearSignup();
    clearKtmDraft();
    navigate(searchTarget(next), { replace: true });
  };

  const isInSignup = step >= 1;
  const heading = (text: string, subtitle?: string) => (
    <div>
      <h1 id="auth-step-heading" className="auth-title" tabIndex={-1} data-step-heading>
        {text}
      </h1>
      {subtitle && (
        <p className="auth-step__muted" style={{ textAlign: 'center', marginTop: '0.35rem' }}>
          {subtitle}
        </p>
      )}
    </div>
  );
  const resumeStep = Math.min(Math.max(furthest, STUDENT_VERIFY_STEP), steps.length);

  let body: React.ReactNode;
  if (termsSaving || (isLoading && urlStep >= STUDENT_VERIFY_STEP)) {
    body = <p role="status" className="auth-step__muted">Memuat…</p>;
  } else if (me && needsTerms) {
    body = (
      <form
        className="auth-step"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!termsChecked || acceptTerms.isPending) {
            return;
          }
          setTermsError(null);
          try {
            await acceptTerms.mutateAsync({ version: me.termsVersion });
            await refreshSession();
            setNeedsTerms(false);
            proceedSignedIn(me);
          } catch (error) {
            setTermsError(messageForError(error));
          }
        }}
      >
        {heading(
          'Setujui Syarat dan Ketentuan',
          'Lengkapi persetujuan ini satu kali untuk melanjutkan dengan akun Google Anda.',
        )}
        <div className="auth-step__card">
          {termsError && <Notice tone="error">{termsError}</Notice>}
          <label className="auth-step__consent">
            <input
              type="checkbox"
              checked={termsChecked}
              onChange={(event) => setTermsChecked(event.target.checked)}
            />
            <span>
              Saya menyetujui{' '}
              <Link
                to="/syarat"
                target="_blank"
                rel="noreferrer"
                style={{ color: 'var(--primary)', fontWeight: 600 }}
              >
                Syarat dan Ketentuan
              </Link>
              {' '}dan{' '}
              <Link
                to="/privasi"
                target="_blank"
                rel="noreferrer"
                style={{ color: 'var(--primary)', fontWeight: 600 }}
              >
                Kebijakan Privasi
              </Link>
              .
            </span>
          </label>
          <Button
            type="submit"
            variant="primary"
            fullWidth
            isLoading={acceptTerms.isPending}
            disabled={!termsChecked || acceptTerms.isPending}
          >
            Setuju & Lanjutkan
          </Button>
        </div>
      </form>
    );
  } else if (me && step === doneStepIndex) {
    if (role === 'owner') {
      const isSubmitted = me.isOwner && me.ownerStatus !== 'BELUM_KIRIM';
      body = (
        <div className="auth-step" data-testid="signup-done">
          {heading(isSubmitted ? 'Dokumen terkirim' : 'Akun pemilik siap')}
          <p className="auth-step__muted" style={{ textAlign: 'center' }}>
            {isSubmitted
              ? 'Kami memeriksa dokumen Anda dan mengabari lewat email.'
              : 'Kirim dokumen kepemilikan dari dashboard sebelum kos Anda dapat dipublikasikan.'}
          </p>
          <Button
            variant="primary"
            fullWidth
            onClick={() => navigate('/owner/dashboard', { replace: true })}
          >
            Ke dashboard
          </Button>
        </div>
      );
    } else {
      const verification = me.studentVerification;
      const searchButton = (
        <Button
          variant={me.campusVerified ? 'primary' : 'outline'}
          fullWidth
          onClick={() => navigate(searchTarget(next), { replace: true })}
        >
          {isToCheckout ? 'Lanjutkan pengajuan' : 'Cari kos'}
        </Button>
      );
      let studentDoneContent: React.ReactNode;
      if (me.campusVerified) {
        studentDoneContent = searchButton;
      } else if (verification.state === 'PENDING') {
        studentDoneContent = <StudentPendingCard slaText={verification.slaText} next={next} />;
      } else {
        studentDoneContent = (
          <>
            <p className="auth-step__muted" style={{ textAlign: 'center' }}>
              Anda bisa mencari kos sekarang. Mengajukan sewa butuh verifikasi mahasiswa.
            </p>
            <Button
              variant="primary"
              fullWidth
              onClick={() =>
                navigate(`/profile?next=${encodeURIComponent(next)}`, { replace: true })
              }
            >
              Verifikasi nanti di Profil
            </Button>
            {searchButton}
          </>
        );
      }
      body = (
        <div className="auth-step" data-testid="signup-done">
          {heading(me.campusVerified ? 'Status mahasiswa terverifikasi' : 'Akun Anda siap')}
          {studentDoneContent}
        </div>
      );
    }
  } else if (me && step >= STUDENT_VERIFY_STEP) {
    const id = steps[step - 1]?.id;
    if (id === 'mahasiswa') {
      body = (
        <div className="auth-step">
          {heading(
            'Verifikasi status mahasiswa',
            'Verifikasi diperlukan saat mengajukan sewa. Anda bisa melakukannya sekarang atau nanti di Profil.',
          )}
          <StudentVerifyStep
            next={next}
            onContinue={() => advance(doneStepIndex)}
            onLater={studentLater}
          />
        </div>
      );
    } else if (id === 'pemilik') {
      body = (
        <div className="auth-step">
          {heading('Data pemilik kos')}
          <OwnerDataStep onDone={() => void finishOwnerStep(OWNER_DOCS_STEP)} />
        </div>
      );
    } else {
      body = (
        <div className="auth-step">
          {heading(
            'Dokumen kepemilikan',
            'Bisa dikirim nanti dari dashboard, tetapi kos baru dapat dibuat setelah dokumen diperiksa.',
          )}
          <OwnerDocsStep
            onDone={() => void finishOwnerStep(doneStepIndex)}
            onLater={() => void finishOwnerStep(doneStepIndex)}
          />
        </div>
      );
    }
  } else if (me && step === 1) {
    body = (
      <div className="auth-step">
        {heading('Akun Anda sudah dibuat')}
        <dl className="auth-step__card auth-step__summary">
          <dt>Nama</dt>
          <dd>{me.user.name}</dd>
          <dt>Email</dt>
          <dd>{me.user.email}</dd>
          <dt>Peran</dt>
          <dd>{role === 'owner' ? 'Pemilik kos' : 'Mahasiswa'}</dd>
        </dl>
        <p className="auth-step__muted">Email tidak dapat diganti setelah kodenya diverifikasi.</p>
        <Button variant="primary" fullWidth onClick={() => go(resumeStep)}>Lanjut</Button>
      </div>
    );
  } else if (me && step === 2) {
    body = (
      <div className="auth-step">
        {heading('Email sudah terverifikasi')}
        <Button variant="primary" fullWidth onClick={() => go(resumeStep)}>Lanjut</Button>
      </div>
    );
  } else {
    body = (
      <AuthForm
        variant="page"
        role={role}
        signupStep={Math.min(step, 2) as 0 | 1 | 2}
        onSignupStep={(stepNumber) => {
          if (stepNumber > 0) {
            reach(stepNumber);
          }
          go(stepNumber, stepNumber > step ? 'push' : 'replace');
        }}
        onVerified={() => advance(STUDENT_VERIFY_STEP)}
        onDone={(session) => {
          if (afterSignIn(session)) {
            return true;
          }
          navigate(next, { replace: true });
          return undefined;
        }}
        initialError={initialError}
      />
    );
  }

  return (
    <div className="auth-page landing-backdrop">
      <main id="main" tabIndex={-1} className="auth-shell">
        <aside className="auth-shell__aside">
          <img
            className={`auth-shell__photo${role === 'seeker' ? ' is-on' : ''}`}
            src={seekerPhoto}
            alt=""
            width={1400}
            height={1042}
            loading="lazy"
            decoding="async"
          />
          <img
            className={`auth-shell__photo${role === 'owner' ? ' is-on' : ''}`}
            src={ownerPhoto}
            alt=""
            width={1200}
            height={800}
            loading="lazy"
            decoding="async"
          />
          <Link to={backTo} className="auth-page__back">
            <ArrowLeft size={16} aria-hidden="true" />
            Kembali
          </Link>
          <div className="auth-shell__copy" key={role}>
            <h2 className="auth-shell__headline">{ASIDE[role].title}</h2>
            <ul className="auth-shell__points">
              {ASIDE[role].points.map((point) => (
                <li key={point}>
                  <Check size={16} aria-hidden="true" />
                  {point}
                </li>
              ))}
            </ul>
          </div>
        </aside>

        <section className="auth-shell__panel">
          <div className="auth-page__mobilebar">
            <Link to={backTo} className="auth-page__back">
              <ArrowLeft size={16} aria-hidden="true" />
              Kembali
            </Link>
            <Link to="/" className="auth-page__brand" aria-label="KoBo, ke beranda">
              <img src="/favicon.svg" alt="" width={28} height={28} />
              <span>
                Ko<span style={{ color: 'var(--primary)' }}>Bo</span>
              </span>
            </Link>
          </div>
          <div
            className="kobo-segmented auth-page__role"
            data-role={role}
            data-locked={step >= 2 ? 'true' : undefined}
            aria-disabled={step >= 2 ? 'true' : undefined}
            role="group"
            aria-label="Masuk sebagai"
          >
            <button
              type="button"
              aria-pressed={role === 'seeker'}
              disabled={step >= 2}
              onClick={() => setRole('seeker')}
            >
              Mahasiswa
            </button>
            <button
              type="button"
              aria-pressed={role === 'owner'}
              disabled={step >= 2}
              onClick={() => setRole('owner')}
            >
              Pemilik kos
            </button>
          </div>
          {isInSignup && (
            <Stepper
              steps={steps}
              current={step - 1}
              furthest={furthest - 1}
              onStepClick={(stepIndex) => go(stepIndex + 1)}
            />
          )}
          {body}
        </section>
      </main>
    </div>
  );
};
