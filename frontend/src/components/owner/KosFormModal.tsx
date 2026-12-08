import { haversineMeters, parseCoordinates } from '@kobo/shared/domain';
import type { FacilityItem } from '@kobo/shared/facilities';
import { MAX_ROOMS_PER_KOS } from '@kobo/shared/limits';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Building2, CheckCircle2, MapPin, Search } from 'lucide-react';
import React, { useId, useMemo, useRef, useState } from 'react';

import type { OwnerKos } from '../../../../backend/src/trpc/router';
import { CAMPUSES } from '../../data/campuses';
import { messageForError } from '../../lib/errors';
import { isOwnerUnverifiedError, useOwnerGate } from '../../lib/owner';
import { useOwnerWorkspace } from '../../lib/ownerWorkspace';
import { useTRPC } from '../../lib/trpc';
import { useAppStore } from '../../store/AppContext';
import { partnerLabelList, usePartnerCampuses } from '../booking/CampusDiscountCard';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { Modal } from '../ui/Modal';
import { Select } from '../ui/Select';
import { FacilityEditor } from './FacilityEditor';

import '../../styles/owner-form.css';

const MAX_FLOORS = 60;
const MAX_DISCOUNT_AMOUNT = 5_000_000;
const AUTO_LINK_DISTANCE_METERS = 10_000;
const FIELD_IDS: Record<string, string> = {
  name: 'okf-name',
  gender: 'okf-gender',
  address: 'okf-address',
  district: 'okf-district',
  city: 'okf-city',
  lat: 'okf-find',
  electricity: 'okf-electricity',
  floors: 'okf-floors',
  roomCount: 'okf-rooms',
  price: 'okf-price',
  area: 'okf-area',
  discount: 'okf-discount',
  facilities: 'okf-facilities',
};
const CAMPUS_OPTIONS = [
  { value: '', label: 'Pilih kampus terdekat…' },
  ...CAMPUSES.map((campus) => ({ value: campus.id, label: campus.name })),
];

interface KosFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  existingKos?: OwnerKos | null;
}

type Lookup = 'idle' | 'found' | 'area' | 'notfound' | 'error';

const toNumber = (value: string) => (value.trim() === '' ? NaN : Number(value));

