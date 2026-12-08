import { addDays, todayWIB } from '@kobo/shared/domain';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Calendar, CheckCircle2, Clock, Phone, ShieldCheck } from 'lucide-react';
import React, { useEffect, useId, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';

import { isStudentGateError, messageForError } from '../../lib/errors';
import { useSession } from '../../lib/session';
import { useTRPC } from '../../lib/trpc';
import { useAppStore } from '../../store/AppContext';
import { Kos } from '../../types';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { Modal } from '../ui/Modal';
import { Notice } from '../ui/Notice';
import { VerifyPrompt } from './VerifyPrompt';

const PHONE = /^\+?[0-9][0-9 ()-]{7,18}$/;
const VISIT_DAY_OFFSETS = [1, 2, 3, 4, 5];
const NOTES_MAX_LENGTH = 300;
const JAKARTA_TIME_ZONE = 'Asia/Jakarta';
const DAY_TAP_TRANSITION = [
  'background-color',
  'border-color',
  'color',
  'box-shadow',
  'transform',
  'opacity',
]
  .map((property) => `${property} var(--duration-fast) var(--ease-out-spring)`)
  .join(', ');

type TimeSlot = 'PAGI' | 'SIANG';

interface VisitDay {
  isoStr: string;
  dayName: string;
  dayNum: string;
  monthName: string;
}

const buildVisitDay = (today: string, offset: number): VisitDay => {
  const isoStr = addDays(today, offset);
  const date = new Date(`${isoStr}T00:00:00+07:00`);
  const format = (options: Intl.DateTimeFormatOptions) =>
    date.toLocaleDateString('id-ID', { ...options, timeZone: JAKARTA_TIME_ZONE });

  return {
    isoStr,
    dayName: format({ weekday: 'short' }),
    dayNum: format({ day: 'numeric' }),
    monthName: format({ month: 'short' }),
  };
};

interface TimeSlotButtonProps {
  slot: TimeSlot;
  selectedSlot: TimeSlot;
  title: string;
  range: string;
  onSelect: (slot: TimeSlot) => void;
}

const TimeSlotButton: React.FC<TimeSlotButtonProps> = ({
  slot,
  selectedSlot,
  title,
  range,
  onSelect,
}) => {
  const isSelected = selectedSlot === slot;

  return (
    <button
      type="button"
      aria-pressed={isSelected}
      onClick={() => onSelect(slot)}
      className="interactive-tap"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '0.75rem',
        padding: '0.75rem 1rem',
        borderRadius: 'var(--radius-md)',
        border: `1.5px solid ${isSelected ? 'var(--primary)' : 'var(--border-strong)'}`,
        backgroundColor: isSelected ? 'var(--primary-light)' : 'var(--bg-surface)',
        color: isSelected ? 'var(--primary)' : 'var(--text-main)',
        textAlign: 'left',
      }}
    >
      <Clock size={18} aria-hidden="true" />
      <div>
        <span style={{ fontSize: 'var(--step--1)', fontWeight: 700, display: 'block' }}>
          {title}
        </span>
        <span style={{ fontSize: 'var(--step--2)', color: 'var(--text-muted)' }}>{range}</span>
      </div>
    </button>
  );
};

const LEGEND_STYLE: React.CSSProperties = {
  fontSize: 'var(--step--1)',
  fontWeight: 600,
  padding: 0,
  marginBottom: '0.5rem',
};

const FIELDSET_STYLE: React.CSSProperties = { border: 0, padding: 0, margin: 0, minWidth: 0 };

interface VisitModalProps {
  isOpen: boolean;
  onClose: () => void;
  kos: Kos;
}

