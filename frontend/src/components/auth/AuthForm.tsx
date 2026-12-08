import { TERMS_VERSION } from '@kobo/shared/domain';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Building2,
  CheckCircle2,
  GraduationCap,
  Lock,
  Mail,
  MailCheck,
  Phone,
  User,
  Users,
} from 'lucide-react';
import React, { useEffect, useId, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { messageForError } from '../../lib/errors';
import { safeNext } from '../../lib/safeNext';
import {
  clearGoogleRoundTrip,
  clearPendingGoogleTerms,
  GOOGLE_RETURN_FLAG,
  markGoogleRoundTrip,
  readPendingGoogleTerms,
  useAuthActions,
  type DemoLoginAs,
  type useSession,
} from '../../lib/session';
import { useTRPC } from '../../lib/trpc';
import { useAppStore } from '../../store/AppContext';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { Modal } from '../ui/Modal';
import { Notice } from '../ui/Notice';
import { VerifyCodeStep } from './VerifyCodeStep';

export type AuthView =
  | 'login'
  | 'register'
  | 'verify-sent'
  | 'unverified'
  | 'forgot'
  | 'forgot-sent';

export const AUTH_TITLES: Record<AuthView, string> = {
  login: 'Masuk ke Akun KoBo',
  register: 'Daftar Akun KoBo',
  'verify-sent': 'Verifikasi email Anda',
  unverified: 'Email belum diverifikasi',
  forgot: 'Lupa Kata Sandi',
  'forgot-sent': 'Cek email Anda',
};

type SessionMe = ReturnType<typeof useSession>['me'];
type SignupStepNumber = 0 | 1 | 2;

const SIGNUP_KEY = 'kobo.signup';
const MIN_PASSWORD_LENGTH = 8;
const RESET_REDIRECT = '/reset-password';
const TEAMMATE_CHAT_PATH = '/teman-sekamar/pesan/match-conn-demo-teman';

export { readPendingGoogleTerms, clearPendingGoogleTerms };

export interface SignupDraft {
  name: string;
  email: string;
  phone: string;
  role: 'seeker' | 'owner';
  step: number;
  next: string;
}

export function readSignup(): Partial<SignupDraft> {
  try {
    const raw = sessionStorage.getItem(SIGNUP_KEY);

    return raw ? (JSON.parse(raw) as Partial<SignupDraft>) : {};
  } catch {
    return {};
  }
}

export function writeSignup(patch: Partial<SignupDraft>): void {
  try {
    sessionStorage.setItem(SIGNUP_KEY, JSON.stringify({ ...readSignup(), ...patch }));
  } catch {
  }
}

export function clearSignup(): void {
  try {
    sessionStorage.removeItem(SIGNUP_KEY);
  } catch {
  }
}

const resetRedirect = (): string => {
  const raw = new URLSearchParams(window.location.search).get('next');

  if (!raw) {
    return RESET_REDIRECT;
  }

  const next = safeNext(raw);

  return next === '/' ? RESET_REDIRECT : `${RESET_REDIRECT}?next=${encodeURIComponent(next)}`;
};

function stepOf(view: AuthView): SignupStepNumber {
  if (view === 'register') {
    return 1;
  }

  if (view === 'verify-sent' || view === 'unverified') {
    return 2;
  }

  return 0;
}

function initialViewFor(
  isPage: boolean,
  signupStep: SignupStepNumber | undefined,
  savedEmail: string | undefined,
): AuthView {
  if (!isPage) {
    return 'login';
  }

  if (signupStep === 1) {
    return 'register';
  }

  if (signupStep === 2) {
    return savedEmail ? 'verify-sent' : 'register';
  }

  return 'login';
}

function demoToastFor(account: DemoLoginAs): string {
  if (account === 'owner') {
    return 'Masuk sebagai Pemilik.';
  }

  if (account === 'temanA') {
    return 'Masuk sebagai Nadia (Teman Sekamar 1).';
  }

  if (account === 'temanB') {
    return 'Masuk sebagai Clara (Teman Sekamar 2).';
  }

  return 'Masuk sebagai Mahasiswa.';
}

function headingFor(view: AuthView, isOwnerSide: boolean): string {
  if (!isOwnerSide) {
    return AUTH_TITLES[view];
  }

  return view === 'register' ? 'Daftar Akun Pemilik Kos' : 'Masuk ke Portal Pemilik Kos';
}

const GoogleMark: React.FC<{ mono?: boolean }> = ({ mono = false }) => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 48 48"
    aria-hidden="true"
    focusable="false"
    style={mono ? { filter: 'brightness(0) invert(1)' } : undefined}
  >
    <path
      fill="#EA4335"
      d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
    />
    <path
      fill="#4285F4"
      d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
    />
    <path
      fill="#FBBC05"
      d="M10.53 28.59a14.5 14.5 0 0 1 0-9.18l-7.98-6.19a24.01 24.01 0 0 0 0 21.56l7.98-6.19z"
    />
    <path
      fill="#34A853"
      d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
    />
  </svg>
);

