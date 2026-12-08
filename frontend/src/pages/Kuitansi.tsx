import { DISCOUNT_LABEL, formatReceiptPeriod, receiptTerbilang } from '@kobo/shared/domain';
import { useQuery } from '@tanstack/react-query';
import { Ban, CheckCircle2, FileText, Printer } from 'lucide-react';
import React from 'react';
import { Link, useParams } from 'react-router-dom';

import { Button } from '../components/ui/Button';
import { ErrorState, NotFoundState } from '../components/ui/QueryState';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { messageForError } from '../lib/errors';
import { formatRupiah } from '../lib/format';
import { errorCode } from '../lib/queryErrors';
import { useSession } from '../lib/session';
import { useTRPC } from '../lib/trpc';
import { useAppStore } from '../store/AppContext';

const RECEIPT_NUMBER_PATTERN = /^\d{1,10}$/;
const RECEIPT_TIME_ZONE = 'Asia/Jakarta';
const SKELETON_WIDTHS = [40, 70, 55, 80, 35];

const longDate = (date: Date) =>
  date.toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: RECEIPT_TIME_ZONE,
  });

const paidTime = (date: Date) => {
  const formatted = date.toLocaleString('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: RECEIPT_TIME_ZONE,
  });
  return `${formatted} WIB`;
};

const METHOD_LABEL = {
  MOCK: 'Pembayaran online KoBo',
  XENDIT: 'Pembayaran online terverifikasi (Xendit)',
  MANUAL: 'Dicatat manual oleh pemilik (tunai / transfer)',
} as const;

const Row: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="kuitansi-row">
    <dt className="kuitansi-label">{label}</dt>
    <dd className="kuitansi-value">{children}</dd>
  </div>
);

const ReceiptSkeleton: React.FC = () => (
  <div
    className="app-container kuitansi-page"
    role="status"
    aria-busy="true"
    aria-label="Memuat kuitansi"
    style={{ maxWidth: '820px', paddingTop: '2rem', paddingBottom: '4rem' }}
  >
    <div
      className="kuitansi-paper"
      style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}
    >
      {SKELETON_WIDTHS.map((width, index) => (
        <div key={index} className="skeleton" style={{ height: '1.25rem', width: `${width}%` }} />
      ))}
    </div>
  </div>
);

