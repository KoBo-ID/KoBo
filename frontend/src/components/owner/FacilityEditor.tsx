import {
  FACILITY_GROUPS,
  FACILITY_PRESETS,
  scopeOfGroup,
  type FacilityGroup,
  type FacilityItem,
  type FacilityScope,
} from '@kobo/shared/facilities';
import { Check, Plus, X } from 'lucide-react';
import React, { useId, useState } from 'react';

import { Button } from '../ui/Button';

interface FacilityEditorProps {
  scope: FacilityScope;
  value: FacilityItem[];
  onChange: (next: FacilityItem[]) => void;
}

const sameItem = (item: FacilityItem, label: string, scope: FacilityScope) =>
  item.scope === scope && item.label.toLowerCase() === label.toLowerCase();

export const FacilityEditor: React.FC<FacilityEditorProps> = ({ scope, value, onChange }) => {
  const baseId = useId();
  const groups = FACILITY_GROUPS.filter((group) => group.scope === scope && group.id !== 'LAINNYA');
  const mine = value.filter((item) => item.scope === scope);
  const [custom, setCustom] = useState('');
  const [customGroup, setCustomGroup] = useState<FacilityGroup>(
    scope === 'KAMAR' ? 'KAMAR' : 'LAINNYA',
  );

  const add = (label: string, group: FacilityGroup) => {
    const clean = label.trim();

    if (!clean || value.some((item) => sameItem(item, clean, scope))) {
      return;
    }

    onChange([...value, { label: clean, scope: scopeOfGroup(group), group, status: 'INCLUDED' }]);
  };

  const remove = (label: string) =>
    onChange(value.filter((item) => !sameItem(item, label, scope)));

  const patch = (label: string, change: Partial<FacilityItem>) =>
    onChange(
      value.map((item) => (sameItem(item, label, scope) ? { ...item, ...change } : item)),
    );

  return (
    <div className="okf-facilities">
      {groups.map((facilityGroup) => {
        const presets = FACILITY_PRESETS.filter((preset) => preset.group === facilityGroup.id);

        return (
          <div
            key={facilityGroup.id}
            role="group"
            aria-labelledby={`${baseId}-${facilityGroup.id}`}
            className="okf-facilities__group"
          >
            {scope === 'GEDUNG' && (
              <p id={`${baseId}-${facilityGroup.id}`} className="okf-facilities__title">
                {facilityGroup.label}
              </p>
            )}
            <div className="okf-chips">
              {presets.map((preset) => {
                const isSelected = mine.some((item) => sameItem(item, preset.label, scope));

                return (
                  <button
                    key={preset.label}
                    type="button"
                    className="okf-chip"
                    aria-pressed={isSelected}
                    onClick={() =>
                      isSelected ? remove(preset.label) : add(preset.label, preset.group)
                    }
                  >
                    {isSelected && <Check size={13} aria-hidden="true" />}
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}

      <div className="okf-facilities__custom">
        <label htmlFor={`${baseId}-custom`} className="okf-label">
          Tambah fasilitas lain
        </label>
        <div className="okf-facilities__customrow">
          <input
            id={`${baseId}-custom`}
            className="okf-input"
            value={custom}
            maxLength={60}
            placeholder={scope === 'KAMAR' ? 'Contoh: Jendela arah luar' : 'Contoh: Mushola'}
            onChange={(event) => setCustom(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                add(custom, customGroup);
                setCustom('');
              }
            }}
          />
          {scope === 'GEDUNG' && (
            <select
              className="okf-input"
              aria-label="Kelompok fasilitas"
              value={customGroup}
              onChange={(event) => setCustomGroup(event.target.value as FacilityGroup)}
            >
              {FACILITY_GROUPS.filter((group) => group.scope === 'GEDUNG').map((group) => (
                <option key={group.id} value={group.id}>
                  {group.label}
                </option>
              ))}
            </select>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            icon={<Plus size={14} />}
            disabled={!custom.trim()}
            onClick={() => {
              add(custom, customGroup);
              setCustom('');
            }}
          >
            Tambah
          </Button>
        </div>
      </div>

      {mine.length > 0 && (
        <ul
          className="okf-facilities__list"
          aria-label={`Fasilitas ${scope === 'KAMAR' ? 'kamar' : 'gedung'} yang dipilih`}
        >
          {mine.map((item) => (
            <li key={item.label} className="okf-facrow">
              <span className="okf-facrow__label">{item.label}</span>
              <select
                className="okf-input"
                aria-label={`Status ${item.label}`}
                value={item.status}
                onChange={(event) =>
                  patch(item.label, {
                    status: event.target.value as FacilityItem['status'],
                    ...(event.target.value === 'INCLUDED' ? { fee: null } : {}),
                  })
                }
              >
                <option value="INCLUDED">Termasuk sewa</option>
                <option value="PAID">Berbayar</option>
              </select>
              <input
                className="okf-input"
                aria-label={`Biaya ${item.label} (Rp)`}
                type="number"
                inputMode="numeric"
                min={0}
                max={10000000}
                placeholder={item.status === 'PAID' ? 'Biaya (Rp)' : '-'}
                disabled={item.status !== 'PAID'}
                value={item.fee ?? ''}
                onChange={(event) =>
                  patch(item.label, {
                    fee: event.target.value === '' ? null : Number(event.target.value),
                  })
                }
              />
              <input
                className="okf-input"
                aria-label={`Catatan ${item.label}`}
                maxLength={80}
                placeholder="Catatan, mis. 100 Mbps"
                value={item.note ?? ''}
                onChange={(event) => patch(item.label, { note: event.target.value })}
              />
              <button
                type="button"
                className="okf-facrow__remove"
                aria-label={`Hapus ${item.label}`}
                onClick={() => remove(item.label)}
              >
                <X size={15} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
