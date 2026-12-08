import { itemsFromArrays } from '@kobo/shared/facilities';
import { useQuery } from '@tanstack/react-query';
import { Share2, Star } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';

import type { KosDetail } from '../../../backend/src/trpc/router';
import { VisitModal } from '../components/booking/VisitModal';
import { AmenitiesSection } from '../components/kos/AmenitiesSection';
import { DemoListingBanner } from '../components/kos/DemoListingBanner';
import { DetailSectionNav } from '../components/kos/detail/DetailSectionNav';
import { KosFacts } from '../components/kos/detail/KosFacts';
import { RelatedKos } from '../components/kos/detail/RelatedKos';
import { RoomPicker } from '../components/kos/detail/RoomPicker';
import { StickyBookingSidebar } from '../components/kos/detail/StickyBookingSidebar';
import { NearbyList } from '../components/kos/NearbyList';
import { PhotoHeroMosaic } from '../components/kos/PhotoHeroMosaic';
import { PoiRadar } from '../components/kos/PoiRadar';
import { ReviewsSection } from '../components/kos/ReviewsSection';
import { RulesAccordion } from '../components/kos/RulesAccordion';
import { Avatar } from '../components/ui/Avatar';
import { Button } from '../components/ui/Button';
import { ErrorState, NotFoundState } from '../components/ui/QueryState';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { isNotFound } from '../lib/queryErrors';
import { useSession } from '../lib/session';
import { useTRPC } from '../lib/trpc';
import { useWaitlistStatus } from '../lib/waitlist';
import { useAppStore } from '../store/AppContext';
import type { Room } from '../types';
import { kosDetailToKos, reviewsToLegacy } from '../utils/kosDetail';

const DetailSkeleton: React.FC = () => {
  const block = (height: string, extra?: React.CSSProperties) => (
    <div
      className="skeleton"
      aria-hidden="true"
      style={{ height, borderRadius: 'var(--radius-lg)', ...extra }}
    />
  );

  return (
    <div
      className="app-container"
      role="status"
      aria-busy="true"
      aria-label="Memuat detail kos"
      style={{ paddingTop: '2rem', paddingBottom: '4rem' }}
    >
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '0.75rem',
          marginBottom: '1.5rem',
        }}
      >
        {block('1.5rem', { width: '12rem' })}
        {block('2.6rem', { width: 'min(26rem, 80%)' })}
        {block('1.2rem', { width: 'min(34rem, 90%)' })}
      </div>
      {block('408px')}
      <div
        className="detail-split-layout"
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr',
          gap: '2.5rem',
          marginTop: '2.5rem',
          alignItems: 'start',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
          {block('16rem')}
          {block('7rem')}
          {block('14rem')}
        </div>
        {block('28rem')}
      </div>
    </div>
  );
};

export const Detail: React.FC = () => {
  const { id = '' } = useParams<{ id: string }>();
  const trpc = useTRPC();
  const { data, isPending, error, refetch } = useQuery(trpc.kos.detail.queryOptions({ id }));

  if (isPending) {
    return <DetailSkeleton />;
  }
  if (error) {
    if (isNotFound(error)) {
      return (
        <NotFoundState
          title="Kos tidak ditemukan"
          text="Kos yang Anda cari tidak ada atau sudah tidak tersedia. Coba cari kos lain."
          linkTo="/search"
          linkLabel="Cari Kos Lain"
        />
      );
    }
    return (
      <div className="app-container" style={{ paddingTop: '2rem' }}>
        <ErrorState
          message="Gagal memuat detail kos. Periksa koneksi Anda lalu coba lagi."
          onRetry={() => void refetch()}
        />
      </div>
    );
  }
  return <DetailView key={data.id} detail={data} />;
};

