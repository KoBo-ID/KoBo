import React, { useEffect, useRef, useState } from 'react';

import { BuildingPoster } from './BuildingPoster';

const MIN_3D_VIEWPORT_WIDTH_PX = 768;
const SCENE_OBSERVER_ROOT_MARGIN = '200px';

function shouldLoad3D(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  if (window.innerWidth < MIN_3D_VIEWPORT_WIDTH_PX) {
    return false;
  }
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    return false;
  }
  if (!('IntersectionObserver' in window)) {
    return false;
  }

  try {
    const canvas = document.createElement('canvas');

    if (!canvas.getContext('webgl2')) {
      return false;
    }
  } catch {
    return false;
  }

  return true;
}

export const HeroScene: React.FC = () => {
  const hostRef = useRef<HTMLDivElement>(null);
  const [isArmed, setIsArmed] = useState(false);
  const [isLive, setIsLive] = useState(false);

  useEffect(() => {
    const container = hostRef.current;

    if (!container || !shouldLoad3D()) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setIsArmed(true);
          observer.disconnect();
        }
      },
      { rootMargin: SCENE_OBSERVER_ROOT_MARGIN },
    );

    observer.observe(container);

    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const container = hostRef.current;

    if (!isArmed || !container) {
      return;
    }

    let isCancelled = false;
    let stopScene: (() => void) | undefined;

    const loadScene = async () => {
      try {
        const buildingModule = await import('./scene/building');

        if (isCancelled) {
          return;
        }

        stopScene = buildingModule.start(container, () => {
          if (!isCancelled) {
            setIsLive(true);
          }
        });
      } catch {
        return;
      }
    };

    void loadScene();

    return () => {
      isCancelled = true;
      stopScene?.();
      setIsLive(false);
    };
  }, [isArmed]);

  return (
    <div className="kobo-hero-canvas" ref={hostRef}>
      <BuildingPoster
        className={`kobo-hero-canvas__poster${isLive ? ' is-hidden' : ''}`}
        decorative={isLive}
      />
    </div>
  );
};
