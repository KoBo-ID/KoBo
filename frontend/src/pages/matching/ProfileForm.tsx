import {
  containsContactInfo,
  LIFESTYLE_LABEL,
  LIFESTYLE_VALUE_LABEL,
  LIFESTYLE_VALUES,
  MIN_MATCH_AGE,
} from '@kobo/shared/domain';
import { PRICE_MAX } from '@kobo/shared/search';
import type { MatchGenderName, MatchKosTypeName, MyMatchingProfile } from '@kobo/shared/types';
import { useMutation } from '@tanstack/react-query';
import React, { useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { MatchingShell } from '../../components/matching/MatchingShell';
import { CampusSearchField } from '../../components/search/CampusSearchField';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { Notice } from '../../components/ui/Notice';
import { Stepper } from '../../components/ui/Stepper';
import { messageForError } from '../../lib/errors';
import { formatRupiah } from '../../lib/format';
import {
  CONTACT_MESSAGE,
  GENDER_LABEL,
  KOS_TYPE_LABEL,
  MATCH_BASE,
  todayWib,
  useInvalidateMatching,
  useMatchingProfile,
} from '../../lib/matching';
import { useTRPC } from '../../lib/trpc';
import { useAppStore } from '../../store/AppContext';
import '../../styles/matching.css';

type OptionalKey =
  | 'sleep'
  | 'tidiness'
  | 'guests'
  | 'noise'
  | 'social'
  | 'study'
  | 'ac'
  | 'expenses';

const OPTIONAL_KEYS: OptionalKey[] = [
  'sleep',
  'tidiness',
  'guests',
  'noise',
  'social',
  'study',
  'ac',
  'expenses',
];
type SmokingValue = (typeof LIFESTYLE_VALUES.smoking)[number];

interface Draft {
  displayName: string;
  gender: MatchGenderName | null;
  birthYear: string;
  budgetMin: number;
  budgetMax: number;
  anchor: { lat: number; lng: number; label: string } | null;
  radiusKm: number;
  moveInDate: string;
  smoking: SmokingValue | null;
  intro: string;
  durationMonths: number;
  kosType: MatchKosTypeName | null;
  roomShare: 2 | 3;
  lifestyle: Record<OptionalKey, string>;
}

const BUDGET_STEP = 100_000;
const DEFAULT_BUDGET_MIN = 800_000;
const DEFAULT_BUDGET_MAX = 1_500_000;
const DEFAULT_RADIUS_KM = 3;
const DEFAULT_DURATION_MONTHS = 12;
const MAX_RADIUS_KM = 15;
const MAX_DURATION_MONTHS = 12;
const MIN_NAME_LENGTH = 2;
const MAX_NAME_LENGTH = 40;
const MIN_BIRTH_YEAR = 1950;
const MAX_BIRTH_YEAR = 2020;
const INTRO_MAX_LENGTH = 300;
const BUDGET_OPTIONS = Array.from(
  { length: PRICE_MAX / BUDGET_STEP },
  (_, index) => (index + 1) * BUDGET_STEP,
);
const STEPS = [
  { id: 'inti', label: 'Data inti' },
  { id: 'pref', label: 'Preferensi' },
];

const defaultKos = (gender: MatchGenderName | null): MatchKosTypeName => {
  if (gender === 'PEREMPUAN') {
    return 'PUTRI';
  }
  if (gender === 'LAKI_LAKI') {
    return 'PUTRA';
  }
  return 'CAMPUR';
};

const emptyDraft = (): Draft => ({
  displayName: '',
  gender: null,
  birthYear: '',
  budgetMin: DEFAULT_BUDGET_MIN,
  budgetMax: DEFAULT_BUDGET_MAX,
  anchor: null,
  radiusKm: DEFAULT_RADIUS_KM,
  moveInDate: '',
  smoking: null,
  intro: '',
  durationMonths: DEFAULT_DURATION_MONTHS,
  kosType: null,
  roomShare: 2,
  lifestyle: Object.fromEntries(OPTIONAL_KEYS.map((key) => [key, 'BEBAS'])) as Record<
    OptionalKey,
    string
  >,
});

const fromProfile = (profile: MyMatchingProfile): Draft => ({
  displayName: profile.displayName,
  gender: profile.gender,
  birthYear: String(profile.birthYear),
  budgetMin: profile.budgetMin,
  budgetMax: profile.budgetMax,
  anchor: { lat: profile.anchorLat, lng: profile.anchorLng, label: profile.anchorLabel },
  radiusKm: profile.radiusKm,
  moveInDate: profile.moveInDate,
  smoking: profile.smoking,
  intro: profile.intro,
  durationMonths: profile.durationMonths,
  kosType: profile.kosType,
  roomShare: profile.roomShare === 3 ? 3 : 2,
  lifestyle: Object.fromEntries(OPTIONAL_KEYS.map((key) => [key, profile[key]])) as Record<
    OptionalKey,
    string
  >,
});

type ErrorField =
  | 'displayName'
  | 'gender'
  | 'birthYear'
  | 'budget'
  | 'anchor'
  | 'moveInDate'
  | 'smoking'
  | 'intro';

type Errors = Partial<Record<ErrorField, string>>;

function validateCore(draft: Draft, now: Date = new Date()): Errors {
  const errors: Errors = {};
  const name = draft.displayName.trim();
  if (name.length < MIN_NAME_LENGTH) {
    errors.displayName = 'Nama tampilan minimal 2 karakter.';
  } else if (name.length > MAX_NAME_LENGTH) {
    errors.displayName = 'Nama tampilan maksimal 40 karakter.';
  }
  if (!draft.gender) {
    errors.gender = 'Pilih gender.';
  }
  const year = Number(draft.birthYear);
  const isYearInvalid =
    !/^\d{4}$/.test(draft.birthYear.trim()) || year < MIN_BIRTH_YEAR || year > MAX_BIRTH_YEAR;
  if (isYearInvalid) {
    errors.birthYear = 'Isi tahun lahir 4 digit, contoh 2004.';
  } else if (now.getUTCFullYear() - year < MIN_MATCH_AGE) {
    errors.birthYear = `Teman Sekamar hanya untuk pengguna berusia ${MIN_MATCH_AGE} tahun ke atas.`;
  }
  if (draft.budgetMin > draft.budgetMax) {
    errors.budget = 'Anggaran minimum tidak boleh melebihi maksimum.';
  }
  if (!draft.anchor) {
    errors.anchor = 'Pilih kampus atau lokasi dari daftar yang muncul.';
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.moveInDate)) {
    errors.moveInDate = 'Pilih tanggal pindah.';
  }
  if (!draft.smoking) {
    errors.smoking = 'Pilih salah satu.';
  }
  return errors;
}

