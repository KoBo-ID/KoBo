import { KeyRound, Lock, ShieldAlert } from 'lucide-react';
import React, { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';

import { AuthCard } from '../components/auth/AuthCard';
import { EmailActionForm } from '../components/auth/EmailActionForm';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { Notice } from '../components/ui/Notice';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { messageForError } from '../lib/errors';
import { safeNext } from '../lib/safeNext';
import { useAuthActions } from '../lib/session';
import { useAppStore } from '../store/AppContext';

const MIN_PASSWORD_LENGTH = 8;

export const ResetPassword: React.FC = () => {
  useDocumentTitle('Atur ulang kata sandi');
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const token = params.get('token');
  const linkError = params.get('error');
  const { refreshSession } = useAuthActions();
  const { addToast } = useAppStore();
  const nextRaw = params.get('next');
  const next = nextRaw ? safeNext(nextRaw) : null;
  const nextQuery = next && next !== '/' ? `?next=${encodeURIComponent(next)}` : '';

  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    if (password.length < MIN_PASSWORD_LENGTH) {
      return setError('Kata sandi minimal 8 karakter.');
    }
    if (password !== confirm) {
      return setError('Konfirmasi kata sandi tidak sama.');
    }
    setIsBusy(true);
    try {
      const { authClient } = await import('../lib/authClient');
      const { error: resetError } = await authClient.resetPassword({
        newPassword: password,
        token: token ?? '',
      });
      if (resetError) {
        setError(messageForError(resetError));
      } else {
        await refreshSession().catch(() => {});
        addToast('Kata sandi diperbarui. Silakan masuk.', 'success');
        navigate(`/masuk${nextQuery}`, { replace: true });
      }
    } catch (submitError) {
      setError(messageForError(submitError));
    } finally {
      setIsBusy(false);
    }
  };

  if (!token || linkError) {
    return (
      <AuthCard icon={<ShieldAlert size={40} color="var(--status-overdue)" />} title="Tautan tidak valid">
        <p style={{ color: 'var(--text-muted)', lineHeight: 1.55 }}>
          Tautan atur ulang kata sandi ini tidak valid atau sudah kedaluwarsa (berlaku satu jam). Minta tautan baru di bawah.
        </p>
        <EmailActionForm
          submitLabel="Kirim Tautan Baru"
          successText="Jika email terdaftar, tautan baru sudah kami kirim. Periksa kotak masuk Anda."
          send={async (email) => {
            const { authClient } = await import('../lib/authClient');
            const { error: requestError } = await authClient.requestPasswordReset({
              email,
              redirectTo: `/reset-password${nextQuery}`,
            });
            return requestError ?? null;
          }}
        />
      </AuthCard>
    );
  }

  return (
    <AuthCard icon={<KeyRound size={40} color="var(--primary)" />} title="Atur Ulang Kata Sandi">
      <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        {error && <Notice tone="error">{error}</Notice>}
        <Input
          label="Kata Sandi Baru"
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          placeholder="Minimal 8 karakter"
          iconLeft={<Lock size={16} />}
          autoComplete="new-password"
          required
        />
        <Input
          label="Ulangi Kata Sandi Baru"
          type="password"
          value={confirm}
          onChange={(event) => setConfirm(event.target.value)}
          iconLeft={<Lock size={16} />}
          autoComplete="new-password"
          required
        />
        <Button type="submit" variant="primary" fullWidth isLoading={isBusy} disabled={isBusy}>
          Simpan Kata Sandi Baru
        </Button>
      </form>
    </AuthCard>
  );
};
