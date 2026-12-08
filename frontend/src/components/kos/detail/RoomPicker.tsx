import { Users } from 'lucide-react';
import React from 'react';

import { formatRupiah } from '../../../lib/format';
import { Room } from '../../../types';

interface RoomPickerProps {
  rooms: Room[];
  selectedRoom: Room;
  onSelectRoom: (room: Room) => void;
  onSelectFullType?: (roomType: string) => void;
  queued?: { roomType: string | null } | null;
}

const MIN_SHARED_OCCUPANTS = 2;

export const RoomPicker: React.FC<RoomPickerProps> = ({
  rooms,
  selectedRoom,
  onSelectRoom,
  onSelectFullType,
  queued,
}) => {
  const groupedRooms = rooms.reduce<Record<string, Room[]>>((groups, room) => {
    if (!groups[room.roomType]) {
      groups[room.roomType] = [];
    }

    groups[room.roomType].push(room);

    return groups;
  }, {});
  const groupEntries = Object.entries(groupedRooms);
  const headingId = React.useId();

  return (
    <section className="room-picker" aria-labelledby={headingId}>
      <div className="room-picker__heading">
        <h2 id={headingId} className="section-title">Pilihan tipe kamar & ketersediaan</h2>
        <span>{groupEntries.length} tipe kamar</span>
      </div>
      <div className="room-picker__grid">
        {groupEntries.map(([roomType, groupRooms]) => {
          const availableRooms = groupRooms.filter(
            (room) => room.status === 'vacant' && !room.reservedForWaitlist,
          );
          const vacantRooms = availableRooms.sort(
            (first, second) =>
              Number(Boolean(second.offeredToMe)) - Number(Boolean(first.offeredToMe)),
          );
          const displayRoom = vacantRooms[0] ?? groupRooms[0];
          const reservedCount = groupRooms.filter((room) => room.reservedForWaitlist).length;
          const vacantCount = vacantRooms.length;
          const isAvailable = vacantCount > 0;
          const isSelected = isAvailable && selectedRoom.roomType === roomType;
          const isMatchingQueue =
            Boolean(queued) && (queued?.roomType === null || queued?.roomType === roomType);
          const isAlreadyQueued = !isAvailable && isMatchingQueue;
          const isSharedRoom = (displayRoom.maxOccupants ?? 1) >= MIN_SHARED_OCCUPANTS;
          const optionClassName = [
            'room-picker__option',
            isSelected ? 'is-selected' : '',
            !isAvailable ? 'is-full' : '',
          ]
            .filter(Boolean)
            .join(' ');

          return (
            <button
              key={roomType}
              type="button"
              className={optionClassName}
              aria-pressed={isAvailable ? isSelected : undefined}
              disabled={!isAvailable && (!onSelectFullType || isAlreadyQueued)}
              onClick={() => {
                if (isAvailable) {
                  onSelectRoom(vacantRooms[0]);
                } else if (!isAlreadyQueued) {
                  onSelectFullType?.(roomType);
                }
              }}
            >
              <span className="room-picker__main">
                <span className="room-picker__title">
                  <span>{roomType}</span>
                  {isSharedRoom && (
                    <span
                      className="room-picker__capacity"
                      title={`Muat ${displayRoom.maxOccupants} orang`}
                    >
                      <Users size={14} strokeWidth={2.25} aria-hidden="true" />
                      <span aria-hidden="true">{displayRoom.maxOccupants}</span>
                      <span className="sr-only">Muat {displayRoom.maxOccupants} orang</span>
                    </span>
                  )}
                </span>
                <span className="room-picker__availability">
                  <span>
                    {vacantCount} dari {groupRooms.length}
                  </span>{' '}
                  kamar tersedia
                </span>
                <span className="room-picker__details">
                  <span>Ukuran: {displayRoom.size}</span>
                  <span>Kasur: {displayRoom.bedType}</span>
                </span>
                {reservedCount > 0 && (
                  <span className="room-picker__reserved">
                    Dipesan antrean{reservedCount > 1 ? ` (${reservedCount})` : ''}
                  </span>
                )}
              </span>
              <span className="room-picker__footer">
                <span className="room-picker__price">
                  {formatRupiah(displayRoom.priceMonthly)} <span>per kamar /bln</span>
                </span>
                {isSharedRoom && displayRoom.pricePerPersonMonthly != null && (
                  <span className="room-picker__reserved" style={{ color: 'var(--text-muted)' }}>
                    {formatRupiah(displayRoom.pricePerPersonMonthly)} per orang
                  </span>
                )}
                {isAlreadyQueued ? (
                  <span className="room-picker__reserved" style={{ color: 'var(--text-muted)' }}>
                    Anda sudah di daftar tunggu
                  </span>
                ) : (
                  !isAvailable &&
                  onSelectFullType && (
                    <span className="room-picker__waitlist">Ikut daftar tunggu</span>
                  )
                )}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
};
