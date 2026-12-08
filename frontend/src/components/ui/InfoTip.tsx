import { Info } from 'lucide-react';
import React from 'react';

import { Popover } from './Popover';

interface InfoTipProps {
  label: string;
  children: React.ReactNode;
}

export const InfoTip: React.FC<InfoTipProps> = ({ label, children }) => (
  <Popover
    role="dialog"
    align="left"
    label={`Info: ${label}`}
    panelClassName="kobo-infotip"
    trigger={(triggerProps) => (
      <button {...triggerProps} type="button" className="kobo-infotip__btn" aria-label={`Info: ${label}`}>
        <Info size={15} aria-hidden="true" />
      </button>
    )}
  >
    {() => <p className="kobo-infotip__text">{children}</p>}
  </Popover>
);
