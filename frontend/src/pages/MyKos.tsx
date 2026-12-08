import { todayWIB } from '@kobo/shared/domain';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Calendar,
  ClipboardList,
  FileText,
  Home,
  MessageSquare,
  ShieldCheck,
  Star,
} from 'lucide-react';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';

import type { MyReview, MyTenancy } from '../../../backend/src/trpc/router';
import { DecisionReasonText } from '../components/booking/DecisionReasonText';
import { InvoicePaymentActions } from '../components/booking/InvoicePaymentActions';
import { WaitlistSection } from '../components/booking/WaitlistSection';
import { ReviewFormModal } from '../components/kos/ReviewFormModal';
import { Button, ButtonAnchor, ButtonLink } from '../components/ui/Button';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { Notice } from '../components/ui/Notice';
import { ErrorState } from '../components/ui/QueryState';
import { SafeImage } from '../components/ui/SafeImage';
import { Skeleton } from '../components/ui/Skeleton';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { billingStateLabel } from '../lib/billingState';
import { formatDateTimeWIB } from '../lib/dates';
import { messageForError } from '../lib/errors';
import { formatRupiah } from '../lib/format';
import { useSession } from '../lib/session';
import { useTRPC } from '../lib/trpc';
import { formatVisitDate, VISIT_SLOT_LABEL } from '../lib/visits';
import { useMyWaitlist } from '../lib/waitlist';
import { useAppStore } from '../store/AppContext';

const WIB_TIME_ZONE = 'Asia/Jakarta';

type TabId = 'rentals' | 'applications' | 'visits';

const PAGE_TITLE: Record<TabId, string> = {
  visits: 'Jadwal Survey',
  applications: 'Pengajuan Sewa',
  rentals: 'Kamar yang Disewa',
};

const ListSkeleton: React.FC<{ label: string; rows?: number }> = ({ label, rows = 2 }) => (
  <div role="status" aria-busy="true" aria-label={label} className="mk-list">
    {Array.from({ length: rows }, (_, index) => (
      <Skeleton key={index} height="6.5rem" borderRadius="var(--radius-card)" />
    ))}
  </div>
);

const formatDate = (dateString: string) =>
  new Date(`${dateString}T00:00:00+07:00`).toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: WIB_TIME_ZONE,
  });

const formatEndedWIB = (isoString: string) => {
  const formatted = new Date(isoString).toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: WIB_TIME_ZONE,
  });
  return `${formatted} WIB`;
};

const formatExpiryWIB = (isoString: string) => formatDateTimeWIB(isoString);

const leaseOver = (dateString: string) => dateString <= todayWIB(new Date());

type Tone = 'paid' | 'due' | 'overdue' | 'muted' | 'primary';

const TENANCY_BADGE: Record<string, { label: string; tone: Tone }> = {
  booking: { label: 'Menunggu Pembayaran', tone: 'due' },
  paid: { label: 'Sewa Aktif', tone: 'paid' },
  due: { label: 'Sewa Aktif · Segera Jatuh Tempo', tone: 'due' },
  overdue: { label: 'Menunggak', tone: 'overdue' },
  vacant: { label: 'Selesai', tone: 'muted' },
};

const END_BADGE: Record<NonNullable<MyTenancy['endCause']>, { label: string; tone: Tone }> = {
  HOLD_LAPSED: { label: 'Masa Tahan Berakhir', tone: 'muted' },
  CANCELLED_BY_OWNER: { label: 'Dibatalkan Pemilik', tone: 'muted' },
  MOVED_OUT: { label: 'Selesai', tone: 'muted' },
};

const APPLICATION_BADGE = {
  PENDING: { label: 'Menunggu Pemilik', tone: 'due' },
  APPROVED: { label: 'Diterima', tone: 'paid' },
  REJECTED: { label: 'Tidak Diterima', tone: 'overdue' },
  WITHDRAWN: { label: 'Dibatalkan', tone: 'muted' },
} as const satisfies Record<string, { label: string; tone: Tone }>;

const Badge: React.FC<{ tone: Tone; children: React.ReactNode }> = ({ tone, children }) => (
  <span className={`mk-badge mk-badge--${tone}`}>{children}</span>
);

const Fact: React.FC<{ label: string; value: string; strong?: boolean }> = ({
  label,
  value,
  strong,
}) => (
  <div className="mk-fact">
    <span className="mk-fact__label">{label}</span>
    <span className={`mk-fact__value${strong ? ' mk-fact__value--strong' : ''}`}>{value}</span>
  </div>
);

const LIFECYCLE = [
  { label: 'Survey gratis', text: 'Lihat kamar langsung sebelum memutuskan.' },
  { label: 'Pengajuan sewa', text: 'Pemilik meninjau dan menerima atau menolak.' },
  { label: 'Sewa aktif', text: 'Bayar tagihan pertama, kuitansi tersimpan di sini.' },
];

