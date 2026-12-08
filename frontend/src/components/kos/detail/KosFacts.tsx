import { BedDouble, Footprints, GraduationCap, Users, Zap } from 'lucide-react';
import React from 'react';

import type { Kos } from '../../../types';

const GENDER_LABEL = { campur: 'Kos campur', putra: 'Kos putra', putri: 'Kos putri' } as const;

export const KosFacts: React.FC<{ kos: Kos }> = ({ kos }) => {
  const isFull = kos.totalRooms > 0 && kos.availableRooms === 0;
  const { campusName, distanceMeters, walkMinutes } = kos.campusProximity;
  return (
    <ul className="detail-facts" aria-label="Ringkasan kos">
      <li>
        <Users size={15} aria-hidden="true" />
        {GENDER_LABEL[kos.gender]}
      </li>
      {kos.totalRooms > 0 && (
        <li className={isFull ? undefined : 'is-strong'}>
          <BedDouble size={15} aria-hidden="true" />
          {isFull
            ? 'Semua kamar terisi'
            : `${kos.availableRooms} dari ${kos.totalRooms} kamar tersedia`}
        </li>
      )}
      <li>
        <Zap size={15} aria-hidden="true" />
        {kos.electricityType === 'included'
          ? 'Listrik termasuk sewa'
          : 'Listrik token, bayar sendiri'}
      </li>
      {campusName && (
        <li>
          <Footprints size={15} aria-hidden="true" />
          {distanceMeters} m ke {campusName} · {walkMinutes} mnt jalan
        </li>
      )}
      {kos.studentDiscountLabel && (
        <li>
          <GraduationCap size={15} aria-hidden="true" />
          {kos.studentDiscountLabel}
        </li>
      )}
    </ul>
  );
};
