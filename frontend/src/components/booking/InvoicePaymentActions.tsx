import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CreditCard } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';

import type { MyTenancy } from '../../../../backend/src/trpc/router';
import { safeCheckoutUrl } from '../../lib/checkout';
import { messageForError } from '../../lib/errors';
import { useSession } from '../../lib/session';
import { supportMailto } from '../../lib/support';
import { useTRPC } from '../../lib/trpc';
import { Button } from '../ui/Button';
import { Notice } from '../ui/Notice';

type Invoice = MyTenancy['invoices'][number];

const POLL_MS = 3000;
const POLL_WINDOW_MS = 60_000;
const RECONCILE_COOLDOWN_S = 30;
const COOLDOWN_TICK_MS = 1000;

const TERMINAL = new Set([
  'PAID',
  'EXPIRED',
  'FAILED',
  'REFUND_PENDING',
  'REFUNDED',
  'REFUND_FAILED',
]);

const REFUND_REASON: Record<string, string> = {
  HOLD_EXPIRED: 'Pembayaran diterima setelah masa tahan berakhir.',
  INVOICE_ALREADY_PAID: 'Tagihan ini sudah lunas, jadi pembayaran kedua dikembalikan.',
  INVOICE_WAIVED: 'Tagihan ini sudah dihapus oleh pemilik, jadi pembayaran dikembalikan.',
  TENANCY_ENDED: 'Sewa sudah berakhir sebelum pembayaran ini diterima.',
};

interface InvoicePaymentActionsProps {
  invoice: Invoice;
  returnedPaymentId?: string;
  returnedResult?: 'success' | 'cancel' | null;
  onResolved?: () => void;
}