const LifecycleStrip: React.FC<{ step: 1 | 2 | 3 }> = ({ step }) => (
  <ol className="mk-steps" aria-label="Jalur sewa">
    {LIFECYCLE.map((stepItem, index) => (
      <li
        key={stepItem.label}
        className={`mk-step${step === index + 1 ? ' mk-step--active' : ''}`}
        aria-current={step === index + 1 ? 'step' : undefined}
      >
        <span className="mk-step__num" aria-hidden="true">{index + 1}</span>
        <span className="mk-step__label">{stepItem.label}</span>
        <span className="mk-step__text">{stepItem.text}</span>
      </li>
    ))}
  </ol>
);

interface MkEmptyProps {
  icon: React.ReactNode;
  title: string;
  body: React.ReactNode;
  action: React.ReactNode;
  step: 1 | 2 | 3;
}

const MkEmpty: React.FC<MkEmptyProps> = ({ icon, title, body, action, step }) => (
  <div className="mk-empty">
    <div className="mk-empty__lead">
      <div className="mk-empty__head">
        <span className="mk-empty__icon" aria-hidden="true">{icon}</span>
        <h2 className="mk-empty__title">{title}</h2>
      </div>
      <p className="mk-empty__body">{body}</p>
      <div className="mk-empty__action">{action}</div>
    </div>
    <LifecycleStrip step={step} />
  </div>
);

type TabDef = {
  id: TabId;
  icon: React.ReactNode;
  name: string;
  count: string | null | undefined;
};

interface MkTabsProps {
  tabs: TabDef[];
  active: TabId | null;
  onSelect: (id: TabId) => void;
}

const MkTabs: React.FC<MkTabsProps> = ({ tabs, active, onSelect }) => {
  const listRef = useRef<HTMLDivElement>(null);
  const [bar, setBar] = useState<{ left: number; width: number } | null>(null);
  const [isReady, setIsReady] = useState(false);
  const mounted = useRef(false);
  const countKey = tabs
    .map((tab) => {
      if (tab.count !== null && tab.count !== undefined) {
        return tab.count;
      }
      return tab.count === null ? '…' : '';
    })
    .join('|');

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) {
      return;
    }

    const measure = () => {
      const selectedTab = list.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      if (selectedTab) {
        setBar((previous) => {
          const isUnchanged =
            previous &&
            previous.left === selectedTab.offsetLeft &&
            previous.width === selectedTab.offsetWidth;
          if (isUnchanged) {
            return previous;
          }
          return { left: selectedTab.offsetLeft, width: selectedTab.offsetWidth };
        });
      }
    };

    measure();
    const resizeObserver = new ResizeObserver(measure);
    resizeObserver.observe(list);
    list.querySelectorAll('[role="tab"]').forEach((tabElement) => {
      resizeObserver.observe(tabElement);
    });
    return () => resizeObserver.disconnect();
  }, [active, countKey]);

  useEffect(() => {
    const frameId = requestAnimationFrame(() => setIsReady(true));
    return () => cancelAnimationFrame(frameId);
  }, []);

  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }

    const activeElement = listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    activeElement?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [active]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    const currentIndex = active ? tabs.findIndex((tab) => tab.id === active) : 0;
    let nextIndex = -1;
    if (event.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % tabs.length;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = tabs.length - 1;
    }

    if (nextIndex < 0) {
      return;
    }

    event.preventDefault();
    onSelect(tabs[nextIndex].id);
    document.getElementById(`mk-tab-${tabs[nextIndex].id}`)?.focus();
  };

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label="Kos Saya"
      className="mk-tabs"
      onKeyDown={onKeyDown}
    >
      {tabs.map((tab) => {
        const isSelected = active === tab.id;
        return (
          <button
            key={tab.id}
            id={`mk-tab-${tab.id}`}
            role="tab"
            type="button"
            aria-selected={isSelected}
            aria-controls="mk-panel"
            aria-label={tab.count ? `${tab.name} (${tab.count})` : tab.name}
            tabIndex={isSelected || (!active && tab.id === tabs[0].id) ? 0 : -1}
            onClick={() => onSelect(tab.id)}
            className="mk-tab interactive-tap"
          >
            {tab.icon}
            <span>{tab.name}</span>
            {tab.count !== undefined && (
              <span className="mk-count" aria-hidden="true">
                {tab.count ?? <span className="mk-count__skeleton" />}
              </span>
            )}
          </button>
        );
      })}
      {bar && (
        <span
          aria-hidden="true"
          className={`mk-tabs__indicator${isReady ? ' mk-tabs__indicator--ready' : ''}`}
          style={{ width: bar.width, transform: `translateX(${bar.left}px)` }}
        />
      )}
    </div>
  );
};

function timelineBarState(
  invoice: MyTenancy['invoices'][number],
  tenancy: MyTenancy,
  nextId?: string,
): string {
  const billingState = invoice.billingState;
  if (billingState === 'PAID') {
    return 'paid';
  }
  if (billingState === 'OVERDUE') {
    return 'overdue';
  }
  if (
    billingState === 'WAIVED' ||
    billingState === 'NOT_BILLED' ||
    tenancy.status === 'ENDED' ||
    tenancy.endCause !== null
  ) {
    return 'ended';
  }
  if (invoice.id === nextId) {
    return 'due';
  }
  return 'later';
}

