import React, { useState } from 'react';

import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { Modal } from '../ui/Modal';
import { Notice } from '../ui/Notice';

type Method = 'CASH' | 'BANK_TRANSFER';

const MAX_NOTE_LENGTH = 500;
const REFERENCE_PATTERN = /^[A-Za-z0-9 ./_-]{3,64}$/;
const PAYMENT_METHODS: readonly [Method, string][] = [
  ['CASH', 'Tunai'],
  ['BANK_TRANSFER', 'Transfer bank'],
];

const formatRupiahAmount = (amount: number) => `Rp ${amount.toLocaleString('id-ID')}`;

interface ManualPaymentInput {
  method: Method;
  confirmedAmount: number;
  reference?: string;
  note?: string;
}

interface ManualPaymentModalProps {
  title: string;
  subtitle?: string;
  invoice: { id: string; amount: number };
  online?: boolean;
  busy: boolean;
  onClose: () => void;
  onSubmit: (input: ManualPaymentInput) => Promise<void>;
}

export const ManualPaymentModal: React.FC<ManualPaymentModalProps> = ({
  title,
  subtitle,
  invoice,
  online = false,
  busy,
  onClose,
  onSubmit,
}) => {
  const [method, setMethod] = useState<Method>('CASH');
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');

  const confirmed = Number(amount.replace(/\D/g, ''));
  const isAmountMatching = confirmed === invoice.amount;
  const isReferenceValid = method === 'CASH' || REFERENCE_PATTERN.test(reference.trim());
  const canSubmit =
    !busy && !online && isAmountMatching && isReferenceValid && note.length <= MAX_NOTE_LENGTH;
  const amountError =
    amount && !isAmountMatching ? 'Jumlah harus sama persis dengan tagihan.' : undefined;
  const referenceError =
    reference && !isReferenceValid
      ? 'Gunakan 3-64 karakter: huruf, angka, spasi, titik, garis miring, garis bawah, atau tanda hubung.'
      : undefined;

  return (
    <Modal isOpen onClose={onClose} title={title} subtitle={subtitle} maxWidth="sm">
      <form
        style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}
        onSubmit={(event) => {
          event.preventDefault();

          if (!canSubmit) {
            return;
          }

          void onSubmit({
            method,
            confirmedAmount: confirmed,
            reference: method === 'BANK_TRANSFER' ? reference.trim() : undefined,
            note: note.trim() || undefined,
          });
        }}
      >
        {online && (
          <Notice tone="error">
            Penyewa sedang membayar secara online. Tunggu sesi pembayaran berakhir sebelum mencatat
            manual.
          </Notice>
        )}

        <fieldset
          style={{
            border: 0,
            padding: 0,
            margin: 0,
            display: 'flex',
            gap: '1rem',
            flexWrap: 'wrap',
          }}
        >
          <legend style={{ fontSize: 'var(--step--1)', fontWeight: 600, marginBottom: '0.4rem' }}>
            Cara pembayaran
          </legend>
          {PAYMENT_METHODS.map(([value, label]) => (
            <label
              key={value}
              style={{
                display: 'flex',
                gap: '0.4rem',
                alignItems: 'center',
                fontSize: 'var(--step--1)',
              }}
            >
              <input
                type="radio"
                name="method"
                value={value}
                checked={method === value}
                onChange={() => setMethod(value)}
              />
              {label}
            </label>
          ))}
        </fieldset>

        <Input
          label={`Ketik jumlah yang diterima (${formatRupiahAmount(invoice.amount)})`}
          inputMode="numeric"
          value={amount}
          onChange={(event) => setAmount(event.target.value)}
          error={amountError}
        />
        {method === 'BANK_TRANSFER' && (
          <Input
            label="Nomor referensi transfer"
            value={reference}
            maxLength={64}
            onChange={(event) => setReference(event.target.value)}
            error={referenceError}
            helperText="Wajib untuk transfer bank."
          />
        )}
        <Input
          label="Catatan (opsional, hanya terlihat oleh Anda)"
          value={note}
          maxLength={MAX_NOTE_LENGTH}
          onChange={(event) => setNote(event.target.value)}
        />

        <div
          style={{
            display: 'flex',
            gap: '0.75rem',
            justifyContent: 'flex-end',
            flexWrap: 'wrap',
          }}
        >
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            Batal
          </Button>
          <Button type="submit" variant="primary" size="sm" isLoading={busy} disabled={!canSubmit}>
            Catat Lunas
          </Button>
        </div>
      </form>
    </Modal>
  );
};
