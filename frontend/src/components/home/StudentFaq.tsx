import React, { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';

const RAIL_VISIBILITY_THRESHOLD = 0.5;

const STEPS: { title: string; text: React.ReactNode }[] = [
  {
    title: 'Cari kos dekat kampus',
    text: <>Pilih kampus Anda, lihat kos terdekat dengan jarak dan harga per bulan.</>,
  },
  {
    title: 'Survey gratis',
    text: (
      <>
        Jadwalkan kunjungan <strong>tanpa bayar apa pun</strong>. Aturan dan denda tertulis
        sebelum Anda mengajukan.
      </>
    ),
  },
  {
    title: 'Ajukan sewa',
    text: (
      <>
        Pengajuan <strong>tidak menahan kamar dan tidak memindahkan uang</strong>. Pemilik yang
        menyetujui, dan Anda perlu berstatus mahasiswa terverifikasi.
      </>
    ),
  },
  {
    title: 'Bayar dan simpan kuitansi',
    text: (
      <>
        Setelah disetujui, kamar ditahan <strong>24 jam</strong> untuk pembayaran pertama.
        Kuitansi digital langsung tersedia.
      </>
    ),
  },
];

const FAQ: { question: string; answer: React.ReactNode }[] = [
  {
    question: 'Siapa yang bisa menyewa di KoBo?',
    answer:
      'Hanya mahasiswa yang status kampusnya terverifikasi. Verifikasi lewat email kampus, akun Microsoft/Google kampus, atau unggah kartu mahasiswa (KTM) yang ditinjau tim KoBo. Siapa pun bisa melihat-lihat kos tanpa verifikasi. Pemilik kos tidak perlu berstatus mahasiswa.',
  },
  {
    question: 'Kenapa perlu verifikasi mahasiswa?',
    answer: (
      <>
        KoBo khusus mahasiswa. Status terverifikasi dibutuhkan untuk menjadwalkan survey,
        mengajukan sewa, dan masuk daftar tunggu, serta membuka Diskon Kampus Mitra di pembayaran
        pertama. Diskon ini untuk mahasiswa kampus mitra KoBo dan dikonfirmasi saat pemilik
        menyetujui pengajuan. Verifikasinya di halaman{' '}
        <Link to="/profile/verifikasi" className="mhs-link">
          Profil
        </Link>.
      </>
    ),
  },
  {
    question: 'Bagaimana jika belum punya email atau akun kampus?',
    answer:
      'Anda tetap bisa mencari dan melihat kos. Untuk survey, mengajukan sewa, dan daftar tunggu, unggah kartu mahasiswa (KTM) di halaman Profil. Pengajuan KTM ditinjau tim KoBo sebelum status Anda aktif.',
  },
  {
    question: 'Apakah orang tua bisa membayar?',
    answer:
      'Saat ini pembayaran dilakukan dari akun Anda. Orang tua dapat membayar lewat metode yang tersedia di halaman pembayaran (misalnya transfer atau e-wallet) memakai tagihan atas nama Anda. Tautan bayar khusus orang tua belum tersedia.',
  },
  {
    question: 'Bayar per bulan atau per semester?',
    answer:
      'Harga ditampilkan per bulan. Pilihan 1, 3, atau 12 bulan ada di halaman kos; pembayaran pertama dan tagihan berikutnya tampil sebelum Anda mengajukan.',
  },
  {
    question: 'Kenapa diminta kontak darurat?',
    answer:
      'Sebelum pengajuan pertama kami meminta satu kontak (misalnya orang tua). Dengan izin Anda, kami hanya menghubunginya bila sewa terlambat lebih dari seminggu.',
  },
  {
    question: 'Apakah data saya aman?',
    answer: (
      <>
        KoBo belum meminta KTP. Data yang kami simpan dan siapa yang dapat melihatnya dijelaskan
        di{' '}
        <Link to="/privasi" className="mhs-link">
          Kebijakan Privasi
        </Link>{' '}
        (draf).
      </>
    ),
  },
];

export const StudentFaq: React.FC = () => {
  const idPrefix = useId();
  const [openIndices, setOpenIndices] = useState<Set<number>>(() => new Set());
  const railRef = useRef<HTMLDivElement>(null);
  const [shouldAnimate, setShouldAnimate] = useState(false);
  const [isInView, setIsInView] = useState(false);

  useEffect(() => {
    const railElement = railRef.current;
    const isReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const canObserve = typeof IntersectionObserver !== 'undefined';

    if (!railElement || !canObserve || isReducedMotion) {
      return;
    }

    setShouldAnimate(true);
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          setIsInView(true);
          observer.disconnect();
        }
      },
      { threshold: RAIL_VISIBILITY_THRESHOLD },
    );

    observer.observe(railElement);

    return () => observer.disconnect();
  }, []);

  const toggleQuestion = (index: number) =>
    setOpenIndices((previous) => {
      const next = new Set(previous);

      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }

      return next;
    });

  const railClasses = [
    'mhs-rail',
    shouldAnimate ? 'mhs-rail--anim' : '',
    isInView ? 'is-in' : '',
  ];
  const railClassName = railClasses.filter(Boolean).join(' ');

  return (
    <section className="app-container mhs" aria-labelledby="mhs-title">
      <div className="mhs__block">
        <h2 id="mhs-title" className="mhs__title">
          Cara kerja untuk mahasiswa
        </h2>
        <div ref={railRef} className={railClassName}>
          <ol className="mhs-steps">
            {STEPS.map((step, index) => (
              <li
                key={step.title}
                className="mhs-steps__item"
                style={{ '--i': index } as React.CSSProperties}
              >
                <h3 className="mhs-steps__title">{step.title}</h3>
                <p className="mhs-steps__text">{step.text}</p>
              </li>
            ))}
          </ol>
          <span className="mhs-rail__travel" aria-hidden="true">
            <span className="mhs-rail__line" />
            <span className="mhs-rail__ball" />
          </span>
        </div>
      </div>

      <div className="mhs__block mhs-faq">
        <div className="mhs-faq__intro">
          <h2 className="mhs__title">Pertanyaan yang sering muncul</h2>
        </div>
        <div className="mhs-faq__list">
          {FAQ.map((faqItem, index) => {
            const isOpen = openIndices.has(index);
            const buttonId = `${idPrefix}-q${index}`;
            const panelId = `${idPrefix}-a${index}`;

            return (
              <div key={faqItem.question} className="mhs-faq__item" data-open={isOpen || undefined}>
                <h3>
                  <button
                    type="button"
                    id={buttonId}
                    className="mhs-faq__q"
                    aria-expanded={isOpen}
                    aria-controls={panelId}
                    onClick={() => toggleQuestion(index)}
                  >
                    <span>{faqItem.question}</span>
                    <span className="mhs-faq__icon" aria-hidden="true" />
                  </button>
                </h3>
                <div id={panelId} className="mhs-faq__panel">
                  <div className="mhs-faq__panel-inner">
                    <p>{faqItem.answer}</p>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
};