const DetailView: React.FC<{ detail: KosDetail }> = ({ detail }) => {
  const navigate = useNavigate();
  const { addToast } = useAppStore();

  const kos = useMemo(() => kosDetailToKos(detail), [detail]);
  useDocumentTitle(`${kos.name}, ${kos.district}`);
  const reviews = useMemo(() => reviewsToLegacy(detail), [detail]);

  const waitlist = useWaitlistStatus(kos.id);
  const [joinType, setJoinType] = useState<string | null | undefined>(undefined);
  const { me } = useSession();
  const [searchParams] = useSearchParams();
  const isBookable = (candidate: Room) => {
    const isOpenVacancy = candidate.status === 'vacant' && !candidate.reservedForWaitlist;
    return isOpenVacancy || !!candidate.offeredToMe;
  };
  const [selectedRoomId, setSelectedRoomId] = useState<string | null>(() => {
    const wanted = searchParams.get('room');
    const room = wanted ? kos.rooms.find((candidate) => candidate.id === wanted) : undefined;
    return room && isBookable(room) ? room.id : null;
  });
  const selectedRoom =
    kos.rooms.find((candidate) => candidate.id === selectedRoomId) ??
    kos.rooms.find((candidate) => candidate.offeredToMe) ??
    kos.rooms.find(isBookable) ??
    kos.rooms[0];
  const [isSurveyModalOpen, setIsSurveyModalOpen] = useState(false);
  const [leaseMonths, setLeaseMonths] = useState<number>(1);

  const handleShare = () => {
    navigator.clipboard.writeText(window.location.href);
    addToast('Tautan kos berhasil disalin ke clipboard!', 'success');
  };

  const handleBookOffer = (roomId: string) =>
    navigate(`/checkout/${kos.id}?room=${roomId}&duration=${leaseMonths}`);

  const handleGoToCheckout = () => {
    if (!selectedRoom) {
      return;
    }
    navigate(`/checkout/${kos.id}?room=${selectedRoom.id}&duration=${leaseMonths}`);
  };

  const navItems = [
    { id: 'kamar', label: 'Kamar' },
    { id: 'fasilitas', label: 'Fasilitas' },
    { id: 'lokasi', label: 'Lokasi' },
    { id: 'aturan', label: 'Tata tertib' },
    { id: 'ulasan', label: 'Ulasan' },
  ];

  return (
    <div
      className="app-container"
      style={{
        paddingTop: '1.5rem',
        paddingBottom: '4rem',
      }}
    >
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '0.875rem',
          marginBottom: '1.5rem',
        }}
      >
        <nav aria-label="Breadcrumb">
          <ol className="detail-crumbs">
            <li><Link to="/">Beranda</Link></li>
            <li><Link to="/search">Cari kos</Link></li>
            <li>
              <Link to={`/search?q=${encodeURIComponent(kos.district)}`}>{kos.district}</Link>
            </li>
            <li aria-current="page"><span>{kos.name}</span></li>
          </ol>
        </nav>

        {detail.demoBlocked && (
          <DemoListingBanner
            mirror={!detail.isDemoListing}
            campusId={me?.studentVerification.campusId ?? detail.nearestCampus?.id}
            campusLabel={me?.studentVerification.campusName ?? detail.nearestCampus?.shortName}
          />
        )}

        <div
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '1rem',
          }}
        >
          <div style={{ minWidth: 0 }}>
            <h1 className="page-title" style={{ fontSize: 'var(--step-3)' }}>{kos.name}</h1>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: '0.25rem 1rem',
                marginTop: '0.5rem',
                fontSize: 'var(--step--1)',
                color: 'var(--text-muted)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.3rem',
                  fontWeight: 700,
                  color: 'var(--text-main)',
                  whiteSpace: 'nowrap',
                }}
              >
                <Star size={16} fill="var(--accent)" color="var(--accent)" />
                <span>{detail.rating ?? '-'}</span>
                <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>
                  ({kos.reviewCount} ulasan)
                </span>
              </div>
              <span aria-hidden="true" className="detail-meta-sep">·</span>
              <span>{kos.address}</span>
            </div>
          </div>

          <Button variant="outline" size="sm" onClick={handleShare} icon={<Share2 size={16} />}>
            Bagikan
          </Button>
        </div>

        <KosFacts kos={kos} />
      </div>

      <PhotoHeroMosaic images={kos.images} kosName={kos.name} />

      <div className="detail-split-layout">
        <div className="detail-main">
          <DetailSectionNav items={navItems} />

          <div className="detail-info">
            <div id="kamar" className="detail-section">
              {selectedRoom ? (
                <RoomPicker
                  rooms={kos.rooms}
                  selectedRoom={selectedRoom}
                  onSelectRoom={(room) => {
                    setSelectedRoomId(room.id);
                    setJoinType(undefined);
                  }}
                  onSelectFullType={detail.demoBlocked ? undefined : setJoinType}
                  queued={
                    waitlist.data?.mine?.status === 'WAITING'
                      ? { roomType: waitlist.data.mine.roomType }
                      : null
                  }
                />
              ) : (
                <p className="detail-card" style={{ color: 'var(--text-muted)' }}>
                  Belum ada kamar yang terdaftar untuk kos ini.
                </p>
              )}
            </div>

            <div id="fasilitas" className="detail-section">
              <AmenitiesSection
                facilities={
                  kos.facilities ?? itemsFromArrays(kos.privateAmenities, kos.sharedAmenities)
                }
                building={kos.building}
              />
            </div>

            <div id="lokasi" className="detail-section">
              {detail?.nearby ? (
                <NearbyList nearby={detail.nearby} />
              ) : (
                <PoiRadar pois={kos.pois} campusName={kos.campusProximity.campusName} />
              )}
            </div>

            <div id="aturan" className="detail-section">
              <RulesAccordion rules={kos.rules} />
            </div>

            <div
              className="detail-card"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: '1.25rem',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', minWidth: 0 }}>
                <Avatar
                  src={kos.owner.avatar}
                  name={kos.owner.name}
                  size={56}
                  style={{ border: '2px solid var(--primary-light)' }}
                />
                <div style={{ minWidth: 0 }}>
                  <span
                    style={{
                      display: 'block',
                      fontSize: 'var(--step--2)',
                      fontWeight: 700,
                      letterSpacing: '0.05em',
                      textTransform: 'uppercase',
                      color: 'var(--text-muted)',
                    }}
                  >
                    Pemilik kos
                  </span>
                  <h2 style={{ fontSize: 'var(--step-1)', fontWeight: 700, margin: '0.1rem 0 0' }}>
                    {kos.owner.name}
                  </h2>
                  <p
                    style={{
                      fontSize: 'var(--step--1)',
                      color: 'var(--text-muted)',
                      margin: '0.15rem 0 0',
                    }}
                  >
                    Bergabung sejak {kos.owner.memberSince}
                  </p>
                </div>
              </div>

              <Button
                variant="outline"
                size="sm"
                onClick={() => navigate(`/owner/${kos.owner.id}`)}
              >
                Lihat Profil & Semua Kos ({kos.owner.totalProperties} Properti)
              </Button>
            </div>
          </div>

          <div id="ulasan" className="detail-reviews detail-section">
            <ReviewsSection
              kosId={kos.id}
              ratingOverall={detail.rating}
              reviewCount={detail.reviewCount}
              subRatings={detail.subRatings}
              reviews={reviews}
            />
          </div>
        </div>

        {selectedRoom && (
          <div className="detail-sidebar">
            <StickyBookingSidebar
              kos={kos}
              selectedRoom={selectedRoom}
              leaseMonths={leaseMonths}
              onSelectLeaseMonths={setLeaseMonths}
              onGoToCheckout={handleGoToCheckout}
              onOpenSurveyModal={() => setIsSurveyModalOpen(true)}
              demoBlocked={detail.demoBlocked}
              waitlist={{
                status: waitlist.data,
                joinType,
                onBookOffer: handleBookOffer,
                onBackToBooking: () => setJoinType(undefined),
              }}
            />
          </div>
        )}

        <div className="detail-related-wrap">
          <RelatedKos
            kosId={kos.id}
            campusId={kos.campusProximity.campusId}
            city={kos.city}
            campusName={kos.campusProximity.campusName}
          />
        </div>
      </div>

      <VisitModal
        isOpen={isSurveyModalOpen}
        onClose={() => setIsSurveyModalOpen(false)}
        kos={kos}
      />
    </div>
  );
};
