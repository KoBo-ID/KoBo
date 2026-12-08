import type { PartnerConnectionView } from '@kobo/shared/types';
import React from 'react';
import { Link } from 'react-router-dom';

import { formatChatTime, MATCH_BASE } from '../../lib/matching';
import '../../styles/matching.css';
import '../../styles/matching-chat.css';

export const ConversationList: React.FC<{ connections: PartnerConnectionView[]; activeId?: string }> = ({ connections, activeId }) => (
  <ul className="mc-convs" aria-label="Percakapan">
    {connections.map((connection) => {
      const ended = !!connection.endedAt;
      const when = connection.lastMessage?.createdAt ?? connection.createdAt;
      return (
        <li key={connection.id}>
          <Link
            to={`${MATCH_BASE}/pesan/${connection.id}`}
            className="mc-conv"
            aria-current={connection.id === activeId ? 'page' : undefined}
          >
            <span className="mc-conv__main">
              <span className="mc-conv__name">{connection.partner.displayName}</span>
              <span className="mc-conv__last">
                {connection.lastMessage ? `${connection.lastMessage.mine ? 'Kamu: ' : ''}${connection.lastMessage.body}` : 'Belum ada pesan'}
              </span>
            </span>
            <span className="mc-conv__side">
              <span className="mt-small mt-muted">{formatChatTime(when)}</span>
              {ended && <span className="mc-tag" data-tone="off">Berakhir</span>}
              {connection.unread > 0 && <span className="mt-count" aria-label={`${connection.unread} pesan belum dibaca`}>{connection.unread > 99 ? '99+' : connection.unread}</span>}
            </span>
          </Link>
        </li>
      );
    })}
  </ul>
);
