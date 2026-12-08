import { CheckCircle2, ChevronRight, FileText, MessageSquare, MoreHorizontal } from 'lucide-react';
import React, { useState } from 'react';
import { Link } from 'react-router-dom';

import type { BoardRoom } from '../../../../backend/src/trpc/router';
import { formatDueDate, formatRupiah } from '../../lib/ownerWorkspace';
import { RoomStatus } from '../../types';
import { Popover } from '../ui/Popover';

export const STATUS_META: Record<RoomStatus, { label: string; dot: string }> = {
  paid: { label: 'Lunas', dot: 'var(--status-paid)' },
  due: { label: 'Jatuh tempo', dot: 'var(--status-due)' },
  overdue: { label: 'Menunggak', dot: 'var(--status-overdue)' },
  vacant: { label: 'Kosong', dot: 'var(--status-vacant)' },
  booking: { label: 'Dipesan', dot: 'var(--status-booking)' },
};

const STATUS_ORDER: RoomStatus[] = ['paid', 'due', 'overdue', 'vacant', 'booking'];
const COLUMN_COUNT = 6;
const COLUMN_CLASSES = ['room', 'price', 'tenant', 'due', 'status', 'actions'];

interface RoomOccupancyBoardProps {
  kosName: string;
  rooms: BoardRoom[];
  busyRoomId?: string | null;
  onOpenWhatsApp: (room: BoardRoom) => void;
  onMarkPaid: (room: BoardRoom) => void;
  onEndTenancy: (room: BoardRoom) => void;
  onOpenProfile?: (tenancyId: string) => void;
  filterStatus?: RoomStatus | 'all';
  onFilterStatusChange?: (status: RoomStatus | 'all') => void;
}

const PAYMENT_LABEL: Record<string, string | null> = {
  AWAITING_ONLINE: 'Penyewa sedang membayar online',
  VERIFIED: 'Pembayaran terverifikasi',
  MANUAL: 'Dicatat manual',
  REFUND_PENDING: 'Dana penyewa sedang dikembalikan',
  REFUNDED: 'Dana penyewa telah dikembalikan',
  NEEDS_REVIEW: 'Pengembalian dana gagal, perlu ditinjau',
  NONE: null,
};

