import type { OwnerDocKind } from '@kobo/shared/schemas';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, FileText, RefreshCw, ShieldCheck } from 'lucide-react';
import React, { useState } from 'react';
import { Link } from 'react-router-dom';

import { messageForError } from '../../lib/errors';
import {
  DOCUMENT_IMAGE_ACCEPT,
  prepareDocumentImage,
  UploadError,
  type DocumentImageType,
} from '../../lib/imageUpload';
import { recalledOwnershipType, useOwnerVerification, type OwnershipType } from '../../lib/owner';
import { useSession } from '../../lib/session';
import { useTRPC } from '../../lib/trpc';
import { Button } from '../ui/Button';
import { Notice } from '../ui/Notice';
import { ErrorState } from '../ui/QueryState';

import '../../styles/owner-form.css';

const MAX_BYTES = 10_000_000;
const PERCENT = 100;
const HTTP_OK_MIN = 200;
const HTTP_OK_MAX = 300;
type DocType = DocumentImageType | 'application/pdf';
const OWNER_DOC_ACCEPT = `${DOCUMENT_IMAGE_ACCEPT},application/pdf`;

const KIND: Record<OwnerDocKind, { label: string; gloss: string }> = {
  KTP: { label: 'KTP', gloss: 'Foto KTP Anda yang terbaca jelas. Nama harus sama dengan akun.' },
  SHM: { label: 'SHM (Sertifikat Hak Milik)', gloss: 'Bukti hak milik tanah atas nama Anda.' },
  SHGB: {
    label: 'SHGB (Sertifikat Hak Guna Bangunan)',
    gloss: 'Bukti hak guna bangunan atas nama Anda.',
  },
  AJB: { label: 'AJB (Akta Jual Beli)', gloss: 'Akta jual beli dari notaris atau PPAT.' },
  GIRIK: { label: 'Girik / Letter C', gloss: 'Catatan tanah adat dari kelurahan atau desa.' },
  SPPT_PBB: { label: 'SPPT PBB', gloss: 'Tagihan pajak bumi dan bangunan atas nama Anda.' },
  SURAT_KUASA: {
    label: 'Surat Kuasa',
    gloss: 'Surat kuasa dari pemilik yang mengizinkan Anda mengelola kos.',
  },
  SURAT_KETERANGAN: {
    label: 'Surat keterangan atau perjanjian pengelolaan',
    gloss: 'Dari RT/RW, kelurahan, atau perjanjian dengan pemilik.',
  },
};
const LAND_KINDS: OwnerDocKind[] = ['SHM', 'SHGB', 'AJB', 'GIRIK', 'SPPT_PBB'];

interface Slot {
  id: string;
  title: string;
  kinds: OwnerDocKind[];
}

function slotsFor(role: OwnershipType): Slot[] {
  const ktp: Slot = { id: 'ktp', title: 'KTP', kinds: ['KTP'] };
  const land: Slot = { id: 'land', title: 'Bukti kepemilikan tanah', kinds: LAND_KINDS };

  if (role === 'PENGELOLA_KUASA') {
    const ownerLand = { ...land, title: 'Dokumen tanah milik pemilik' };
    const kuasa: Slot = { id: 'kuasa', title: 'Surat Kuasa', kinds: ['SURAT_KUASA'] };

    return [ktp, ownerLand, kuasa];
  }

  if (role === 'LAINNYA') {
    const keterangan: Slot = {
      id: 'ket',
      title: 'Surat keterangan atau perjanjian pengelolaan',
      kinds: ['SURAT_KETERANGAN'],
    };

    return [ktp, keterangan];
  }

  return [ktp, land];
}

type DocStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

const DOC_STATUS: Record<DocStatus, string> = {
  PENDING: 'Diperiksa',
  APPROVED: 'Disetujui',
  REJECTED: 'Ditolak',
};

type Upload =
  | { phase: 'uploading'; name: string; progress: number }
  | { phase: 'done'; name: string; key: string }
  | { phase: 'error'; name: string; message: string; file: File | null };

