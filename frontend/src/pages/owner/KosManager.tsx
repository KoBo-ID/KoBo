import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  Edit,
  Eye,
  Footprints,
  Images,
  MapPin,
  MoreHorizontal,
  Plus,
  ScrollText,
  Trash2,
} from 'lucide-react';
import React, { useState } from 'react';
import { Link } from 'react-router-dom';

import type { BoardRoom, OwnerKos } from '../../../../backend/src/trpc/router';
import { KosFormModal } from '../../components/owner/KosFormModal';
import { KosPhotosModal } from '../../components/owner/KosPhotosModal';
import { KosRulesModal } from '../../components/owner/KosRulesModal';
import { KosSectionNav } from '../../components/owner/KosSectionNav';
import { OwnerPageHeader } from '../../components/owner/OwnerPageHeader';
import { STATUS_META } from '../../components/owner/RoomOccupancyBoard';
import { RulesCard } from '../../components/owner/RulesCard';
import { WaitlistPanel } from '../../components/owner/WaitlistPanel';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { Modal } from '../../components/ui/Modal';
import { Popover } from '../../components/ui/Popover';
import { SafeImage } from '../../components/ui/SafeImage';
import { Select } from '../../components/ui/Select';
import { useDocumentTitle } from '../../hooks/useDocumentTitle';
import { messageForError } from '../../lib/errors';
import { useOwnerGate } from '../../lib/owner';
import { formatRupiah, useOwnerWorkspace } from '../../lib/ownerWorkspace';
import { useTRPC } from '../../lib/trpc';
import { useAppStore } from '../../store/AppContext';
import '../../styles/owner-kos.css';

const DEFAULT_ROOM_PRICE_MONTHLY = 1_650_000;

const KOS_SECTIONS = [
  { id: 'properti', label: 'Properti' },
  { id: 'kamar', label: 'Kamar' },
  { id: 'tata-tertib', label: 'Tata tertib dan denda' },
];

