import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';

interface TriggerProps {
  ref: React.Ref<HTMLButtonElement>;
  'aria-expanded': boolean;
  'aria-haspopup': 'dialog' | 'menu';
  'aria-controls': string | undefined;
  onClick: () => void;
}

interface PopoverProps {
  trigger: (props: TriggerProps) => React.ReactNode;
  children: (api: { close: () => void }) => React.ReactNode;
  align?: 'left' | 'right';
  role?: 'dialog' | 'menu';
  label?: string;
  panelClassName?: string;
  anchorClassName?: string;
}

export const Popover: React.FC<PopoverProps> = ({
  trigger,
  children,
  align = 'right',
  role = 'dialog',
  label,
  panelClassName,
  anchorClassName,
}) => {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const close = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus();
  }, []);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!open || !panel) {
      return;
    }
    let active = true;
    const nudge = () => {
      if (!active) {
        return;
      }
      panel.style.translate = '';
      const margin = 8;
      const rect = panel.getBoundingClientRect();
      const viewport = document.documentElement.clientWidth;
      let shift = 0;
      if (rect.left < margin) {
        shift = margin - rect.left;
      } else if (rect.right > viewport - margin) {
        shift = viewport - margin - rect.right;
      }
      panel.style.translate = shift ? `${shift}px 0` : '';
    };
    nudge();
    window.addEventListener('resize', nudge);
    void document.fonts?.ready.then(nudge);
    return () => {
      active = false;
      window.removeEventListener('resize', nudge);
    };
  }, [open]);

  useEffect(() => {
    if (!open) {
      return;
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        close();
      }
    };

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open, close]);

  return (
    <div className={`kobo-popover-anchor${anchorClassName ? ' ' + anchorClassName : ''}`}>
      {trigger({
        ref: triggerRef,
        'aria-expanded': open,
        'aria-haspopup': role,
        'aria-controls': open ? panelId : undefined,
        onClick: () => setOpen((prev) => !prev),
      })}

      {open && (
        <div
          ref={panelRef}
          id={panelId}
          role={role}
          aria-label={label}
          className={[
            'kobo-popover',
            align === 'left' ? 'kobo-popover--left' : '',
            'animate-slide-up',
            panelClassName ?? '',
          ]
            .filter(Boolean)
            .join(' ')}
        >
          {children({ close })}
        </div>
      )}
    </div>
  );
};
