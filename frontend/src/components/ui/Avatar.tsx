import React, { useState } from 'react';

const INITIAL_FONT_SCALE = 0.42;

interface AvatarProps {
  src?: string | null;
  name: string;
  size: number;
  style?: React.CSSProperties;
}

export const Avatar: React.FC<AvatarProps> = ({ src, name, size, style }) => {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const baseStyle: React.CSSProperties = {
    width: `${size}px`,
    height: `${size}px`,
    borderRadius: '50%',
    flexShrink: 0,
    ...style,
  };

  if (src && failedSrc !== src) {
    return (
      <img
        src={src}
        alt={name}
        onError={() => setFailedSrc(src)}
        style={{ ...baseStyle, objectFit: 'cover' }}
      />
    );
  }

  return (
    <div
      role="img"
      aria-label={name}
      style={{
        ...baseStyle,
        backgroundColor: 'var(--primary-light)',
        color: 'var(--primary)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontWeight: 800,
        fontSize: `${Math.round(size * INITIAL_FONT_SCALE)}px`,
      }}
    >
      {name.trim().charAt(0).toUpperCase() || '?'}
    </div>
  );
};
