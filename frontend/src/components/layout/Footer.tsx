import {
  Building2,
  Home,
  LayoutDashboard,
  LogIn,
  Scissors,
  Search,
  UserRound,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import React from 'react';
import { Link } from 'react-router-dom';

import '../../styles/footer.css';

type TabLink = { to: string; label: string; Icon: LucideIcon };

const SEEKER_LINKS: TabLink[] = [
  { to: '/search', label: 'Cari Kos', Icon: Search },
  { to: '/my-kos', label: 'Kos Saya', Icon: Home },
  { to: '/profile', label: 'Profil', Icon: UserRound },
];

const OWNER_LINKS: TabLink[] = [
  { to: '/owner/login', label: 'Portal Pemilik', Icon: LogIn },
  { to: '/owner/dashboard', label: 'Dasbor', Icon: LayoutDashboard },
  { to: '/owner/kos', label: 'Kelola Kos', Icon: Building2 },
];

const HELP_LINKS: { to: string; label: string }[] = [
  { to: '/kontak', label: 'Hubungi kami' },
  { to: '/syarat', label: 'Syarat dan ketentuan' },
  { to: '/privasi', label: 'Kebijakan privasi' },
];

interface FlyerProps {
  className: string;
  title: string;
  label: string;
  links: TabLink[];
}

const Flyer: React.FC<FlyerProps> = ({ className, title, label, links }) => (
  <div className={`kf-card kf-flyer ${className}`}>
    <span className="kf-pin" aria-hidden="true" />
    <div className="kf-flyer-body">
      <div className="kf-flyer-title">{title}</div>
    </div>
    <div className="kf-cut" aria-hidden="true">
      <Scissors size={14} strokeWidth={2.25} />
    </div>
    <nav aria-label={label} className="kf-tabnav">
      <ul className="kf-tabs">
        {links.map(({ to, label: text, Icon }) => (
          <li key={to}>
            <Link to={to} className="kf-tab">
              <Icon size={19} strokeWidth={2} aria-hidden="true" />
              <span className="kf-tab-text">{text}</span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  </div>
);

export const Footer: React.FC = () => (
  <footer className="kf-stack">
    <div className="kf-footer">
      <div className="app-container kf-grid">
        <div className="kf-card kf-main">
          <span className="kf-pin" aria-hidden="true" />
          <p className="kf-brand">
            Ko<span>Bo</span>
          </p>
          <p className="kf-headline">
            Survey dulu,
            <br />
            Baru sewa.
          </p>
        </div>
        <Flyer
          className="kf-b"
          title="Cari kos?"
          label="Untuk pencari kos"
          links={SEEKER_LINKS}
        />
        <Flyer
          className="kf-c"
          title="Punya kos?"
          label="Untuk pemilik kos"
          links={OWNER_LINKS}
        />
      </div>
      <div className="app-container kf-rail">
        <div className="kf-strip">
          <span className="kf-strip__copy">© 2026 KoBo</span>
          <nav aria-label="Informasi KoBo" className="kf-legal">
            {HELP_LINKS.map((item) => (
              <Link key={item.to} to={item.to}>{item.label}</Link>
            ))}
          </nav>
        </div>
      </div>
    </div>
  </footer>
);