export const InvoicePaymentActions: React.FC<InvoicePaymentActionsProps> = ({
  invoice,
  returnedPaymentId,
  returnedResult,
  onResolved,
}) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { me } = useSession();
  const isDemo = me?.user.isDemo === true;

  const shouldWaitOnMount = Boolean(returnedPaymentId && returnedResult === 'success');
  const [waitingFor, setWaitingFor] = useState<string | null>(
    shouldWaitOnMount && returnedPaymentId ? returnedPaymentId : null,
  );
  const [startedAt, setStartedAt] = useState(() => Date.now());
  const [polling, setPolling] = useState(shouldWaitOnMount);
  const [cooldown, setCooldown] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: trpc.booking.mine.queryKey() });
    void queryClient.invalidateQueries({ queryKey: trpc.kos.detail.queryKey() });
  };

  const wait = (paymentId: string) => {
    setWaitingFor(paymentId);
    setStartedAt(Date.now());
    setPolling(true);
  };

  const status = useQuery({
    ...trpc.payment.status.queryOptions({ paymentId: waitingFor ?? '' }),
    enabled: !!waitingFor,
    refetchInterval: (query) => {
      const hasSettled = !!query.state.data && TERMINAL.has(query.state.data.status);

      if (query.state.status === 'error' || hasSettled) {
        return false;
      }

      return polling && Date.now() - startedAt < POLL_WINDOW_MS ? POLL_MS : false;
    },
  });
  const current = status.data;
  const settled = !!current && TERMINAL.has(current.status);

  useEffect(() => {
    if (!waitingFor || settled) {
      return;
    }

    const remainingMs = POLL_WINDOW_MS - (Date.now() - startedAt);
    const timer = setTimeout(() => setPolling(false), Math.max(remainingMs, 0));

    return () => clearTimeout(timer);
  }, [waitingFor, settled, startedAt]);

  useEffect(() => {
    if (!settled) {
      return;
    }

    refresh();
    onResolved?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settled]);

  useEffect(() => {
    if (cooldown <= 0) {
      return;
    }

    const timer = setTimeout(() => setCooldown((seconds) => seconds - 1), COOLDOWN_TICK_MS);

    return () => clearTimeout(timer);
  }, [cooldown]);

  const start = useMutation(
    trpc.payment.start.mutationOptions({
      onSuccess: (result) => {
        if (result.kind === 'REDIRECT') {
          const url = safeCheckoutUrl(result.checkoutUrl);

          if (!url) {
            setError('Tautan pembayaran tidak valid. Coba lagi atau hubungi KoBo.');
            inFlight.current = false;
            return;
          }

          window.location.assign(url);
          return;
        }

        inFlight.current = false;

        if (result.kind === 'PROCESSING') {
          wait(result.paymentId);
        } else {
          refresh();
        }
      },
      onError: (mutationError) => {
        inFlight.current = false;
        setError(messageForError(mutationError));
      },
    }),
  );

  const reconcile = useMutation(
    trpc.payment.reconcile.mutationOptions({
      onSuccess: (result) => {
        queryClient.setQueryData(trpc.payment.status.queryKey({ paymentId: result.id }), result);
        setCooldown(RECONCILE_COOLDOWN_S);

        if (TERMINAL.has(result.status) && result.id !== waitingFor) {
          refresh();
          onResolved?.();
        }
      },
      onError: (mutationError) => {
        setError(messageForError(mutationError));
        setCooldown(RECONCILE_COOLDOWN_S);
      },
    }),
  );

  const simulate = useMutation(
    trpc.payment.simulate.mutationOptions({
      onSuccess: refresh,
      onError: (mutationError) => setError(messageForError(mutationError)),
    }),
  );

  const begin = () => {
    if (inFlight.current) {
      return;
    }

    inFlight.current = true;
    setError(null);
    setWaitingFor(null);
    setPolling(false);
    setCooldown(0);
    reconcile.reset();
    start.mutate({ invoiceId: invoice.id });
  };

  const check = (paymentId: string) => {
    setError(null);
    reconcile.mutate({ paymentId });
  };

  const active = invoice.activePayment;
  const latest = invoice.latestPayment;
  const lastAttempt = current ?? latest;
  const refundState = lastAttempt?.status;

  if (invoice.status === 'PAID' && !refundState?.startsWith('REFUND')) {
    return null;
  }

  const awaiting = waitingFor && !settled ? waitingFor : null;
  const lapsed = refundState === 'EXPIRED' || refundState === 'FAILED';
  const why = REFUND_REASON[lastAttempt?.refundReason ?? ''];

  const isDemoAttempt = isDemo && active?.provider === 'MOCK' && active.status === 'PENDING';
  const demoAttempt = isDemoAttempt ? active : null;
  const isResumable = active?.provider === 'XENDIT' && active.status === 'PENDING';
  const resumeUrl = isResumable ? active.checkoutUrl : null;
  const isCheckable =
    active?.provider === 'XENDIT' && (active.status === 'PENDING' || active.status === 'CREATING');
  const checkId = awaiting ?? (isCheckable ? active.id : null);

  const isSuccessReturn = Boolean(returnedPaymentId && returnedResult === 'success');
  const returnWait = isSuccessReturn || !!awaiting;
  const pollingActive = Boolean(awaiting && polling && Date.now() - startedAt < POLL_WINDOW_MS);

  const buildMessage = (): React.ReactNode => {
    if (refundState === 'REFUND_PENDING') {
      return `${why ?? 'Pembayaran Anda sedang dikembalikan.'} Dana sedang dikembalikan.`;
    }

    if (refundState === 'REFUNDED') {
      return `${why ?? 'Pembayaran Anda dikembalikan.'} Dana telah dikembalikan.`;
    }

    if (refundState === 'REFUND_FAILED') {
      return (
        <>
          {why ?? 'Pembayaran Anda perlu dikembalikan.'} Pengembalian dana gagal diproses.{' '}
          <a
            href={supportMailto(`Pengembalian dana ${lastAttempt?.id ?? ''}`.trim())}
            style={{ color: 'var(--primary)', fontWeight: 700 }}
          >
            Hubungi KoBo
          </a>
        </>
      );
    }

    if (status.isError) {
      return 'Status pembayaran belum dapat dimuat. Periksa status untuk mencoba lagi.';
    }

    if (pollingActive) {
      return isSuccessReturn
        ? 'Memeriksa status secara otomatis…'
        : 'Menunggu konfirmasi pembayaran…';
    }

    if (awaiting) {
      return 'Pembayaran belum terkonfirmasi. Periksa status untuk memastikan.';
    }

    if (lapsed && invoice.canPay) {
      return 'Sesi pembayaran sebelumnya berakhir. Silakan mulai pembayaran baru.';
    }

    if (lapsed && invoice.status !== 'PAID') {
      return 'Sesi pembayaran sebelumnya berakhir.';
    }

    const isStillUnconfirmed =
      reconcile.isSuccess &&
      active?.id === reconcile.data.id &&
      !TERMINAL.has(reconcile.data.status);

    if (isStillUnconfirmed) {
      return resumeUrl
        ? 'Pembayaran belum terkonfirmasi. Lanjutkan pembayaran atau coba periksa lagi sebentar lagi.'
        : 'Pembayaran belum terkonfirmasi. Coba periksa lagi sebentar lagi.';
    }

    return null;
  };

  const message = buildMessage();

  const resumeTarget =
    invoice.status !== 'PAID' && resumeUrl && (!pollingActive || status.isError) ? resumeUrl : null;
  const checkTarget = checkId && (!pollingActive || status.isError) ? checkId : null;

  const resumePayment = (target: string) => {
    const url = safeCheckoutUrl(target);

    if (url) {
      window.location.assign(url);
    } else {
      setError('Tautan pembayaran tidak valid.');
    }
  };

  const resumeBtn = resumeTarget ? (
    <Button
      key="resume"
      variant={returnWait ? 'outline' : 'primary'}
      size="sm"
      onClick={() => resumePayment(resumeTarget)}
    >
      Lanjutkan Pembayaran
    </Button>
  ) : null;

  const checkBtn = checkTarget ? (
    <Button
      key="check"
      variant={returnWait ? 'primary' : 'outline'}
      size="sm"
      isLoading={reconcile.isPending}
      disabled={reconcile.isPending || cooldown > 0}
      onClick={() => check(checkTarget)}
    >
      {cooldown > 0 ? `Periksa Status (${cooldown} dtk)` : 'Periksa Status'}
    </Button>
  ) : null;

  return (
    <span className="invoice-pay">
      <span className="invoice-pay__actions">
        {invoice.status !== 'PAID' && invoice.canPay && !awaiting && (
          <Button
            variant="primary"
            size="sm"
            isLoading={start.isPending}
            disabled={start.isPending}
            onClick={begin}
          >
            Bayar Sekarang
          </Button>
        )}
        {returnWait ? (
          <>
            {checkBtn}
            {resumeBtn}
          </>
        ) : (
          <>
            {resumeBtn}
            {checkBtn}
          </>
        )}
        {demoAttempt && (
          <Button
            variant="accent"
            size="sm"
            isLoading={simulate.isPending}
            onClick={() => simulate.mutate({ paymentId: demoAttempt.id })}
            icon={<CreditCard size={15} />}
          >
            Selesaikan Pembayaran
          </Button>
        )}
      </span>
      <span role="status" aria-live="polite" className="invoice-pay__hint">
        {message}
      </span>
      {error && <Notice tone="error">{error}</Notice>}
    </span>
  );
};