export const KosManager: React.FC = () => {
  useDocumentTitle('Kelola properti');
  const { addToast } = useAppStore();
  const { selectedKos } = useOwnerWorkspace();
  const gate = useOwnerGate();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const deleteKosMutation = useMutation(trpc.owner.kos.delete.mutationOptions());
  const createRoomMutation = useMutation(trpc.owner.room.create.mutationOptions());
  const updateRoomMutation = useMutation(trpc.owner.room.update.mutationOptions());
  const deleteRoomMutation = useMutation(trpc.owner.room.delete.mutationOptions());

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: trpc.owner.pathKey() });
    void queryClient.invalidateQueries({ queryKey: trpc.kos.pathKey() });
  };
  const attempt = async (
    job: () => Promise<unknown>,
    okMessage: string | ((result: unknown) => string),
  ) => {
    try {
      const result = await job();
      addToast(typeof okMessage === 'function' ? okMessage(result) : okMessage, 'success');
      return true;
    } catch (error) {
      addToast(messageForError(error), 'error');
      return false;
    } finally {
      refresh();
    }
  };

  const [editingKos, setEditingKos] = useState<OwnerKos | null>(null);
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [roomModalKosId, setRoomModalKosId] = useState<string | null>(null);
  const [editingRoom, setEditingRoom] = useState<BoardRoom | null>(null);
  const [photosKos, setPhotosKos] = useState<OwnerKos | null>(null);
  const [rulesKos, setRulesKos] = useState<OwnerKos | null>(null);
  const [isConfirmingKosDelete, setIsConfirmingKosDelete] = useState(false);
  const [confirmRoomId, setConfirmRoomId] = useState<string | null>(null);

  const [roomNumber, setRoomNumber] = useState('');
  const [floor, setFloor] = useState(1);
  const [roomType, setRoomType] = useState('Deluxe AC');
  const [priceMonthly, setPriceMonthly] = useState(DEFAULT_ROOM_PRICE_MONTHLY);
  const [size, setSize] = useState('3 x 4 m');
  const [bedType, setBedType] = useState('Single Bed 120x200');
  const [maxOccupants, setMaxOccupants] = useState(1);
  const [perPerson, setPerPerson] = useState('');
  const [isPerPersonTouched, setIsPerPersonTouched] = useState(false);

  const perPersonValue = perPerson.trim() === '' ? null : Number(perPerson);
  const isInvalidPerPerson =
    maxOccupants >= 2 &&
    perPersonValue !== null &&
    (!Number.isInteger(perPersonValue) || perPersonValue < 1);
  const perPersonError = isInvalidPerPerson ? 'Harga per orang minimal Rp 1.' : undefined;

  const openAddRoom = (kosId: string) => {
    setEditingRoom(null);
    setRoomNumber('');
    setFloor(1);
    setRoomType('Deluxe AC');
    setPriceMonthly(DEFAULT_ROOM_PRICE_MONTHLY);
    setSize('3 x 4 m');
    setBedType('Single Bed 120x200');
    setMaxOccupants(1);
    setPerPerson('');
    setIsPerPersonTouched(false);
    setRoomModalKosId(kosId);
  };
  const openEditRoom = (kosId: string, room: BoardRoom) => {
    setEditingRoom(room);
    setRoomNumber(room.roomNumber);
    setFloor(room.floor);
    setRoomType(room.type);
    setPriceMonthly(room.priceMonthly);
    setSize(room.size);
    setBedType(room.bedType);
    setMaxOccupants(room.maxOccupants);
    setPerPerson(room.pricePerPersonMonthly != null ? String(room.pricePerPersonMonthly) : '');
    setIsPerPersonTouched(false);
    setRoomModalKosId(kosId);
  };

  const handleSaveRoom = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!roomModalKosId) {
      return;
    }
    if (perPersonError) {
      setIsPerPersonTouched(true);
      return;
    }

    const fields = {
      roomNumber,
      floor: Number(floor),
      type: roomType,
      size,
      bedType,
      priceMonthly: Number(priceMonthly),
      maxOccupants,
      pricePerPersonMonthly: maxOccupants >= 2 ? perPersonValue : null,
    };
    const isSaved = await attempt(
      () =>
        editingRoom
          ? updateRoomMutation.mutateAsync({
              kosId: roomModalKosId,
              roomId: editingRoom.id,
              ...fields,
            })
          : createRoomMutation.mutateAsync({ kosId: roomModalKosId, ...fields }),
      editingRoom
        ? `Kamar ${roomNumber} berhasil diperbarui.`
        : `Kamar ${roomNumber} berhasil ditambahkan!`,
    );
    if (isSaved) {
      setRoomNumber('');
      setEditingRoom(null);
      setRoomModalKosId(null);
    }
  };

  const handleDeleteKos = async (kosId: string) => {
    await attempt(
      () => deleteKosMutation.mutateAsync({ kosId }),
      (result) =>
        (result as { archived?: boolean }).archived
          ? 'Properti kos diarsipkan. Riwayat sewa dan pembayarannya tetap tersimpan.'
          : 'Properti kos telah dihapus.',
    );
    setIsConfirmingKosDelete(false);
  };

  const handleDeleteRoom = async (kosId: string, roomId: string) => {
    await attempt(
      () => deleteRoomMutation.mutateAsync({ kosId, roomId }),
      (result) =>
        (result as { archived?: boolean }).archived
          ? 'Kamar diarsipkan. Riwayat sewa dan pembayarannya tetap tersimpan.'
          : 'Kamar berhasil dihapus.',
    );
    setConfirmRoomId(null);
  };

  const openCreate = () => {
    if (!gate.approved) {
      gate.openDocs();
      return;
    }
    setEditingKos(null);
    setIsFormOpen(true);
  };
  const kos = selectedKos;
  const createButton = (id: string) => (
    <span className="os-gate">
      <Button
        variant="primary"
        size="md"
        onClick={openCreate}
        icon={<Plus size={16} />}
        aria-disabled={gate.approved ? undefined : 'true'}
        aria-describedby={gate.approved ? undefined : `${id}-reason`}
        style={{ minHeight: 40, opacity: gate.approved ? 1 : 0.6 }}
      >
        Tambah kos
      </Button>
      {!gate.approved && (
        <span id={`${id}-reason`} className="os-gate__reason">
          {gate.reason}{' '}
          <button type="button" className="os-gate__link" onClick={gate.openDocs}>
            Buka dokumen
          </button>
        </span>
      )}
    </span>
  );

  return (
    <div className="app-container owner-page owner-kos">
      <OwnerPageHeader
        title="Kelola properti"
        actions={createButton('kos-create-top')}
      />

      {!kos && (
        <section className="owner-kos__empty">
          <h2>Daftarkan kos pertama Anda</h2>
          <p>
            Properti yang terdaftar muncul di pencarian KoBo dan di papan okupansi Anda. Siapkan hal berikut:
          </p>
          <ul>
            <li>Nama, alamat, dan jenis kos (putra, putri, atau campur)</li>
            <li>Foto kos dan fasilitas utama</li>
            <li>Daftar kamar dengan tipe, ukuran, dan harga sewa bulanan</li>
          </ul>
          {createButton('kos-create-empty')}
        </section>
      )}

      {kos && (
        <>
          <KosSectionNav sections={KOS_SECTIONS} />
          <section
            id="properti"
            className="os-card owner-kos__identity-card"
            aria-label="Properti aktif"
          >
            <div className="owner-kos__head">
              <div className="owner-kos__identity">
                {kos.image ? (
                  <SafeImage src={kos.image} alt={kos.name} className="owner-kos__photo" />
                ) : (
                  <div aria-hidden="true" className="owner-kos__photo" />
                )}
                <div className="owner-kos__meta">
                  <span className="owner-kos__badge">{kos.gender.toLowerCase()}</span>
                  <h2 className="owner-kos__name">{kos.name}</h2>
                  <p className="owner-kos__line">
                    <MapPin size={14} />
                    <span>{kos.address}</span>
                  </p>
                  {kos.nearestCampus && kos.nearestCampus.meters !== null && (
                    <p className="owner-kos__line owner-kos__line--accent">
                      <Footprints size={14} />
                      <span>
                        {kos.nearestCampus.meters} m ke {kos.nearestCampus.shortName}
                      </span>
                    </p>
                  )}
                </div>
              </div>

              <div className="owner-kos__actions">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setEditingKos(kos);
                    setIsFormOpen(true);
                  }}
                  icon={<Edit size={14} />}
                >
                  Edit kos
                </Button>
                <Popover
                  role="menu"
                  label="Aksi kos"
                  panelClassName="kobo-menu"
                  trigger={(triggerProps) => (
                    <button
                      {...triggerProps}
                      type="button"
                      className="owner-kos__icon-btn"
                      aria-label="Aksi lainnya"
                    >
                      <MoreHorizontal size={18} />
                    </button>
                  )}
                >
                  {({ close }) => (
                    <>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          close();
                          setPhotosKos(kos);
                        }}
                      >
                        <Images size={15} /> Kelola foto
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          close();
                          setRulesKos(kos);
                        }}
                      >
                        <ScrollText size={15} /> Tata tertib
                      </button>
                      <Link
                        to={`/kos/${kos.id}`}
                        role="menuitem"
                        className="kobo-menu__link"
                        onClick={close}
                      >
                        <Eye size={15} /> Lihat halaman publik
                      </Link>
                      <div className="kobo-menu__sep" role="separator" />
                      <button
                        type="button"
                        role="menuitem"
                        className="is-danger"
                        onClick={() => {
                          close();
                          setIsConfirmingKosDelete(true);
                        }}
                      >
                        <Trash2 size={15} /> Hapus kos
                      </button>
                    </>
                  )}
                </Popover>
              </div>
            </div>

            {isConfirmingKosDelete && (
              <div className="owner-kos__confirm" role="alert">
                <span>
                  Hapus {kos.name} beserta seluruh kamarnya? Jika kos ini pernah disewa, kos akan diarsipkan (disembunyikan) dan riwayat pembayarannya tetap tersimpan.
                </span>
                <div className="owner-kos__confirm-actions">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setIsConfirmingKosDelete(false)}
                  >
                    Batal
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    isLoading={deleteKosMutation.isPending}
                    onClick={() => void handleDeleteKos(kos.id)}
                  >
                    Hapus
                  </Button>
                </div>
              </div>
            )}
          </section>

          <section id="kamar" className="os-card" aria-labelledby="owner-rooms-title">
            <div className="os-card__head">
              <h2 id="owner-rooms-title" className="os-card__title">
                Daftar kamar <span>{kos.totalRooms} kamar</span>
              </h2>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => openAddRoom(kos.id)}
                icon={<Plus size={14} />}
                style={{ minHeight: 40 }}
              >
                Tambah kamar
              </Button>
            </div>

            {kos.rooms.length === 0 ? (
              <p className="owner-kos__section-hint">
                Belum ada kamar. Tambahkan kamar pertama agar kos ini bisa dipesan.
              </p>
            ) : (
              <div className="kobo-table-wrap">
                <table className="kobo-table kobo-table--labels" role="table">
                  <caption className="owner-kos__sr">Daftar kamar {kos.name}</caption>
                  <thead role="rowgroup">
                    <tr role="row">
                      <th role="columnheader" scope="col">Kamar</th>
                      <th role="columnheader" scope="col">Lantai</th>
                      <th role="columnheader" scope="col">Tipe &amp; ukuran</th>
                      <th role="columnheader" scope="col" className="kobo-table__right">
                        Harga sewa
                      </th>
                      <th role="columnheader" scope="col">Status</th>
                      <th role="columnheader" scope="col">Penghuni</th>
                      <th role="columnheader" scope="col">
                        <span className="owner-kos__sr">Aksi</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody role="rowgroup">
                    {kos.rooms.map((room) =>
                      confirmRoomId === room.id ? (
                        <tr role="row" key={room.id}>
                          <td role="cell" colSpan={7} className="owner-kos__confirmcell">
                            <div className="owner-kos__confirm" role="alert">
                              <span>Hapus Kamar {room.roomNumber}?</span>
                              <div className="owner-kos__confirm-actions">
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => setConfirmRoomId(null)}
                                >
                                  Batal
                                </Button>
                                <Button
                                  variant="danger"
                                  size="sm"
                                  isLoading={deleteRoomMutation.isPending}
                                  onClick={() => void handleDeleteRoom(kos.id, room.id)}
                                >
                                  Hapus
                                </Button>
                              </div>
                            </div>
                          </td>
                        </tr>
                      ) : (
                        <tr role="row" key={room.id}>
                          <td role="cell" data-label="Kamar" className="kobo-table__strong">
                            {room.roomNumber}
                          </td>
                          <td role="cell" data-label="Lantai">Lt. {room.floor}</td>
                          <td role="cell" data-label="Tipe &amp; ukuran">
                            {room.type} <span className="kobo-table__muted">({room.size})</span>
                          </td>
                          <td
                            role="cell"
                            data-label="Harga sewa"
                            className="kobo-table__num kobo-table__right"
                          >
                            {formatRupiah(room.priceMonthly)}
                          </td>
                          <td role="cell" data-label="Status">
                            <span
                              className={
                                room.status === 'vacant'
                                  ? 'kobo-status kobo-status--hollow'
                                  : 'kobo-status'
                              }
                              style={{ ['--dot' as string]: STATUS_META[room.status].dot }}
                            >
                              <span className="kobo-status__dot" aria-hidden="true" />
                              {STATUS_META[room.status].label}
                            </span>
                          </td>
                          <td role="cell" data-label="Penghuni" className="kobo-table__muted">
                            {room.tenant?.name || '-'}
                          </td>
                          <td role="cell" className="owner-kos__actioncell">
                            <Popover
                              role="menu"
                              label={`Aksi Kamar ${room.roomNumber}`}
                              panelClassName="kobo-menu"
                              trigger={(triggerProps) => (
                                <button
                                  {...triggerProps}
                                  type="button"
                                  className="owner-kos__icon-btn owner-kos__icon-btn--quiet"
                                  aria-label={`Aksi Kamar ${room.roomNumber}`}
                                >
                                  <MoreHorizontal size={18} />
                                </button>
                              )}
                            >
                              {({ close }) => (
                                <>
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                      close();
                                      openEditRoom(kos.id, room);
                                    }}
                                  >
                                    <Edit size={15} /> Edit kamar
                                  </button>
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className="is-danger"
                                    onClick={() => {
                                      close();
                                      setConfirmRoomId(room.id);
                                    }}
                                  >
                                    <Trash2 size={15} /> Hapus kamar
                                  </button>
                                </>
                              )}
                            </Popover>
                          </td>
                        </tr>
                      ),
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <RulesCard kosId={kos.id} onEdit={() => setRulesKos(kos)} />

          <WaitlistPanel kosId={kos.id} kosName={kos.name} />
        </>
      )}

      {isFormOpen && (
        <KosFormModal
          isOpen={isFormOpen}
          onClose={() => {
            setIsFormOpen(false);
            setEditingKos(null);
          }}
          existingKos={editingKos}
        />
      )}

      {photosKos && (
        <KosPhotosModal
          kosId={photosKos.id}
          kosName={photosKos.name}
          onClose={() => setPhotosKos(null)}
        />
      )}
      {rulesKos && (
        <KosRulesModal
          kosId={rulesKos.id}
          kosName={rulesKos.name}
          onClose={() => setRulesKos(null)}
        />
      )}

      {roomModalKosId && (
        <Modal
          isOpen={!!roomModalKosId}
          onClose={() => {
            setRoomModalKosId(null);
            setEditingRoom(null);
          }}
          title={
            editingRoom ? `Edit Kamar ${editingRoom.roomNumber}` : 'Tambah Kamar Baru ke Properti'
          }
          maxWidth="sm"
        >
          <form
            onSubmit={handleSaveRoom}
            style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}
          >
            <Input
              label="Nomor / Nama Kamar"
              value={roomNumber}
              onChange={(event) => setRoomNumber(event.target.value)}
              placeholder="Contoh: 105 atau B2"
              required
            />
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
              <Input
                label="Lantai Gedung"
                type="number"
                value={floor}
                onChange={(event) => setFloor(Number(event.target.value))}
                min={1}
                required
              />
              <Input
                label="Ukuran Kamar"
                value={size}
                onChange={(event) => setSize(event.target.value)}
                placeholder="3 x 4 m"
                required
              />
            </div>
            <Input
              label="Tipe Kamar"
              value={roomType}
              onChange={(event) => setRoomType(event.target.value)}
              placeholder="Deluxe AC"
              required
            />
            <Input
              label="Tipe Kasur"
              value={bedType}
              onChange={(event) => setBedType(event.target.value)}
              placeholder="Single Bed 120x200"
              required
            />
            <Input
              label="Harga Sewa Bulanan (Rp)"
              type="number"
              value={priceMonthly}
              onChange={(event) => setPriceMonthly(Number(event.target.value))}
              helperText="Penyewa yang sudah ada tetap membayar harga yang disepakati."
              required
            />
            <Select
              label="Kapasitas kamar"
              value={String(maxOccupants)}
              onChange={(event) => setMaxOccupants(Number(event.target.value))}
              options={[
                { value: '1', label: '1 orang' },
                { value: '2', label: '2 orang' },
                { value: '3', label: '3 orang' },
                { value: '4', label: '4 orang' },
              ]}
            />
            {maxOccupants >= 2 && (
              <Input
                label="Harga per orang / bulan (opsional)"
                type="number"
                inputMode="numeric"
                min={1}
                value={perPerson}
                onChange={(event) => setPerPerson(event.target.value)}
                onBlur={() => setIsPerPersonTouched(true)}
                error={isPerPersonTouched ? perPersonError : undefined}
                helperText="Kosongkan jika harga per kamar."
              />
            )}

            <div
              style={{
                display: 'flex',
                justifyContent: 'flex-end',
                gap: '0.75rem',
                marginTop: '0.5rem',
              }}
            >
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setRoomModalKosId(null);
                  setEditingRoom(null);
                }}
              >
                Batal
              </Button>
              <Button type="submit" variant="primary" size="sm" icon={<CheckCircle2 size={16} />}>
                {editingRoom ? 'Simpan Perubahan' : 'Simpan Kamar'}
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
};
