import { useQuery } from '@tanstack/react-query';
import React from 'react';

import { useTRPC } from '../../lib/trpc';

const KIND: Record<string, string> = {
  REMINDER_H7: 'Pengingat 7 hari',
  REMINDER_H3: 'Pengingat 3 hari',
  REMINDER_H1: 'Pengingat 1 hari',
  EMERGENCY_CONTACT: 'Kontak darurat',
};
const CHANNEL: Record<string, string> = { EMAIL: 'Email', WHATSAPP: 'WhatsApp' };

const formatReminderTime = (isoDate: string) =>
  new Date(isoDate).toLocaleString('id-ID', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Jakarta',
  });

export const RemindersLog: React.FC<{ kosId: string }> = ({ kosId }) => {
  const trpc = useTRPC();
  const notificationsQuery = useQuery(trpc.owner.tenant.notifications.queryOptions({ kosId }));
  const rows = notificationsQuery.data ?? [];

  if (rows.length === 0) {
    return null;
  }

  return (
    <section aria-labelledby="reminders-title" className="od-section">
      <h2 id="reminders-title" className="od-section__title">
        Pengingat yang dikirim <span className="od-count">{rows.length}</span>
      </h2>
      <details className="od-history" data-testid="reminders-log">
        <summary>Lihat riwayat pengingat</summary>
        <ul className="od-list">
          {rows.map((reminder) => {
            const kindLabel = KIND[reminder.kind] ?? reminder.kind;
            const channelLabel = CHANNEL[reminder.channel] ?? reminder.channel;
            const recipientSuffix =
              reminder.recipient === 'KONTAK_DARURAT' ? ' ke kontak darurat' : '';
            const statusClassName =
              reminder.status === 'SENT' ? 'od-row__sub' : 'od-row__late';
            const statusLabel = reminder.status === 'SENT' ? 'Terkirim' : 'Gagal';

            return (
              <li key={reminder.id} className="od-row">
                <div className="od-row__main">
                  <span className="od-row__title">
                    Kamar {reminder.roomNumber}, {reminder.tenantName}
                  </span>
                  <span className="od-row__sub">
                    {kindLabel} lewat {channelLabel}
                    {recipientSuffix}
                  </span>
                </div>
                <div className="od-row__due">
                  <span>{formatReminderTime(reminder.at)}</span>
                </div>
                <div className="od-row__actions">
                  <span className={statusClassName}>{statusLabel}</span>
                </div>
              </li>
            );
          })}
        </ul>
      </details>
    </section>
  );
};
