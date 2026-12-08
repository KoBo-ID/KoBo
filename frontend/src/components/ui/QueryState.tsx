import { SearchX } from 'lucide-react';
import React from 'react';

import { Button, ButtonLink } from './Button';

interface ErrorStateProps {
  message: string;
  onRetry: () => void;
  minHeight?: string;
}

interface NotFoundStateProps {
  title: string;
  text: string;
  linkTo: string;
  linkLabel: string;
}

export const ErrorState: React.FC<ErrorStateProps> = ({
  message,
  onRetry,
  minHeight = '20rem',
}) => (
  <div
    role="alert"
    style={{
      minHeight,
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      gap: '1rem',
      textAlign: 'center',
      color: 'var(--text-muted)',
    }}
  >
    <span>{message}</span>
    <Button variant="outline" size="sm" onClick={onRetry}>
      Coba Lagi
    </Button>
  </div>
);

export const NotFoundState: React.FC<NotFoundStateProps> = ({
  title,
  text,
  linkTo,
  linkLabel,
}) => (
  <div
    className="app-container"
    style={{ paddingTop: '4rem', paddingBottom: '4rem', textAlign: 'center', minHeight: '50vh' }}
  >
    <SearchX size={40} color="var(--text-subtle)" style={{ margin: '0 auto 1rem' }} />
    <h1 style={{ fontSize: 'var(--step-2)', fontWeight: 800 }}>{title}</h1>
    <p
      style={{
        color: 'var(--text-muted)',
        margin: '0.5rem auto 1.5rem',
        maxWidth: '420px',
      }}
    >
      {text}
    </p>
    <ButtonLink to={linkTo} variant="primary" size="md">
      {linkLabel}
    </ButtonLink>
  </div>
);
