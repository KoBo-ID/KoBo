import { Check } from 'lucide-react';
import React from 'react';

export interface StepperProps {
  steps: {
    id: string;
    label: string;
    status?: 'done' | 'current' | 'pending';
    caption?: string;
  }[];
  current: number;
  furthest: number;
  onStepClick?: (index: number) => void;
}

function getStepState(isDone: boolean, isCurrent: boolean): 'done' | 'current' | 'todo' {
  if (isDone) {
    return 'done';
  }

  if (isCurrent) {
    return 'current';
  }

  return 'todo';
}

function getStepSrText(
  caption: string | undefined,
  isDone: boolean,
  isCurrent: boolean,
): string {
  if (caption) {
    return `: ${caption}`;
  }

  if (isDone) {
    return ' selesai';
  }

  if (isCurrent) {
    return '';
  }

  return ' belum';
}

export const Stepper: React.FC<StepperProps> = ({ steps, current, furthest, onStepClick }) => {
  const shown = Math.min(Math.max(current, 0), steps.length - 1);

  return (
    <nav className="stepper" aria-label="Langkah pendaftaran">
      <ol className="stepper__list">
        {steps.map((step, index) => {
          const isDone = step.status ? step.status === 'done' : index < current;
          const isCurrent = step.status ? step.status === 'current' : index === current;
          const isReachable = !!onStepClick && index <= furthest && !isCurrent;
          const state = getStepState(isDone, isCurrent);
          const orb = (
            <>
              <span className="stepper__orb" aria-hidden="true">
                {isDone ? <Check size={14} strokeWidth={3} /> : index + 1}
              </span>
              <span className="stepper__label">{step.label}</span>
              {step.caption && <span className="stepper__caption">{step.caption}</span>}
              <span className="sr-only">{getStepSrText(step.caption, isDone, isCurrent)}</span>
            </>
          );

          return (
            <li
              key={step.id}
              className="stepper__item"
              data-state={state}
              aria-current={isCurrent ? 'step' : undefined}
            >
              {isReachable ? (
                <button type="button" className="stepper__btn" onClick={() => onStepClick(index)}>
                  {orb}
                </button>
              ) : (
                <span className="stepper__btn stepper__btn--static">{orb}</span>
              )}
            </li>
          );
        })}
      </ol>
      <p className="stepper__live" aria-live="polite">
        Langkah {shown + 1} dari {steps.length}: {steps[shown]?.label}
        {steps[shown]?.caption ? ` (${steps[shown]?.caption})` : ''}
      </p>
    </nav>
  );
};
