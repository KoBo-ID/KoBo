import React from 'react';
import { Link } from 'react-router-dom';

import type { BoardSummary } from '../../../../backend/src/trpc/router';
import { formatRupiah } from '../../lib/ownerWorkspace';
import type { RoomStatus } from '../../types';
import { STATUS_META } from './RoomOccupancyBoard';

const LEGEND_ORDER: RoomStatus[] = ['paid', 'due', 'overdue', 'booking', 'vacant'];

interface OwnerOverviewProps {
  summary: BoardSummary;
  kosId?: string;
  onShowStatus: (status: RoomStatus) => void;
  onShowFormerArrears: () => void;
}

export const OwnerOverview: React.FC<OwnerOverviewProps> = ({
  summary,
  kosId,
  onShowStatus,
  onShowFormerArrears,
}) => {
  const {
    collectedThisMonth,
    expectedThisMonth,
    overdueAmount,
    counts,
    totalRooms,
    occupiedRooms,
    waitlistCount,
    formerTenantArrearsTotal,
  } = summary;
  const collectedPct =
    expectedThisMonth > 0
      ? Math.min(100, Math.round((collectedThisMonth / expectedThisMonth) * 100))
      : 0;
  const occupancyPct = totalRooms > 0 ? Math.round((occupiedRooms / totalRooms) * 100) : 0;
  const segments = LEGEND_ORDER.filter((status) => counts[status] > 0);
  const statusLabels = segments.map(
    (status) => `${STATUS_META[status].label} ${counts[status]}`,
  );

  return (
    <section className="od-hero" aria-label="Ringkasan bulan ini">
      <div className="od-tile">
        <h2 className="od-eyebrow">Terkumpul bulan ini</h2>
        <p className="od-figure od-figure--brand">{formatRupiah(collectedThisMonth)}</p>
        {expectedThisMonth > 0 ? (
          <>
            <div
              className="od-bar"
              role="img"
              aria-label={`${collectedPct}% dari ${formatRupiah(expectedThisMonth)}`}
            >
              <span style={{ width: `${collectedPct}%` }} />
            </div>
            <p className="od-meta">
              {collectedPct}% dari {formatRupiah(expectedThisMonth)} tagihan bulan ini
            </p>
          </>
        ) : (
          <p className="od-meta">Belum ada tagihan bulan ini.</p>
        )}
      </div>

      <div className="od-tile">
        <h2 className="od-eyebrow">Menunggak</h2>
        {overdueAmount > 0 ? (
          <>
            <p className="od-figure od-figure--late">{formatRupiah(overdueAmount)}</p>
            <p className="od-meta od-meta--late">
              {counts.overdue} kamar belum membayar tepat waktu
            </p>
            <button
              type="button"
              className="od-link"
              aria-label={`Lihat ${counts.overdue} kamar menunggak, ${formatRupiah(overdueAmount)}`}
              onClick={() => onShowStatus('overdue')}
            >
              Lihat kamar
            </button>
          </>
        ) : (
          <>
            <p className="od-figure od-ok">Tidak ada</p>
            <p className="od-meta">Tidak ada tunggakan pada penyewa aktif.</p>
          </>
        )}
        {formerTenantArrearsTotal > 0 && (
          <div className="od-meta od-meta--stack">
            <span>Tunggakan penyewa lama {formatRupiah(formerTenantArrearsTotal)}</span>
            <button type="button" className="od-link" onClick={onShowFormerArrears}>
              Lihat tunggakan
            </button>
          </div>
        )}
      </div>

      <div className="od-tile od-tile--wide">
        <h2 className="od-eyebrow">Hunian</h2>
        <p className="od-figure">
          {occupiedRooms} dari {totalRooms} <span>kamar terisi, {occupancyPct}%</span>
        </p>
        <div
          className="od-split"
          role="img"
          aria-label={`Status kamar: ${statusLabels.join(', ')}`}
        >
          {segments.map((status) => (
            <span
              key={status}
              className={`od-split__seg od-split__seg--${status}`}
              style={{ flexGrow: counts[status] }}
            />
          ))}
        </div>
        <ul className="od-legend">
          {segments.map((status) => {
            const label = STATUS_META[status].label;

            return (
              <li key={status}>
                <button
                  type="button"
                  className="od-stat"
                  aria-label={`${label} ${counts[status]} kamar, tampilkan di Status Kamar`}
                  onClick={() => onShowStatus(status)}
                >
                  <span className={`od-swatch od-swatch--${status}`} aria-hidden="true" />
                  {label}
                  <strong>{counts[status]}</strong>
                </button>
              </li>
            );
          })}
        </ul>
        {waitlistCount > 0 && (
          <Link
            to={kosId ? `/owner/kos?kos=${encodeURIComponent(kosId)}` : '/owner/kos'}
            className="od-link"
          >
            {waitlistCount} pengantre di daftar tunggu
          </Link>
        )}
      </div>
    </section>
  );
};
