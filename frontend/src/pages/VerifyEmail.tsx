import { MailCheck } from 'lucide-react';
import React from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';

import { AuthCard } from '../components/auth/AuthCard';
import { VerifyCodeStep } from '../components/auth/VerifyCodeStep';
import { ButtonLink } from '../components/ui/Button';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { safeNext } from '../lib/safeNext';
import { useAuthActions } from '../lib/session';
import { useAppStore } from '../store/AppContext';

export const VerifyEmail: React.FC = () => {
  useDocumentTitle('Verifikasi email');
  const [searchParams] = useSearchParams();
  const email = searchParams.get('email')?.trim() ?? '';
  const { refreshSession } = useAuthActions();
  const { addToast } = useAppStore();
  const navigate = useNavigate();

  if (!email) {
    return (
      <AuthCard icon={<MailCheck size={40} color="var(--primary)" />} title="Verifikasi email">
        <p style={{ color: 'var(--text-muted)', lineHeight: 1.55 }}>
          Verifikasi email memakai kode 6 digit yang dikirim saat Anda mendaftar atau masuk. Masuk
          untuk menerima kode baru.
        </p>
        <ButtonLink to="/masuk" variant="primary" fullWidth>
          Ke Halaman Masuk
        </ButtonLink>
      </AuthCard>
    );
  }

  const handleVerified = async () => {
    await refreshSession();
    addToast('Email terverifikasi. Selamat datang di KoBo!', 'success');
    navigate(safeNext(searchParams.get('next')), { replace: true });
  };

  return (
    <AuthCard icon={null} title="Verifikasi email">
      <VerifyCodeStep
        email={email}
        onBack={() => navigate('/masuk')}
        onVerified={handleVerified}
      />
    </AuthCard>
  );
};
