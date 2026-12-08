import { X } from 'lucide-react';
import React, { useEffect, useId, useRef } from 'react';

import { useScrollLock } from '../../hooks/useScrollLock';

export interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  subtitle?: string;
  children: React.ReactNode;
  maxWidth?: 'sm' | 'md' | 'lg' | 'xl';
  showCloseButton?: boolean;
  role?: 'dialog' | 'alertdialog';
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');
const INITIAL_FOCUS_SELECTOR = '[autofocus], input:not([disabled]), textarea:not([disabled])';
const MAX_WIDTH_MAP: Record<NonNullable<ModalProps['maxWidth']>, string> = {
  sm: '420px',
  md: '540px',
  lg: '720px',
  xl: '920px',
};

const openModals: HTMLElement[] = [];

function hasNestedOpenModal(modal: HTMLElement): boolean {
  return openModals.some((other) => other !== modal && modal.contains(other));
}

function isTopModal(dialog: HTMLElement | null): boolean {
  if (!dialog) {
    return false;
  }

  const leaves = openModals.filter((modal) => !hasNestedOpenModal(modal));

  return leaves[leaves.length - 1] === dialog;
}

export const Modal: React.FC<ModalProps> = ({
  isOpen,
  onClose,
  title,
  subtitle,
  children,
  maxWidth = 'md',
  showCloseButton = true,
  role = 'dialog',
}) => {
  useScrollLock(isOpen);

  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;

    if (dialog) {
      openModals.push(dialog);
    }

    const getFocusableElements = () =>
      Array.from(dialog?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR) ?? []);
    const initialFocusTarget =
      dialog?.querySelector<HTMLElement>(INITIAL_FOCUS_SELECTOR) ??
      getFocusableElements()[0] ??
      dialog;
    initialFocusTarget?.focus();

    const handleFocusTrap = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || !isTopModal(dialog)) {
        return;
      }

      const items = getFocusableElements();

      if (items.length === 0) {
        return event.preventDefault();
      }

      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      const isWrappingBackward =
        event.shiftKey && (active === first || active === dialog || !dialog?.contains(active));
      const isWrappingForward = !event.shiftKey && (active === last || !dialog?.contains(active));

      if (isWrappingBackward) {
        event.preventDefault();
        last.focus();
      } else if (isWrappingForward) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleFocusTrap);

    return () => {
      document.removeEventListener('keydown', handleFocusTrap);

      if (dialog) {
        const modalIndex = openModals.lastIndexOf(dialog);

        if (modalIndex !== -1) {
          openModals.splice(modalIndex, 1);
        }
      }

      if (opener?.isConnected) {
        opener.focus();
      }
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && isTopModal(dialogRef.current)) {
        event.stopImmediatePropagation();
        event.stopPropagation();
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);

    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) {
    return null;
  }

  return (
    <div onClick={onClose} className="kobo-modal-backdrop animate-fade-in">
      <div
        style={{ maxWidth: MAX_WIDTH_MAP[maxWidth], zIndex: 'var(--z-modal)' }}
        onClick={(event) => event.stopPropagation()}
        className="kobo-modal animate-slide-up"
        role={role}
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        ref={dialogRef}
        tabIndex={-1}
      >
        {(title || showCloseButton) && (
          <div className="kobo-modal__header">
            <div>
              {title && (
                <h3
                  id={titleId}
                  style={{ fontSize: 'var(--step-1)', fontWeight: 700, color: 'var(--text-main)' }}
                >
                  {title}
                </h3>
              )}
              {subtitle && (
                <p
                  style={{
                    fontSize: 'var(--step--1)',
                    color: 'var(--text-muted)',
                    marginTop: '0.2rem',
                  }}
                >
                  {subtitle}
                </p>
              )}
            </div>
            {showCloseButton && (
              <button
                type="button"
                onClick={onClose}
                aria-label="Tutup modal"
                className="kobo-modal__close interactive-tap"
              >
                <X size={18} />
              </button>
            )}
          </div>
        )}

        <div className="kobo-modal__body">{children}</div>
      </div>
    </div>
  );
};
