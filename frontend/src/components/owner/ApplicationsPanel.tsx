import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronRight, X } from 'lucide-react';
import React, { useState } from 'react';

import { messageForError } from '../../lib/errors';
import { useTRPC } from '../../lib/trpc';
import { useAppStore } from '../../store/AppContext';
import { Button } from '../ui/Button';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { Notice } from '../ui/Notice';
import { Skeleton } from '../ui/Skeleton';
import { RejectApplicationDialog } from './RejectApplicationDialog';
import { TenantProfileModal } from './TenantProfileModal';

const formatDate = (date: string) =>
  new Date(`${date}T00:00:00+07:00`).toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Jakarta',
  });

const VIA_LABEL = {
  EMAIL: 'email kampus',
  MICROSOFT: 'akun Microsoft kampus',
  GOOGLE: 'akun Google kampus',
  KTM: 'KTM',
  SHEERID: 'verifikasi kampus',
} as const;

const detail = (application: {
  program: string | null;
  semester: number | null;
  occupation: string | null;
}) => {
  const parts = [
    application.program,
    application.semester ? `Semester ${application.semester}` : null,
  ].filter(Boolean);

  return parts.length ? parts.join(' · ') : (application.occupation ?? '');
};

export const ApplicationsPanel: React.FC<{ kosId: string }> = ({ kosId }) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { addToast } = useAppStore();
  const applications = useQuery(trpc.application.ownerList.queryOptions({ kosId }));
  const decide = useMutation(
    trpc.application.decide.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries({
          queryKey: trpc.application.ownerList.queryKey({ kosId }),
        });
        void queryClient.invalidateQueries({ queryKey: trpc.owner.board.queryKey({ kosId }) });
        void queryClient.invalidateQueries({ queryKey: trpc.owner.myKos.queryKey() });
        void queryClient.invalidateQueries({ queryKey: trpc.kos.detail.queryKey() });
      },
    }),
  );

  const [profileFor, setProfileFor] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<{
    applicationId: string;
    decision: 'APPROVE' | 'REJECT';
  } | null>(null);
  const [rejectError, setRejectError] = useState<string | null>(null);

  const act = (applicationId: string, decision: 'APPROVE' | 'REJECT') => {
    setRejectError(null);
    setConfirming({ applicationId, decision });
  };

  const count = applications.data?.length ?? 0;
  const target = confirming
    ? applications.data?.find((application) => application.id === confirming.applicationId)
    : undefined;
  const othersForRoom = target
    ? (applications.data ?? []).filter(
        (application) => application.id !== target.id && application.room.id === target.room.id,
      ).length
    : 0;

  const returnFocus = (key: string, decided: boolean) => {
    setTimeout(() => {
      const trigger = decided
        ? null
        : document.querySelector<HTMLElement>(`[data-app-action="${key}"]`);
      const fallback =
        document.getElementById('owner-applications-title') ?? document.getElementById('main');
      const element = trigger ?? fallback;

      if (element && !element.hasAttribute('tabindex') && !(element instanceof HTMLButtonElement)) {
        element.setAttribute('tabindex', '-1');
      }

      element?.focus();
    }, 0);
  };

  const closeConfirm = () => {
    if (confirming) {
      returnFocus(`${confirming.applicationId}:${confirming.decision}`, false);
    }

    setConfirming(null);
  };

  if (applications.isSuccess && count === 0) {
    return null;
  }

  return (
    <section aria-labelledby="owner-applications-title" className="od-section">
      {confirming && target && confirming.decision === 'REJECT' && (
        <RejectApplicationDialog
          summary={
            <>
              <strong>{target.applicant.name}</strong>, Kamar {target.room.roomNumber}{' '}
              ({target.room.type}), mulai {formatDate(target.startDate)} selama{' '}
              {target.durationMonths} bulan.
              <br />
              Pengajuan ini akan ditolak dan tidak menahan kamar.
            </>
          }
          busy={decide.isPending}
          error={rejectError}
          onCancel={closeConfirm}
          onSubmit={({ reason, note }) => {
            const { applicationId } = confirming;
            const name = target.applicant.name;
            setRejectError(null);
            decide.mutate(
              { kosId, applicationId, decision: 'REJECT', reason, note },
              {
                onSuccess: () => {
                  addToast(`Pengajuan ${name} ditolak.`, 'success');
                  setConfirming(null);
                  returnFocus(`${applicationId}:REJECT`, true);
                },
                onError: (error) => setRejectError(messageForError(error)),
              },
            );
          }}
        />
      )}
      {confirming && target && confirming.decision === 'APPROVE' && (
        <ConfirmDialog
          title="Terima pengajuan?"
          message={
            <>
              <strong>{target.applicant.name}</strong>, Kamar {target.room.roomNumber}{' '}
              ({target.room.type}), mulai {formatDate(target.startDate)} selama{' '}
              {target.durationMonths} bulan.
              <br />
              {`Kamar akan ditahan 24 jam untuk pembayaran ${target.applicant.name}.`}
              {othersForRoom > 0 && (
                <>
                  <br />
                  <strong>
                    {othersForRoom} pengajuan lain untuk kamar ini akan otomatis ditolak.
                  </strong>
                </>
              )}
            </>
          }
          confirmLabel="Terima Pengajuan"
          onCancel={closeConfirm}
          onConfirm={() => {
            const { applicationId } = confirming;
            const decision = 'APPROVE' as const;
            const name = target.applicant.name;
            decide.mutate(
              { kosId, applicationId, decision },
              {
                onSuccess: () =>
                  addToast(`Pengajuan ${name} diterima. Kamar ditahan 24 jam.`, 'success'),
                onError: (error) => addToast(messageForError(error), 'error'),
              },
            );
            setConfirming(null);
            returnFocus(`${applicationId}:${decision}`, true);
          }}
        />
      )}
      {profileFor && (
        <TenantProfileModal
          target={{ kosId, applicationId: profileFor }}
          onClose={() => setProfileFor(null)}
        />
      )}
      <h2 id="owner-applications-title" className="od-section__title">
        Pengajuan sewa
        {count > 0 && <span className="od-count">{count}</span>}
      </h2>
      {applications.isPending && (
        <div className="od-skel-list" role="status" aria-label="Memuat pengajuan sewa">
          {[0, 1].map((index) => (
            <div key={index} className="od-skel-row">
              <Skeleton width="70%" height="1rem" />
              <Skeleton width="50%" height="1rem" />
              <Skeleton width="60%" height="1rem" />
            </div>
          ))}
        </div>
      )}
      {applications.isError && <Notice tone="error">Gagal memuat pengajuan sewa.</Notice>}
      {applications.isSuccess && count > 0 && (
        <ul className="od-list">
          {applications.data.map((application) => {
            const campusName = application.student.campus ?? '-';
            const verifiedVia = application.student.via
              ? ` · ${VIA_LABEL[application.student.via]}`
              : '';
            const studentStatus = application.student.verified
              ? `Mahasiswa terverifikasi · ${campusName}${verifiedVia}`
              : 'Belum terverifikasi';
            const applicationDetail = detail(application);
            const detailTitle = [applicationDetail, application.note].filter(Boolean).join(' · ');
            const noteSuffix = applicationDetail ? ' · ' : '';

            return (
              <li key={application.id} data-testid="owner-application" className="od-row">
                <div className="od-row__main">
                  <button
                    type="button"
                    className="od-person"
                    aria-label={`Lihat profil ${application.applicant.name}`}
                    onClick={() => setProfileFor(application.id)}
                  >
                    {application.applicant.name}
                    <ChevronRight size={14} aria-hidden="true" />
                  </button>
                  <span className="od-row__sub">
                    Kamar {application.room.roomNumber} · {application.room.type}
                    {application.applicant.campus ? ` · ${application.applicant.campus}` : ''}
                  </span>
                </div>
                <div className="od-row__main">
                  <span>
                    Mulai {formatDate(application.startDate)} · {application.durationMonths} bulan
                  </span>
                  <span className="od-row__sub">{studentStatus}</span>
                  <span className="od-row__sub od-row__oneline" title={detailTitle}>
                    {applicationDetail}
                    {application.note ? `${noteSuffix}"${application.note}"` : ''}
                  </span>
                </div>
                <div className="od-row__actions">
                  <Button
                    variant="outline"
                    size="sm"
                    icon={<X size={14} />}
                    disabled={decide.isPending}
                    data-app-action={`${application.id}:REJECT`}
                    onClick={() => act(application.id, 'REJECT')}
                  >
                    Tolak
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    icon={<Check size={14} />}
                    disabled={decide.isPending}
                    data-app-action={`${application.id}:APPROVE`}
                    onClick={() => act(application.id, 'APPROVE')}
                  >
                    Terima
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
};
