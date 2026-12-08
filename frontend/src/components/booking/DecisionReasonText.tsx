import type { ApplicationDecisionReason } from '@kobo/shared/types';
import React from 'react';

import { decisionReasonSentence } from '../../lib/decisionReason';

interface DecisionReasonTextProps {
  reason: ApplicationDecisionReason | null;
  note: string | null;
}

export const DecisionReasonText: React.FC<DecisionReasonTextProps> = ({ reason, note }) => {
  const sentence = decisionReasonSentence(reason, note);

  return (
    <div className="mk-row__note" data-testid="decision-reason">
      {sentence && <p style={{ margin: 0 }}>Alasan: {sentence}</p>}
      {note && <p style={{ margin: 0 }}>Catatan pemilik: &ldquo;{note}&rdquo;</p>}
      <p style={{ margin: 0 }}>Tidak ada biaya yang ditagihkan untuk pengajuan ini.</p>
    </div>
  );
};
