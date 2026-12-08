import { DISCOUNT_LABEL } from '@kobo/shared/domain';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, GraduationCap } from 'lucide-react';
import React from 'react';

import { formatRupiah } from '../../lib/format';
import { useSession } from '../../lib/session';
import { useTRPC } from '../../lib/trpc';
import { useAppStore } from '../../store/AppContext';
import { Button, ButtonLink } from '../ui/Button';
import { Popover } from '../ui/Popover';
import { useVerifyLink } from './VerifyPrompt';

const AFFILIATIONS_STALE_MS = 5 * 60_000;

const TEXT_BUTTON_STYLE: React.CSSProperties = {
  background: 'none',
  border: 0,
  padding: 0,
  color: 'var(--primary)',
  fontWeight: 600,
  textDecoration: 'underline',
  cursor: 'pointer',
  font: 'inherit',
};

export function usePartnerCampuses() {
  const trpc = useTRPC();

  return useQuery({
    ...trpc.campus.affiliations.queryOptions(),
    staleTime: AFFILIATIONS_STALE_MS,
  });
}

export function useMyDiscountStatus() {
  const trpc = useTRPC();
  const { me } = useSession();

  return useQuery({ ...trpc.campus.myDiscountStatus.queryOptions(), enabled: !!me });
}

export function partnerLabelList(list: { label: string }[] | undefined): string {
  return (list ?? []).map((campus) => campus.label).join(', ');
}

const PartnerList: React.FC<{ partners: ReturnType<typeof usePartnerCampuses> }> = ({
  partners,
}) => {
  if (partners.isPending) {
    return (
      <span role="status" style={{ color: 'var(--text-muted)' }}>
        Memuat daftar kampus…
      </span>
    );
  }

  if (partners.isError) {
    return (
      <span role="alert" style={{ color: 'var(--text-muted)' }}>
        Gagal memuat daftar.{' '}
        <button type="button" onClick={() => void partners.refetch()} style={TEXT_BUTTON_STYLE}>
          Coba lagi
        </button>
      </span>
    );
  }

  if (partners.data.length === 0) {
    return <span style={{ color: 'var(--text-muted)' }}>Belum ada kampus mitra saat ini.</span>;
  }

  return (
    <ul style={{ margin: 0, paddingLeft: '1.1rem', color: 'var(--text-main)' }}>
      {partners.data.map((campus) => (
        <li key={campus.campusId}>{campus.label}</li>
      ))}
    </ul>
  );
};

export const PartnerCampusLink: React.FC = () => {
  const partners = usePartnerCampuses();

  return (
    <Popover
      align="left"
      label="Kampus mitra KoBo"
      trigger={(props) => (
        <button type="button" {...props} style={TEXT_BUTTON_STYLE}>
          Lihat kampus mitra
        </button>
      )}
    >
      {() => (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '0.4rem',
            fontSize: 'var(--step--1)',
            minWidth: '14rem',
          }}
        >
          <strong>Kampus mitra KoBo</strong>
          <PartnerList partners={partners} />
        </div>
      )}
    </Popover>
  );
};

interface CampusDiscountCardProps {
  studentDiscountAmount?: number;
}

export const CampusDiscountCard: React.FC<CampusDiscountCardProps> = ({
  studentDiscountAmount,
}) => {
  const { me } = useSession();
  const { openAuthModal } = useAppStore();
  const verifyLink = useVerifyLink();
  const status = useMyDiscountStatus();
  const verified = !!status.data?.verified;
  const affiliated = !!status.data?.affiliated;
  const active = verified && affiliated;
  const amount = studentDiscountAmount ? formatRupiah(studentDiscountAmount) : null;

  if (!studentDiscountAmount || studentDiscountAmount <= 0) {
    return null;
  }

  const discountText = (): React.ReactNode => {
    if (!me) {
      return amount
        ? `Masuk dan verifikasi status mahasiswa untuk ${DISCOUNT_LABEL} ${amount} di pembayaran pertama.`
        : `${DISCOUNT_LABEL} berlaku untuk mahasiswa kampus mitra KoBo.`;
    }

    if (status.isPending) {
      return 'Memeriksa status kampus Anda…';
    }

    if (status.isError) {
      return (
        <>
          Gagal memeriksa status kampus.{' '}
          <button type="button" onClick={() => void status.refetch()} style={TEXT_BUTTON_STYLE}>
            Coba lagi
          </button>
        </>
      );
    }

    if (active) {
      const activeText = amount
        ? `Potongan ${amount} untuk pembayaran pertama.`
        : 'Berlaku untuk pembayaran pertama pada kos yang menyediakannya.';

      return <>{activeText} Diskon dikonfirmasi saat pemilik menyetujui.</>;
    }

    if (verified) {
      return (
        <>
          {DISCOUNT_LABEL} tidak berlaku untuk {status.data?.campusName ?? 'kampus Anda'}.{' '}
          <PartnerCampusLink />
        </>
      );
    }

    return amount
      ? `Verifikasi status mahasiswa untuk ${DISCOUNT_LABEL} ${amount} di pembayaran pertama (kampus mitra).`
      : `Verifikasi status mahasiswa untuk ${DISCOUNT_LABEL} dari pemilik.`;
  };

  const renderAction = (): React.ReactNode => {
    if (active) {
      return (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.3rem',
            color: 'var(--primary)',
            fontSize: 'var(--step--1)',
            fontWeight: 700,
            flexShrink: 0,
          }}
        >
          <CheckCircle2 size={16} aria-hidden="true" />
          <span>Aktif</span>
        </div>
      );
    }

    if (!me) {
      return (
        <Button size="sm" variant="primary" onClick={openAuthModal}>
          Masuk
        </Button>
      );
    }

    const canVerify = !verified && !status.isPending && !status.isError && !me.user.isDemo;

    return (
      canVerify && (
        <ButtonLink to={verifyLink} size="sm" variant="primary">
          Verifikasi
        </ButtonLink>
      )
    );
  };

  return (
    <div
      style={{
        backgroundColor: active ? 'var(--primary-light)' : 'var(--bg-page)',
        border: `1.5px solid ${active ? 'var(--primary)' : 'var(--border-strong)'}`,
        borderRadius: 'var(--radius-lg)',
        padding: '1.1rem 1.25rem',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '1rem',
        flexWrap: 'wrap',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', minWidth: 0 }}>
        <div
          style={{
            width: 40,
            height: 40,
            borderRadius: 'var(--radius-md)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
            backgroundColor: active ? 'var(--primary)' : 'var(--bg-muted)',
            color: active ? 'white' : 'var(--text-muted)',
          }}
        >
          <GraduationCap size={22} aria-hidden="true" />
        </div>
        <div style={{ minWidth: 0 }}>
          <h4 style={{ fontSize: 'var(--step-0)', fontWeight: 700, color: 'var(--text-main)' }}>
            {DISCOUNT_LABEL}
          </h4>
          <div
            style={{ fontSize: 'var(--step--1)', color: 'var(--text-muted)', marginTop: '0.15rem' }}
          >
            {discountText()}
          </div>
        </div>
      </div>
      {renderAction()}
    </div>
  );
};