export const VisitModal: React.FC<VisitModalProps> = ({ isOpen, onClose, kos }) => {
  const { addToast, openAuthModal } = useAppStore();
  const { me } = useSession();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const notesId = useId();

  const availableDays = useMemo(() => {
    const today = todayWIB(new Date());

    return VISIT_DAY_OFFSETS.map((offset) => buildVisitDay(today, offset));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  const [selectedDate, setSelectedDate] = useState(availableDays[0].isoStr);
  const [timeSlot, setTimeSlot] = useState<TimeSlot>('SIANG');
  const [phoneInput, setPhoneInput] = useState<string | undefined>(undefined);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [gateError, setGateError] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    setSelectedDate(availableDays[0].isoStr);
    setTimeSlot('SIANG');
    setPhoneInput(undefined);
    setNotes('');
    setError(null);
    setGateError(false);
  }, [isOpen, availableDays]);

  const updateProfile = useMutation(trpc.auth.updateProfile.mutationOptions());
  const create = useMutation(trpc.visit.create.mutationOptions());
  const isSubmitting = create.isPending || updateProfile.isPending;
  const phone = phoneInput ?? me?.user.phone ?? '';

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();

    if (!me) {
      return;
    }

    setError(null);
    setGateError(false);

    const trimmedPhone = phone.trim();
    const phoneChanged = trimmedPhone !== (me.user.phone ?? '');

    if (phoneChanged && trimmedPhone && !PHONE.test(trimmedPhone)) {
      setError('Isi nomor WhatsApp dengan angka yang valid, misalnya 0812 3456 7890.');
      return;
    }

    try {
      await create.mutateAsync({
        kosId: kos.id,
        date: selectedDate,
        timeSlot,
        notes: notes.trim() || undefined,
      });
      void queryClient.invalidateQueries({ queryKey: trpc.visit.mine.queryKey() });

      if (phoneChanged) {
        try {
          await updateProfile.mutateAsync({
            name: me.user.name,
            phone: trimmedPhone || null,
            campus: me.user.campus,
          });
          void queryClient.invalidateQueries({ queryKey: trpc.auth.me.queryKey() });
        } catch {
          addToast(
            `Jadwal survey ke ${kos.name} berhasil dibuat, namun pembaruan nomor WhatsApp gagal disimpan.`,
            'info',
          );
          onClose();
          return;
        }
      }

      addToast(`Jadwal survey ke ${kos.name} berhasil dibuat!`, 'success');
      onClose();
    } catch (caught) {
      setError(messageForError(caught));
      setGateError(isStudentGateError(caught));
    }
  };

  const handleLoginClick = () => {
    onClose();
    openAuthModal();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <Calendar size={20} color="var(--primary)" />
          <span>Jadwalkan Survey Gratis</span>
        </div>
      }
      subtitle={`Kunjungi fisik kamar di ${kos.name} sebelum memutuskan sewa.`}
      maxWidth="md"
    >
      <form
        onSubmit={(event) => void handleSubmit(event)}
        style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}
      >
        <VerifyPrompt what="menjadwalkan survey" />
        <div
          style={{
            backgroundColor: 'var(--primary-light)',
            border: '1px solid hsla(158, 64%, 32%, 0.2)',
            borderRadius: 'var(--radius-md)',
            padding: '0.85rem 1rem',
            display: 'flex',
            alignItems: 'center',
            gap: '0.75rem',
            fontSize: 'var(--step--1)',
            color: 'var(--primary)',
            fontWeight: 600,
          }}
        >
          <ShieldCheck size={20} style={{ flexShrink: 0 }} />
          <span>
            100% Gratis Tanpa Biaya Tersembunyi. Anda tidak diwajibkan membayar uang muka (DP) apa
            pun untuk survey ini.
          </span>
        </div>

        <fieldset style={FIELDSET_STYLE}>
          <legend style={LEGEND_STYLE}>1. Pilih Tanggal Kunjungan:</legend>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: '0.5rem' }}>
            {availableDays.map((day) => {
              const isSelected = selectedDate === day.isoStr;

              return (
                <button
                  type="button"
                  key={day.isoStr}
                  aria-pressed={isSelected}
                  onClick={() => setSelectedDate(day.isoStr)}
                  className="interactive-tap"
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    padding: '0.65rem 0.25rem',
                    borderRadius: 'var(--radius-md)',
                    border: `1.5px solid ${isSelected ? 'var(--primary)' : 'var(--border-strong)'}`,
                    backgroundColor: isSelected ? 'var(--primary)' : 'var(--bg-surface)',
                    color: isSelected ? 'white' : 'var(--text-main)',
                    boxShadow: isSelected ? 'var(--shadow-md)' : 'none',
                    transition: DAY_TAP_TRANSITION,
                  }}
                >
                  <span style={{ fontSize: 'var(--step--2)', opacity: isSelected ? 0.9 : 0.6 }}>
                    {day.dayName}
                  </span>
                  <span style={{ fontSize: 'var(--step-1)', fontWeight: 800, margin: '0.1rem 0' }}>
                    {day.dayNum}
                  </span>
                  <span style={{ fontSize: 'var(--step--2)', opacity: isSelected ? 0.9 : 0.6 }}>
                    {day.monthName}
                  </span>
                </button>
              );
            })}
          </div>
        </fieldset>

        <fieldset style={FIELDSET_STYLE}>
          <legend style={LEGEND_STYLE}>2. Pilih Sesi Waktu Kunjungan:</legend>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
            <TimeSlotButton
              slot="PAGI"
              selectedSlot={timeSlot}
              title="Sesi Pagi"
              range="09.00 - 12.00 WIB"
              onSelect={setTimeSlot}
            />
            <TimeSlotButton
              slot="SIANG"
              selectedSlot={timeSlot}
              title="Sesi Siang/Sore"
              range="13.00 - 17.00 WIB"
              onSelect={setTimeSlot}
            />
          </div>
        </fieldset>

        {me ? (
          <Input
            label="Nomor WhatsApp"
            value={phone}
            onChange={(event) => setPhoneInput(event.target.value)}
            iconLeft={<Phone size={16} />}
            placeholder="0812xxxxxxxx"
            helperText={`Pemilik menghubungi Anda atas nama ${me.user.name}.`}
            required
          />
        ) : (
          <p style={{ fontSize: 'var(--step--1)', color: 'var(--text-muted)' }}>
            Masuk dulu agar pemilik tahu siapa yang akan berkunjung.
          </p>
        )}

        <div>
          <label
            htmlFor={notesId}
            style={{
              fontSize: 'var(--step--1)',
              fontWeight: 600,
              display: 'block',
              marginBottom: '0.35rem',
            }}
          >
            Catatan Khusus ke Pengelola Kos (Opsional):
          </label>
          <textarea
            id={notesId}
            rows={2}
            maxLength={NOTES_MAX_LENGTH}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            placeholder="Contoh: Mau cek colokan meja belajar atau bawa motor…"
            style={{
              width: '100%',
              padding: '0.625rem 0.875rem',
              borderRadius: 'var(--radius-md)',
              border: '1.5px solid var(--border-strong)',
              fontFamily: 'var(--font-sans)',
              fontSize: 'var(--step--1)',
              backgroundColor: 'var(--bg-surface)',
            }}
          />
        </div>

        {error && (
          <Notice tone="error">
            {error}
            {gateError && (
              <>
                {'  '}
                <Link to="/profile" style={{ color: 'var(--primary)', fontWeight: 700 }}>
                  Buka Profil
                </Link>
              </>
            )}
          </Notice>
        )}

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-end',
            gap: '0.75rem',
            marginTop: '0.5rem',
          }}
        >
          <Button type="button" variant="ghost" onClick={onClose}>
            Batal
          </Button>
          {me ? (
            <Button
              type="submit"
              variant="primary"
              isLoading={isSubmitting}
              icon={<CheckCircle2 size={16} />}
            >
              Konfirmasi Jadwal Survey Gratis
            </Button>
          ) : (
            <Button type="button" variant="primary" onClick={handleLoginClick}>
              Masuk
            </Button>
          )}
        </div>
      </form>
    </Modal>
  );
};