const Choices: React.FC<{
  legend: string;
  name: string;
  value: string | number | null;
  options: { value: string | number; label: string }[];
  onChange: (value: string) => void;
  error?: string;
  help?: string;
  required?: boolean;
}> = ({ legend, name, value, options, onChange, error, help, required }) => {
  let note: React.ReactNode = null;
  if (error) {
    note = (
      <span id={`${name}-note`} className="mt-error" style={{ flexBasis: '100%' }} role="alert">
        {error}
      </span>
    );
  } else if (help) {
    note = (
      <span id={`${name}-note`} className="mt-help" style={{ flexBasis: '100%' }}>
        {help}
      </span>
    );
  }

  return (
    <fieldset className="mt-choices" aria-describedby={error || help ? `${name}-note` : undefined}>
      <legend>{legend}{required && <span className="mt-req" aria-hidden="true"> *</span>}</legend>
      {options.map((option) => (
        <label key={option.value} className="mt-choice">
          <input
            type="radio"
            name={name}
            value={option.value}
            aria-required={required ? true : undefined}
            checked={String(value) === String(option.value)}
            onChange={() => onChange(String(option.value))}
          />
          <span>{option.label}</span>
        </label>
      ))}
      {note}
    </fieldset>
  );
};

const MoneySelect: React.FC<{
  id: string;
  label: string;
  value: number;
  onChange: (amount: number) => void;
}> = ({ id, label, value, onChange }) => (
  <div className="mt-field">
    <label htmlFor={id}>{label}</label>
    <select
      id={id}
      className="mt-control"
      value={value}
      onChange={(event) => onChange(Number(event.target.value))}
    >
      {BUDGET_OPTIONS.map((budget) => (
        <option key={budget} value={budget}>{formatRupiah(budget)}</option>
      ))}
    </select>
  </div>
);

export const ProfileForm: React.FC = () => (
  <MatchingShell
    active="profil"
    title="Profil Teman Sekamar"
    lead="Isi data inti dulu; profilmu langsung aktif. Preferensi tambahan membuat skor kecocokan lebih akurat."
  >
    <FormBody />
  </MatchingShell>
);