function putWithProgress(
  url: string,
  headers: Record<string, string>,
  blob: Blob,
  onProgress: (percent: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);

    for (const [name, value] of Object.entries(headers)) {
      xhr.setRequestHeader(name, value);
    }

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        onProgress(Math.round((event.loaded / event.total) * PERCENT));
      }
    };
    xhr.onload = () =>
      xhr.status >= HTTP_OK_MIN && xhr.status < HTTP_OK_MAX
        ? resolve()
        : reject(new UploadError('Penyimpanan menolak unggahan. Coba lagi beberapa saat.'));
    xhr.onerror = () =>
      reject(new UploadError('Gagal mengunggah. Periksa koneksi Anda lalu coba lagi.'));
    xhr.send(blob);
  });
}

interface UploadStateProps {
  upload: Upload | undefined;
  onRetry: (file: File) => void;
}

const UploadState: React.FC<UploadStateProps> = ({ upload, onRetry }) => {
  if (upload?.phase === 'uploading') {
    return (
      <>
        <progress value={upload.progress} max={PERCENT} aria-label={`Mengunggah ${upload.name}`} />
        <span>
          Mengunggah {upload.name} ({upload.progress}%)
        </span>
      </>
    );
  }

  if (upload?.phase === 'done') {
    return (
      <span className="odoc-ok">
        <CheckCircle2 size={14} aria-hidden="true" /> {upload.name} terunggah
      </span>
    );
  }

  if (upload?.phase === 'error') {
    const retryFile = upload.file;

    return (
      <>
        <span className="odoc-err" role="alert">
          {upload.message}
        </span>
        {retryFile && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            icon={<RefreshCw size={14} />}
            onClick={() => onRetry(retryFile)}
          >
            Coba lagi
          </Button>
        )}
      </>
    );
  }

  return null;
};

interface OwnerDocsStepProps {
  onDone: () => void;
  onLater?: () => void;
}

