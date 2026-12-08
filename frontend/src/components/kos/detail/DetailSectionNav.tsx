import React, { useEffect, useState } from 'react';

export interface DetailNavItem {
  id: string;
  label: string;
}

const OBSERVER_ROOT_MARGIN = '-20% 0px -65% 0px';

export const DetailSectionNav: React.FC<{ items: DetailNavItem[] }> = ({ items }) => {
  const [activeSectionId, setActiveSectionId] = useState(items[0]?.id ?? '');
  const sectionIdsKey = items.map((item) => item.id).join(',');

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') {
      return;
    }

    const sectionIds = sectionIdsKey.split(',');
    const elements = sectionIds.map((sectionId) => document.getElementById(sectionId));
    const targets = elements.filter((element): element is HTMLElement => element !== null);

    const observer = new IntersectionObserver(
      (entries) => {
        const visibleEntries = entries.filter((entry) => entry.isIntersecting);
        const sortedEntries = visibleEntries.sort(
          (first, second) => first.boundingClientRect.top - second.boundingClientRect.top,
        );
        const topEntry = sortedEntries[0];

        if (topEntry) {
          setActiveSectionId(topEntry.target.id);
        }
      },
      { rootMargin: OBSERVER_ROOT_MARGIN },
    );

    targets.forEach((target) => observer.observe(target));

    return () => observer.disconnect();
  }, [sectionIdsKey]);

  const handleNavigate = (event: React.MouseEvent<HTMLAnchorElement>, sectionId: string) => {
    const targetElement = document.getElementById(sectionId);

    if (!targetElement) {
      return;
    }

    event.preventDefault();
    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    targetElement.scrollIntoView({
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
      block: 'start',
    });
    setActiveSectionId(sectionId);
  };

  return (
    <nav className="detail-nav" aria-label="Bagian halaman">
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            <a
              href={`#${item.id}`}
              onClick={(event) => handleNavigate(event, item.id)}
              aria-current={activeSectionId === item.id ? 'true' : undefined}
            >
              {item.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
};
