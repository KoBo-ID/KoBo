import React, { useState } from 'react';

import { VisitModal } from '../components/booking/VisitModal';
import { FeaturedKos } from '../components/home/FeaturedKos';
import { Hero } from '../components/home/Hero';
import { OwnerCta } from '../components/home/OwnerCta';
import { StudentFaq } from '../components/home/StudentFaq';
import { WhyRows } from '../components/home/WhyRows';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { Kos } from '../types';

export const Home: React.FC = () => {
  useDocumentTitle('KoBo');
  const [selectedVisitKos, setSelectedVisitKos] = useState<Kos | null>(null);

  return (
    <>
      <div
        className="landing-backdrop"
        style={{ display: 'flex', flexDirection: 'column', gap: 'calc(var(--section-gap) * 1.5)' }}
      >
        <Hero />
        <FeaturedKos onOpenSurvey={setSelectedVisitKos} />
        <WhyRows />
        <StudentFaq />
        <OwnerCta />
      </div>

      {selectedVisitKos && (
        <VisitModal
          isOpen={!!selectedVisitKos}
          onClose={() => setSelectedVisitKos(null)}
          kos={selectedVisitKos}
        />
      )}
    </>
  );
};