export const OwnerDocsStep: React.FC<OwnerDocsStepProps> = ({ onDone, onLater }) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { me } = useSession();
  const state = useOwnerVerification();
  const presign = useMutation(trpc.ownerVerification.presign.mutationOptions());
  const submit = useMutation(trpc.ownerVerification.submit.mutationOptions());

  const role: OwnershipType = state.data?.ownershipType ?? recalledOwnershipType();
  const [uploads, setUploads] = useState<Record<string, Upload>>({});
  const [landKind, setLandKind] = useState<OwnerDocKind>('SHM');
  const [consent, setConsent] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const approvedClosure = (
    <div className="odoc-closure" role="status">
      <ShieldCheck size={28} aria-hidden="true" />
      <p className="odoc-closure__text">Akun pemilik Anda sudah disetujui. Anda bisa mendaftarkan kos.</p>
      <Button variant="primary" onClick={onDone}>
        Ke dashboard
      </Button>
    </div>
  );

  if (me?.ownerStatus === 'DISETUJUI') {
    return approvedClosure;
  }

  if (state.isPending) {
    return (
      <div role="status" aria-live="polite" className="odoc-status">
        Memuat status dokumen…
      </div>
    );
  }

  if (state.isError) {
    return (
      <ErrorState
        message="Gagal memuat status dokumen."
        onRetry={() => void state.refetch()}
        minHeight="10rem"
      />
    );
  }

  const verification = state.data;
  const docs = verification.documents;
  const sla = verification.slaText;

  if (verification.status === 'DISETUJUI') {
    return approvedClosure;
  }

  if (verification.status === 'MENUNGGU') {
    return (
      <div className="odoc-closure" role="status">
        <CheckCircle2 size={28} aria-hidden="true" />
        <p className="odoc-closure__text">Dokumen terkirim. {sla}. Kami kabari lewat email.</p>
        <Button variant="primary" onClick={onDone}>
          Ke dashboard
        </Button>
      </div>
    );
  }

  const isRejected = verification.status === 'DITOLAK';
  const allSlots = slotsFor(role);
  const approvedDocs = docs.filter((doc) => doc.status === 'APPROVED');
  const approvedKinds = new Set(approvedDocs.map((doc) => doc.kind));
  const pendingSlots = allSlots.filter(
    (slot) => !slot.kinds.some((kind) => approvedKinds.has(kind)),
  );
  const filteredSlots = isRejected ? pendingSlots : allSlots;
  const slots = filteredSlots.length > 0 ? filteredSlots : allSlots;

  const kindOf = (slot: Slot): OwnerDocKind => {
    const firstKind = slot.kinds[0];

    if (slot.kinds.length > 1) {
      return landKind;
    }

    if (!firstKind) {
      throw new Error(`Slot ${slot.id} has no document kind`);
    }

    return firstKind;
  };

  if (isRejected && verification.attemptsLeft <= 0) {
    return (
      <div className="odoc-stack">
        {verification.reason && (
          <Notice tone="error">Alasan penolakan: {verification.reason}</Notice>
        )}
        <DocStatusList docs={docs} />
        <Notice tone="error">Batas pengiriman dokumen sudah tercapai (sisa percobaan: 0).</Notice>
        <div className="odoc-actions">
          <Link to="/kontak" className="odoc-contact">
            Hubungi tim KoBo
          </Link>
          {onLater && (
            <Button type="button" variant="ghost" onClick={onLater}>
              Nanti saja
            </Button>
          )}
        </div>
      </div>
    );
  }

  const setUpload = (id: string, upload: Upload | null) =>
    setUploads((previous) => {
      const next = { ...previous };

      if (upload) {
        next[id] = upload;
      } else {
        delete next[id];
      }

      return next;
    });

  const start = async (slot: Slot, file: File) => {
    const isPdf = file.type === 'application/pdf' || (!file.type && /\.pdf$/i.test(file.name));

    if (isPdf && file.size > MAX_BYTES) {
      setUpload(slot.id, {
        phase: 'error',
        name: file.name,
        message: 'Ukuran file maksimal 10 MB.',
        file: null,
      });
      return;
    }

    setUpload(slot.id, { phase: 'uploading', name: file.name, progress: 0 });

    try {
      const prepared: { blob: Blob; contentType: DocType } = isPdf
        ? { blob: file, contentType: 'application/pdf' }
        : await prepareDocumentImage(file, MAX_BYTES);
      const presigned = await presign.mutateAsync({
        kind: kindOf(slot),
        contentType: prepared.contentType,
        contentLength: prepared.blob.size,
      });

      await putWithProgress(presigned.url, presigned.headers, prepared.blob, (progress) =>
        setUpload(slot.id, { phase: 'uploading', name: file.name, progress }),
      );
      setUpload(slot.id, { phase: 'done', name: file.name, key: presigned.key });
    } catch (error) {
      const isRetryable =
        !(error instanceof UploadError) || /koneksi|Penyimpanan/i.test(error.message);
      const message = error instanceof UploadError ? error.message : messageForError(error);

      setUpload(slot.id, {
        phase: 'error',
        name: file.name,
        message,
        file: isRetryable ? file : null,
      });
    }
  };

  const isComplete = slots.every((slot) => uploads[slot.id]?.phase === 'done');
  const isUploading = slots.some((slot) => uploads[slot.id]?.phase === 'uploading');
  const canSubmit =
    slots.length > 0 && isComplete && !isUploading && consent && !submit.isPending;

  const send = async () => {
    setSubmitError(null);

    const documents = slots.map((slot) => {
      const upload = uploads[slot.id];

      return { kind: kindOf(slot), key: upload?.phase === 'done' ? upload.key : '' };
    });

    try {
      const next = await submit.mutateAsync({ documents, consent: true });

      queryClient.setQueryData(trpc.ownerVerification.status.queryKey(), next);
      void queryClient.invalidateQueries({ queryKey: trpc.auth.me.queryKey() });
    } catch (error) {
      setSubmitError(messageForError(error));
    }
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();

    if (canSubmit) {
      void send();
    }
  };

  const hint = isRejected
    ? 'Unggah ulang hanya dokumen yang ditolak. Dokumen yang sudah disetujui tidak perlu dikirim lagi.'
    : 'Unggah satu per satu. Anda bisa melengkapinya nanti dari dashboard.';

  const submitHint = (): string => {
    if (isUploading) {
      return 'Tunggu sampai unggahan selesai.';
    }

    if (!isComplete) {
      return 'Lengkapi semua dokumen di atas untuk mengirim.';
    }

    return 'Centang persetujuan untuk mengirim.';
  };

  return (
    <form className="odoc-stack" onSubmit={handleSubmit} noValidate>
      {isRejected && (
        <>
          <Notice tone="error">
            Dokumen ditolak{verification.reason ? `: ${verification.reason}` : '.'} Sisa percobaan:{' '}
            {verification.attemptsLeft}.
          </Notice>
          <DocStatusList docs={docs} />
        </>
      )}

      <aside className="odoc-why" aria-labelledby="odoc-why-title">
        <h3 id="odoc-why-title" className="odoc-why__title">
          Kenapa kami minta ini?
        </h3>
        <p>
          Supaya kos yang tampil di KoBo nyata dan penipuan bisa dicegah. Hanya tim KoBo yang
          melihat. Dihapus 90 hari setelah keputusan.
        </p>
      </aside>

      <p className="odoc-hint">{hint}</p>
      {role === 'PEMILIK' && !isRejected && (
        <p className="odoc-hint">Tidak punya sertifikat? SPPT PBB atau Girik juga bisa.</p>
      )}

      <ul className="odoc-list">
        {slots.map((slot) => {
          const upload = uploads[slot.id];
          const inputId = `odoc-file-${slot.id}`;
          const messageId = `odoc-msg-${slot.id}`;
          const kind = kindOf(slot);
          const isLocked = upload?.phase === 'uploading' || submit.isPending;

          return (
            <li key={slot.id} className="odoc-slot">
              <div className="odoc-slot__head">
                <FileText size={18} aria-hidden="true" />
                <span className="odoc-slot__title">{slot.title}</span>
              </div>
              {slot.kinds.length > 1 ? (
                <div className="odoc-slot__kind">
                  <label htmlFor={`${inputId}-kind`} className="odoc-label">
                    Jenis dokumen
                  </label>
                  <select
                    id={`${inputId}-kind`}
                    className="odoc-select"
                    value={landKind}
                    disabled={isLocked}
                    onChange={(event) => setLandKind(event.target.value as OwnerDocKind)}
                  >
                    {slot.kinds.map((slotKind) => (
                      <option key={slotKind} value={slotKind}>
                        {KIND[slotKind].label}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
              <p className="odoc-slot__gloss">{KIND[kind].gloss}</p>
              <div className="odoc-slot__file">
                <label htmlFor={inputId} className="odoc-label">
                  Berkas (JPG, PNG, WebP, HEIC, atau PDF, maks. 10 MB)
                </label>
                <input
                  id={inputId}
                  type="file"
                  accept={OWNER_DOC_ACCEPT}
                  disabled={isLocked}
                  aria-invalid={upload?.phase === 'error' ? true : undefined}
                  aria-describedby={upload ? messageId : undefined}
                  onChange={(event) => {
                    const file = event.target.files?.[0];

                    event.target.value = '';

                    if (file) {
                      void start(slot, file);
                    }
                  }}
                />
              </div>
              <div id={messageId} aria-live="polite" className="odoc-slot__state">
                <UploadState upload={upload} onRetry={(file) => void start(slot, file)} />
              </div>
            </li>
          );
        })}
      </ul>

      <label className="odoc-consent">
        <input
          type="checkbox"
          checked={consent}
          disabled={submit.isPending}
          onChange={(event) => setConsent(event.target.checked)}
        />
        <span>
          Saya setuju dokumen ini disimpan secara privat hanya untuk verifikasi pemilik dan dihapus
          90 hari setelah keputusan.
        </span>
      </label>

      {submitError && <Notice tone="error">{submitError}</Notice>}

      <div className="odoc-actions">
        {onLater && (
          <Button type="button" variant="ghost" onClick={onLater} disabled={submit.isPending}>
            Nanti saja
          </Button>
        )}
        <Button type="submit" variant="primary" isLoading={submit.isPending} disabled={!canSubmit}>
          {isRejected ? 'Kirim ulang dokumen' : 'Kirim dokumen'}
        </Button>
      </div>
      {!canSubmit && !submit.isPending && (
        <p className="odoc-hint" aria-live="polite">
          {submitHint()}
        </p>
      )}
    </form>
  );
};

interface DocStatusListProps {
  docs: { kind: OwnerDocKind; status: DocStatus }[];
}

const DocStatusList: React.FC<DocStatusListProps> = ({ docs }) => {
  if (docs.length === 0) {
    return null;
  }

  return (
    <ul className="odoc-status-list" aria-label="Status dokumen">
      {docs.map((doc) => (
        <li key={doc.kind}>
          <span>{KIND[doc.kind].label}</span>
          <span className={`odoc-badge odoc-badge--${doc.status.toLowerCase()}`}>
            {DOC_STATUS[doc.status]}
          </span>
        </li>
      ))}
    </ul>
  );
};
