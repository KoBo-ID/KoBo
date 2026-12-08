import { useMutation, useQuery } from '@tanstack/react-query';
import React, { useEffect, useState } from 'react';

import { messageForError } from '../../lib/errors';
import { useTRPC } from '../../lib/trpc';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { Notice } from '../ui/Notice';

const box: React.CSSProperties = {
  backgroundColor: 'var(--bg-surface)',
  border: '1px solid var(--border-subtle)',
  borderRadius: 'var(--radius-md)',
  padding: '0.85rem 1rem',
  display: 'flex',
  flexDirection: 'column',
  gap: '0.75rem',
};
const muted: React.CSSProperties = { fontSize: 'var(--step--1)', color: 'var(--text-muted)' };

export const SheerIdPanel: React.FC = () => {
  const trpc = useTRPC();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [picked, setPicked] = useState<{ id: string; name: string } | null>(null);
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query.trim()), 250);

    return () => clearTimeout(timer);
  }, [query]);

  const campuses = useQuery({
    ...trpc.campus.search.queryOptions({ q: debouncedQuery, limit: 8, scope: 'institution' }),
    enabled: open && !picked && debouncedQuery.length >= 2,
  });
  const start = useMutation(trpc.studentVerification.sheeridStart.mutationOptions());
  const campusResults = campuses.data ?? [];

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);

    if (!picked) {
      return setError('Pilih kampus Anda dari daftar.');
    }

    if (!consent) {
      return setError('Centang persetujuan pengiriman data ke SheerID.');
    }

    try {
      const { url } = await start.mutateAsync({ campusId: picked.id, consent: true });
      window.location.assign(url);
    } catch (caughtError) {
      setError(messageForError(caughtError));
    }
  };

  if (!open) {
    return (
      <button type="button" className="student-verif__link" onClick={() => setOpen(true)}>
        Verifikasi lewat SheerID (mode uji)
      </button>
    );
  }

  return (
    <form onSubmit={(event) => void submit(event)} style={box} aria-label="Verifikasi lewat SheerID">
      <Notice tone="error">
        Mode uji pengembangan. Jangan masukkan data atau dokumen asli. Gunakan nama uji dan dokumen
        contoh dari SheerID.
      </Notice>
      {error && <Notice tone="error">{error}</Notice>}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
        <Input
          label="Kampus"
          value={picked ? picked.name : query}
          onChange={(event) => {
            setPicked(null);
            setQuery(event.target.value);
          }}
          placeholder="Cari nama kampus"
          autoComplete="off"
          required
        />
        {!picked && campusResults.length > 0 && (
          <div
            role="listbox"
            aria-label="Hasil pencarian kampus"
            style={{
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
              overflow: 'hidden',
            }}
          >
            {campusResults.map((campus) => (
              <button
                type="button"
                role="option"
                aria-selected={false}
                key={campus.id}
                className="student-verif__option"
                onClick={() => setPicked({ id: campus.id, name: campus.name })}
              >
                {campus.name}
                {campus.city ? (
                  <>
                    {' '}
                    <span style={muted}>· {campus.city}</span>
                  </>
                ) : null}
              </button>
            ))}
          </div>
        )}
      </div>
      <p style={muted}>
        Data yang Anda isi di formulir SheerID (nama, email, tanggal lahir, kampus, dan dokumen
        kuliah tanpa foto wajah) dikirim ke SheerID, Inc. di Amerika Serikat untuk diperiksa. KoBo
        hanya menerima hasilnya, lalu meminta SheerID menghapus datamu begitu hasil keluar.
      </p>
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
          checked={consent}
          onChange={(event) => setConsent(event.target.checked)}
          style={{ marginTop: '0.2rem' }}
        />
        <span>
          Saya setuju data verifikasi saya dikirim ke SheerID (Amerika Serikat) hanya untuk
          memeriksa status mahasiswa.
        </span>
      </label>
      <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end' }}>
        <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>
          Batal
        </Button>
        <Button
          type="submit"
          variant="primary"
          size="sm"
          isLoading={start.isPending}
          disabled={start.isPending}
        >
          Lanjut ke SheerID
        </Button>
      </div>
    </form>
  );
};
