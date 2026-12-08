import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import React, { useState } from 'react';

import { messageForError } from '../../lib/errors';
import { useTRPC } from '../../lib/trpc';
import { roomTypeLabel, useOwnerWaitlist, WAITLIST_STATUS_LABEL } from '../../lib/waitlist';
import { useAppStore } from '../../store/AppContext';
import { formatLongDate } from '../../utils/kosDetail';
import { Button } from '../ui/Button';
import { Notice } from '../ui/Notice';

import '../../styles/owner-kos.css';

const DOT = {
  WAITING: 'var(--status-booking)',
  OFFERED: 'var(--status-due)',
  FULFILLED: 'var(--status-paid)',
  EXPIRED: 'var(--status-vacant)',
  DECLINED: 'var(--status-vacant)',
  LEFT: 'var(--status-vacant)',
  REMOVED: 'var(--status-vacant)',
} as const;

export const WaitlistPanel: React.FC<{ kosId: string; kosName: string }> = ({ kosId, kosName }) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { addToast } = useAppStore();
  const list = useOwnerWaitlist(kosId);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const remove = useMutation(
    trpc.owner.waitlist.remove.mutationOptions({
      onSuccess: () => {
        setConfirmId(null);
        void queryClient.invalidateQueries({
          queryKey: trpc.owner.waitlistEntries.queryKey({ kosId }),
        });
        void queryClient.invalidateQueries({ queryKey: trpc.owner.board.pathKey() });
        void queryClient.invalidateQueries({ queryKey: trpc.kos.pathKey() });
        addToast('Pengantre dihapus dari daftar tunggu.', 'success');
      },
    }),
  );
  const rows = list.data ?? [];
  const live = rows.filter((entry) => entry.status === 'WAITING' || entry.status === 'OFFERED');

  if (list.isSuccess && rows.length === 0 && !remove.isError) {
    return null;
  }

  return (
    <section className="owner-kos os-card">
      <div className="os-card__head">
        <h2 className="os-card__title">
          Daftar tunggu <span>{live.length} pengantre</span>
        </h2>
      </div>
      {list.isError && <Notice tone="error">Gagal memuat daftar tunggu.</Notice>}
      {remove.isError && <Notice tone="error">{messageForError(remove.error)}</Notice>}
      {rows.length > 0 && (
        <div className="kobo-table-wrap">
          <table className="kobo-table kobo-table--labels" role="table">
            <caption className="owner-kos__sr">Daftar tunggu {kosName}</caption>
            <thead role="rowgroup">
              <tr role="row">
                <th role="columnheader" scope="col">Antrean</th>
                <th role="columnheader" scope="col">Pengantre</th>
                <th role="columnheader" scope="col">Tipe</th>
                <th role="columnheader" scope="col">Bergabung</th>
                <th role="columnheader" scope="col">Status</th>
                <th role="columnheader" scope="col" className="kobo-table__right">Aksi</th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {rows.map((entry) => {
                const isLive = entry.status === 'WAITING' || entry.status === 'OFFERED';

                return (
                  <tr role="row" key={entry.id} data-testid="owner-waitlist-row">
                    <td
                      role="cell"
                      data-label="Antrean"
                      className="kobo-table__strong kobo-table__num"
                    >
                      {entry.position !== null ? `#${entry.position}` : '-'}
                    </td>
                    <td role="cell" data-label="Pengantre">
                      <span className="kobo-table__strong">{entry.user.name}</span>
                      {entry.user.campus ? (
                        <span className="kobo-table__muted">, {entry.user.campus}</span>
                      ) : null}
                      {entry.user.campusVerified && (
                        <span
                          title="Mahasiswa terverifikasi"
                          style={{
                            display: 'inline-flex',
                            verticalAlign: 'middle',
                            marginLeft: '0.3rem',
                            color: 'var(--primary)',
                          }}
                        >
                          <ShieldCheck size={14} aria-label="Mahasiswa terverifikasi" />
                        </span>
                      )}
                    </td>
                    <td role="cell" data-label="Tipe">
                      {roomTypeLabel(entry.roomType)}
                    </td>
                    <td role="cell" data-label="Bergabung" className="kobo-table__muted">
                      {formatLongDate(entry.createdAt)}
                    </td>
                    <td role="cell" data-label="Status">
                      <span
                        className="kobo-status"
                        style={{ ['--dot' as string]: DOT[entry.status] }}
                      >
                        <span className="kobo-status__dot" aria-hidden="true" />
                        {WAITLIST_STATUS_LABEL[entry.status]}
                        {entry.offer ? `, Kamar ${entry.offer.roomNumber}` : ''}
                      </span>
                    </td>
                    <td role="cell">
                      <div className="kobo-table__actions" style={{ opacity: 1 }}>
                        {isLive && confirmId === entry.id ? (
                          <>
                            <Button
                              variant="outline"
                              size="sm"
                              style={{ minHeight: 40 }}
                              onClick={() => setConfirmId(null)}
                            >
                              Batal
                            </Button>
                            <Button
                              variant="danger"
                              size="sm"
                              style={{ minHeight: 40 }}
                              aria-label={`Hapus ${entry.user.name} dari daftar tunggu`}
                              isLoading={remove.isPending}
                              onClick={() => remove.mutate({ kosId, entryId: entry.id })}
                            >
                              Hapus
                            </Button>
                          </>
                        ) : (
                          isLive && (
                            <Button
                              variant="ghost"
                              size="sm"
                              style={{ minHeight: 40, color: 'var(--status-overdue-text)' }}
                              aria-label={`Hapus ${entry.user.name} dari daftar tunggu`}
                              onClick={() => setConfirmId(entry.id)}
                            >
                              Hapus
                            </Button>
                          )
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
