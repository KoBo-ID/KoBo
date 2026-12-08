import { KeyRound } from 'lucide-react';
import React, { useState } from 'react';

import { messageForError } from '../../lib/errors';
import { useAppStore } from '../../store/AppContext';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { Notice } from '../ui/Notice';

const MIN_PASSWORD_LENGTH = 8;

const FORM_STYLE: React.CSSProperties = {
  backgroundColor: 'var(--bg-surface)',
  borderRadius: 'var(--radius-lg)',
  border: '1px solid var(--border-subtle)',
  padding: '1.25rem',
  display: 'flex',
  flexDirection: 'column',
  gap: '0.9rem',
};

export const AccountSecurityCard: React.FC = () => {
  const { addToast } = useAppStore();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const tooShort = next.length > 0 && next.length < MIN_PASSWORD_LENGTH;
  const mismatch = confirm.length > 0 && confirm !== next;
  const isNextValid = next.length >= MIN_PASSWORD_LENGTH && confirm === next && next !== current;
  const canSubmit = !pending && current.length > 0 && isNextValid;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();

    if (!canSubmit) {
      return;
    }

    setPending(true);
    setError(null);

    try {
      const { authClient } = await import('../../lib/authClient');
      const result = await authClient.changePassword({
        currentPassword: current,
        newPassword: next,
        revokeOtherSessions: true,
      });

      if (result.error) {
        throw result.error;
      }

      setCurrent('');
      setNext('');
      setConfirm('');
      addToast('Kata sandi diubah. Perangkat lain telah dikeluarkan.', 'success');
    } catch (caught) {
      setError(messageForError(caught));
    } finally {
      setPending(false);
    }
  };

  const nextPasswordError = (): string | undefined => {
    if (tooShort) {
      return 'Minimal 8 karakter.';
    }

    if (next && next === current) {
      return 'Harus berbeda dari kata sandi saat ini.';
    }

    return undefined;
  };

  return (
    <form
      onSubmit={(event) => void submit(event)}
      aria-labelledby="account-security-title"
      style={FORM_STYLE}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
        <KeyRound size={18} color="var(--primary)" />
        <h2 id="account-security-title" style={{ fontSize: 'var(--step-0)', fontWeight: 700 }}>
          Keamanan akun
        </h2>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      <Input
        label="Kata sandi saat ini"
        type="password"
        autoComplete="current-password"
        value={current}
        onChange={(event) => setCurrent(event.target.value)}
      />
      <Input
        label="Kata sandi baru"
        type="password"
        autoComplete="new-password"
        value={next}
        onChange={(event) => setNext(event.target.value)}
        error={nextPasswordError()}
      />
      <Input
        label="Ulangi kata sandi baru"
        type="password"
        autoComplete="new-password"
        value={confirm}
        onChange={(event) => setConfirm(event.target.value)}
        error={mismatch ? 'Tidak sama dengan kata sandi baru.' : undefined}
      />
      <div>
        <Button
          type="submit"
          variant="primary"
          size="sm"
          isLoading={pending}
          disabled={!canSubmit}
        >
          Ubah Kata Sandi
        </Button>
      </div>
    </form>
  );
};
