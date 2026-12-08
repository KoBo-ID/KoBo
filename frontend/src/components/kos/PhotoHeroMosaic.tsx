import { ChevronLeft, ChevronRight, Grid, ImageOff, X } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';

import { SafeImage, widthSrcSet } from '../ui/SafeImage';

interface PhotoHeroMosaicProps {
  images: string[];
  kosName: string;
}

const MAX_MOSAIC_IMAGES = 5;
const FOCUSABLE_SELECTOR =
  'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

const handleLightboxTabKey = (
  event: KeyboardEvent,
  container: HTMLDivElement | null,
): void => {
  const focusableElements = container
    ? Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
    : [];

  if (focusableElements.length === 0) {
    event.preventDefault();
    return;
  }

  const firstElement = focusableElements[0];
  const lastElement = focusableElements[focusableElements.length - 1];
  const activeElement = document.activeElement;
  const isOutsideContainer = !container?.contains(activeElement);

  if (event.shiftKey) {
    if (activeElement === firstElement || activeElement === container || isOutsideContainer) {
      event.preventDefault();
      lastElement.focus();
    }
    return;
  }

  if (activeElement === lastElement || isOutsideContainer) {
    event.preventDefault();
    firstElement.focus();
  }
};

export const PhotoHeroMosaic: React.FC<PhotoHeroMosaicProps> = ({ images, kosName }) => {
  const [isLightboxOpen, setIsLightboxOpen] = useState(false);
  const [activePhotoIndex, setActivePhotoIndex] = useState(0);
  const displayImages = images.slice(0, MAX_MOSAIC_IMAGES);
  const previewPhotos = displayImages.slice(1, MAX_MOSAIC_IMAGES);
  const lightboxRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!isLightboxOpen) {
      return;
    }

    openerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setIsLightboxOpen(false);
      } else if (event.key === 'ArrowLeft') {
        setActivePhotoIndex((previousIndex) =>
          previousIndex > 0 ? previousIndex - 1 : images.length - 1,
        );
      } else if (event.key === 'ArrowRight') {
        setActivePhotoIndex((previousIndex) =>
          previousIndex < images.length - 1 ? previousIndex + 1 : 0,
        );
      } else if (event.key === 'Tab') {
        handleLightboxTabKey(event, lightboxRef.current);
      }
    };

    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);

      if (openerRef.current?.isConnected) {
        openerRef.current.focus();
      }
    };
  }, [isLightboxOpen, images.length]);

  const openLightbox = (photoIndex: number) => {
    setActivePhotoIndex(photoIndex);
    setIsLightboxOpen(true);
  };

  const handlePrev = (event: React.MouseEvent) => {
    event.stopPropagation();
    setActivePhotoIndex((previousIndex) =>
      previousIndex > 0 ? previousIndex - 1 : images.length - 1,
    );
  };

  const handleNext = (event: React.MouseEvent) => {
    event.stopPropagation();
    setActivePhotoIndex((previousIndex) =>
      previousIndex < images.length - 1 ? previousIndex + 1 : 0,
    );
  };

  if (images.length === 0) {
    return (
      <div
        role="img"
        aria-label={`${kosName}: belum ada foto`}
        style={{
          width: '100%',
          height: '200px',
          borderRadius: 'var(--radius-lg)',
          backgroundColor: 'var(--bg-muted)',
          border: '1px dashed var(--border-strong)',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: '0.5rem',
          color: 'var(--text-muted)',
          fontSize: 'var(--step--1)',
        }}
      >
        <ImageOff size={28} aria-hidden="true" />
        <span>Foto kos ini belum tersedia</span>
      </div>
    );
  }

  return (
    <div
      style={{
        position: 'relative',
        width: '100%',
        borderRadius: 'var(--radius-lg)',
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(4, 1fr)',
          gridTemplateRows: 'repeat(2, 200px)',
          gap: '0.5rem',
          backgroundColor: 'var(--bg-muted)',
        }}
      >
        {displayImages[0] && (
          <button
            type="button"
            aria-label={`Buka foto 1 dari ${images.length}`}
            onClick={() => openLightbox(0)}
            style={{
              padding: 0,
              border: 0,
              background: 'none',
              gridColumn: 'span 2',
              gridRow: 'span 2',
              position: 'relative',
              cursor: 'pointer',
              overflow: 'hidden',
            }}
          >
            <SafeImage
              src={displayImages[0]}
              alt={`${kosName} 1`}
              width={800}
              height={500}
              sizes="(min-width: 1024px) 50vw, 100vw"
              {...widthSrcSet(displayImages[0], [640, 800])}
              fetchPriority="high"
              style={{
                width: '100%',
                height: '100%',
                objectFit: 'cover',
                transition: 'transform 0.3s var(--ease-out-spring)',
              }}
              onMouseEnter={(event) => {
                event.currentTarget.style.transform = 'scale(1.02)';
              }}
              onMouseLeave={(event) => {
                event.currentTarget.style.transform = 'scale(1)';
              }}
            />
          </button>
        )}

        {previewPhotos.map((imageUrl, offsetIndex) => {
          const actualIndex = offsetIndex + 1;

          return (
            <button
              key={actualIndex}
              type="button"
              aria-label={`Buka foto ${actualIndex + 1} dari ${images.length}`}
              onClick={() => openLightbox(actualIndex)}
              style={{
                padding: 0,
                border: 0,
                background: 'none',
                position: 'relative',
                cursor: 'pointer',
                overflow: 'hidden',
              }}
            >
              <SafeImage
                src={imageUrl}
                alt={`${kosName} ${actualIndex + 1}`}
                width={400}
                height={300}
                sizes="(min-width: 1024px) 25vw, 50vw"
                {...widthSrcSet(imageUrl, [400, 800])}
                loading="lazy"
                style={{
                  width: '100%',
                  height: '100%',
                  objectFit: 'cover',
                  transition: 'transform 0.3s var(--ease-out-spring)',
                }}
                onMouseEnter={(event) => {
                  event.currentTarget.style.transform = 'scale(1.03)';
                }}
                onMouseLeave={(event) => {
                  event.currentTarget.style.transform = 'scale(1)';
                }}
              />
            </button>
          );
        })}
      </div>

      <button
        type="button"
        onClick={() => openLightbox(0)}
        className="interactive-tap"
        style={{
          position: 'absolute',
          bottom: '1rem',
          right: '1rem',
          backgroundColor: 'rgba(255, 255, 255, 0.94)',
          border: '1px solid var(--border-strong)',
          borderRadius: 'var(--radius-sm)',
          padding: '0.45rem 0.85rem',
          fontSize: 'var(--step--1)',
          fontWeight: 700,
          color: 'var(--text-main)',
          display: 'flex',
          alignItems: 'center',
          gap: '0.4rem',
          boxShadow: 'var(--shadow-md)',
        }}
      >
        <Grid size={15} />
        <span>Lihat Semua ({images.length} Foto)</span>
      </button>

      {isLightboxOpen && (
        <div
          ref={lightboxRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-label={`Galeri foto ${kosName}`}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 'var(--z-modal)',
            backgroundColor: 'rgba(15, 23, 42, 0.95)',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            padding: '1.5rem',
          }}
          onClick={() => setIsLightboxOpen(false)}
          className="animate-fade-in"
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              color: 'white',
              zIndex: 2,
            }}
          >
            <span style={{ fontSize: 'var(--step-0)', fontWeight: 600 }}>
              {kosName} · Foto {activePhotoIndex + 1} dari {images.length}
            </span>
            <button
              ref={closeRef}
              type="button"
              aria-label="Tutup galeri foto"
              onClick={() => setIsLightboxOpen(false)}
              className="interactive-tap"
              style={{
                color: 'white',
                backgroundColor: 'rgba(255, 255, 255, 0.15)',
                padding: '0.5rem',
                borderRadius: '50%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <X size={20} aria-hidden="true" />
            </button>
          </div>

          <div
            style={{
              position: 'relative',
              flex: 1,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '1rem 0',
            }}
            onClick={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              aria-label="Foto sebelumnya"
              onClick={handlePrev}
              className="interactive-tap"
              style={{
                position: 'absolute',
                left: '1rem',
                color: 'white',
                backgroundColor: 'rgba(255, 255, 255, 0.2)',
                padding: '0.75rem',
                borderRadius: '50%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <ChevronLeft size={24} aria-hidden="true" />
            </button>

            <SafeImage
              src={images[activePhotoIndex]}
              alt={`${kosName} Fullview`}
              placeholderStyle={{
                width: 'min(85vw, 960px)',
                height: '60vh',
                backgroundColor: 'rgba(255, 255, 255, 0.08)',
              }}
              iconSize={40}
              style={{
                maxHeight: '75vh',
                maxWidth: '85vw',
                objectFit: 'contain',
                borderRadius: 'var(--radius-md)',
                boxShadow: 'var(--shadow-xl)',
              }}
            />

            <button
              type="button"
              aria-label="Foto berikutnya"
              onClick={handleNext}
              className="interactive-tap"
              style={{
                position: 'absolute',
                right: '1rem',
                color: 'white',
                backgroundColor: 'rgba(255, 255, 255, 0.2)',
                padding: '0.75rem',
                borderRadius: '50%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <ChevronRight size={24} aria-hidden="true" />
            </button>
          </div>

          <div
            style={{
              display: 'flex',
              gap: '0.5rem',
              justifyContent: 'center',
              overflowX: 'auto',
              padding: '0.5rem 0',
              zIndex: 2,
            }}
            onClick={(event) => event.stopPropagation()}
          >
            {images.map((imageUrl, imageIndex) => {
              const isSelected = imageIndex === activePhotoIndex;

              return (
                <button
                  key={imageIndex}
                  type="button"
                  aria-label={`Lihat foto ${imageIndex + 1}`}
                  aria-pressed={isSelected}
                  onClick={() => setActivePhotoIndex(imageIndex)}
                  style={{
                    padding: 0,
                    background: 'none',
                    cursor: 'pointer',
                    flexShrink: 0,
                    width: '60px',
                    height: '42px',
                    overflow: 'hidden',
                    borderRadius: 'var(--radius-xs)',
                    border: isSelected ? '2px solid var(--accent)' : '2px solid transparent',
                    opacity: isSelected ? 1 : 0.6,
                    transition: 'border-color 0.2s ease, opacity 0.2s ease',
                  }}
                >
                  <SafeImage
                    src={imageUrl}
                    alt=""
                    width={60}
                    height={42}
                    sizes="60px"
                    {...widthSrcSet(imageUrl, [120, 240])}
                    loading="lazy"
                    iconSize={16}
                    style={{
                      width: '100%',
                      height: '100%',
                      objectFit: 'cover',
                      display: 'block',
                    }}
                  />
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
