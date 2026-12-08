import { AlertCircle, ChevronDown } from 'lucide-react';
import React, { useState } from 'react';

import { formatRupiah } from '../../lib/format';
import { HouseRule } from '../../types';

interface RulesAccordionProps {
  rules: HouseRule[];
}

export const RulesAccordion: React.FC<RulesAccordionProps> = ({ rules }) => {
  const [expandedRuleIds, setExpandedRuleIds] = useState<Set<string>>(() => new Set());
  const isAllExpanded = rules.length > 0 && expandedRuleIds.size === rules.length;

  const handleToggleAll = () => {
    const nextIds = isAllExpanded ? new Set<string>() : new Set(rules.map((rule) => rule.id));
    setExpandedRuleIds(nextIds);
  };

  const handleToggleRule = (ruleId: string) => {
    setExpandedRuleIds((currentIds) => {
      const nextIds = new Set(currentIds);

      if (nextIds.has(ruleId)) {
        nextIds.delete(ruleId);
      } else {
        nextIds.add(ruleId);
      }

      return nextIds;
    });
  };

  return (
    <section className="kos-rules detail-card">
      <div className="section-head">
        <div>
          <h2 className="section-title">Tata tertib dan denda</h2>
        </div>
        {rules.length > 1 && (
          <button type="button" className="kos-rules__all" onClick={handleToggleAll}>
            {isAllExpanded ? 'Tutup semua' : 'Buka semua'}
          </button>
        )}
      </div>

      {rules.length === 0 ? (
        <p
          style={{
            margin: 0,
            padding: '0.9rem 1rem',
            border: '1px dashed var(--border-strong)',
            borderRadius: 'var(--radius-md)',
            color: 'var(--text-muted)',
            fontSize: 'var(--step--1)',
          }}
        >
          Pemilik belum mengisi tata tertib dan denda.
        </p>
      ) : (
        <div className="kos-rules__groups">
          {rules.map((rule) => {
            const isExpanded = expandedRuleIds.has(rule.id);
            const panelId = `kos-rule-panel-${rule.id}`;

            return (
              <section key={rule.id} className="kos-rules__group">
                <h3 className="kos-rules__heading">
                  <button
                    type="button"
                    onClick={() => handleToggleRule(rule.id)}
                    className="kos-rules__toggle"
                    aria-expanded={isExpanded}
                    aria-controls={panelId}
                  >
                    <span className="kos-rules__label">
                      <span className="kos-rules__title">{rule.categoryTitle}</span>
                      <span className="kos-rules__count">{rule.rules.length} aturan</span>
                    </span>
                    <span className="kos-rules__aside">
                      {rule.penaltyAmount != null && (
                        <span className="kos-rules__fine">
                          Denda {formatRupiah(rule.penaltyAmount)}
                        </span>
                      )}
                      <ChevronDown
                        size={18}
                        color="var(--text-muted)"
                        aria-hidden="true"
                        style={{
                          transform: isExpanded ? 'rotate(180deg)' : 'rotate(0deg)',
                          transition: 'transform var(--duration-fast) var(--ease-out-spring)',
                        }}
                      />
                    </span>
                  </button>
                </h3>

                <div id={panelId} hidden={!isExpanded} className="kos-rules__panel">
                  <ul>
                    {rule.rules.map((ruleText, ruleIndex) => (
                      <li key={ruleIndex}>{ruleText}</li>
                    ))}
                  </ul>
                  {rule.penaltyClause && (
                    <div className="kos-rules__clause">
                      <AlertCircle
                        size={16}
                        style={{ flexShrink: 0, marginTop: '0.1rem' }}
                        aria-hidden="true"
                      />
                      <span>{rule.penaltyClause}</span>
                    </div>
                  )}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </section>
  );
};
