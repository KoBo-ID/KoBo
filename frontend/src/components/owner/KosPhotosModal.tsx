import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, ImagePlus, Trash2 } from 'lucide-react';
import React, { useRef, useState } from 'react';

import { messageForError } from '../../lib/errors';
import {
  DOCUMENT_IMAGE_ACCEPT,
  putToStorage,
  resizeVariants,
  UploadError,
} from '../../lib/imageUpload';
import { useTRPC } from '../../lib/trpc';
import { useAppStore } from '../../store/AppContext';
import { Button } from '../ui/Button';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { Modal } from '../ui/Modal';
import { Notice } from '../ui/Notice';
import { SafeImage } from '../ui/SafeImage';

interface KosPhotosModalProps {
  kosId: string;
  kosName: string;
  onClose: () => void;
}

export const KosPhotosModal: React.FC<KosPhotosModalProps> = ({ kosId, kosName, onClose }) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { addToast } = useAppStore();
  const images = useQuery(trpc.owner.images.queryOptions({ kosId }));
  const presign = useMutation(trpc.owner.image.presign.mutationOptions());
  const confirm = useMutation(trpc.owner.image.confirm.mutationOptions());
  const remove = useMutation(trpc.owner.image.delete.mutationOptions());
  const reorder = useMutation(trpc.owner.image.reorder.mutationOptions());
  const fileInput = useRef<HTMLInputElement>(null);
  const [deletingImageId, setDeletingImageId] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const list = images.data ?? [];

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: trpc.owner.images.queryKey({ kosId }) });
    void queryClient.invalidateQueries({ queryKey: trpc.owner.myKos.queryKey() });
    void queryClient.invalidateQueries({ queryKey: trpc.kos.pathKey() });
  };

  const uploadOne = async (file: File, order: number, label: string) => {
    setProgress(`${label}: mengecilkan foto…`);
    const variants = await resizeVariants(file);
    const baseId = crypto.randomUUID();
    let largestKey = '';

    for (const [variantIndex, variant] of variants.entries()) {
      setProgress(`${label}: mengunggah ${variantIndex + 1} dari ${variants.length}…`);
      const presigned = await presign.mutateAsync({
        kosId,
        contentType: variant.contentType,
        contentLength: variant.blob.size,
        width: variant.width,
        baseId,
      });
      await putToStorage(presigned.url, presigned.headers, variant.blob);
      largestKey = presigned.key;
    }

    const largest = variants[variants.length - 1];
    setProgress(`${label}: menyimpan…`);
    await confirm.mutateAsync({
      kosId,
      key: largestKey,
      width: largest.width,
      height: largest.height,
      order,
    });
  };

  const handlePick = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';

    if (files.length === 0) {
      return;
    }

    setError(null);
    let order = list.length;
    let uploaded = 0;

    try {
      for (const [fileIndex, file] of files.entries()) {
        await uploadOne(file, order++, `Foto ${fileIndex + 1}/${files.length}`);
        uploaded++;
      }
    } catch (caughtError) {
      const errorMessage =
        caughtError instanceof UploadError ? caughtError.message : messageForError(caughtError);
      setError(errorMessage);
    } finally {
      setProgress(null);

      if (uploaded > 0) {
        const toastMessage =
          uploaded === 1
            ? 'Foto berhasil ditambahkan.'
            : `${uploaded} foto berhasil ditambahkan.`;
        addToast(toastMessage, 'success');
        await refresh();
      }
    }
  };

  const runImageAction = async (action: () => Promise<unknown>, successMessage: string) => {
    setError(null);

    try {
      await action();
      addToast(successMessage, 'success');
    } catch (caughtError) {
      setError(messageForError(caughtError));
    } finally {
      await refresh();
    }
  };

  const move = (index: number, delta: -1 | 1) => {
    const ids = list.map((item) => item.id);
    const target = index + delta;

    if (target < 0 || target >= ids.length) {
      return;
    }

    [ids[index], ids[target]] = [ids[target], ids[index]];
    void runImageAction(
      () => reorder.mutateAsync({ kosId, imageIds: ids }),
      'Urutan foto diperbarui.',
    );
  };

  const isBusy = progress !== null || remove.isPending || reorder.isPending;

  return (
    <Modal isOpen onClose={onClose} title="Foto Kos" subtitle={kosName} maxWidth="lg">
      {deletingImageId && (
        <ConfirmDialog
          title="Hapus foto ini?"
          message="Foto akan dihapus dari galeri kos."
          confirmLabel="Hapus Foto"
          danger
          onCancel={() => setDeletingImageId(null)}
          onConfirm={() => {
            const imageId = deletingImageId;
            setDeletingImageId(null);
            void runImageAction(() => remove.mutateAsync({ kosId, imageId }), 'Foto dihapus.');
          }}
        />
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.75rem',
            flexWrap: 'wrap',
          }}
        >
          <p style={{ fontSize: 'var(--step--1)', color: 'var(--text-muted)' }}>
            Foto pertama menjadi foto utama. Foto dikecilkan otomatis di browser Anda sebelum
            diunggah.
          </p>
          <input
            ref={fileInput}
            type="file"
            accept={DOCUMENT_IMAGE_ACCEPT}
            multiple
            hidden
            data-testid="photo-input"
            aria-label="Pilih foto kos"
            onChange={(event) => void handlePick(event)}
          />
          <Button
            variant="primary"
            size="sm"
            disabled={isBusy}
            icon={<ImagePlus size={15} />}
            onClick={() => fileInput.current?.click()}
          >
            Tambah Foto
          </Button>
        </div>

        {progress && (
          <p
            role="status"
            style={{ fontSize: 'var(--step--1)', color: 'var(--primary)', fontWeight: 600 }}
          >
            {progress}
          </p>
        )}
        {error && <Notice tone="error">{error}</Notice>}
        {images.isPending && (
          <p role="status" style={{ color: 'var(--text-muted)' }}>
            Memuat foto…
          </p>
        )}
        {images.isError && (
          <Notice tone="error">Gagal memuat foto. Tutup lalu buka kembali.</Notice>
        )}
        {images.isSuccess && list.length === 0 && (
          <p style={{ color: 'var(--text-muted)', textAlign: 'center', padding: '1.5rem 0' }}>
            Belum ada foto.
          </p>
        )}

        <ul
          style={{
            listStyle: 'none',
            padding: 0,
            margin: 0,
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))',
            gap: '0.85rem',
          }}
        >
          {list.map((image, index) => (
            <li
              key={image.id}
              data-testid="kos-photo"
              style={{
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-md)',
                overflow: 'hidden',
                backgroundColor: 'var(--bg-surface)',
              }}
            >
              <SafeImage
                src={image.url}
                alt={`Foto ${index + 1} ${kosName}`}
                loading="lazy"
                style={{ width: '100%', height: '110px', objectFit: 'cover', display: 'block' }}
              />
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '0.4rem 0.5rem',
                  gap: '0.25rem',
                }}
              >
                <span
                  style={{
                    fontSize: 'var(--step--2)',
                    fontWeight: 700,
                    color: index === 0 ? 'var(--primary)' : 'var(--text-muted)',
                  }}
                >
                  {index === 0 ? 'Utama' : `#${index + 1}`}
                </span>
                <span style={{ display: 'flex', gap: '0.15rem' }}>
                  <button
                    type="button"
                    aria-label={`Naikkan foto ${index + 1}`}
                    disabled={isBusy || index === 0}
                    onClick={() => move(index, -1)}
                    className="kobo-icon-btn kobo-icon-btn--sm kobo-icon-btn--ghost"
                  >
                    <ArrowUp size={14} />
                  </button>
                  <button
                    type="button"
                    aria-label={`Turunkan foto ${index + 1}`}
                    disabled={isBusy || index === list.length - 1}
                    onClick={() => move(index, 1)}
                    className="kobo-icon-btn kobo-icon-btn--sm kobo-icon-btn--ghost"
                  >
                    <ArrowDown size={14} />
                  </button>
                  <button
                    type="button"
                    aria-label={`Hapus foto ${index + 1}`}
                    disabled={isBusy}
                    onClick={() => setDeletingImageId(image.id)}
                    className="kobo-icon-btn kobo-icon-btn--sm kobo-icon-btn--ghost"
                    style={{ color: 'var(--status-overdue-text)' }}
                  >
                    <Trash2 size={14} />
                  </button>
                </span>
              </div>
            </li>
          ))}
        </ul>

        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Selesai
          </Button>
        </div>
      </div>
    </Modal>
  );
};
