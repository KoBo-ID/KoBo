import { ArrowLeft } from 'lucide-react';
import React from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

interface BackButtonProps {
  label?: string;
  style?: React.CSSProperties;
}

export const BackButton: React.FC<BackButtonProps> = ({ label = 'Kembali', style }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const canGoBack = location.key !== 'default';

  const handleClick = () => {
    if (canGoBack) {
      navigate(-1);
      return;
    }
    navigate('/');
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      className="kobo-back"
      aria-label={label}
      style={style}
    >
      <ArrowLeft size={15} />
      <span>{label}</span>
    </button>
  );
};