function invoiceStatusClassName(confirming: boolean, tone: string): string {
  if (confirming) {
    return 'mk-invoice-status';
  }
  if (tone === 'paid') {
    return 'mk-invoice-status mk-invoice-status--paid';
  }
  if (tone === 'overdue') {
    return 'mk-invoice-status mk-invoice-status--overdue';
  }
  if (tone === 'muted') {
    return 'mk-invoice-status mk-invoice-status--muted';
  }
  return 'mk-invoice-status';
}

function tenancyFootNote(tenancy: MyTenancy, hasArrears: boolean, arrears: number): string {
  const endedSuffix = tenancy.endedAt ? ` pada ${formatEndedWIB(tenancy.endedAt)}` : '';
  if (tenancy.endCause === 'HOLD_LAPSED') {
    return 'Masa tahan kamar sudah berakhir sebelum tagihan pertama lunas.';
  }
  if (tenancy.endCause === 'CANCELLED_BY_OWNER') {
    return `Pemilik membatalkan pemesanan ini${endedSuffix}.`;
  }
  if (tenancy.status === 'ENDED' && hasArrears) {
    return `Sewa berakhir${endedSuffix}. Masih ada tunggakan ${formatRupiah(arrears)} yang perlu dibayar ke pemilik.`;
  }
  if (tenancy.status === 'ENDED') {
    return `Sewa berakhir${endedSuffix}`;
  }
  if (tenancy.status === 'PENDING' && tenancy.expiresAt) {
    return `Kamar ditahan sampai ${formatExpiryWIB(tenancy.expiresAt)}`;
  }
  return 'Pembayaran tercatat di KoBo';
}

const VISIT_STATUS_LABEL: Record<string, string> = {
  SCHEDULED: 'Terjadwal',
  COMPLETED: 'Selesai',
  CANCELLED: 'Dibatalkan',
};

const MonthTimeline: React.FC<{ tenancy: MyTenancy; nextId?: string }> = ({ tenancy, nextId }) => (
  <div className="mk-timeline" aria-hidden="true">
    <div className="mk-timeline__bars">
      {tenancy.invoices.map((invoice) => {
        const state = timelineBarState(invoice, tenancy, nextId);
        const barClassName =
          state === 'later' ? 'mk-timeline__bar' : `mk-timeline__bar mk-timeline__bar--${state}`;
        return <span key={invoice.id} className={barClassName} />;
      })}
    </div>
    <div className="mk-timeline__labels">
      <span>Bulan 1</span>
      {tenancy.invoices.length > 1 && <span>Bulan {tenancy.invoices.length}</span>}
    </div>
  </div>
);

interface ApplicationSummary {
  tenancyId?: string | null;
  kos: { id: string };
  room: { roomNumber: string };
}

