import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import React, { useEffect, useState } from 'react';

import { messageForError } from '../../lib/errors';
import { useTRPC } from '../../lib/trpc';
import { useAppStore } from '../../store/AppContext';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { Modal } from '../ui/Modal';
import { Notice } from '../ui/Notice';

const MAX_GROUPS = 10;

interface Group {
  categoryTitle: string;
  linesText: string;
  fine: string;
  clause: string;
}

const createEmptyGroup = (): Group => ({
  categoryTitle: '',
  linesText: '',
  fine: '',
  clause: '',
});

const parseRuleLines = (text: string) => {
  const trimmedLines = text.split('\n').map((line) => line.trim());

  return trimmedLines.filter(Boolean);
};

function toRuleGroupPayload(group: Group) {
  const optionalFields: { penaltyAmount?: number; penaltyClause?: string } = {};

  if (group.fine.trim()) {
    optionalFields.penaltyAmount = Number(group.fine);
  }

  if (group.clause.trim()) {
    optionalFields.penaltyClause = group.clause.trim();
  }

  return {
    categoryTitle: group.categoryTitle.trim(),
    rules: parseRuleLines(group.linesText),
    ...optionalFields,
  };
}

interface KosRulesModalProps {
  kosId: string;
  kosName: string;
  onClose: () => void;
}

export const KosRulesModal: React.FC<KosRulesModalProps> = ({ kosId, kosName, onClose }) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { addToast } = useAppStore();
  const detail = useQuery(trpc.kos.detail.queryOptions({ id: kosId }));
  const save = useMutation(trpc.owner.rules.set.mutationOptions());
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (groups !== null || !detail.data) {
      return;
    }

    setGroups(
      detail.data.rules.map((rule) => ({
        categoryTitle: rule.categoryTitle,
        linesText: rule.rules.join('\n'),
        fine: rule.penaltyAmount === null ? '' : String(rule.penaltyAmount),
        clause: rule.penaltyClause ?? '',
      })),
    );
  }, [detail.data, groups]);

  const list = groups ?? [];

  const updateGroup = (index: number, patch: Partial<Group>) =>
    setGroups((previous) =>
      (previous ?? []).map((group, groupIndex) =>
        groupIndex === index ? { ...group, ...patch } : group,
      ),
    );

  const handleSave = async () => {
    setError(null);

    const hasIncompleteGroup = list.some(
      (group) => !group.categoryTitle.trim() || parseRuleLines(group.linesText).length === 0,
    );

    if (hasIncompleteGroup) {
      setError('Isi judul dan minimal satu aturan di setiap kelompok.');
      return;
    }

    try {
      await save.mutateAsync({
        kosId,
        groups: list.map(toRuleGroupPayload),
      });
      addToast('Tata tertib disimpan.', 'success');
      void queryClient.invalidateQueries({ queryKey: trpc.owner.pathKey() });
      void queryClient.invalidateQueries({ queryKey: trpc.kos.pathKey() });
      onClose();
    } catch (caughtError) {
      setError(messageForError(caughtError));
    }
  };

  return (
    <Modal isOpen onClose={onClose} title="Tata Tertib" subtitle={kosName} maxWidth="lg">
      <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        <p style={{ fontSize: 'var(--step--1)', color: 'var(--text-muted)' }}>
          Kelompok aturan ini tampil di halaman kos. Calon penyewa membacanya sebelum mengajukan
          sewa.
        </p>
        {detail.isPending && (
          <p role="status" style={{ color: 'var(--text-muted)' }}>
            Memuat tata tertib…
          </p>
        )}
        {detail.isError && (
          <Notice tone="error">Gagal memuat tata tertib. Tutup lalu buka kembali.</Notice>
        )}
        {groups !== null && list.length === 0 && (
          <p style={{ color: 'var(--text-muted)', textAlign: 'center', padding: '1rem 0' }}>
            Belum ada tata tertib.
          </p>
        )}

        {list.map((group, index) => (
          <fieldset
            key={index}
            style={{
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
              padding: '0.85rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.75rem',
              minWidth: 0,
            }}
          >
            <legend
              style={{
                fontSize: 'var(--step--1)',
                fontWeight: 700,
                color: 'var(--text-muted)',
                padding: '0 0.35rem',
              }}
            >
              Kelompok {index + 1}
            </legend>
            <Input
              label="Judul kelompok"
              id={`rules-title-${index}`}
              value={group.categoryTitle}
              maxLength={60}
              onChange={(event) => updateGroup(index, { categoryTitle: event.target.value })}
            />
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
              <label
                htmlFor={`rules-lines-${index}`}
                style={{ fontSize: 'var(--step--1)', fontWeight: 600, color: 'var(--text-main)' }}
              >
                Aturan (satu per baris)
              </label>
              <textarea
                id={`rules-lines-${index}`}
                value={group.linesText}
                rows={4}
                onChange={(event) => updateGroup(index, { linesText: event.target.value })}
                style={{
                  resize: 'vertical',
                  borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--border-strong)',
                  padding: '0.75rem',
                  backgroundColor: 'var(--bg-surface)',
                  color: 'var(--text-main)',
                  font: 'inherit',
                }}
              />
            </div>
            <Input
              label="Denda (Rp)"
              id={`rules-fine-${index}`}
              type="number"
              inputMode="numeric"
              min={0}
              max={10000000}
              value={group.fine}
              onChange={(event) => updateGroup(index, { fine: event.target.value })}
            />
            <Input
              label="Klausul denda (opsional)"
              id={`rules-clause-${index}`}
              value={group.clause}
              maxLength={300}
              onChange={(event) => updateGroup(index, { clause: event.target.value })}
            />
            <div>
              <Button
                variant="ghost"
                size="sm"
                icon={<Trash2 size={15} />}
                onClick={() =>
                  setGroups((previous) =>
                    (previous ?? []).filter((_, otherIndex) => otherIndex !== index),
                  )
                }
              >
                Hapus kelompok
              </Button>
            </div>
          </fieldset>
        ))}

        {groups !== null && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '0.75rem',
              flexWrap: 'wrap',
            }}
          >
            <Button
              variant="ghost"
              size="sm"
              icon={<Plus size={15} />}
              disabled={list.length >= MAX_GROUPS}
              onClick={() => setGroups((previous) => [...(previous ?? []), createEmptyGroup()])}
            >
              Tambah kelompok aturan
            </Button>
            <span style={{ fontSize: 'var(--step--1)', color: 'var(--text-muted)' }}>
              {list.length} dari {MAX_GROUPS} kelompok
            </span>
          </div>
        )}

        {error && <Notice tone="error">{error}</Notice>}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Batal
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={groups === null || save.isPending}
            onClick={() => void handleSave()}
          >
            Simpan tata tertib
          </Button>
        </div>
      </div>
    </Modal>
  );
};
