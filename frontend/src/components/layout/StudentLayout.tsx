import React from 'react';
import { Outlet } from 'react-router-dom';

import { useAppStore } from '../../store/AppContext';
import { VerifyBanner } from '../booking/VerifyBanner';
import { Footer } from './Footer';
import { MobileNav } from './MobileNav';
import { Navbar } from './Navbar';

export const StudentLayout: React.FC = () => {
  const { openAuthModal } = useAppStore();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', minHeight: '100vh' }}>
      <VerifyBanner />
      <Navbar onOpenAuth={openAuthModal} />
      <main id="main" tabIndex={-1} className="student-main">
        <Outlet />
      </main>
      <Footer />
      <MobileNav />
    </div>
  );
};