export const Kuitansi: React.FC = () => {
  useDocumentTitle('Kuitansi');
  const { receiptNo: param } = useParams();
  const trpc = useTRPC();
  const { me, isLoading } = useSession();
  const { openAuthModal } = useAppStore();
  const receiptNumber = param && RECEIPT_NUMBER_PATTERN.test(param) ? Number(param) : null;
  const receiptQuery = useQuery({
    ...trpc.kuitansi.get.queryOptions({ receiptNo: receiptNumber ?? 0 }),
    enabled: !!me && receiptNumber !== null,
  });

  if (receiptNumber === null) {
    return (
      <NotFoundState
        title="Kuitansi tidak ditemukan"
        text="Nomor kuitansi tidak valid."
        linkTo="/my-kos"
        linkLabel="Ke Kos Saya"
      />
    );
  }
  if (isLoading) {
    return <ReceiptSkeleton />;
  }
  if (!me) {
    return (
      <div
        className="app-container"
        style={{ paddingTop: '4rem', textAlign: 'center', minHeight: '50vh' }}
      >
        <FileText
          size={40}
          color="var(--text-subtle)"
          aria-hidden="true"
          style={{ margin: '0 auto 1rem' }}
        />
        <h1 style={{ fontSize: 'var(--step-2)', fontWeight: 800 }}>Masuk untuk Melihat Kuitansi</h1>
        <p style={{ color: 'var(--text-muted)', margin: '0.5rem auto 1.25rem', maxWidth: '380px' }}>
          Kuitansi hanya dapat dibuka oleh penyewa yang membayar dan pemilik kosnya.
        </p>
        <Button variant="primary" size="md" onClick={openAuthModal}>Masuk</Button>
      </div>
    );
  }
  if (receiptQuery.isPending) {
    return <ReceiptSkeleton />;
  }
  if (receiptQuery.isError) {
    const code = errorCode(receiptQuery.error);
    if (code === 'NOT_FOUND') {
      return (
        <NotFoundState
          title="Kuitansi tidak ditemukan"
          text="Kuitansi tidak ditemukan atau bukan milik akun ini."
          linkTo="/my-kos"
          linkLabel="Kembali ke Kos Saya"
        />
      );
    }
    if (code === 'FORBIDDEN') {
      return (
        <NotFoundState
          title="Tidak dapat dibuka"
          text={messageForError(receiptQuery.error)}
          linkTo="/"
          linkLabel="Ke Beranda"
        />
      );
    }
    return (
      <ErrorState
        message="Gagal memuat kuitansi."
        onRetry={() => void receiptQuery.refetch()}
      />
    );
  }

  const receipt = receiptQuery.data;
  const isRefunded = receipt.status === 'REFUNDED';
  const words = receiptTerbilang(receipt.amount);
  const paidAt = new Date(receipt.paidAt);
  const verifyUrl = `${window.location.origin}/kuitansi/${receipt.receiptNumber}`;
  const reference = receipt.manual?.reference ?? receipt.reference;
  const manualMethodLabel = receipt.manual?.method === 'CASH' ? 'Tunai' : 'Transfer bank';
  const paymentMethodLabel = receipt.manual
    ? `${manualMethodLabel}, dicatat oleh pemilik`
    : METHOD_LABEL[receipt.method];
  const receiptPeriodLabel = formatReceiptPeriod(
    receipt.period.periodStart,
    receipt.period.periodEnd,
  );

  return (
    <div
      className="app-container kuitansi-page"
      style={{ maxWidth: '820px', paddingTop: '2rem', paddingBottom: '4rem' }}
    >
      <article className="kuitansi-paper" aria-labelledby="kuitansi-title">
        <header className="kuitansi-head">
          <div>
            <span className="kuitansi-brand">
              Ko<span style={{ color: 'var(--primary)' }}>Bo</span>
            </span>
            <h1 id="kuitansi-title" className="kuitansi-title">KUITANSI PEMBAYARAN SEWA</h1>
          </div>
          <div className="kuitansi-meta">
            <span className="kuitansi-label">No. Kuitansi</span>
            <span data-testid="kuitansi-no" className="kuitansi-no tabular-nums">
              {receipt.receiptNo}
            </span>
            <span className={`kuitansi-status${isRefunded ? ' kuitansi-status--void' : ''}`}>
              {isRefunded ? (
                <Ban size={14} aria-hidden="true" />
              ) : (
                <CheckCircle2 size={14} aria-hidden="true" />
              )}
              {isRefunded ? 'DIBATALKAN' : 'LUNAS'}
            </span>
          </div>
        </header>

        {isRefunded && (
          <p role="note" className="kuitansi-void">
            Dibatalkan: pembayaran ini sudah dikembalikan, jadi kuitansi ini tidak berlaku sebagai bukti pembayaran.
          </p>
        )}

        <dl className="kuitansi-fields">
          <Row label="Telah terima dari">
            <strong>{receipt.payer.name}</strong>
            {receipt.payer.campus ? ` (${receipt.payer.campus})` : ''}
          </Row>
          <Row label="Kos">
            <strong>{receipt.kos.name}</strong>, {receipt.kos.address}, {receipt.kos.city}.
            Kamar {receipt.room.roomNumber} (Lt. {receipt.room.floor})
          </Row>
          {words && (
            <Row label="Uang sejumlah">
              <em className="kuitansi-words">{words}</em>
            </Row>
          )}
          <Row label="Untuk pembayaran">
            Sewa kamar {receipt.room.roomNumber}, periode {receiptPeriodLabel}
          </Row>
        </dl>

        <dl className="kuitansi-breakdown" aria-label="Rincian pembayaran">
          <div>
            <dt>Sewa kamar</dt>
            <dd className="tabular-nums">{formatRupiah(receipt.breakdown.rent)}</dd>
          </div>
          {receipt.breakdown.applicationFee > 0 && (
            <div>
              <dt>Biaya layanan KoBo</dt>
              <dd className="tabular-nums">{formatRupiah(receipt.breakdown.applicationFee)}</dd>
            </div>
          )}
          {receipt.breakdown.discount > 0 && (
            <div>
              <dt>{DISCOUNT_LABEL}</dt>
              <dd className="tabular-nums">-{formatRupiah(receipt.breakdown.discount)}</dd>
            </div>
          )}
          <div className="kuitansi-breakdown__total">
            <dt>Total</dt>
            <dd className="tabular-nums">{formatRupiah(receipt.breakdown.total)}</dd>
          </div>
        </dl>

        <dl className="kuitansi-fields">
          <Row label="Metode pembayaran">{paymentMethodLabel}</Row>
          {reference && (
            <Row label="No. referensi">
              <span className="tabular-nums">{reference}</span>
            </Row>
          )}
          <Row label="Waktu dibayar">{paidTime(paidAt)}</Row>
        </dl>

        <div className="kuitansi-foot">
          <div
            className="kuitansi-rpbox"
            role="group"
            aria-label={`Jumlah ${formatRupiah(receipt.amount)}`}
          >
            <span aria-hidden="true">{formatRupiah(receipt.amount)}</span>
          </div>
          <div className="kuitansi-sign">
            <span>{receipt.kos.city}, {longDate(paidAt)}</span>
            <span>Penerima,</span>
            <strong className="kuitansi-sign__name">{receipt.owner.name}</strong>
            <span className="kuitansi-sign__note">Disahkan secara elektronik via KoBo</span>
          </div>
        </div>

        <p className="kuitansi-note">
          Dokumen ini dibuat otomatis oleh KoBo. Keaslian dapat dicek di {verifyUrl}
        </p>
      </article>

      <div className="no-print kuitansi-actions">
        <Button
          variant="primary"
          size="md"
          onClick={() => window.print()}
          icon={<Printer size={16} aria-hidden="true" />}
        >
          Cetak / Simpan PDF
        </Button>
        <span className="kuitansi-hint">
          Pilih &lsquo;Simpan sebagai PDF&rsquo; di jendela cetak
        </span>
        {receipt.viewerRole === 'OWNER' ? (
          <Link
            to="/owner/dashboard"
            className="kuitansi-back"
            style={{ minHeight: 40, display: 'inline-flex', alignItems: 'center' }}
          >
            Kembali ke Papan Okupansi
          </Link>
        ) : (
          <Link
            to="/my-kos"
            className="kuitansi-back"
            style={{ minHeight: 40, display: 'inline-flex', alignItems: 'center' }}
          >
            Kembali ke Kos Saya
          </Link>
        )}
      </div>
    </div>
  );
};
