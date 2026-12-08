import React from 'react';

import { KosGender, RoomStatus } from '../../types';

export type BadgeVariant =
  | 'campur'
  | 'putra'
  | 'putri'
  | 'discount'
  | 'paid'
  | 'due'
  | 'overdue'
  | 'vacant'
  | 'booking'
  | 'subtle'
  | 'primary';

interface BadgeProps {
  variant?: BadgeVariant;
  children: React.ReactNode;
  icon?: React.ReactNode;
  size?: 'sm' | 'md';
  className?: string;
  style?: React.CSSProperties;
}

const BADGE_VARIANT_STYLES: Record<BadgeVariant, React.CSSProperties> = {
  campur: {
    background: 'var(--badge-campur-bg) padding-box, var(--badge-campur-border) border-box',
    color: 'var(--badge-campur-text)',
    border: '1px solid transparent',
  },
  putra: {
    backgroundColor: 'var(--badge-putra-bg)',
    color: 'var(--badge-putra-text)',
    border: '1px solid var(--badge-putra-border)',
  },
  putri: {
    backgroundColor: 'var(--badge-putri-bg)',
    color: 'var(--badge-putri-text)',
    border: '1px solid var(--badge-putri-border)',
  },
  discount: {
    backgroundColor: 'var(--accent-light)',
    color: 'var(--accent-strong)',
    border: '1px solid var(--accent-glow)',
  },
  paid: {
    backgroundColor: 'var(--status-paid-bg)',
    color: 'var(--status-paid-text)',
    border: '1px solid var(--status-paid-border)',
  },
  due: {
    backgroundColor: 'var(--status-due-bg)',
    color: 'var(--status-due-text)',
    border: '1px solid var(--status-due-border)',
  },
  overdue: {
    backgroundColor: 'var(--status-overdue-bg)',
    color: 'var(--status-overdue-text)',
    border: '1px solid var(--status-overdue-border)',
  },
  vacant: {
    backgroundColor: 'var(--status-vacant-bg)',
    color: 'var(--status-vacant)',
    border: '1px solid var(--status-vacant-border)',
  },
  booking: {
    backgroundColor: 'var(--status-booking-bg)',
    color: 'var(--status-booking-text)',
    border: '1px solid var(--status-booking-border)',
  },
  primary: {
    backgroundColor: 'var(--primary-light)',
    color: 'var(--primary)',
    border: '1px solid var(--primary-glow)',
  },
  subtle: {
    backgroundColor: 'var(--bg-muted)',
    color: 'var(--text-muted)',
    border: '1px solid var(--border-subtle)',
  },
};

const GENDER_LABELS: Record<KosGender, string> = {
  campur: 'Campur',
  putra: 'Putra',
  putri: 'Putri',
};

const ROOM_STATUS_LABELS: Record<RoomStatus, string> = {
  paid: 'Lunas',
  due: 'Jatuh tempo',
  overdue: 'Menunggak',
  vacant: 'Kosong',
  booking: 'Dipesan',
};

export const Badge: React.FC<BadgeProps> = ({
  variant = 'subtle',
  children,
  icon,
  size = 'md',
  className = '',
  style,
}) => {
  const isSmall = size === 'sm';
  const variantStyle = BADGE_VARIANT_STYLES[variant] ?? BADGE_VARIANT_STYLES.subtle;
  return (
    <span
      className={`pill-badge ${className}`}
      style={{
        ...variantStyle,
        fontSize: 'var(--step--2)',
        whiteSpace: 'nowrap',
        padding: isSmall ? '0.15rem 0.5rem' : '0.25rem 0.55rem',
        borderRadius: 'var(--radius-badge)',
        display: 'inline-flex',
        alignItems: 'center',
        gap: '0.35rem',
        fontWeight: 600,
        letterSpacing: '0.01em',
        ...style,
      }}
    >
      {icon && <span>{icon}</span>}
      <span>{children}</span>
    </span>
  );
};

interface GenderBadgeProps {
  gender: KosGender;
  size?: 'sm' | 'md';
}

export const GenderBadge: React.FC<GenderBadgeProps> = ({ gender, size }) => (
  <Badge variant={gender} size={size}>
    {GENDER_LABELS[gender]}
  </Badge>
);

interface RoomStatusBadgeProps {
  status: RoomStatus;
  size?: 'sm' | 'md';
}

export const RoomStatusBadge: React.FC<RoomStatusBadgeProps> = ({ status, size }) => (
  <Badge variant={status} size={size}>
    <span
      style={{
        width: '6px',
        height: '6px',
        borderRadius: '50%',
        backgroundColor: 'currentColor',
        display: 'inline-block',
      }}
    />
    {ROOM_STATUS_LABELS[status]}
  </Badge>
);
