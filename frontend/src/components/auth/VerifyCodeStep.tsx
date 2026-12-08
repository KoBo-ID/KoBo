import { MailCheck } from 'lucide-react';
import React, { useEffect, useState } from 'react';

import { messageForError } from '../../lib/errors';
import { Button } from '../ui/Button';
import { Notice } from '../ui/Notice';
import { OtpInput } from '../ui/OtpInput';

const RESEND_SECONDS = 60;
const OTP_LENGTH = 6;
const COUNTDOWN_TICK_MS = 1000;

async function postAuth(path: string, body: object): Promise<unknown | null> {
  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(body),
    });

    if (response.ok) {
      return null;
    }

    const data = (await response.json().catch(() => ({}))) as { code?: string };

    return { status: response.status, code: data.code };
  } catch (error) {
    return error;
  }
}

interface VerifyCodeStepProps {
  email: string;
  onVerified: () => void | Promise<void>;
  onBack?: () => void;
  backLabel?: string;
}

export const VerifyCodeStep: React.FC<VerifyCodeStepProps> = ({
  email,
  onVerified,
  onBack,
  backLabel = 'Kembali ke Masuk',
}) => {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState<'verify' | 'resend' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [wait, setWait] = useState(RESEND_SECONDS);

  useEffect(() => {
    if (wait <= 0) {
      return;
    }

    const timer = setTimeout(() => setWait((seconds) => seconds - 1), COUNTDOWN_TICK_MS);

    return () => clearTimeout(timer);
  }, [wait]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();

    if (code.length !== OTP_LENGTH) {
      return;
    }

    setBusy('verify');
    setError(null);
    setNotice(null);

    const verifyError = await postAuth('/api/auth/email-otp/verify-email', { email, otp: code });

    if (verifyError) {
      setError(messageForError(verifyError));
      setCode('');
      setBusy(null);
      return;
    }

    try {
      await onVerified();
    } finally {
      setBusy(null);
    }
  };

  const resend = async () => {
    setBusy('resend');
    setError(null);
    setNotice(null);

    const resendError = await postAuth('/api/auth/email-otp/send-verification-otp', {
      email,
      type: 'email-verification',
    });

    if (resendError) {
      setError(messageForError(resendError));
    } else {
      setNotice('Kode baru dikirim. Periksa kotak masuk dan folder spam Anda.');
      setCode('');
      setWait(RESEND_SECONDS);
    }

    setBusy(null);
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="verify-code" noValidate>
      <MailCheck size={40} color="var(--primary)" />
      <p className="verify-code__text">
        Masukkan kode 6 digit yang kami kirim ke <strong>{email}</strong>. Berlaku 10 menit.
      </p>
      <div className="verify-code__stack">
        {error && <Notice tone="error">{error}</Notice>}
        {notice && <Notice tone="success">{notice}</Notice>}
        <OtpInput
          label="Kode verifikasi"
          value={code}
          onChange={setCode}
          autoFocus
          describedBy="auth-step-heading"
        />
      </div>
      <div className="verify-code__stack">
        <Button
          type="submit"
          variant="primary"
          fullWidth
          isLoading={busy === 'verify'}
          disabled={code.length !== OTP_LENGTH || busy !== null}
        >
          Verifikasi
        </Button>
        <Button
          type="button"
          variant="outline"
          fullWidth
          isLoading={busy === 'resend'}
          disabled={wait > 0 || busy !== null}
          onClick={() => void resend()}
        >
          {wait > 0 ? `Kirim ulang kode (${wait} dtk)` : 'Kirim ulang kode'}
        </Button>
        {onBack && (
          <button type="button" className="verify-code__back" onClick={onBack}>
            {backLabel}
          </button>
        )}
      </div>
    </form>
  );
};
