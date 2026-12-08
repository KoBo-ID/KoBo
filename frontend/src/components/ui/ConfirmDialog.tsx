import React from 'react';

import { Button } from './Button';
import { Modal } from './Modal';

const DANGER_BUTTON_STYLE: React.CSSProperties = {
  backgroundColor: 'var(--status-overdue-text)',
  borderColor: 'var(--status-overdue-text)',
};

interface ConfirmDialogProps {
  title: string;
  message: React.ReactNode;
  confirmLabel: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  title,
  message,
  confirmLabel,
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}) => (
  <Modal isOpen onClose={busy ? () => {} : onCancel} title={title} maxWidth="sm">
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <div
        style={{
          fontSize: 'var(--step--1)',
          color: 'var(--text-muted)',
          lineHeight: 1.55,
        }}
      >
        {message}
      </div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'flex-end',
          gap: '0.75rem',
          flexWrap: 'wrap',
        }}
      >
        <Button variant="outline" size="sm" onClick={onCancel} disabled={busy}>
          Batal
        </Button>
        <Button
          variant="primary"
          size="sm"
          onClick={onConfirm}
          isLoading={busy}
          disabled={busy}
          style={danger ? DANGER_BUTTON_STYLE : undefined}
        >
          {confirmLabel}
        </Button>
      </div>
    </div>
  </Modal>
);
