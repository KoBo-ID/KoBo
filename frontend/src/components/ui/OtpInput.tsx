import React, { useId, useRef, useState } from 'react';

interface OtpInputProps {
  label: string;
  value: string;
  onChange: (digits: string) => void;
  length?: number;
  helperText?: string;
  autoFocus?: boolean;
  disabled?: boolean;
  describedBy?: string;
}

export const OtpInput: React.FC<OtpInputProps> = ({ label, value, onChange, length = 6, helperText, autoFocus, disabled, describedBy }) => {
  const id = useId();
  const ref = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(false);
  const active = Math.min(value.length, length - 1);

  return (
    <div className="otp">
      <label htmlFor={id} className="sr-only">{label}</label>
      <div className="otp__boxes" onClick={() => ref.current?.focus()}>
        {Array.from({ length }, (_, index) => (
          <div
            key={index}
            aria-hidden="true"
            className={`otp__box${value[index] ? ' otp__box--filled' : ''}${focused && index === active ? ' otp__box--active' : ''}`}
          >
            {value[index] ?? ''}
          </div>
        ))}
        <input
          ref={ref}
          id={id}
          className="otp__input"
          value={value}
          onChange={(event) => onChange(event.target.value.replace(/\D/g, '').slice(0, length))}
          onFocus={(event) => {
            setFocused(true);
            const end = event.currentTarget.value.length;
            event.currentTarget.setSelectionRange(end, end);
          }}
          onBlur={() => setFocused(false)}
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]*"
          maxLength={length}
          autoFocus={autoFocus}
          data-autofocus={autoFocus ? '' : undefined}
          disabled={disabled}
          aria-describedby={[helperText ? `${id}-help` : '', describedBy ?? ''].filter(Boolean).join(' ') || undefined}
          required
        />
      </div>
      {helperText && <p id={`${id}-help`} className="otp__help">{helperText}</p>}
    </div>
  );
};