const FormBody: React.FC = () => {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const invalidate = useInvalidateMatching();
  const profile = useMatchingProfile();
  const existing = profile.data ?? null;
  const [draft, setDraft] = useState<Draft>(() =>
    existing ? fromProfile(existing) : emptyDraft(),
  );
  const [step, setStep] = useState(0);
  const [furthest, setFurthest] = useState(existing ? 1 : 0);
  const [errors, setErrors] = useState<Errors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [anchorText, setAnchorText] = useState(existing?.anchorLabel ?? '');
  const textRef = useRef(anchorText);
  const { addToast } = useAppStore();
  const scrollKeep = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (scrollKeep.current === null) {
      return;
    }
    window.scrollTo({ top: scrollKeep.current, behavior: 'instant' });
    scrollKeep.current = null;
  }, [step]);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setSaved(null);
  };

  const gender = draft.gender;
  const ownKos = defaultKos(gender);
  const kosType: MatchKosTypeName =
    draft.kosType === 'CAMPUR' || draft.kosType === ownKos ? draft.kosType : ownKos;

  const upsert = useMutation({
    ...trpc.matching.profile.upsert.mutationOptions(),
    onError: (mutationError) => setServerError(messageForError(mutationError)),
  });

  const payload = () => {
    if (!draft.gender || !draft.anchor || !draft.smoking) {
      return null;
    }
    return {
      displayName: draft.displayName.trim(),
      gender: draft.gender,
      birthYear: Number(draft.birthYear),
      budgetMin: draft.budgetMin,
      budgetMax: draft.budgetMax,
      anchorLat: draft.anchor.lat,
      anchorLng: draft.anchor.lng,
      anchorLabel: draft.anchor.label,
      radiusKm: draft.radiusKm,
      moveInDate: draft.moveInDate,
      smoking: draft.smoking,
      intro: draft.intro.trim(),
      durationMonths: draft.durationMonths,
      kosType,
      roomShare: draft.roomShare,
      ...(draft.lifestyle as Record<OptionalKey, never>),
    };
  };

  const saveCore = (event: React.FormEvent) => {
    event.preventDefault();
    const found = validateCore(draft);
    setErrors(found);
    setServerError(null);
    if (Object.keys(found).length) {
      return;
    }
    const data = payload();
    if (!data) {
      return;
    }
    const keepScrollY = window.scrollY;
    upsert.mutate(data, {
      onSuccess: () => {
        void invalidate();
        addToast('Profil disimpan.', 'success');
        setSaved('Profilmu aktif. Lengkapi preferensi supaya skornya lebih akurat, atau lewati.');
        setFurthest(1);
        scrollKeep.current = keepScrollY;
        setStep(1);
      },
    });
  };

  const saveOptional = (event: React.FormEvent) => {
    event.preventDefault();
    setServerError(null);
    const coreErrors = validateCore(draft);
    if (Object.keys(coreErrors).length) {
      setErrors(coreErrors);
      setSaved(null);
      setStep(0);
      return;
    }
    if (draft.intro.trim() && containsContactInfo(draft.intro)) {
      setErrors({ intro: CONTACT_MESSAGE });
      return;
    }
    const data = payload();
    if (!data) {
      setStep(0);
      return;
    }
    setErrors({});
    upsert.mutate(data, {
      onSuccess: () => {
        void invalidate();
        addToast('Profil disimpan.', 'success');
        navigate(MATCH_BASE);
      },
    });
  };

  const onAnchorText = (text: string) => {
    textRef.current = text;
    setAnchorText(text);
    setDraft((current) =>
      current.anchor && current.anchor.label !== text ? { ...current, anchor: null } : current,
    );
  };
  const pickAnchor = (lat: number, lng: number, label: string) => {
    setDraft((current) => ({ ...current, anchor: { lat, lng, label } }));
    setErrors((current) => ({ ...current, anchor: undefined }));
    setSaved(null);
  };

  let anchorNote: React.ReactNode = null;
  if (errors.anchor) {
    anchorNote = <span className="mt-error" role="alert">{errors.anchor}</span>;
  } else if (draft.anchor) {
    anchorNote = <span className="mt-help">Terpilih: {draft.anchor.label}</span>;
  }

  const genderOptions = (Object.keys(GENDER_LABEL) as MatchGenderName[]).map((genderOption) => ({
    value: genderOption,
    label: GENDER_LABEL[genderOption],
  }));
  const radiusOptions = Array.from({ length: MAX_RADIUS_KM }, (_, index) => index + 1);
  const durationOptions = Array.from({ length: MAX_DURATION_MONTHS }, (_, index) => index + 1);
  const smokingOptions = LIFESTYLE_VALUES.smoking.map((option) => ({
    value: option,
    label: LIFESTYLE_VALUE_LABEL.smoking[option],
  }));
  const kosTypeOptions = [ownKos, 'CAMPUR' as MatchKosTypeName].map((type) => ({
    value: type,
    label: KOS_TYPE_LABEL[type],
  }));

  return (
    <div className="mt-stack">
      <Stepper
        steps={STEPS}
        current={step}
        furthest={furthest}
        onStepClick={(stepIndex) => {
          setStep(stepIndex);
          setServerError(null);
        }}
      />
      {existing && (
        <div className="mt-meter" aria-label={`Kelengkapan profil ${existing.completeness}%`}>
          <span className="mt-small mt-muted">Kelengkapan</span>
          <span className="mt-bar" aria-hidden="true">
            <span style={{ width: `${existing.completeness}%` }} />
          </span>
          <span
            className="mt-small"
            style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 700 }}
          >
            {existing.completeness}%
          </span>
        </div>
      )}
      {saved && <Notice tone="success">{saved}</Notice>}
      {serverError && <Notice tone="error">{serverError}</Notice>}

      {step === 0 ? (
        <form
          className="mt-card mt-form"
          onSubmit={saveCore}
          noValidate
          aria-label="Data inti profil"
        >
          <div className="mt-form__full">
            <Input
              label="Nama tampilan"
              value={draft.displayName}
              maxLength={MAX_NAME_LENGTH}
              autoComplete="nickname"
              error={errors.displayName}
              helperText="Yang dilihat calon teman sekamar. Pakai nama panggilan, bukan nama lengkap."
              onChange={(event) => set('displayName', event.target.value)}
            />
          </div>
          <Choices
            legend="Gender"
            name="gender"
            value={draft.gender}
            error={errors.gender}
            options={genderOptions}
            onChange={(value) => set('gender', value as MatchGenderName)}
          />
          <Input
            label="Tahun lahir"
            inputMode="numeric"
            maxLength={4}
            placeholder="2004"
            value={draft.birthYear}
            error={errors.birthYear}
            onChange={(event) => set('birthYear', event.target.value.replace(/\D/g, ''))}
          />
          <p className="mt-help mt-form__full">
            Gender dan usia hanya dipakai di dalam Teman Sekamar untuk mencocokkan kamu. Yang tampil ke orang lain hanya rentang usia, bukan tahun lahir.
          </p>

          <MoneySelect
            id="pf-bmin"
            label="Anggaran minimum per bulan"
            value={draft.budgetMin}
            onChange={(amount) => set('budgetMin', amount)}
          />
          <MoneySelect
            id="pf-bmax"
            label="Anggaran maksimum per bulan"
            value={draft.budgetMax}
            onChange={(amount) => set('budgetMax', amount)}
          />
          {errors.budget && <p className="mt-error mt-form__full" role="alert">{errors.budget}</p>}

          <div className="mt-field mt-form__full">
            <span className="mt-label" id="pf-anchor-l">
              Area pencarian (kampus atau lokasi)
            </span>
            <CampusSearchField
              value={anchorText}
              label="Area pencarian"
              placeholder="Ketik nama kampus, contoh: Binus Kemanggisan"
              onChange={onAnchorText}
              onSubmitText={() => undefined}
              onClear={() => onAnchorText('')}
              onPickCampus={(campus) =>
                pickAnchor(campus.lat, campus.lng, textRef.current || campus.label)
              }
              onPickPoint={(point) => pickAnchor(point.lat, point.lng, point.label)}
            />
            {anchorNote}
          </div>
          <div className="mt-field">
            <label htmlFor="pf-radius">Radius dari area itu</label>
            <select
              id="pf-radius"
              className="mt-control"
              value={draft.radiusKm}
              onChange={(event) => set('radiusKm', Number(event.target.value))}
            >
              {radiusOptions.map((radius) => (
                <option key={radius} value={radius}>{radius} km</option>
              ))}
            </select>
          </div>
          <div className="mt-field">
            <label htmlFor="pf-date">Tanggal pindah</label>
            <input
              id="pf-date"
              type="date"
              className="mt-control"
              min={todayWib()}
              value={draft.moveInDate}
              aria-invalid={errors.moveInDate ? true : undefined}
              onChange={(event) => set('moveInDate', event.target.value)}
            />
            {errors.moveInDate && (
              <span className="mt-error" role="alert">{errors.moveInDate}</span>
            )}
          </div>
          <div className="mt-form__full">
            <Choices
              legend="Merokok"
              name="smoking"
              required
              value={draft.smoking}
              error={errors.smoking}
              help="Dipakai sebagai penyaring: perokok tidak dipasangkan dengan yang menolak teman perokok."
              options={smokingOptions}
              onChange={(value) => set('smoking', value as SmokingValue)}
            />
          </div>
          <div className="mt-form__full mt-row">
            <Button type="submit" variant="primary" size="md" isLoading={upsert.isPending}>
              {existing ? 'Simpan data inti' : 'Simpan dan aktifkan profil'}
            </Button>
          </div>
        </form>
      ) : (
        <form
          className="mt-card mt-form"
          onSubmit={saveOptional}
          noValidate
          aria-label="Preferensi opsional"
        >
          <h2 className="mt-section-title mt-form__full">Lengkapi preferensi (opsional)</h2>
          <p className="mt-help mt-form__full">
            Semua boleh dibiarkan &quot;Bebas&quot;, tetapi makin lengkap makin akurat skor kecocokannya.
          </p>
          <div className="mt-field">
            <label htmlFor="pf-dur">Durasi sewa</label>
            <select
              id="pf-dur"
              className="mt-control"
              value={draft.durationMonths}
              onChange={(event) => set('durationMonths', Number(event.target.value))}
            >
              {durationOptions.map((months) => (
                <option key={months} value={months}>{months} bulan</option>
              ))}
            </select>
          </div>
          <Choices
            legend="Tipe kos"
            name="kosType"
            value={kosType}
            options={kosTypeOptions}
            help="Hanya tipe kos sesuai gendermu atau campur."
            onChange={(value) => set('kosType', value as MatchKosTypeName)}
          />
          <Choices
            legend="Satu kamar untuk"
            name="roomShare"
            value={draft.roomShare}
            options={[{ value: 2, label: '2 orang' }, { value: 3, label: '3 orang' }]}
            onChange={(value) => set('roomShare', value === '3' ? 3 : 2)}
          />
          {OPTIONAL_KEYS.map((key) => {
            const labelMap = LIFESTYLE_VALUE_LABEL[key] as Record<string, string>;
            const lifestyleOptions = LIFESTYLE_VALUES[key].map((option) => ({
              value: option,
              label: labelMap[option] ?? option,
            }));
            return (
              <Choices
                key={key}
                legend={LIFESTYLE_LABEL[key]}
                name={`ls-${key}`}
                value={draft.lifestyle[key]}
                options={lifestyleOptions}
                onChange={(value) => {
                  setDraft((current) => ({
                    ...current,
                    lifestyle: { ...current.lifestyle, [key]: value },
                  }));
                  setSaved(null);
                }}
              />
            );
          })}
          <div className="mt-field mt-form__full">
            <label htmlFor="pf-intro">Perkenalan singkat</label>
            <textarea
              id="pf-intro"
              className="mt-textarea"
              maxLength={INTRO_MAX_LENGTH}
              value={draft.intro}
              aria-invalid={errors.intro ? true : undefined}
              placeholder="Jurusan, kebiasaan, atau hal yang kamu cari dari teman sekamar."
              onChange={(event) => {
                set('intro', event.target.value);
                if (errors.intro) {
                  setErrors({});
                }
              }}
            />
            <span className="mt-counter">{draft.intro.length}/{INTRO_MAX_LENGTH}</span>
            {errors.intro ? (
              <span className="mt-error" role="alert">{errors.intro}</span>
            ) : (
              <span className="mt-help">Jangan tulis nomor, email, atau tautan.</span>
            )}
          </div>
          <div className="mt-form__full mt-row">
            <Button type="submit" variant="primary" size="md" isLoading={upsert.isPending}>
              Simpan preferensi
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="md"
              disabled={upsert.isPending}
              onClick={() => navigate(MATCH_BASE)}
            >
              Lewati
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="md"
              disabled={upsert.isPending}
              onClick={() => setStep(0)}
            >
              Kembali
            </Button>
          </div>
        </form>
      )}
    </div>
  );
};
