import { Mail } from 'lucide-react';
import React, { useState } from 'react';

import { messageForError } from '../../lib/errors';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { Notice } from '../ui/Notice';

interface EmailActionFormProps {
  submitLabel: string;
  successText: string;
  send: (email: string) => Promise<unknown>;
}

export const EmailActionForm: React.FC<EmailActionFormProps> = ({
  submitLabel,
  successText,
  send,
}) => {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setDone(false);

    try {
      const sendError = await send(email.trim());

      if (sendError) {
        setError(messageForError(sendError));
      } else {
        setDone(true);
      }
    } catch (caught) {
      setError(messageForError(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={submit}
      style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}
    >
      {error && <Notice tone="error">{error}</Notice>}
      {done && <Notice tone="success">{successText}</Notice>}
      <Input
        label="Email"
        type="email"
        value={email}
        onChange={(event) => setEmail(event.target.value)}
        placeholder="nama@email.com"
        iconLeft={<Mail size={16} />}
        autoComplete="email"
        required
      />
      <Button type="submit" variant="primary" fullWidth isLoading={busy} disabled={busy}>
        {submitLabel}
      </Button>
    </form>
  );
};
