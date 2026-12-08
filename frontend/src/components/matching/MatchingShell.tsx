import {
  BadgeCheck,
  Inbox,
  LogIn,
  MessageCircle,
  Search,
  Settings,
  UserRound,
  Users,
  type LucideIcon,
} from 'lucide-react';
import React from 'react';
import { Link, useLocation } from 'react-router-dom';

import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { messageForError } from '../../lib/errors';
import {
  isUnverifiedError,
  MATCH_BASE,
  useMatchingProfile,
  useMatchingUnread,
} from '../../lib/matching';
import { useSession } from '../../lib/session';
import { ButtonLink } from '../ui/Button';
import { ErrorState } from '../ui/QueryState';
import { Skeleton } from '../ui/Skeleton';
import { MatchEmptyState } from './EmptyState';
import '../../styles/matching.css';

export type MatchingTab = 'cari' | 'permintaan' | 'pesan' | 'profil' | 'pengaturan';

interface TabConfig {
  id: MatchingTab;
  to: string;
  label: string;
  short?: string;
  Icon: LucideIcon;
}

const MAX_BADGE_COUNT = 99;

const TABS: TabConfig[] = [
  { id: 'cari', to: MATCH_BASE, label: 'Cari', Icon: Search },
  { id: 'permintaan', to: `${MATCH_BASE}/permintaan`, label: 'Permintaan', Icon: Inbox },
  { id: 'pesan', to: `${MATCH_BASE}/pesan`, label: 'Pesan', Icon: MessageCircle },
  { id: 'profil', to: `${MATCH_BASE}/profil`, label: 'Profil', Icon: UserRound },
  {
    id: 'pengaturan',
    to: `${MATCH_BASE}/pengaturan`,
    label: 'Pengaturan',
    short: 'Atur',
    Icon: Settings,
  },
];

const EXPLAINER =
  'Cari teman sekamar sesama mahasiswa terverifikasi, dicocokkan lewat anggaran, lokasi, tanggal pindah, dan gaya hidup. Yang terlihat hanya nama tampilan dan rentang usia; nomor dan email tidak pernah dibagikan.';

export const MatchingGate: React.FC<{ kind: 'signed-out' | 'unverified' }> = ({ kind }) => {
  const { pathname, search } = useLocation();

  if (kind === 'signed-out') {
    const loginPath = `/masuk?next=${encodeURIComponent(pathname + search)}`;
    return (
      <MatchEmptyState
        icon={<Users size={40} />}
        title="Masuk untuk mencari teman sekamar"
        actions={
          <ButtonLink to={loginPath} variant="primary" icon={<LogIn size={16} />}>
            Masuk atau daftar
          </ButtonLink>
        }
      >
        {EXPLAINER} Fitur ini khusus mahasiswa: setelah masuk kamu diminta memverifikasi status
        mahasiswa.
      </MatchEmptyState>
    );
  }

  return (
    <MatchEmptyState
      icon={<BadgeCheck size={40} />}
      title="Verifikasi status mahasiswa dulu"
      actions={
        <ButtonLink to="/profile/verifikasi" variant="primary" icon={<BadgeCheck size={16} />}>
          Verifikasi status mahasiswa
        </ButtonLink>
      }
    >
      {EXPLAINER} Fitur ini hanya untuk mahasiswa terverifikasi supaya tiap profil nyata dan satu
      kampus dengan kamu.
    </MatchEmptyState>
  );
};

interface MatchingShellProps {
  active: MatchingTab;
  title: string;
  lead?: React.ReactNode;
  children: React.ReactNode;
}

export const MatchingShell: React.FC<MatchingShellProps> = ({
  active,
  title,
  lead,
  children,
}) => {
  useDocumentTitle(title);
  const { me, isLoading: isSessionLoading } = useSession();
  const profile = useMatchingProfile();
  const isUnverified = Boolean(me) && profile.isError && isUnverifiedError(profile.error);
  const isReady = Boolean(me) && !profile.isPending && !profile.isError;
  const unread = useMatchingUnread(isReady);
  const messages = unread.data?.messages ?? 0;
  const requests = unread.data?.requests ?? 0;
  const counts: Partial<Record<MatchingTab, number>> = {
    pesan: messages,
    permintaan: requests,
  };

  let body: React.ReactNode;
  if (isSessionLoading || (me && profile.isPending)) {
    body = (
      <div className="mt-stack" aria-busy="true" aria-label="Memuat">
        <Skeleton height="2.5rem" />
        <Skeleton height="9rem" borderRadius="var(--radius-lg)" />
      </div>
    );
  } else if (!me) {
    body = <MatchingGate kind="signed-out" />;
  } else if (isUnverified) {
    body = <MatchingGate kind="unverified" />;
  } else if (profile.isError) {
    body = (
      <ErrorState
        message={messageForError(profile.error)}
        onRetry={() => void profile.refetch()}
        minHeight="12rem"
      />
    );
  } else {
    body = children;
  }

  return (
    <div className="app-container mt-page">
      <header className="mt-head">
        <h1 className="mt-title">{title}</h1>
        {lead && <p className="mt-lead">{lead}</p>}
      </header>
      {isReady && (
        <nav className="mt-nav" aria-label="Menu Teman Sekamar">
          {TABS.map((tab) => {
            const unreadCount = counts[tab.id] ?? 0;
            const badgeText =
              unreadCount > MAX_BADGE_COUNT ? `${MAX_BADGE_COUNT}+` : unreadCount;
            return (
              <Link
                key={tab.id}
                to={tab.to}
                className="mt-nav__link"
                aria-current={tab.id === active ? 'page' : undefined}
              >
                <tab.Icon size={18} className="mt-nav__icon" aria-hidden="true" />
                {tab.short ? (
                  <>
                    <span className="mt-nav__long">{tab.label}</span>
                    <span className="mt-nav__short" aria-hidden="true">
                      {tab.short}
                    </span>
                  </>
                ) : (
                  tab.label
                )}
                {unreadCount > 0 && (
                  <span className="mt-count" aria-label={`${unreadCount} belum dibaca`}>
                    {badgeText}
                  </span>
                )}
              </Link>
            );
          })}
        </nav>
      )}
      {body}
    </div>
  );
};
