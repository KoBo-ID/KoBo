import React from 'react';

import type { BoardRoom } from '../../../../backend/src/trpc/router';
import { RoomOccupancyBoard } from '../owner/RoomOccupancyBoard';

type DemoRoomInput = Pick<
  BoardRoom,
  'roomNumber' | 'floor' | 'status' | 'priceMonthly'
> &
  Partial<BoardRoom>;

const ignoreAction = () => {};

const createDemoRoom = (input: DemoRoomInput): BoardRoom => ({
  id: `demo-${input.roomNumber}`,
  type: 'Standar',
  size: '3x4 m',
  bedType: 'Single',
  maxOccupants: 1,
  pricePerPersonMonthly: null,
  tenancyId: input.status === 'vacant' ? null : `demo-t-${input.roomNumber}`,
  tenant: null,
  invoice: null,
  daysOverdue: 0,
  lastReceipt: null,
  payment: null,
  leaseEndDate: null,
  leaseEnded: false,
  ...input,
});

const createDemoTenant = (name: string, campus: string) => ({ name, phone: null, campus });

const DEMO_ROOMS: BoardRoom[] = [
  createDemoRoom({
    roomNumber: '101',
    floor: 1,
    status: 'paid',
    priceMonthly: 1_500_000,
    tenant: createDemoTenant('Rina Putri', 'UI'),
    invoice: { id: 'demo-i-101', dueDate: '2026-11-05', amount: 1_500_000 },
    lastReceipt: { receiptNumber: 1, receiptNo: 'KWT-0001' },
  }),
  createDemoRoom({
    roomNumber: '102',
    floor: 1,
    status: 'due',
    priceMonthly: 1_500_000,
    tenant: createDemoTenant('Salsabila Putri', 'Binus'),
    invoice: { id: 'demo-i-102', dueDate: '2026-10-15', amount: 1_500_000 },
  }),
  createDemoRoom({
    roomNumber: '103',
    floor: 1,
    status: 'overdue',
    priceMonthly: 1_600_000,
    tenant: createDemoTenant('Alya Nugroho', 'UNJ'),
    invoice: { id: 'demo-i-103', dueDate: '2026-10-05', amount: 1_600_000 },
    daysOverdue: 8,
  }),
  createDemoRoom({
    roomNumber: '104',
    floor: 1,
    status: 'vacant',
    priceMonthly: 1_600_000,
  }),
  createDemoRoom({
    roomNumber: '201',
    floor: 2,
    status: 'booking',
    priceMonthly: 1_800_000,
    tenant: createDemoTenant('Fajar Hidayat', 'Trisakti'),
    invoice: { id: 'demo-i-201', dueDate: '2026-10-20', amount: 1_800_000 },
  }),
  createDemoRoom({
    roomNumber: '202',
    floor: 2,
    status: 'paid',
    priceMonthly: 1_800_000,
    tenant: createDemoTenant('Sinta Dewi', 'UI'),
    invoice: { id: 'demo-i-202', dueDate: '2026-11-01', amount: 1_800_000 },
    lastReceipt: { receiptNumber: 2, receiptNo: 'KWT-0002' },
  }),
  createDemoRoom({
    roomNumber: '203',
    floor: 2,
    status: 'vacant',
    priceMonthly: 1_800_000,
  }),
];

export const OwnerBoardPreview: React.FC = () => (
  <figure className="owner-preview">
    <figcaption className="owner-preview__caption">
      Papan okupansi kamar: tujuh kamar di dua lantai dengan status lunas, jatuh tempo, menunggak,
      kosong, dan booking.
    </figcaption>
    <div className="owner-preview__window" aria-hidden="true" inert>
      <div className="owner-preview__scale">
        <RoomOccupancyBoard
          kosName="Kos Melati Kemanggisan"
          rooms={DEMO_ROOMS}
          onOpenWhatsApp={ignoreAction}
          onMarkPaid={ignoreAction}
          onEndTenancy={ignoreAction}
        />
      </div>
    </div>
  </figure>
);
