import React from 'react';

interface NoticeProps {
  tone: 'error' | 'success';
  children: React.ReactNode;
}

export const Notice: React.FC<NoticeProps> = ({ tone, children }) => {
  const isError = tone === 'error';
  return (
    <div
      role={isError ? 'alert' : 'status'}
      style={{
        padding: '0.7rem 0.9rem',
        borderRadius: 'var(--radius-sm)',
        backgroundColor: isError ? 'var(--status-overdue-bg)' : 'var(--primary-light)',
        border: isError ? '1px solid var(--status-overdue-border)' : '1px solid var(--primary)',
        color: isError ? 'var(--status-overdue-text)' : 'var(--primary)',
        fontSize: 'var(--step--1)',
        fontWeight: 500,
        lineHeight: 1.5,
      }}
    >
      {children}
    </div>
  );
};