const linkButton: React.CSSProperties = {
  color: 'var(--primary)',
  fontWeight: 700,
  textDecoration: 'underline',
};
const fieldStyle: React.CSSProperties = { fontSize: 'var(--step-0)' };
const TERMS_LINK_STYLE: React.CSSProperties = { color: 'var(--primary)', fontWeight: 600 };
const CHECKBOX_LABEL_STYLE: React.CSSProperties = {
  display: 'flex',
  gap: '0.6rem',
  alignItems: 'flex-start',
  fontSize: 'var(--step--1)',
  lineHeight: 1.5,
  color: 'var(--text-main)',
};
const DEMO_BUTTON_STYLE: React.CSSProperties = {
  backgroundColor: 'var(--bg-surface)',
  whiteSpace: 'nowrap',
  paddingInline: '0.5rem',
};
const column = (gap: string): React.CSSProperties => ({
  display: 'flex',
  flexDirection: 'column',
  gap,
});

interface DemoAccountOption {
  account: DemoLoginAs;
  label: string;
  icon: React.ReactNode;
}

const DEMO_ACCOUNTS: DemoAccountOption[] = [
  { account: 'student', label: 'Masuk sebagai Mahasiswa', icon: <GraduationCap size={15} /> },
  { account: 'owner', label: 'Masuk sebagai Pemilik', icon: <Building2 size={15} /> },
  { account: 'temanA', label: 'Teman Sekamar 1 (Nadia)', icon: <Users size={15} /> },
  { account: 'temanB', label: 'Teman Sekamar 2 (Clara)', icon: <Users size={15} /> },
];

const TermsAgreementLinks: React.FC = () => (
  <>
    <Link to="/syarat" target="_blank" rel="noreferrer" style={TERMS_LINK_STYLE}>
      Syarat dan Ketentuan
    </Link>{' '}
    dan{' '}
    <Link to="/privasi" target="_blank" rel="noreferrer" style={TERMS_LINK_STYLE}>
      Kebijakan Privasi
    </Link>
    .
  </>
);

interface AuthFormProps {
  variant: 'modal' | 'page';
  role?: 'seeker' | 'owner';
  onDone: (me?: SessionMe) => boolean | void;
  signupStep?: SignupStepNumber;
  onSignupStep?: (step: SignupStepNumber) => void;
  onVerified?: () => void;
  onViewChange?: (view: AuthView) => void;
  initialError?: string | null;
}

