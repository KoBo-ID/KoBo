import React from 'react';

interface OwnerPageHeaderProps {
  title: string;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
}

export const OwnerPageHeader: React.FC<OwnerPageHeaderProps> = ({ title, subtitle, actions }) => (
  <header className="owner-page-header">
    <div className="owner-page-header__text">
      <h1>{title}</h1>
      {subtitle && <p>{subtitle}</p>}
    </div>
    {actions && <div className="owner-page-header__actions">{actions}</div>}
  </header>
);