export const RoomOccupancyBoard: React.FC<RoomOccupancyBoardProps> = ({
  kosName,
  rooms,
  busyRoomId,
  onOpenWhatsApp,
  onMarkPaid,
  onEndTenancy,
  onOpenProfile,
  filterStatus: controlledStatus,
  onFilterStatusChange,
}) => {
  const [internalStatus, setInternalStatus] = useState<RoomStatus | 'all'>('all');
  const [selectedFloor, setSelectedFloor] = useState<number | 'all'>('all');

  const filterStatus = controlledStatus ?? internalStatus;
  const setFilterStatus = onFilterStatusChange ?? setInternalStatus;

  const uniqueFloors = Array.from(new Set(rooms.map((room) => room.floor)));
  const floors = uniqueFloors.sort((first, second) => first - second);

  const filteredRooms = rooms.filter((room) => {
    const matchesStatus = filterStatus === 'all' || room.status === filterStatus;
    const matchesFloor = selectedFloor === 'all' || room.floor === selectedFloor;
    return matchesStatus && matchesFloor;
  });

  const activeFloorSet = new Set(filteredRooms.map((room) => room.floor));
  const visibleFloors = floors.filter((floorNumber) => activeFloorSet.has(floorNumber));

  const countRoomsForStatus = (status: RoomStatus | 'all') =>
    status === 'all' ? rooms.length : rooms.filter((room) => room.status === status).length;

  const statusFilters: { id: RoomStatus | 'all'; label: string }[] = [
    { id: 'all', label: 'Semua' },
    ...STATUS_ORDER.map((status) => ({ id: status, label: STATUS_META[status].label })),
  ];

  const countStyle: React.CSSProperties = {
    color: 'hsl(215, 19%, 36%)',
    fontVariantNumeric: 'tabular-nums',
    fontWeight: 600,
  };

  const getStatusClass = (status: RoomStatus) =>
    status === 'vacant' ? 'kobo-status kobo-status--hollow' : 'kobo-status';

  const iconButtonClass = 'kobo-icon-btn kobo-icon-btn--sm kobo-icon-btn--ghost';

  const renderPrimaryAction = (room: BoardRoom) => {
    const isBusy = busyRoomId === room.id;
    const isAwaitingOnline = room.payment?.state === 'AWAITING_ONLINE';
    const bookingTitle = isAwaitingOnline
      ? 'Penyewa sedang membayar online. Tunggu sesi pembayaran berakhir.'
      : 'Tandai Lunas dan aktifkan sewa';

    switch (room.status) {
      case 'overdue':
      case 'due':
        return (
          <button
            type="button"
            className={iconButtonClass}
            aria-label={`Kirim tagihan WhatsApp Kamar ${room.roomNumber}`}
            title="Kirim tagihan WhatsApp"
            onClick={() => onOpenWhatsApp(room)}
          >
            <MessageSquare size={15} />
          </button>
        );
      case 'paid':
        return room.lastReceipt ? (
          <Link
            to={`/kuitansi/${room.lastReceipt.receiptNumber}`}
            className={iconButtonClass}
            aria-label={`Lihat kuitansi Kamar ${room.roomNumber}`}
            title="Kuitansi"
          >
            <FileText size={15} />
          </Link>
        ) : null;
      case 'booking':
        return room.invoice ? (
          <button
            type="button"
            className={iconButtonClass}
            disabled={isBusy || isAwaitingOnline}
            aria-label={`Tandai Lunas Kamar ${room.roomNumber}`}
            title={bookingTitle}
            onClick={() => onMarkPaid(room)}
          >
            <CheckCircle2 size={15} />
          </button>
        ) : null;
      default:
        return null;
    }
  };

  const boardMinHeight = `${5 + Math.min(rooms.length, 6) * 4}rem`;

  return (
    <section
      aria-labelledby="room-board-title"
      className="od-board os-card"
      style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '1rem',
        }}
      >
        <div>
          <h2 id="room-board-title" className="od-section__title" style={{ margin: 0 }}>
            Status Kamar <span className="od-count">{rooms.length}</span>
          </h2>
        </div>

        <div
          className="od-board__filters"
          style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}
        >
          {floors.length > 1 && (
            <div className="kobo-segmented" role="group" aria-label="Filter lantai">
              <button
                type="button"
                aria-pressed={selectedFloor === 'all'}
                onClick={() => setSelectedFloor('all')}
              >
                Semua Lantai
              </button>
              {floors.map((floorNumber) => (
                <button
                  key={floorNumber}
                  type="button"
                  aria-pressed={selectedFloor === floorNumber}
                  onClick={() => setSelectedFloor(floorNumber)}
                >
                  Lt. {floorNumber}
                </button>
              ))}
            </div>
          )}

          <div
            className="kobo-segmented"
            role="group"
            aria-label="Filter status kamar"
            style={{ flexWrap: 'wrap' }}
          >
            {statusFilters.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={filterStatus === item.id}
                onClick={() => setFilterStatus(item.id)}
              >
                {item.label}
                <span style={countStyle}>{countRoomsForStatus(item.id)}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      <div
        className="kobo-table-wrap"
        style={{ ['--od-board-min' as string]: boardMinHeight }}
      >
        <table className="kobo-table kobo-table--stack" role="table">
          <colgroup>
            {COLUMN_CLASSES.map((columnClass) => (
              <col key={columnClass} className={`od-col-${columnClass}`} />
            ))}
          </colgroup>
          <caption className="od-sr">
            Daftar kamar {kosName} per lantai beserta penghuni, jatuh tempo, dan status pembayaran.
          </caption>
          <thead role="rowgroup">
            <tr role="row">
              <th role="columnheader" scope="col">Kamar</th>
              <th role="columnheader" scope="col" className="kobo-table__right">Harga</th>
              <th role="columnheader" scope="col">Penghuni</th>
              <th role="columnheader" scope="col">Jatuh tempo</th>
              <th role="columnheader" scope="col">Status</th>
              <th role="columnheader" scope="col" className="kobo-table__right">Aksi</th>
            </tr>
          </thead>
          <tbody role="rowgroup">
            {filteredRooms.length === 0 && (
              <tr role="row">
                <td role="cell" colSpan={COLUMN_COUNT} className="kobo-table__empty">
                  Tidak ada kamar yang cocok dengan filter ini.
                </td>
              </tr>
            )}

            {visibleFloors.map((floor) => {
              const floorRooms = filteredRooms.filter((room) => room.floor === floor);

              return (
                <React.Fragment key={floor}>
                  {visibleFloors.length > 1 && (
                    <tr role="row" className="kobo-table__group od-floor">
                      <th role="rowheader" colSpan={COLUMN_COUNT} scope="colgroup">
                        Lantai {floor}
                        <span className="od-floor__count">{floorRooms.length} kamar</span>
                      </th>
                    </tr>
                  )}
                  {floorRooms.map((room) => {
                    const isVacant = room.status === 'vacant';
                    const daysOverdue = room.daysOverdue;
                    const tenancyId = room.tenancyId;
                    const isAwaitingOnline = room.payment?.state === 'AWAITING_ONLINE';
                    const paymentLabel = PAYMENT_LABEL[room.payment?.state ?? 'NONE'];
                    const markPaidMenuLabel = isAwaitingOnline
                      ? 'Tandai Lunas (penyewa sedang membayar online)'
                      : 'Tandai Lunas';
                    const endActionLabel =
                      room.status === 'booking' ? 'Batalkan Pesanan' : 'Akhiri Sewa';

                    return (
                      <tr role="row" key={room.id}>
                        <td role="cell" data-cell="room">
                          <div
                            className="kobo-table__strong od-trunc"
                            title={`Kamar ${room.roomNumber}`}
                          >
                            Kamar {room.roomNumber}
                          </div>
                          <div
                            className="kobo-table__muted od-trunc"
                            style={{ fontSize: 'var(--step--2)' }}
                          >
                            {room.type} · {room.size}
                          </div>
                        </td>
                        <td
                          role="cell"
                          data-cell="price"
                          className="kobo-table__num kobo-table__right"
                        >
                          {formatRupiah(room.priceMonthly)}
                        </td>
                        <td role="cell" data-cell="tenant">
                          {isVacant ? (
                            <span className="kobo-table__muted" aria-label="Belum ada penghuni">
                              &mdash;
                            </span>
                          ) : (
                            <>
                              {tenancyId && onOpenProfile ? (
                                <button
                                  type="button"
                                  className="od-person"
                                  title={room.tenant?.name}
                                  aria-label={`Lihat profil penyewa Kamar ${room.roomNumber}`}
                                  onClick={() => onOpenProfile(tenancyId)}
                                >
                                  <span className="od-trunc">
                                    {room.tenant?.name || 'Penghuni aktif'}
                                  </span>
                                  <ChevronRight
                                    size={13}
                                    aria-hidden="true"
                                    style={{ flex: 'none' }}
                                  />
                                </button>
                              ) : (
                                <div
                                  className="kobo-table__strong od-trunc"
                                  title={room.tenant?.name}
                                >
                                  {room.tenant?.name || 'Penghuni aktif'}
                                </div>
                              )}
                              {room.tenant?.campus && (
                                <div
                                  className="kobo-table__muted od-trunc"
                                  style={{ fontSize: 'var(--step--2)' }}
                                  title={room.tenant.campus}
                                >
                                  {room.tenant.campus}
                                </div>
                              )}
                            </>
                          )}
                        </td>
                        <td role="cell" data-cell="due">
                          {isVacant ? (
                            <span className="kobo-table__muted" aria-label="Tidak ada jatuh tempo">
                              &mdash;
                            </span>
                          ) : (
                            <>
                              <span className="kobo-table__num">
                                {formatDueDate(room.invoice?.dueDate)}
                              </span>
                              {daysOverdue > 0 && (
                                <div
                                  style={{
                                    color: 'var(--status-overdue-text)',
                                    fontSize: 'var(--step--2)',
                                    fontWeight: 700,
                                  }}
                                >
                                  Terlambat {daysOverdue} hari
                                </div>
                              )}
                            </>
                          )}
                        </td>
                        <td role="cell" data-cell="status">
                          <span
                            className={getStatusClass(room.status)}
                            style={{ ['--dot' as string]: STATUS_META[room.status].dot }}
                          >
                            <span className="kobo-status__dot" aria-hidden="true" />
                            {STATUS_META[room.status].label}
                          </span>
                          {paymentLabel && (
                            <div
                              className="kobo-table__muted"
                              style={{ fontSize: 'var(--step--2)', marginTop: '0.2rem' }}
                              data-testid="payment-label"
                            >
                              {paymentLabel}
                            </div>
                          )}
                        </td>
                        <td role="cell" data-cell="actions">
                          <div className="kobo-table__actions">
                            {renderPrimaryAction(room)}
                            {!isVacant && (
                              <Popover
                                role="menu"
                                label={`Aksi Kamar ${room.roomNumber}`}
                                panelClassName="kobo-menu"
                                trigger={(triggerProps) => (
                                  <button
                                    {...triggerProps}
                                    type="button"
                                    className={iconButtonClass}
                                    aria-label={`Aksi lainnya Kamar ${room.roomNumber}`}
                                    title="Aksi lainnya"
                                  >
                                    <MoreHorizontal size={15} />
                                  </button>
                                )}
                              >
                                {({ close }) => (
                                  <>
                                    {tenancyId && onOpenProfile && (
                                      <button
                                        type="button"
                                        role="menuitem"
                                        onClick={() => {
                                          onOpenProfile(tenancyId);
                                          close();
                                        }}
                                      >
                                        Lihat profil penyewa
                                      </button>
                                    )}
                                    {room.invoice && (
                                      <button
                                        type="button"
                                        role="menuitem"
                                        disabled={busyRoomId === room.id || isAwaitingOnline}
                                        onClick={() => {
                                          onMarkPaid(room);
                                          close();
                                        }}
                                      >
                                        {markPaidMenuLabel}
                                      </button>
                                    )}
                                    {(room.status === 'due' || room.status === 'overdue') && (
                                      <button
                                        type="button"
                                        role="menuitem"
                                        onClick={() => {
                                          onOpenWhatsApp(room);
                                          close();
                                        }}
                                      >
                                        Kirim Tagihan WhatsApp
                                      </button>
                                    )}
                                    {room.lastReceipt && (
                                      <Link
                                        to={`/kuitansi/${room.lastReceipt.receiptNumber}`}
                                        role="menuitem"
                                        className="kobo-menu__link"
                                        onClick={close}
                                      >
                                        Lihat Kuitansi
                                      </Link>
                                    )}
                                    <div className="kobo-menu__sep" role="separator" />
                                    <button
                                      type="button"
                                      role="menuitem"
                                      disabled={busyRoomId === room.id}
                                      style={{ color: 'var(--status-overdue-text)' }}
                                      onClick={() => {
                                        onEndTenancy(room);
                                        close();
                                      }}
                                    >
                                      {endActionLabel}
                                    </button>
                                  </>
                                )}
                              </Popover>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
};