export const AuthForm: React.FC<AuthFormProps> = ({
  variant,
  role = 'seeker',
  onDone,
  signupStep,
  onSignupStep,
  onVerified,
  onViewChange,
  initialError = null,
}) => {
  const { addToast } = useAppStore();
  const { demoLogin, refreshSession } = useAuthActions();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const trpc = useTRPC();
  const idPrefix = useId();

  const isPage = variant === 'page';
  const saved = isPage ? readSignup() : {};
  const [view, setViewState] = useState<AuthView>(() =>
    initialViewFor(isPage, signupStep, saved.email),
  );
  const [busy, setBusy] = useState<'form' | DemoLoginAs | 'google' | null>(null);
  const [error, setError] = useState<string | null>(initialError);
  const providers = useQuery({ ...trpc.auth.providers.queryOptions(), staleTime: Infinity });

  const [name, setName] = useState(saved.name ?? '');
  const [email, setEmail] = useState(saved.email ?? '');
  const [phone, setPhone] = useState(saved.phone ?? '');
  const [password, setPassword] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [googleTermsOpen, setGoogleTermsOpen] = useState(false);
  const [googleAgreed, setGoogleAgreed] = useState(false);

  const isRegister = view === 'register';

  const setView = (next: AuthView) => {
    setViewState(next);
    onViewChange?.(next);

    if (isPage && stepOf(next) !== stepOf(view)) {
      onSignupStep?.(stepOf(next));
    }
  };

  useEffect(() => {
    if (isPage) {
      writeSignup({ name, email, phone });
    }
  }, [isPage, name, email, phone]);

  useEffect(() => {
    if (!isPage || signupStep === undefined) {
      return;
    }

    setViewState((current) => {
      if (stepOf(current) === signupStep) {
        return current;
      }

      if (signupStep === 1) {
        return 'register';
      }

      if (signupStep === 2) {
        return email.trim() ? 'verify-sent' : 'register';
      }

      return current === 'forgot' || current === 'forgot-sent' ? current : 'login';
    });
  }, [signupStep]); // eslint-disable-line react-hooks/exhaustive-deps -- only a step change from outside should move the view

  const finish = async (welcome: string, defaultDest?: string) => {
    await refreshSession();

    const me = queryClient.getQueryData(trpc.auth.me.queryKey());

    addToast(welcome, 'success');

    const nextParam = isPage ? new URLSearchParams(window.location.search).get('next') : null;
    const hasOwnNext = /^\/owner(\/|$)/.test(safeNext(nextParam));

    if (onDone(me) === true) {
      return;
    }

    if (me?.isOwner && !hasOwnNext) {
      navigate('/owner/dashboard');
    } else if (defaultDest && !hasOwnNext) {
      navigate(defaultDest, { replace: true });
    }
  };

  const startGoogle = async () => {
    setError(null);
    setBusy('google');
    markGoogleRoundTrip(TERMS_VERSION);

    try {
      const { authClient } = await import('../../lib/authClient');
      const here = new URL(window.location.href);

      for (const key of [GOOGLE_RETURN_FLAG, 'error', 'error_description']) {
        here.searchParams.delete(key);
      }

      const failed = new URL(here);

      failed.searchParams.set(GOOGLE_RETURN_FLAG, 'gagal');

      const result = await authClient.signIn.social({
        provider: 'google',
        callbackURL: here.href,
        errorCallbackURL: failed.href,
      });

      if (result.error) {
        throw new Error(result.error.message);
      }
    } catch {
      clearGoogleRoundTrip();
      setError('Masuk dengan Google belum berhasil. Silakan coba lagi.');
      setBusy(null);
      setGoogleTermsOpen(false);
    }
  };

  const handleGoogle = () => {
    setError(null);

    if (providers.data && !providers.data.google) {
      setError('Masuk dengan Google belum tersedia saat ini.');
      return;
    }

    if (isRegister && agreed) {
      void startGoogle();
      return;
    }

    setGoogleAgreed(false);
    setGoogleTermsOpen(true);
  };

  const handleDemo = async (account: DemoLoginAs) => {
    setBusy(account);
    setError(null);

    const failure = await demoLogin(account);

    if (failure) {
      setError(failure);
      setBusy(null);
      return;
    }

    const isTeammate = account === 'temanA' || account === 'temanB';
    const destination = isTeammate ? TEAMMATE_CHAT_PATH : undefined;

    await finish(demoToastFor(account), destination);
    setBusy(null);
  };

  const submitForgot = async () => {
    const { authClient } = await import('../../lib/authClient');
    const { error: resetError } = await authClient.requestPasswordReset({
      email: email.trim(),
      redirectTo: resetRedirect(),
    });

    if (resetError) {
      setError(messageForError(resetError));
    } else {
      setView('forgot-sent');
    }
  };

  const submitRegister = async () => {
    const { authClient } = await import('../../lib/authClient');
    const { error: signUpError } = await authClient.signUp.email({
      name: name.trim(),
      email: email.trim(),
      password,
      ...({ phone: phone.trim(), termsVersion: TERMS_VERSION } as object),
    });

    if (signUpError) {
      setError(messageForError(signUpError));
    } else {
      setView('verify-sent');
    }
  };

  const submitLogin = async () => {
    const { authClient } = await import('../../lib/authClient');
    const { data, error: signInError } = await authClient.signIn.email({
      email: email.trim(),
      password,
    });

    if (signInError?.code === 'EMAIL_NOT_VERIFIED') {
      setView('unverified');
    } else if (signInError || !data) {
      setError(messageForError(signInError));
    } else {
      await finish('Selamat datang kembali di KoBo!');
    }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy('form');
    setError(null);

    try {
      if (view === 'forgot') {
        await submitForgot();
      } else if (isRegister) {
        await submitRegister();
      } else {
        await submitLogin();
      }
    } catch (caught) {
      setError(messageForError(caught));
    } finally {
      setBusy(null);
    }
  };

  const switchView = (next: AuthView) => {
    setView(next);
    setError(null);
  };

  const errorBanner = error && <Notice tone="error">{error}</Notice>;

  const emailField = (
    <Input
      id={`${idPrefix}-email`}
      name="email"
      label="Email"
      type="email"
      value={email}
      onChange={(event) => setEmail(event.target.value)}
      placeholder="nama@email.com"
      iconLeft={<Mail size={16} />}
      autoComplete={view === 'login' ? 'username' : 'email'}
      style={fieldStyle}
      required
    />
  );

  const isOwnerSide = role === 'owner' && (view === 'login' || view === 'register');
  const heading = isPage && (
    <>
      <h1 id="auth-step-heading" className="auth-title" tabIndex={-1} data-step-heading>
        {headingFor(view, isOwnerSide)}
      </h1>
    </>
  );
  const showQuick = view === 'login' || view === 'register';

  const handleCodeVerified = async () => {
    if (isPage && onVerified) {
      await refreshSession();
      addToast('Email terverifikasi.', 'success');
      onVerified();
      return;
    }

    await finish('Email terverifikasi. Selamat datang di KoBo!');
  };

  const renderMain = (): React.ReactNode => {
    if (view === 'verify-sent' || view === 'unverified') {
      return (
        <VerifyCodeStep
          email={email.trim()}
          onBack={() => switchView(view === 'verify-sent' ? 'register' : 'login')}
          backLabel={view === 'verify-sent' ? 'Ganti email' : 'Kembali ke Masuk'}
          onVerified={handleCodeVerified}
        />
      );
    }

    if (view === 'forgot-sent') {
      return (
        <div style={{ ...column('1.25rem'), textAlign: 'center', alignItems: 'center' }}>
          <MailCheck size={40} color="var(--primary)" />
          <p style={{ fontSize: 'var(--step-0)', color: 'var(--text-main)', lineHeight: 1.55 }}>
            Jika <strong>{email}</strong> terdaftar, kami telah mengirim tautan untuk mengatur
            ulang kata sandi. Tautan berlaku satu jam.
          </p>
          <Button variant="primary" fullWidth onClick={() => switchView('login')}>
            Kembali ke Masuk
          </Button>
        </div>
      );
    }

    if (view === 'forgot') {
      return (
        <form onSubmit={handleSubmit} style={column('1.25rem')}>
          <p style={{ fontSize: 'var(--step--1)', color: 'var(--text-muted)', lineHeight: 1.55 }}>
            Masukkan email akun Anda. Kami akan mengirim tautan untuk membuat kata sandi baru.
          </p>
          {errorBanner}
          {emailField}
          <Button
            type="submit"
            variant="primary"
            fullWidth
            isLoading={busy === 'form'}
            disabled={busy !== null}
          >
            Kirim Tautan Atur Ulang
          </Button>
          <button
            type="button"
            onClick={() => switchView('login')}
            style={{ ...linkButton, fontSize: 'var(--step--1)' }}
          >
            Kembali ke Masuk
          </button>
        </form>
      );
    }

    return (
      <div style={column('0.9rem')}>
        {errorBanner}

        <form onSubmit={handleSubmit} style={column('0.8rem')}>
          <div
            className={isRegister ? 'auth-fields auth-fields--reg' : 'auth-fields'}
            style={column('0.8rem')}
          >
            {isRegister && (
              <Input
                id={`${idPrefix}-name`}
                name="name"
                label="Nama Lengkap"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Nama sesuai identitas"
                maxLength={80}
                iconLeft={<User size={16} />}
                autoComplete="name"
                style={fieldStyle}
                required
              />
            )}

            {emailField}

            {isRegister && (
              <Input
                id={`${idPrefix}-phone`}
                name="phone"
                label="Nomor WhatsApp Aktif"
                type="tel"
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
                placeholder="081234567890"
                iconLeft={<Phone size={16} />}
                autoComplete="tel"
                style={fieldStyle}
              />
            )}

            <Input
              id={`${idPrefix}-password`}
              name="password"
              label="Kata Sandi"
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="Minimal 8 karakter"
              iconLeft={<Lock size={16} />}
              autoComplete={isRegister ? 'new-password' : 'current-password'}
              minLength={isRegister ? MIN_PASSWORD_LENGTH : undefined}
              style={fieldStyle}
              required
            />
          </div>

          {isRegister && (
            <label style={CHECKBOX_LABEL_STYLE}>
              <input
                type="checkbox"
                checked={agreed}
                onChange={(event) => setAgreed(event.target.checked)}
                required
                style={{ marginTop: '0.2rem' }}
              />
              <span>
                Saya menyetujui <TermsAgreementLinks />
              </span>
            </label>
          )}

          {!isRegister && (
            <button
              type="button"
              onClick={() => switchView('forgot')}
              style={{
                ...linkButton,
                alignSelf: 'flex-end',
                marginTop: '-0.4rem',
                fontWeight: 600,
                fontSize: 'var(--step--1)',
              }}
            >
              Lupa kata sandi?
            </button>
          )}

          <Button
            type="submit"
            variant="primary"
            fullWidth
            icon={isRegister ? <CheckCircle2 size={16} /> : undefined}
            isLoading={busy === 'form'}
            disabled={busy !== null}
          >
            {isRegister ? 'Daftar Sekarang' : 'Masuk ke Akun'}
          </Button>
        </form>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.75rem',
            color: 'var(--text-muted)',
            fontSize: 'var(--step--2)',
          }}
        >
          <span style={{ flex: 1, height: '1px', backgroundColor: 'var(--border-subtle)' }} />
          <span>atau</span>
          <span style={{ flex: 1, height: '1px', backgroundColor: 'var(--border-subtle)' }} />
        </div>
        <Button
          variant="outline"
          fullWidth
          icon={<GoogleMark />}
          isLoading={busy === 'google'}
          disabled={busy !== null}
          style={{ minHeight: '46px', backgroundColor: 'var(--bg-surface)' }}
          onClick={handleGoogle}
        >
          Lanjutkan dengan Google
        </Button>

        <div
          style={{ textAlign: 'center', fontSize: 'var(--step--1)', color: 'var(--text-muted)' }}
        >
          {isRegister ? (
            <span>
              Sudah punya akun?{' '}
              <button type="button" onClick={() => switchView('login')} style={linkButton}>
                Masuk di sini
              </button>
            </span>
          ) : (
            <span>
              Belum punya akun?{' '}
              <button type="button" onClick={() => switchView('register')} style={linkButton}>
                Daftar baru
              </button>
            </span>
          )}
        </div>
      </div>
    );
  };

  const closeGoogleTerms = () => {
    if (busy !== 'google') {
      setGoogleTermsOpen(false);
    }
  };

  return (
    <div className="auth-body" style={column(isPage ? '1rem' : '0.9rem')}>
      <div className="auth-main" style={column('1.1rem')}>
        {heading}
        {renderMain()}
      </div>

      {showQuick && (
        <div
          className="auth-quick"
          style={{
            ...column('0.55rem'),
            paddingTop: isPage ? undefined : '1rem',
            borderTop: isPage ? undefined : '1px solid var(--border-subtle)',
          }}
        >
          <span style={{ fontSize: 'var(--step--2)', fontWeight: 700, color: 'var(--text-muted)' }}>
            Coba tanpa mendaftar
          </span>
          <div
            className="auth-quick__grid"
            style={{
              display: 'grid',
              gridTemplateColumns: isPage
                ? undefined
                : 'repeat(auto-fit, minmax(min(100%, 17rem), 1fr))',
              gap: '0.5rem',
            }}
          >
            {DEMO_ACCOUNTS.map((option) => (
              <Button
                key={option.account}
                variant="outline"
                size="sm"
                fullWidth
                icon={option.icon}
                isLoading={busy === option.account}
                disabled={busy !== null}
                style={DEMO_BUTTON_STYLE}
                onClick={() => handleDemo(option.account)}
              >
                {option.label}
              </Button>
            ))}
          </div>
        </div>
      )}

      <Modal
        isOpen={googleTermsOpen}
        onClose={closeGoogleTerms}
        title="Syarat dan Ketentuan"
        maxWidth="sm"
      >
        <div style={column('1rem')}>
          <p
            style={{
              fontSize: 'var(--step--1)',
              color: 'var(--text-muted)',
              lineHeight: 1.55,
              margin: 0,
            }}
          >
            Sebelum melanjutkan dengan Google, baca dan setujui Syarat dan Ketentuan serta
            Kebijakan Privasi KoBo.
          </p>
          <label style={CHECKBOX_LABEL_STYLE}>
            <input
              type="checkbox"
              checked={googleAgreed}
              disabled={busy === 'google'}
              onChange={(event) => setGoogleAgreed(event.target.checked)}
              style={{ marginTop: '0.2rem', flexShrink: 0 }}
            />
            <span>
              Saya menyetujui <TermsAgreementLinks />
            </span>
          </label>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(10rem, 1fr))',
              gap: '0.6rem',
            }}
          >
            <Button
              type="button"
              variant="danger"
              fullWidth
              disabled={busy === 'google'}
              onClick={() => setGoogleTermsOpen(false)}
            >
              Batal
            </Button>
            <Button
              type="button"
              variant="primary"
              fullWidth
              icon={<GoogleMark mono />}
              isLoading={busy === 'google'}
              disabled={!googleAgreed || busy !== null}
              onClick={() => void startGoogle()}
            >
              Setuju & Lanjutkan
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};
