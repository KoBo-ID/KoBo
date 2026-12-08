import { useMutation, useQuery } from '@tanstack/react-query';
import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { MatchEmptyState } from '../../components/matching/EmptyState';
import { MatchingShell } from '../../components/matching/MatchingShell';
import { Button, ButtonLink } from '../../components/ui/Button';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { Notice } from '../../components/ui/Notice';
import { ErrorState } from '../../components/ui/QueryState';
import { Skeleton } from '../../components/ui/Skeleton';
import { messageForError } from '../../lib/errors';
import { MATCH_BASE, useInvalidateMatching, useMatchingProfile } from '../../lib/matching';
import { useTRPC } from '../../lib/trpc';
import '../../styles/matching.css';

export const Settings: React.FC = () => (
  <MatchingShell active="pengaturan" title="Pengaturan Teman Sekamar">
    <SettingsBody />
  </MatchingShell>
);

type Confirm = 'found' | 'delete' | null;

const SettingsBody: React.FC = () => {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const invalidate = useInvalidateMatching();
  const profile = useMatchingProfile();
  const blocks = useQuery({ ...trpc.matching.safety.blocks.queryOptions(), retry: false });
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const onError = (mutationError: unknown) => {
    setConfirm(null);
    setNotice({ tone: 'error', text: messageForError(mutationError) });
  };
  const done = (text: string) => () => {
    setConfirm(null);
    setNotice({ tone: 'success', text });
    void invalidate();
  };

  const clearNoticeAndRefresh = () => {
    setNotice(null);
    void invalidate();
  };

  const setActive = useMutation({
    ...trpc.matching.profile.setActive.mutationOptions(),
    onSuccess: clearNoticeAndRefresh,
    onError,
  });
  const markFound = useMutation({
    ...trpc.matching.profile.markFound.mutationOptions(),
    onSuccess: done(
      'Pencarianmu dijeda dan permintaan yang menunggu dibatalkan. Koneksi yang sudah ada tetap aktif.',
    ),
    onError,
  });
  const optOut = useMutation({
    ...trpc.matching.profile.setEmailOptOut.mutationOptions(),
    onSuccess: clearNoticeAndRefresh,
    onError,
  });
  const unblock = useMutation({
    ...trpc.matching.safety.unblock.mutationOptions(),
    onSuccess: done('Blokir dibuka. Koneksi yang dulu diakhiri tidak dipulihkan.'),
    onError,
  });
  const remove = useMutation({
    ...trpc.matching.profile.delete.mutationOptions(),
    onSuccess: () => {
      void invalidate();
      navigate(MATCH_BASE);
    },
    onError,
  });

  if (profile.isPending) {
    return (
      <div className="mt-stack" aria-busy="true" aria-label="Memuat pengaturan">
        <Skeleton height="6rem" borderRadius="var(--radius-lg)" />
        <Skeleton height="6rem" borderRadius="var(--radius-lg)" />
      </div>
    );
  }
  if (profile.isError) {
    return (
      <ErrorState
        message={messageForError(profile.error)}
        onRetry={() => void profile.refetch()}
        minHeight="12rem"
      />
    );
  }
  const me = profile.data;
  if (!me) {
    return (
      <MatchEmptyState
        title="Kamu belum punya profil"
        actions={<ButtonLink to={`${MATCH_BASE}/profil`} variant="primary">Buat profil</ButtonLink>}
      >
        Pengaturan tersedia setelah kamu membuat profil Teman Sekamar.
      </MatchEmptyState>
    );
  }

  const isRunning = me.active && !me.pausedAt;
  const pausedText = me.pausedAt
    ? 'Pencarianmu sedang dijeda. Aktifkan lagi kalau kamu mulai mencari.'
    : 'Profilmu tersembunyi dari pencarian.';
  const activeText = isRunning
    ? 'Profilmu muncul di pencarian dan kamu bisa mengirim permintaan. Menonaktifkan membatalkan permintaan yang masih menunggu.'
    : pausedText;
  const isBusy = setActive.isPending || markFound.isPending || optOut.isPending || remove.isPending;

  let blocksContent: React.ReactNode;
  if (blocks.isPending) {
    blocksContent = <Skeleton height="3rem" />;
  } else if (blocks.isError) {
    blocksContent = (
      <ErrorState
        message={messageForError(blocks.error)}
        onRetry={() => void blocks.refetch()}
        minHeight="6rem"
      />
    );
  } else if (blocks.data.length === 0) {
    blocksContent = <p className="mt-help">Kamu belum memblokir siapa pun.</p>;
  } else {
    blocksContent = (
      <>
        <ul className="mt-list">
          {blocks.data.map((block) => (
            <li key={block.id}>
              <span style={{ minWidth: 0, overflowWrap: 'anywhere', fontWeight: 600 }}>
                {block.displayName}
              </span>
              <Button
                variant="outline"
                size="sm"
                isLoading={unblock.isPending && unblock.variables?.blockId === block.id}
                disabled={unblock.isPending}
                onClick={() => unblock.mutate({ blockId: block.id })}
              >
                Buka blokir
              </Button>
            </li>
          ))}
        </ul>
        <p className="mt-help" style={{ marginTop: 'var(--space-2xs)' }}>
          Membuka blokir tidak memulihkan koneksi yang sudah berakhir.
        </p>
      </>
    );
  }

  return (
    <div className="mt-stack">
      {notice && <Notice tone={notice.tone}>{notice.text}</Notice>}
      {me.hiddenByReportsAt && (
        <Notice tone="error">
          Profilmu disembunyikan sementara karena laporan dan sedang ditinjau. Kamu tidak muncul di pencarian orang lain.
        </Notice>
      )}

      <section className="mt-card" aria-labelledby="set-aktif">
        <div className="mt-switch">
          <div className="mt-switch__text">
            <h2 id="set-aktif" className="mt-section-title">Profil aktif</h2>
            <p className="mt-help">
              {activeText}
            </p>
          </div>
          <input
            type="checkbox"
            role="switch"
            aria-labelledby="set-aktif"
            checked={isRunning}
            disabled={isBusy || !!me.hiddenByReportsAt}
            onChange={(event) => setActive.mutate({ active: event.target.checked })}
          />
        </div>
      </section>

      <section className="mt-card mt-stack" aria-labelledby="set-found">
        <div>
          <h2 id="set-found" className="mt-section-title">Sudah dapat teman sekamar</h2>
          <p className="mt-help">
            Jeda pencarian: profilmu disembunyikan dan permintaan yang menunggu dibatalkan. Koneksi dan obrolan yang sudah ada tetap jalan.
          </p>
        </div>
        <div>
          <Button
            variant="outline"
            size="md"
            disabled={isBusy || !!me.pausedAt}
            onClick={() => setConfirm('found')}
          >
            {me.pausedAt ? 'Pencarian sudah dijeda' : 'Sudah dapat teman sekamar'}
          </Button>
        </div>
      </section>

      <section className="mt-card" aria-labelledby="set-email">
        <div className="mt-switch">
          <div className="mt-switch__text">
            <h2 id="set-email" className="mt-section-title">Email pemberitahuan</h2>
            <p className="mt-help">
              Email saat ada permintaan baru, permintaan diterima, dan ringkasan pesan (tanpa isi pesan). Notifikasi di dalam aplikasi tetap tampil.
            </p>
          </div>
          <input
            type="checkbox"
            role="switch"
            aria-labelledby="set-email"
            checked={!me.emailOptOut}
            disabled={isBusy}
            onChange={(event) => optOut.mutate({ emailOptOut: !event.target.checked })}
          />
        </div>
      </section>

      <section className="mt-card" aria-labelledby="set-blok">
        <h2 id="set-blok" className="mt-section-title">Daftar blokir</h2>
        {blocksContent}
      </section>

      <section className="mt-card mt-stack" aria-labelledby="set-hapus">
        <div>
          <h2 id="set-hapus" className="mt-section-title">Hapus profil</h2>
          <p className="mt-help">
            Menghapus profil membatalkan semua permintaan dan mengakhiri semua koneksi. Namamu di obrolan lama menjadi &quot;Pengguna KoBo&quot;. Kalau hanya butuh istirahat, nonaktifkan saja.
          </p>
        </div>
        <div>
          <Button
            variant="danger"
            size="md"
            disabled={isBusy}
            onClick={() => setConfirm('delete')}
          >
            Hapus profil
          </Button>
        </div>
      </section>

      {confirm === 'found' && (
        <ConfirmDialog
          title="Sudah dapat teman sekamar?"
          message="Profilmu dijeda dan semua permintaan yang masih menunggu (terkirim maupun diterima) dibatalkan. Koneksi yang sudah ada tidak berubah. Kamu bisa mengaktifkan profil lagi kapan saja."
          confirmLabel="Jeda pencarian"
          busy={markFound.isPending}
          onConfirm={() => markFound.mutate({})}
          onCancel={() => setConfirm(null)}
        />
      )}
      {confirm === 'delete' && (
        <ConfirmDialog
          title="Hapus profil Teman Sekamar?"
          message="Profilmu hilang dari pencarian, semua permintaan dibatalkan dan semua koneksi diakhiri. Orang lain melihat namamu sebagai &quot;Pengguna KoBo&quot; di obrolan lama. Ini tidak bisa dibatalkan; kamu harus membuat profil baru untuk mencari lagi."
          confirmLabel="Hapus profil"
          danger
          busy={remove.isPending}
          onConfirm={() => remove.mutate()}
          onCancel={() => setConfirm(null)}
        />
      )}
    </div>
  );
};
