import { ImageOff } from 'lucide-react';
import React, { useState } from 'react';

type SafeImageProps = React.ImgHTMLAttributes<HTMLImageElement> & {
  placeholderStyle?: React.CSSProperties;
  iconSize?: number;
};

export const widthSrcSet = (src: string | undefined, widths: number[]): { srcSet?: string } => {
  if (!src || !/[?&]w=\d+/.test(src)) {
    return {};
  }
  const entries = widths.map(
    (width) => `${src.replace(/([?&])w=\d+/, `$1w=${width}`)} ${width}w`,
  );

  return { srcSet: entries.join(', ') };
};

export const SafeImage: React.FC<SafeImageProps> = ({
  placeholderStyle,
  iconSize = 24,
  onError,
  ...img
}) => {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const src = typeof img.src === 'string' ? img.src : '';

  if (!src || failedSrc === src) {
    const { style, className, onClick, onMouseEnter, onMouseLeave, alt } = img;
    return (
      <div
        role={alt ? 'img' : undefined}
        aria-label={alt || undefined}
        aria-hidden={alt ? undefined : true}
        className={className}
        onClick={onClick as React.MouseEventHandler<HTMLDivElement> | undefined}
        onMouseEnter={onMouseEnter as React.MouseEventHandler<HTMLDivElement> | undefined}
        onMouseLeave={onMouseLeave as React.MouseEventHandler<HTMLDivElement> | undefined}
        style={{
          ...style,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'var(--bg-muted)',
          color: 'var(--text-muted)',
          ...placeholderStyle,
        }}
      >
        <ImageOff size={iconSize} aria-hidden="true" />
      </div>
    );
  }

  return (
    <img
      decoding="async"
      {...img}
      onError={(event) => {
        setFailedSrc(src);
        onError?.(event);
      }}
    />
  );
};
