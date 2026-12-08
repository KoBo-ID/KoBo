import React from 'react';
import { Link } from 'react-router-dom';

import { InfoPage, InfoSection } from '../components/ui/InfoPage';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { SUPPORT_EMAIL, supportMailto } from '../lib/support';

const linkStyle: React.CSSProperties = { color: 'var(--primary)', fontWeight: 600 };

export const Contact: React.FC = () => {
  useDocumentTitle('Hubungi kami');
  return (
    <InfoPage title="Hubungi kami">
      <InfoSection heading="Email dukungan">
        <p>
          Untuk pertanyaan yang belum terjawab di bawah, hubungi kami di{' '}
          <a href={supportMailto('Pertanyaan untuk KoBo')} style={linkStyle}>
            {SUPPORT_EMAIL}
          </a>.
        </p>
      </InfoSection>
      <InfoSection heading="Pengajuan dan pembayaran">
        <p>
          Status pengajuan, tagihan, dan kuitansi ada di{' '}
          <Link to="/my-kos" style={linkStyle}>
            Kos Saya
          </Link>
          . Dari sana Anda juga dapat melanjutkan pembayaran dan melihat jadwal survey.
        </p>
      </InfoSection>
      <InfoSection heading="Akun dan verifikasi mahasiswa">
        <p>
          Ubah nama, nomor telepon, kampus, dan verifikasi status mahasiswa di{' '}
          <Link to="/profile" style={linkStyle}>
            Profil
          </Link>
          . Lupa kata sandi? Gunakan tautan atur ulang di halaman masuk.
        </p>
      </InfoSection>
      <InfoSection heading="Pertanyaan tentang kos tertentu">
        <p>
          Buka halaman kos lalu pilih <strong>Jadwalkan Survey Gratis</strong> untuk bertemu
          pemilik langsung, atau buka profil pemilik di halaman kos untuk menghubunginya lewat
          WhatsApp.
        </p>
      </InfoSection>
      <InfoSection heading="Pemilik kos">
        <p>
          Kelola kamar, pengajuan, dan tata tertib dari{' '}
          <Link to="/owner/dashboard" style={linkStyle}>
            portal pemilik
          </Link>
          . Belum punya akun pemilik?{' '}
          <Link to="/owner/login" style={linkStyle}>
            Daftar atau masuk di sini
          </Link>.
        </p>
      </InfoSection>
    </InfoPage>
  );
};
