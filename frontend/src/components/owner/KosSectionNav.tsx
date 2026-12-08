import React, { useEffect, useRef, useState } from 'react';

export interface KosSection {
  id: string;
  label: string;
}

export const KosSectionNav: React.FC<{ sections: KosSection[] }> = ({ sections }) => {
  const [active, setActive] = useState(() => {
    const hash = window.location.hash.slice(1);
    return sections.some((section) => section.id === hash) ? hash : (sections[0]?.id ?? '');
  });

  const lockedUntil = useRef(0);
  const evaluate = useRef<() => void>(() => {});

  useEffect(() => {
    const sectionElements = sections.map((section) => document.getElementById(section.id));
    const elements = sectionElements.filter(
      (element): element is HTMLElement => element !== null,
    );

    if (elements.length === 0 || typeof IntersectionObserver === 'undefined') {
      return;
    }

    const visible = new Set<string>();

    evaluate.current = () => {
      if (Date.now() < lockedUntil.current) {
        return;
      }

      const atBottom =
        window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
      const reversedSections = [...sections].reverse();
      const current = atBottom
        ? sections.at(-1)
        : reversedSections.find((section) => visible.has(section.id));

      if (current) {
        setActive(current.id);
      }
    };

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            visible.add(entry.target.id);
          } else {
            visible.delete(entry.target.id);
          }
        }

        evaluate.current();
      },
      { rootMargin: '-160px 0px -55% 0px' },
    );

    elements.forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, [sections]);

  useEffect(() => {
    if (active && window.location.hash.slice(1) !== active && sections[0]?.id !== active) {
      window.history.replaceState(window.history.state, '', `#${active}`);
    }
  }, [active, sections]);

  return (
    <nav className="kos-sections" aria-label="Bagian halaman">
      {sections.map((section) => (
        <a
          key={section.id}
          href={`#${section.id}`}
          aria-current={active === section.id ? 'true' : undefined}
          onClick={() => {
            lockedUntil.current = Date.now() + 900;
            window.setTimeout(() => evaluate.current(), 950);
            setActive(section.id);
          }}
        >
          {section.label}
        </a>
      ))}
    </nav>
  );
};