const KM_FORMATTER = new Intl.NumberFormat('id-ID', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

function formatCampusDistance(meters: number, index: number): string {
  const formattedDistance =
    meters >= 1000 ? `${KM_FORMATTER.format(meters / 1000)} km` : `${meters} m`;
  const autoLinkSuffix =
    index === 0 && meters <= AUTO_LINK_DISTANCE_METERS ? ' (tertaut otomatis)' : '';

  return `${formattedDistance}${autoLinkSuffix}`;
}

function getPasteResult(
  text: string,
  found: { lat: number; lng: number } | null,
): 'ok' | 'bad' | null {
  if (!text.trim()) {
    return null;
  }

  return found ? 'ok' : 'bad';
}

function getDiscountHelperText(partners: ReturnType<typeof usePartnerCampuses>): string {
  if (partners.isPending) {
    return 'Memuat daftar kampus mitra…';
  }

  if (partners.isError) {
    return 'Berlaku untuk mahasiswa terverifikasi dari kampus mitra KoBo. Daftar kampus gagal dimuat.';
  }

  if (partners.data.length === 0) {
    return 'Berlaku untuk mahasiswa terverifikasi dari kampus mitra KoBo (saat ini belum ada kampus mitra).';
  }

  return `Berlaku untuk mahasiswa terverifikasi dari kampus mitra KoBo (saat ini: ${partnerLabelList(partners.data)}).`;
}

interface SectionProps {
  title: string;
  intro?: string;
  children: React.ReactNode;
}

const Section: React.FC<SectionProps> = ({ title, intro, children }) => {
  const id = useId();
  return (
    <section className="okf-section" role="group" aria-labelledby={id}>
      <div className="okf-section__head">
        <h3 id={id} className="okf-section__title">{title}</h3>
        {intro && <p className="okf-section__intro">{intro}</p>}
      </div>
      {children}
    </section>
  );
};

export const KosFormModal: React.FC<KosFormModalProps> = ({ isOpen, onClose, existingKos }) => {
  const { addToast } = useAppStore();
  const ownerGate = useOwnerGate();
  const { selectKos } = useOwnerWorkspace();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const create = useMutation(trpc.owner.kos.create.mutationOptions());
  const update = useMutation(trpc.owner.kos.update.mutationOptions());
  const resolveAddress = useMutation(trpc.place.resolveAddress.mutationOptions());

  const [name, setName] = useState(existingKos?.name ?? '');
  const [gender, setGender] = useState<string>(existingKos?.gender ?? '');
  const [address, setAddress] = useState(existingKos?.address ?? '');
  const [district, setDistrict] = useState(existingKos?.district ?? '');
  const [city, setCity] = useState(existingKos?.city ?? '');
  const [lat, setLat] = useState(existingKos ? String(existingKos.lat) : '');
  const [lng, setLng] = useState(existingKos ? String(existingKos.lng) : '');
  const [lookup, setLookup] = useState<Lookup>(existingKos ? 'found' : 'idle');
  const [electricityType, setElectricityType] = useState<string>(
    existingKos?.electricityType ?? '',
  );
  const [floors, setFloors] = useState(existingKos?.floors ? String(existingKos.floors) : '');
  const [roomCount, setRoomCount] = useState('');
  const [area, setArea] = useState(
    existingKos?.buildingAreaM2 ? String(existingKos.buildingAreaM2) : '',
  );
  const [priceMonthly, setPriceMonthly] = useState('');
  const partners = usePartnerCampuses();
  const [discount, setDiscount] = useState(
    existingKos ? String(existingKos.studentDiscountAmount) : '',
  );
  const [facilities, setFacilities] = useState<FacilityItem[]>(existingKos?.facilities ?? []);
  const [isCoordsOpen, setIsCoordsOpen] = useState(false);
  const [pasted, setPasted] = useState('');
  const [pasteResult, setPasteResult] = useState<'ok' | 'bad' | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const summaryRef = useRef<HTMLDivElement>(null);

  const point = useMemo(() => {
    const parsedLat = toNumber(lat);
    const parsedLng = toNumber(lng);

    return Number.isFinite(parsedLat) && Number.isFinite(parsedLng)
      ? { lat: parsedLat, lng: parsedLng }
      : null;
  }, [lat, lng]);

  const nearby = useMemo(() => {
    if (!point) {
      return [];
    }

    const withDistances = CAMPUSES.map((candidate) => ({
      campus: candidate,
      meters: haversineMeters(point, candidate.coordinates),
    }));
    const sorted = [...withDistances].sort((first, second) => first.meters - second.meters);

    return sorted.slice(0, 3);
  }, [point]);

  const findLocation = async () => {
    setServerError(null);

    if (address.trim().length < 5) {
      setErrors((previous) => ({
        ...previous,
        address: 'Tulis alamat lengkap dulu, misalnya nama jalan, nomor, dan kelurahan.',
      }));
      return;
    }

    setErrors((previous) => {
      const next = { ...previous };

      delete next.address;
      return next;
    });

    try {
      const addressQuery = city ? `${address}, ${city}` : address;
      const match = await resolveAddress.mutateAsync({ q: addressQuery });

      if (!match) {
        setLookup('notfound');
        return;
      }

      setLat(String(match.lat));
      setLng(String(match.lng));

      if (match.city) {
        setCity(match.city);
      }

      if (match.district) {
        setDistrict(match.district);
      }

      setLookup(match.precision === 'area' ? 'area' : 'found');

      if (match.precision === 'area') {
        setIsCoordsOpen(true);
      }
    } catch {
      setLookup('error');
    }
  };

  const pickCampus = (id: string) => {
    const campus = CAMPUSES.find((candidate) => candidate.id === id);

    if (!campus) {
      return;
    }

    setLat(String(campus.coordinates.lat));
    setLng(String(campus.coordinates.lng));

    if (!city) {
      setCity(campus.city);
    }

    setLookup('found');
  };

  const validate = () => {
    const validationErrors: Record<string, string> = {};

    if (!name.trim()) {
      validationErrors.name = 'Tulis nama kos, misalnya "Kost Wisma Sakura".';
    }

    if (!gender) {
      validationErrors.gender = 'Pilih siapa yang boleh menyewa.';
    }

    if (!address.trim()) {
      validationErrors.address = 'Tulis alamat lengkap kos.';
    }

    if (!district.trim()) {
      validationErrors.district = 'Isi kecamatan atau kelurahan.';
    }

    if (!city.trim()) {
      validationErrors.city = 'Isi kota atau kabupaten.';
    }

    if (!point) {
      validationErrors.lat =
        'Titik lokasi belum ada. Tekan "Cari lokasi" atau pilih kampus terdekat.';
    }

    if (!electricityType) {
      validationErrors.electricity = 'Pilih sistem listrik.';
    }

    const floorCount = toNumber(floors);
    const isValidFloorCount = floorCount >= 1 && floorCount <= MAX_FLOORS;

    if (!existingKos && !isValidFloorCount) {
      validationErrors.floors = `Isi jumlah lantai, antara 1 dan ${MAX_FLOORS}.`;
    } else if (floors.trim() && !isValidFloorCount) {
      validationErrors.floors = `Jumlah lantai harus antara 1 dan ${MAX_FLOORS}.`;
    }

    if (!existingKos) {
      const parsedRoomCount = toNumber(roomCount);
      const isValidRoomCount =
        Number.isInteger(parsedRoomCount) &&
        parsedRoomCount >= 1 &&
        parsedRoomCount <= MAX_ROOMS_PER_KOS;

      if (!isValidRoomCount) {
        validationErrors.roomCount = `Isi jumlah kamar, antara 1 dan ${MAX_ROOMS_PER_KOS}.`;
      }

      if (!(toNumber(priceMonthly) > 0)) {
        validationErrors.price = 'Isi harga sewa per bulan.';
      }
    }

    if (area.trim() && !(toNumber(area) >= 1)) {
      validationErrors.area = 'Isi luas dalam meter persegi.';
    }

    const parsedDiscount = discount.trim() === '' ? 0 : toNumber(discount);

    if (!(parsedDiscount >= 0 && parsedDiscount <= MAX_DISCOUNT_AMOUNT)) {
      validationErrors.discount = 'Potongan harus antara 0 dan 5.000.000.';
    }

    const hasNegativeFacilityFee = facilities.some(
      (facility) => facility.status === 'PAID' && facility.fee != null && facility.fee < 0,
    );

    if (hasNegativeFacilityFee) {
      validationErrors.facilities = 'Biaya fasilitas tidak boleh negatif.';
    }

    return validationErrors;
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setServerError(null);

    const found = validate();
    setErrors(found);

    if (Object.keys(found).length > 0 || !point) {
      requestAnimationFrame(() => summaryRef.current?.focus());
      return;
    }

    const optionalBuildingFields: { floors?: number; buildingAreaM2?: number } = {};

    if (floors.trim()) {
      optionalBuildingFields.floors = Number(floors);
    }

    if (area.trim()) {
      optionalBuildingFields.buildingAreaM2 = Number(area);
    }

    const fields = {
      name: name.trim(),
      gender: gender as OwnerKos['gender'],
      address: address.trim(),
      district: district.trim(),
      city: city.trim(),
      lat: point.lat,
      lng: point.lng,
      electricityType: electricityType as OwnerKos['electricityType'],
      facilities,
      studentDiscountAmount: discount.trim() === '' ? 0 : Number(discount),
      ...optionalBuildingFields,
    };

    try {
      if (existingKos) {
        await update.mutateAsync({ ...fields, kosId: existingKos.id });
        addToast('Informasi kos berhasil diperbarui.', 'success');
      } else {
        const { id } = await create.mutateAsync({
          ...fields,
          initialRooms: { count: Number(roomCount), priceMonthly: Number(priceMonthly) },
        });
        addToast(
          `Properti kos "${name.trim()}" berhasil didaftarkan. Tambahkan foto dari menu Kelola foto agar kos menarik dilihat.`,
          'success',
        );
        await queryClient.invalidateQueries({ queryKey: trpc.owner.myKos.queryKey() });
        selectKos(id);
      }

      void queryClient.invalidateQueries({ queryKey: trpc.owner.pathKey() });
      void queryClient.invalidateQueries({ queryKey: trpc.kos.pathKey() });
      onClose();
    } catch (error) {
      const errorMessage = messageForError(error);

      if (!existingKos && isOwnerUnverifiedError(errorMessage)) {
        void queryClient.invalidateQueries({ queryKey: trpc.auth.me.queryKey() });
        void queryClient.invalidateQueries({ queryKey: trpc.ownerVerification.status.queryKey() });
        onClose();
        ownerGate.openDocs();
        return;
      }

      setServerError(errorMessage);
      requestAnimationFrame(() => summaryRef.current?.focus());
    }
  };

  const isPending = create.isPending || update.isPending;
  const errorList = Object.entries(errors);
  const canComputePerFloor = !existingKos && toNumber(floors) >= 1 && toNumber(roomCount) >= 1;
  const roomsPerFloor = canComputePerFloor
    ? Math.ceil(toNumber(roomCount) / toNumber(floors))
    : null;
  const modalSubtitle = existingKos
    ? 'Perubahan langsung tampil di halaman kos.'
    : 'Isi dari atas ke bawah. Alamat dulu, sisanya terisi sebagian otomatis.';
  const buildingIntro = existingKos
    ? 'Kamar ditambah atau dihapus satu per satu di Kelola properti.'
    : 'Kamar dibuat merata di setiap lantai. Nomor, tipe, dan harga tiap kamar bisa diubah setelahnya.';
  const pasteError =
    pasteResult === 'bad'
      ? 'Titik tidak terbaca. Pakai tautan panjang dari Google Maps (bukan maps.app.goo.gl) atau tulis "lintang, bujur".'
      : undefined;
  const pasteHelperText =
    pasteResult === 'ok'
      ? 'Titik diperbarui dari tautan.'
      : 'Buka lokasi kos di Google Maps, pilih Bagikan, lalu tempel tautannya.';

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <Building2 size={20} color="var(--primary)" />
          <span>{existingKos ? 'Edit Properti Kos' : 'Daftarkan Properti Kos Baru'}</span>
        </div>
      }
      subtitle={modalSubtitle}
      maxWidth="lg"
    >
      <form onSubmit={handleSubmit} noValidate className="okf">
        {(errorList.length > 0 || serverError) && (
          <div ref={summaryRef} tabIndex={-1} role="alert" className="okf-summary">
            <p className="okf-summary__title">
              {serverError ? 'Kos belum tersimpan' : 'Ada isian yang perlu diperbaiki'}
            </p>
            {serverError ? (
              <p className="okf-summary__text">{serverError}</p>
            ) : (
              <ul>
                {errorList.map(([key, message]) => (
                  <li key={key}>
                    <a
                      href={`#${FIELD_IDS[key]}`}
                      onClick={(event) => {
                        event.preventDefault();
                        document.getElementById(FIELD_IDS[key])?.focus();
                      }}
                    >
                      {message}
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <Section title="1. Identitas">
          <Input
            id="okf-name"
            label="Nama Properti Kos"
            value={name}
            onChange={(event) => setName(event.target.value)}
            error={errors.name}
            placeholder="Contoh: Kost Wisma Sakura"
            maxLength={100}
          />
          <div className="okf-grid">
            <Select
              id="okf-gender"
              label="Kategori Penghuni"
              value={gender}
              error={errors.gender}
              onChange={(event) => setGender(event.target.value)}
              options={[
                { value: '', label: 'Pilih kategori…' },
                { value: 'CAMPUR', label: 'Kost Campur (Putra & Putri)' },
                { value: 'PUTRI', label: 'Khusus Putri' },
                { value: 'PUTRA', label: 'Khusus Putra' },
              ]}
            />
            <Select
              id="okf-electricity"
              label="Sistem Listrik"
              value={electricityType}
              error={errors.electricity}
              onChange={(event) => setElectricityType(event.target.value)}
              options={[
                { value: '', label: 'Pilih sistem listrik…' },
                { value: 'TOKEN', label: 'Listrik token mandiri' },
                { value: 'INCLUDED', label: 'Termasuk biaya sewa' },
              ]}
            />
          </div>
        </Section>

        <Section
          title="2. Lokasi"
          intro="Mulai dari alamat. Kota, kecamatan, dan titik peta terisi otomatis, dan Anda tetap bisa mengubahnya."
        >
          <Input
            id="okf-address"
            label="Alamat Lengkap Kos"
            value={address}
            onChange={(event) => {
              setAddress(event.target.value);

              if (lookup !== 'idle') {
                setLookup('idle');
              }
            }}
            error={errors.address}
            placeholder="Jl. KH. Syahdan No. 28, RT 02/RW 11"
            maxLength={200}
          />
          <div className="okf-find">
            <Button
              id="okf-find"
              type="button"
              variant="secondary"
              size="sm"
              icon={<Search size={14} />}
              isLoading={resolveAddress.isPending}
              onClick={() => void findLocation()}
            >
              Cari lokasi
            </Button>
            {lookup === 'found' && point && (
              <span className="okf-find__ok" role="status">
                <CheckCircle2 size={15} aria-hidden="true" /> Lokasi ditemukan. Periksa kota dan
                kecamatan di bawah.
              </span>
            )}
            {lookup === 'area' && (
              <span className="okf-find__warn" role="status">
                Nama jalan atau cluster ini belum ada di peta, jadi titik memakai pusat{' '}
                {district || 'wilayah'}. Kota dan kecamatan sudah terisi. Untuk titik yang tepat,
                tempel tautan Google Maps di bawah.
              </span>
            )}
            {lookup === 'notfound' && (
              <span className="okf-find__warn" role="status">
                Alamat tidak ditemukan. Cek ejaan kelurahan dan kecamatan, atau tempel tautan
                Google Maps di bawah. Bisa juga isi kota dan kecamatan lalu pilih kampus terdekat.
              </span>
            )}
            {lookup === 'error' && (
              <span className="okf-find__warn" role="status">
                Pencarian alamat sedang tidak tersedia. Isi kota dan kecamatan secara manual, lalu
                pilih kampus terdekat di bawah.
              </span>
            )}
            {errors.lat && <span className="okf-find__err">{errors.lat}</span>}
          </div>

          <div className="okf-grid">
            <Input
              id="okf-district"
              label="Kecamatan / Kelurahan"
              value={district}
              onChange={(event) => setDistrict(event.target.value)}
              error={errors.district}
              placeholder="Contoh: Kemanggisan"
              maxLength={80}
            />
            <Input
              id="okf-city"
              label="Kota / Kabupaten"
              value={city}
              onChange={(event) => setCity(event.target.value)}
              error={errors.city}
              placeholder="Contoh: Jakarta Barat"
              maxLength={80}
            />
          </div>

          {point && nearby.length > 0 && (
            <div className="okf-campuses" aria-live="polite">
              <p className="okf-label">Kampus terdekat dari lokasi ini</p>
              <ul>
                {nearby.map(({ campus, meters }, index) => (
                  <li key={campus.id}>
                    <MapPin size={14} aria-hidden="true" />
                    <span>{campus.name}</span>
                    <span className="okf-campuses__dist">
                      {formatCampusDistance(meters, index)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {(lookup === 'notfound' || lookup === 'error') && (
            <Select
              id="okf-campus"
              label="Pakai titik kampus terdekat"
              value=""
              onChange={(event) => pickCampus(event.target.value)}
              options={CAMPUS_OPTIONS}
              helperText="Dipakai hanya bila alamat tidak ditemukan. Titik bisa diperhalus di bawah."
            />
          )}

          <details
            className="okf-coords"
            open={isCoordsOpen}
            onToggle={(event) => setIsCoordsOpen(event.currentTarget.open)}
          >
            <summary>Ubah titik koordinat</summary>
            <div className="okf-grid">
              <Input
                id="okf-paste"
                label="Tempel tautan Google Maps atau koordinat"
                value={pasted}
                onChange={(event) => {
                  const text = event.target.value;
                  setPasted(text);

                  const found = text.trim() ? parseCoordinates(text) : null;

                  if (found) {
                    setLat(String(found.lat));
                    setLng(String(found.lng));
                    setLookup('found');
                  }

                  setPasteResult(getPasteResult(text, found));
                }}
                placeholder="Contoh: -6.2437, 106.6291"
                error={pasteError}
                helperText={pasteHelperText}
              />
              <Input
                label="Latitude"
                type="number"
                step="any"
                value={lat}
                onChange={(event) => setLat(event.target.value)}
              />
              <Input
                label="Longitude"
                type="number"
                step="any"
                value={lng}
                onChange={(event) => setLng(event.target.value)}
              />
            </div>
          </details>
        </Section>

        <Section title="3. Bangunan" intro={buildingIntro}>
          <Input
            id="okf-floors"
            label="Jumlah Lantai"
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_FLOORS}
            value={floors}
            onChange={(event) => setFloors(event.target.value)}
            error={errors.floors}
            placeholder="Contoh: 3"
          />
          {existingKos ? (
            <div className="okf-static">
              <span className="okf-label">Jumlah Kamar</span>
              <span className="okf-static__value">{existingKos.totalRooms} kamar</span>
            </div>
          ) : (
            <Input
              id="okf-rooms"
              label="Jumlah Kamar"
              type="number"
              inputMode="numeric"
              min={1}
              max={MAX_ROOMS_PER_KOS}
              value={roomCount}
              onChange={(event) => setRoomCount(event.target.value)}
              error={errors.roomCount}
              placeholder="Contoh: 12"
              helperText={roomsPerFloor ? `Sekitar ${roomsPerFloor} kamar per lantai` : undefined}
            />
          )}
          <Input
            id="okf-area"
            label="Luas Bangunan (m², opsional)"
            type="number"
            inputMode="numeric"
            min={1}
            value={area}
            onChange={(event) => setArea(event.target.value)}
            error={errors.area}
            placeholder="Contoh: 320"
          />
        </Section>

        <Section title="4. Harga dan diskon">
          <div className="okf-grid">
            {!existingKos && (
              <Input
                id="okf-price"
                label="Harga Sewa per Kamar (Rp/bulan)"
                type="number"
                inputMode="numeric"
                min={0}
                value={priceMonthly}
                onChange={(event) => setPriceMonthly(event.target.value)}
                error={errors.price}
                placeholder="Contoh: 1600000"
              />
            )}
            <Input
              id="okf-discount"
              label="Diskon Kampus Mitra (Rp)"
              helperText={getDiscountHelperText(partners)}
              type="number"
              inputMode="numeric"
              min={0}
              value={discount}
              onChange={(event) => setDiscount(event.target.value)}
              error={errors.discount}
              placeholder="0 bila tidak ada"
              info="Nominal ini dikurangkan dari tagihan pembayaran pertama, hanya untuk mahasiswa kampus mitra yang sudah terverifikasi, dan dikonfirmasi saat Anda menyetujui pengajuan. Harga sewa per bulan tidak berubah."
            />
          </div>
        </Section>

        <Section
          title="5. Fasilitas kamar"
          intro="Pilih yang ada di dalam kamar. Kosongkan yang tidak tersedia."
        >
          <div id="okf-facilities" tabIndex={-1}>
            <FacilityEditor scope="KAMAR" value={facilities} onChange={setFacilities} />
          </div>
          {errors.facilities && <span className="okf-find__err">{errors.facilities}</span>}
        </Section>

        <Section
          title="6. Fasilitas gedung"
          intro="Keamanan, parkir, utilitas, dan layanan yang dipakai bersama. Tandai yang berbayar dan isi biayanya."
        >
          <FacilityEditor scope="GEDUNG" value={facilities} onChange={setFacilities} />
        </Section>

        {!existingKos && (
          <p className="okf-note">
            Foto kos diunggah setelah kos tersimpan, lewat menu Kelola foto. Kos yang baru terdaftar
            muncul di pencarian setelah akun pemilik disetujui KoBo.
          </p>
        )}

        <div className="okf-actions">
          <Button type="button" variant="ghost" onClick={onClose}>
            Batal
          </Button>
          <Button
            type="submit"
            variant="primary"
            isLoading={isPending}
            disabled={isPending}
            icon={<CheckCircle2 size={16} />}
          >
            {existingKos ? 'Simpan Perubahan Kos' : 'Simpan Kos Baru'}
          </Button>
        </div>
      </form>
    </Modal>
  );
};