export const MyKos: React.FC = () => {
  useDocumentTitle('Kos Saya');
  const { addToast, openAuthModal } = useAppStore();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { me, isLoading: sessionLoading } = useSession();
  const [searchParams, setSearchParams] = useSearchParams();
  const returnedPayment = searchParams.get('payment');
  const rawResult = searchParams.get('result');
  const returnedResult: 'success' | 'cancel' | null =
    rawResult === 'success' || rawResult === 'cancel' ? rawResult : null;
  const cancelToastShown = useRef<string | null>(null);
  const rawTab = searchParams.get('tab');
  const isKnownTab = rawTab === 'visits' || rawTab === 'applications' || rawTab === 'rentals';
  const urlTab: TabId | null = isKnownTab ? rawTab : null;
  const [chosenTab, setActiveTab] = useState<TabId | null>(urlTab);

  useEffect(() => {
    if (urlTab) {
      setActiveTab(urlTab);
    }
  }, [urlTab]);

  const [reviewing, setReviewing] = useState<{
    tenancyId: string;
    kosName: string;
    existing: MyReview | null;
  } | null>(null);

  const mine = useQuery({ ...trpc.booking.mine.queryOptions(), enabled: !!me });
  const applicationQuery = useQuery({ ...trpc.application.mine.queryOptions(), enabled: !!me });
  const visitsQuery = useQuery({ ...trpc.visit.mine.queryOptions(), enabled: !!me });
  const waitlistQuery = useMyWaitlist();
  const visits = me ? (visitsQuery.data ?? []) : [];
  const scheduledCount = visits.filter((visit) => visit.status === 'SCHEDULED').length;
  const countLabel = (query: { isSuccess: boolean }, count: number): string | null | undefined => {
    if (!me && !sessionLoading) {
      return undefined;
    }
    if (me && query.isSuccess) {
      return String(count);
    }
    return null;
  };
  const [cancelTarget, setCancelTarget] = useState<{
    id: string;
    kos: string;
    date: string;
    slot: string;
  } | null>(null);
  const cancelVisit = useMutation(
    trpc.visit.cancel.mutationOptions({
      onSettled: () => setCancelTarget(null),
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: trpc.visit.mine.queryKey() });
        addToast('Jadwal survey telah dibatalkan.', 'info');
      },
    }),
  );
  const isRefunding = (tenancy: MyTenancy) =>
    tenancy.invoices.some((invoice) => invoice.latestPayment?.status.startsWith('REFUND'));
  const allTenancies = me ? (mine.data ?? []) : [];
  const rentals = allTenancies.filter((tenancy) => {
    const hasPaidInvoice = tenancy.invoices.some((invoice) => invoice.status === 'PAID');
    const hasEndedOverdue =
      tenancy.status === 'ENDED' &&
      tenancy.invoices.some((invoice) => invoice.billingState === 'OVERDUE');
    return (
      tenancy.status === 'ACTIVE' ||
      (tenancy.status === 'PENDING' && tenancy.derivedStatus === 'booking') ||
      hasPaidInvoice ||
      isRefunding(tenancy) ||
      hasEndedOverdue
    );
  });
  const campus = me?.studentVerification;
  const hasLiveCardFor = (application: ApplicationSummary) => {
    if (application.tenancyId) {
      const tenancy = rentals.find((rental) => rental.id === application.tenancyId);
      return !!tenancy && (tenancy.status === 'ACTIVE' || tenancy.derivedStatus === 'booking');
    }
    return rentals.some(
      (tenancy) =>
        tenancy.kos.id === application.kos.id &&
        tenancy.room.roomNumber === application.room.roomNumber &&
        (tenancy.status === 'ACTIVE' || tenancy.derivedStatus === 'booking'),
    );
  };
  const applications = me ? (applicationQuery.data ?? []) : [];
  const approvedNote = (application: ApplicationSummary) => {
    if (hasLiveCardFor(application)) {
      return 'Pengajuan diterima. Bayar tagihan pertama di tab Kamar yang Disewa sebelum batas waktunya.';
    }

    let cause: MyTenancy['endCause'] = null;
    if (application.tenancyId) {
      const matched = allTenancies.find((tenancy) => tenancy.id === application.tenancyId);
      cause = matched?.endCause ?? null;
    } else {
      const endedMatches = allTenancies.filter(
        (tenancy) =>
          tenancy.kos.id === application.kos.id &&
          tenancy.room.roomNumber === application.room.roomNumber &&
          tenancy.endCause !== null,
      );
      cause =
        endedMatches.find((tenancy) => tenancy.endCause === 'MOVED_OUT')?.endCause ??
        endedMatches.find((tenancy) => tenancy.endCause === 'CANCELLED_BY_OWNER')?.endCause ??
        null;
    }

    if (cause === 'MOVED_OUT') {
      return 'Pengajuan diterima dan sewanya sudah berakhir.';
    }
    if (cause === 'CANCELLED_BY_OWNER') {
      return 'Pengajuan diterima, tetapi pemilik membatalkan pemesanan sebelum tagihan pertama dibayar.';
    }
    return 'Pengajuan diterima, tetapi tagihan pertama tidak dibayar dalam 24 jam, jadi kamar dilepas. Ajukan lagi bila kamar masih tersedia.';
  };
  const hasWaitlist = me ? (waitlistQuery.data ?? []).length > 0 : false;
  let defaultTab: TabId = 'visits';
  if (rentals.length > 0 || hasWaitlist || mine.isError) {
    defaultTab = 'rentals';
  } else if (applications.length > 0) {
    defaultTab = 'applications';
  }
  const hasPendingQueries =
    mine.isPending ||
    applicationQuery.isPending ||
    visitsQuery.isPending ||
    waitlistQuery.isPending;
  const isSettling = !chosenTab && !!me && hasPendingQueries;
  const activeTab: TabId | null = chosenTab ?? (isSettling ? null : defaultTab);

  const clearPaymentParams = () =>
    setSearchParams(
      (previous) => {
        if (!previous.has('payment') && !previous.has('result')) {
          return previous;
        }
        const next = new URLSearchParams(previous);
        next.delete('payment');
        next.delete('result');
        return next;
      },
      { replace: true },
    );

  useEffect(() => {
    if (returnedResult !== 'cancel') {
      return;
    }
    const cancelKey = returnedPayment ?? '__cancel__';
    if (cancelToastShown.current !== cancelKey) {
      cancelToastShown.current = cancelKey;
      addToast(
        'Pembayaran dibatalkan. Anda dapat melanjutkan pembayaran sebelum sesi berakhir.',
        'info',
      );
    }
    clearPaymentParams();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [returnedResult, returnedPayment]);

  useEffect(() => {
    if (!returnedPayment || returnedResult === 'cancel' || mine.isPending || !mine.isSuccess) {
      return;
    }
    const rentalInvoices = rentals.flatMap((tenancy) => tenancy.invoices);
    const matchedInvoice = rentalInvoices.find(
      (invoice) =>
        invoice.activePayment?.id === returnedPayment ||
        invoice.latestPayment?.id === returnedPayment,
    );
    if (!matchedInvoice) {
      addToast('Pembayaran tidak ditemukan di akun Anda.', 'info');
    } else if (matchedInvoice.status === 'PAID') {
      addToast('Pembayaran sudah tercatat. Kuitansi tersedia di kartu kamar.', 'success');
    } else if (returnedResult !== 'success') {
      clearPaymentParams();
      return;
    } else {
      return;
    }
    clearPaymentParams();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [returnedPayment, returnedResult, mine.isPending, mine.isSuccess]);

  const tabs: TabDef[] = [
    {
      id: 'visits',
      icon: <Calendar size={18} />,
      name: 'Jadwal Survey Gratis',
      count: countLabel(visitsQuery, scheduledCount),
    },
    {
      id: 'applications',
      icon: <ClipboardList size={18} />,
      name: 'Pengajuan Sewa',
      count: countLabel(applicationQuery, applications.length),
    },
    {
      id: 'rentals',
      icon: <Home size={18} />,
      name: 'Kamar yang Disewa',
      count: countLabel(mine, rentals.length),
    },
  ];
  const signInAction = <Button variant="primary" size="md" onClick={openAuthModal}>Masuk</Button>;
  const searchAction = (label: string) => (
    <ButtonLink to="/search" variant="primary" size="md">{label}</ButtonLink>
  );

  return (
    <div className="app-container my-kos">
      <div className="mk-head">
        {activeTab ? (
          <h1 className="page-title">{PAGE_TITLE[activeTab]}</h1>
        ) : (
          <div role="status" aria-label="Memuat Kos Saya">
            <Skeleton width="14rem" height="2.2rem" />
          </div>
        )}
      </div>

      <MkTabs tabs={tabs} active={activeTab} onSelect={setActiveTab} />

      <section
        id="mk-panel"
        role="tabpanel"
        aria-labelledby={activeTab ? `mk-tab-${activeTab}` : undefined}
        className="mk-panel"
      >
        <div key={activeTab ?? 'settling'} className="mk-panel__body mk-panel-enter">
          {isSettling && <ListSkeleton label="Memuat Kos Saya" />}
          {activeTab === 'rentals' && (
            <>
              {!me && !sessionLoading && (
                <MkEmpty
                  step={3}
                  icon={<Home size={24} />}
                  title="Masuk untuk Melihat Kos Anda"
                  body="Kamar yang Anda sewa, tagihan bulanan, dan kuitansi tersimpan di akun Anda."
                  action={signInAction}
                />
              )}
              {me && mine.isPending && <ListSkeleton label="Memuat kamar Anda" />}
              {me && mine.isError && (
                <ErrorState
                  message="Gagal memuat daftar sewa Anda."
                  onRetry={() => void mine.refetch()}
                  minHeight="10rem"
                />
              )}
              {me && <WaitlistSection />}

              {rentals.map((tenancy) => {
                const badge =
                  (tenancy.endCause && END_BADGE[tenancy.endCause]) ||
                  TENANCY_BADGE[tenancy.derivedStatus] ||
                  TENANCY_BADGE.paid;
                const isEnded = tenancy.endCause !== null;
                const nextInvoice = isEnded
                  ? undefined
                  : tenancy.invoices.find((invoice) => invoice.status === 'UNPAID');
                const overdueInvoices =
                  tenancy.status === 'ENDED'
                    ? tenancy.invoices.filter((invoice) => invoice.billingState === 'OVERDUE')
                    : [];
                const arrears = overdueInvoices.reduce((sum, invoice) => sum + invoice.amount, 0);
                const hasArrears = arrears > 0;
                const cardBadge = hasArrears
                  ? { label: 'Selesai · Ada tunggakan', tone: 'overdue' as Tone }
                  : badge;
                const today = todayWIB(new Date());
                const firstReceipt = tenancy.invoices.find(
                  (invoice) => invoice.receiptNumber !== null,
                );
                let nextDueValue = 'Lunas';
                if (nextInvoice) {
                  nextDueValue = formatDate(nextInvoice.dueDate);
                } else if (isEnded) {
                  nextDueValue = 'Tidak ada';
                }
                const isLeaseExpired = tenancy.leaseEndDate
                  ? leaseOver(tenancy.leaseEndDate)
                  : false;
                const ownerPhoneDigits = tenancy.kos.ownerPhone
                  ? tenancy.kos.ownerPhone.replace(/[^0-9]/g, '').replace(/^0/, '62')
                  : null;
                const whatsappMessage = encodeURIComponent(
                  `Halo ${tenancy.kos.ownerName}, saya penghuni Kamar ${tenancy.room.roomNumber}`,
                );
                const isEndedWithArrears = tenancy.status === 'ENDED' && hasArrears;

                return (
                  <div
                    key={tenancy.id}
                    data-testid="tenancy-card"
                    data-status={tenancy.status}
                    className="mk-pass"
                  >
                    <div className="mk-pass__head">
                      <div className="mk-pass__id">
                        {tenancy.kos.image && (
                          <SafeImage
                            src={tenancy.kos.image}
                            alt={tenancy.kos.name}
                            className="mk-pass__img"
                          />
                        )}
                        <div style={{ minWidth: 0 }}>
                          <Badge tone={cardBadge.tone}>{cardBadge.label}</Badge>
                          <h3 className="mk-pass__name">{tenancy.kos.name}</h3>
                          <p className="mk-pass__meta">
                            Kamar <strong>{tenancy.room.roomNumber}</strong> (Lt.{' '}
                            {tenancy.room.floor}) · {tenancy.kos.address}
                          </p>
                        </div>
                      </div>
                      <div className="mk-pass__price">
                        <span className="mk-pass__price-label">Sewa Bulanan</span>
                        <span className="mk-pass__price-value">
                          {formatRupiah(tenancy.room.priceMonthly)}
                        </span>
                        <span className="mk-pass__price-label">/ bulan</span>
                      </div>
                    </div>

                    <div className="mk-facts">
                      <Fact label="Mulai Sewa" value={formatDate(tenancy.startDate)} />
                      <Fact label="Durasi Sewa" value={`${tenancy.durationMonths} Bulan`} />
                      {hasArrears ? (
                        <Fact label="Tunggakan" value={formatRupiah(arrears)} strong />
                      ) : (
                        <Fact
                          label={
                            tenancy.status === 'PENDING'
                              ? 'Tagihan Pertama'
                              : 'Jatuh Tempo Berikutnya'
                          }
                          value={nextDueValue}
                          strong
                        />
                      )}
                      <Fact label="Pemilik Kos" value={tenancy.kos.ownerName} />
                    </div>
                    {tenancy.status === 'ACTIVE' && tenancy.leaseEndDate && (
                      <p
                        data-testid="lease-end"
                        className={`mk-row__note${isLeaseExpired ? '' : ' mk-row__note--good'}`}
                      >
                        {isLeaseExpired
                          ? 'Masa sewa sudah berakhir. Hubungi pemilik untuk memperpanjang atau mengakhiri sewa.'
                          : `Sewa berakhir ${formatDate(tenancy.leaseEndDate)}`}
                      </p>
                    )}

                    <MonthTimeline tenancy={tenancy} nextId={nextInvoice?.id} />

                    <div role="table" aria-label="Tagihan" className="mk-invoices">
                      {tenancy.invoices.map((invoice, index) => {
                        const billingLabel = billingStateLabel(invoice.billingState, {
                          dueDate: invoice.dueDate,
                          today,
                          endCause: tenancy.endCause,
                          status: invoice.status,
                        });
                        const isMatchedReturn =
                          invoice.activePayment?.id === returnedPayment ||
                          invoice.latestPayment?.id === returnedPayment;
                        const returnedHere =
                          returnedPayment && isMatchedReturn ? returnedPayment : undefined;
                        const isConfirming =
                          !!returnedHere &&
                          returnedResult === 'success' &&
                          invoice.status !== 'PAID';

                        return (
                          <div
                            key={invoice.id}
                            role="row"
                            className="invoice-row"
                            style={{
                              borderTop: index ? '1px solid var(--border-subtle)' : undefined,
                            }}
                          >
                            <span role="cell">
                              Bulan {index + 1} · jatuh tempo {formatDate(invoice.dueDate)}
                            </span>
                            <span role="cell" className="invoice-row__meta">
                              <strong>{formatRupiah(invoice.amount)}</strong>
                              <span
                                className={invoiceStatusClassName(isConfirming, billingLabel.tone)}
                              >
                                {isConfirming ? 'Menunggu konfirmasi' : billingLabel.label}
                                {!isConfirming && billingLabel.srSuffix && (
                                  <span className="sr-only">, {billingLabel.srSuffix}</span>
                                )}
                              </span>
                              <InvoicePaymentActions
                                invoice={invoice}
                                returnedPaymentId={returnedHere}
                                returnedResult={returnedResult}
                                onResolved={clearPaymentParams}
                              />
                              {invoice.receiptNumber !== null && (
                                <Link to={`/kuitansi/${invoice.receiptNumber}`} className="mk-link">
                                  {invoice.receiptNo}
                                </Link>
                              )}
                              {invoice.billingState === 'WAIVED' && invoice.waiverReason && (
                                <span className="mk-row__note mk-invoice-note">
                                  Alasan pemilik: {invoice.waiverReason}
                                </span>
                              )}
                              {tenancy.status === 'ENDED' && invoice.billingState === 'OVERDUE' && (
                                <span className="mk-row__note mk-invoice-note">
                                  Bayar langsung ke pemilik, lalu minta pemilik mencatatnya di KoBo.
                                </span>
                              )}
                            </span>
                          </div>
                        );
                      })}
                    </div>

                    <div className="mk-pass__foot">
                      <div
                        className={
                          isEndedWithArrears
                            ? 'mk-pass__note mk-pass__note--late'
                            : 'mk-pass__note'
                        }
                      >
                        {isEndedWithArrears ? (
                          <AlertTriangle size={16} aria-hidden="true" />
                        ) : (
                          <ShieldCheck size={16} />
                        )}
                        <span>{tenancyFootNote(tenancy, hasArrears, arrears)}</span>
                      </div>
                      <div className="mk-pass__actions">
                        {tenancy.canReview && (
                          <Button
                            variant="outline"
                            size="sm"
                            icon={<Star size={15} />}
                            onClick={() =>
                              setReviewing({
                                tenancyId: tenancy.id,
                                kosName: tenancy.kos.name,
                                existing: null,
                              })
                            }
                          >
                            Tulis Ulasan
                          </Button>
                        )}
                        {tenancy.review?.editable && (
                          <Button
                            variant="outline"
                            size="sm"
                            icon={<Star size={15} />}
                            onClick={() =>
                              setReviewing({
                                tenancyId: tenancy.id,
                                kosName: tenancy.kos.name,
                                existing: tenancy.review,
                              })
                            }
                          >
                            Ubah Ulasan
                          </Button>
                        )}
                        {firstReceipt && (
                          <ButtonLink
                            to={`/kuitansi/${firstReceipt.receiptNumber}`}
                            variant="outline"
                            size="sm"
                            icon={<FileText size={15} />}
                          >
                            Lihat Kuitansi Resmi
                          </ButtonLink>
                        )}
                        {ownerPhoneDigits && (
                          <ButtonAnchor
                            href={`https://wa.me/${ownerPhoneDigits}?text=${whatsappMessage}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="mk-wa"
                            variant="primary"
                            size="sm"
                            icon={<MessageSquare size={15} />}
                            style={{
                              backgroundColor: 'var(--whatsapp)',
                              borderColor: 'var(--whatsapp)',
                            }}
                          >
                            Hubungi Pemilik (WA)
                          </ButtonAnchor>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}

              {me && mine.isSuccess && rentals.length === 0 && (
                <MkEmpty
                  step={3}
                  icon={<Home size={24} />}
                  title="Belum Ada Kamar Kos yang Disewa"
                  body="Cari kos, jadwalkan survey, lalu ajukan sewa. Kamar yang Anda sewa muncul di sini."
                  action={searchAction('Cari Kos Sekarang')}
                />
              )}
            </>
          )}

          {activeTab === 'applications' && (
            <>
              {!me && !sessionLoading && (
                <MkEmpty
                  step={2}
                  icon={<ClipboardList size={24} />}
                  title="Masuk untuk melihat pengajuan Anda"
                  body="Pengajuan sewa yang Anda kirim, beserta keputusan pemilik, tersimpan di akun Anda."
                  action={signInAction}
                />
              )}
              {me && applicationQuery.isPending && (
                <ListSkeleton label="Memuat pengajuan Anda" rows={1} />
              )}
              {me && applicationQuery.isError && (
                <ErrorState
                  message="Gagal memuat pengajuan sewa Anda."
                  onRetry={() => void applicationQuery.refetch()}
                  minHeight="8rem"
                />
              )}
              {applications.length > 0 && (
                <div className="mk-list">
                  {applications.map((application) => {
                    const badge = APPLICATION_BADGE[application.status];
                    const campusSearchUrl = campus?.campusId
                      ? `/search?campus=${encodeURIComponent(campus.campusId)}`
                      : '/search';
                    const campusSearchLabel =
                      campus?.campusId && campus.campusName
                        ? `Cari kos lain di sekitar ${campus.campusName}`
                        : 'Cari kos lain';

                    return (
                      <div
                        key={application.id}
                        data-testid="application-card"
                        className="application-card mk-row"
                      >
                        <div className="application-card__main">
                          {application.kos.image ? (
                            <SafeImage
                              src={application.kos.image}
                              alt=""
                              iconSize={20}
                              className="mk-row__thumb"
                            />
                          ) : (
                            <span className="mk-row__icon">
                              <ClipboardList size={22} />
                            </span>
                          )}
                          <div style={{ minWidth: 0 }}>
                            <div className="mk-row__title">
                              <strong>{application.kos.name}</strong>
                              <Badge tone={badge.tone}>{badge.label}</Badge>
                            </div>
                            <p className="mk-row__meta">
                              Kamar {application.room.roomNumber} · mulai{' '}
                              {formatDate(application.startDate)} ·{' '}
                              {application.durationMonths} bulan
                            </p>
                            {application.status === 'PENDING' && (
                              <p className="mk-row__note">
                                Kamar belum ditahan. Pemilik sedang meninjau pengajuan.
                              </p>
                            )}
                            {application.status === 'APPROVED' && (
                              <p
                                className={
                                  hasLiveCardFor(application)
                                    ? 'mk-row__note mk-row__note--good'
                                    : 'mk-row__note'
                                }
                              >
                                {approvedNote(application)}
                              </p>
                            )}
                            {application.status === 'REJECTED' && (
                              <DecisionReasonText
                                reason={application.decisionReason}
                                note={application.decisionNote}
                              />
                            )}
                          </div>
                        </div>
                        {application.status === 'REJECTED' ? (
                          <div className="mk-row__actions">
                            <ButtonLink to={campusSearchUrl} variant="primary" size="sm">
                              {campusSearchLabel}
                            </ButtonLink>
                            <ButtonLink
                              to={`/kos/${application.kos.id}`}
                              variant="outline"
                              size="sm"
                            >
                              Lihat Kos
                            </ButtonLink>
                          </div>
                        ) : (
                          <ButtonLink
                            to={`/kos/${application.kos.id}`}
                            className="application-card__action"
                            variant="outline"
                            size="sm"
                          >
                            Lihat Kos
                          </ButtonLink>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
              {me && applicationQuery.isSuccess && applications.length === 0 && (
                <MkEmpty
                  step={2}
                  icon={<ClipboardList size={24} />}
                  title="Belum ada pengajuan sewa"
                  body="Pilih kamar di halaman kos, lalu kirim pengajuan. Statusnya muncul di sini sampai pemilik memutuskan."
                  action={searchAction('Cari kos')}
                />
              )}
            </>
          )}

          {activeTab === 'visits' && (
            <>
              {cancelVisit.isError && (
                <Notice tone="error">{messageForError(cancelVisit.error)}</Notice>
              )}
              {!me && !sessionLoading && (
                <MkEmpty
                  step={1}
                  icon={<Calendar size={24} />}
                  title="Masuk untuk melihat jadwal survey Anda"
                  body="Janji lihat kamar yang Anda buat tersimpan di akun Anda."
                  action={signInAction}
                />
              )}
              {me && visitsQuery.isPending && (
                <ListSkeleton label="Memuat jadwal survey" rows={1} />
              )}
              {me && visitsQuery.isError && (
                <ErrorState
                  message="Gagal memuat jadwal survey Anda."
                  onRetry={() => void visitsQuery.refetch()}
                  minHeight="8rem"
                />
              )}
              {visits.length > 0 && (
                <div className="mk-list">
                  {visits.map((visit) => (
                    <div key={visit.id} className="application-card mk-row">
                      <div className="application-card__main">
                        <span className="mk-row__icon"><Calendar size={22} /></span>
                        <div style={{ minWidth: 0 }}>
                          <div className="mk-row__title">
                            <h3 style={{ fontSize: 'var(--step-0)', fontWeight: 700 }}>
                              {visit.kos.name}
                            </h3>
                            <Badge tone={visit.status === 'SCHEDULED' ? 'primary' : 'muted'}>
                              {VISIT_STATUS_LABEL[visit.status] ?? 'Dibatalkan'}
                            </Badge>
                          </div>
                          <p className="mk-row__meta">
                            Tanggal: <strong>{formatVisitDate(visit.date)}</strong> · Sesi{' '}
                            <strong>{VISIT_SLOT_LABEL[visit.timeSlot]}</strong>
                          </p>
                          {visit.notes && <p className="mk-row__note">Catatan: "{visit.notes}"</p>}
                        </div>
                      </div>
                      <div className="mk-row__actions">
                        <ButtonLink to={`/kos/${visit.kos.id}`} variant="outline" size="sm">
                          Lihat Kos
                        </ButtonLink>
                        {visit.status === 'SCHEDULED' && (
                          <Button
                            variant="ghost"
                            size="sm"
                            isLoading={
                              cancelVisit.isPending && cancelVisit.variables?.visitId === visit.id
                            }
                            disabled={cancelVisit.isPending}
                            onClick={() =>
                              setCancelTarget({
                                id: visit.id,
                                kos: visit.kos.name,
                                date: formatVisitDate(visit.date),
                                slot: VISIT_SLOT_LABEL[visit.timeSlot],
                              })
                            }
                            style={{ color: 'var(--status-overdue-text)' }}
                          >
                            Batalkan Survey
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {me && visitsQuery.isSuccess && visits.length === 0 && (
                <MkEmpty
                  step={1}
                  icon={<Calendar size={24} />}
                  title="Belum Ada Jadwal Survey"
                  body={
                    <>
                      Gunakan fitur <strong>Survey Dulu Gratis</strong> di halaman detail kos untuk
                      membuat janji lihat kamar.
                    </>
                  }
                  action={searchAction('Jelajahi Kos Dekat Kampus')}
                />
              )}
            </>
          )}
        </div>
      </section>

      {cancelTarget && (
        <ConfirmDialog
          title="Batalkan survey?"
          message={
            `Survey ke ${cancelTarget.kos} pada ${cancelTarget.date}, ` +
            `sesi ${cancelTarget.slot} akan dibatalkan. Pemilik akan melihat pembatalan ini.`
          }
          confirmLabel="Batalkan survey"
          danger
          busy={cancelVisit.isPending}
          onConfirm={() => cancelVisit.mutate({ visitId: cancelTarget.id })}
          onCancel={() => setCancelTarget(null)}
        />
      )}
      {reviewing && <ReviewFormModal onClose={() => setReviewing(null)} {...reviewing} />}
    </div>
  );
};
