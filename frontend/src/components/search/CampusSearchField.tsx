import type { CampusBranch, CampusGroup, CampusSuggestion } from '@kobo/shared/campuses'
import { useQuery } from '@tanstack/react-query'
import { Search, X } from 'lucide-react'
import React, { useEffect, useId, useRef, useState } from 'react'

import { useTRPC } from '../../lib/trpc'

interface Props {
  value: string
  label: string
  placeholder: string
  onChange: (value: string) => void
  liftDelayMs?: number
  onSubmitText: (value: string) => void
  onPickCampus: (branch: CampusBranch) => void
  onPickRegion?: (region: { code: string; name: string }) => void
  onPickPoint?: (point: { label: string; lat: number; lng: number }) => void
  onClear?: () => void
  className?: string
  style?: React.CSSProperties
}

const displayLabel = ({ group, branch }: CampusSuggestion) =>
  group.branches.length === 1 ? group.shortName : `${group.shortName} ${branch.label}`
const MAX_ROWS = 4
const MAX_LOCAL = 3
type Extra =
  | { type: 'point'; key: string; label: string; sub: string; lat: number; lng: number }
  | { type: 'region'; key: string; label: string; sub: string; code: string }
const KIND_LABEL: Record<string, string> = {
  provinsi: 'Provinsi',
  kabupaten: 'Kabupaten',
  kota: 'Kota',
  kecamatan: 'Kecamatan',
  kelurahan: 'Kelurahan',
  desa: 'Desa',
}
const normalize = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')

export const CampusSearchField: React.FC<Props> = ({ value: valueProp, label, placeholder, onChange: onChangeProp, liftDelayMs = 0, onSubmitText, onPickCampus, onPickRegion, onPickPoint, onClear, className, style }) => {
  const root = useRef<HTMLDivElement>(null)
  const [value, setValue] = useState(valueProp)
  const lifted = useRef(valueProp)
  const liftTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => {
    if (valueProp === lifted.current) {
      return
    }
    lifted.current = valueProp
    clearTimeout(liftTimer.current)
    setValue(valueProp)
  }, [valueProp])
  useEffect(() => () => clearTimeout(liftTimer.current), [])
  const onChange = (text: string, delayMs = 0) => {
    setValue(text)
    clearTimeout(liftTimer.current)
    const lift = () => { lifted.current = text; onChangeProp(text) }
    if (delayMs > 0) {
      liftTimer.current = setTimeout(lift, delayMs)
    } else {
      lift()
    }
  }
  const request = useRef(0)
  const [catalog, setCatalog] = useState<CampusGroup[] | null>(null)
  const [results, setResults] = useState<CampusSuggestion[]>([])
  const [active, setActive] = useState(-1)
  const [closed, setClosed] = useState(false)
  const listId = `campus-options-${useId()}`
  const trpc = useTRPC()
  const [debounced, setDebounced] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value.trim()), 200)

    return () => clearTimeout(timer)
  }, [value])

  const remoteOn = debounced.length >= 2
  const regionsQ = useQuery({
    ...trpc.region.search.queryOptions({ q: debounced, limit: 12 }),
    enabled: remoteOn && !!onPickRegion,
  })
  const campusesQ = useQuery({
    ...trpc.campus.search.queryOptions({ q: debounced, limit: 12 }),
    enabled: remoteOn && !!onPickPoint,
  })
  const localNames = new Set(
    results.flatMap(({ group }) => [normalize(group.name), normalize(group.shortName)]),
  )
  const normalizedQuery = normalize(debounced)

  const matchTier = (name: string, short?: string): number => {
    const normalizedName = normalize(name)

    if (normalizedName.startsWith(normalizedQuery)) {
      return 0
    }

    if (short && normalize(short).startsWith(normalizedQuery)) {
      return 1
    }

    if (normalizedName.split(' ').some((word) => word.startsWith(normalizedQuery))) {
      return 2
    }

    return 3
  }
  const SMALL_SCHOOL = /(stikes|stie|stmik|stia|stai|stkip|amik|akademi|akbid|akper|sekolah tinggi)/
  const regionRows = (regionsQ.data ?? []).filter(
    (region) => region.level <= 3 && matchTier(region.name) < 3,
  )
  const bigRegions = regionRows.filter((region) => region.level <= 2)
  const candidateRegions = bigRegions.length >= 2 ? bigRegions : regionRows
  const sortedRegions = [...candidateRegions].sort(
    (first, second) => matchTier(first.name) - matchTier(second.name) || first.level - second.level,
  )
  const shownRegions = sortedRegions.slice(0, 4)

  const remoteCampuses = (campusesQ.data ?? []).filter(
    (campus) =>
      !localNames.has(normalize(campus.name)) && !localNames.has(normalize(campus.shortName)),
  )
  const rankedCampuses = remoteCampuses.map((campus) => ({
    campus,
    rank:
      matchTier(campus.name, campus.shortName) * 2 +
      (SMALL_SCHOOL.test(normalize(campus.name)) ? 1 : 0),
  }))
  const sortedCampuses = [...rankedCampuses].sort((first, second) => first.rank - second.rank)
  const topCampuses = sortedCampuses.slice(0, 3)
  const shownCampuses = topCampuses.map(({ campus }) => campus)

  const room = Math.max(0, MAX_ROWS - results.length)
  const nCampuses = Math.min(
    shownCampuses.length,
    room - Math.min(shownRegions.length, Math.ceil(room / 2)),
  )
  const nRegions = Math.min(shownRegions.length, room - nCampuses)

  const buildRegionExtra = (region: (typeof shownRegions)[number]): Extra => {
    const parentPath = region.path.split(', ').slice(1).join(', ')
    const subtitleParts = [KIND_LABEL[region.kind] ?? region.kind, parentPath].filter(Boolean)

    return {
      type: 'region',
      key: `r-${region.code}`,
      label: region.name,
      sub: subtitleParts.join(' · '),
      code: region.code,
    }
  }

  const visibleRegions = onPickRegion ? shownRegions.slice(0, nRegions) : []
  const visibleCampuses = onPickPoint ? shownCampuses.slice(0, nCampuses) : []
  const regionExtras = visibleRegions.map(buildRegionExtra)
  const campusExtras: Extra[] = visibleCampuses.map((campus) => ({
    type: 'point',
    key: `c-${campus.id}`,
    label: campus.name,
    sub: campus.city,
    lat: campus.lat,
    lng: campus.lng,
  }))
  const extras: Extra[] =
    !remoteOn || debounced !== value.trim() ? [] : [...regionExtras, ...campusExtras]
  const total = results.length + extras.length

  useEffect(() => {
    if (!results.length && !extras.length) {
      return
    }
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) {
        setClosed(true)
      }
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [results.length, extras.length])

  const update = async (text: string) => {
    const currentRequest = ++request.current
    onChange(text, liftDelayMs)
    setActive(-1)
    setClosed(false)
    if (!text.trim()) { setResults([]); return }
    try {
      let nextCatalog = catalog
      if (!nextCatalog) {
        const mod = await import('@kobo/shared/campuses')
        nextCatalog = mod.CAMPUS_CATALOG
        setCatalog(nextCatalog)
      }
      if (currentRequest !== request.current) {
        return
      }
      const { searchCampuses } = await import('@kobo/shared/campuses')
      if (currentRequest === request.current) {
        setResults(searchCampuses(text, nextCatalog).slice(0, MAX_LOCAL))
      }
    } catch {
      if (currentRequest === request.current) {
        setResults([])
      }
    }
  }

  const open = !closed && total > 0
  const pick = (item: CampusSuggestion) => {
    setClosed(true)
    setResults([])
    onChange(displayLabel(item))
    onPickCampus(item.branch)
  }

  const pickExtra = (item: Extra) => {
    setClosed(true)
    setResults([])
    onChange(item.label)
    if (item.type === 'region') {
      onPickRegion?.({ code: item.code, name: item.label })
    } else {
      onPickPoint?.({ label: item.label, lat: item.lat, lng: item.lng })
    }
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' && open) {
      event.preventDefault()
      setActive((index) => (index + 1) % total)
      return
    }

    if (event.key === 'ArrowUp' && open) {
      event.preventDefault()
      setActive((index) => (index <= 0 ? total - 1 : index - 1))
      return
    }

    if (event.key === 'Escape') {
      setClosed(true)
      setActive(-1)
      return
    }

    if (event.key === 'Tab') {
      setClosed(true)
      return
    }

    if (event.key !== 'Enter') {
      return
    }

    const activeResult = active >= 0 ? results[active] : undefined

    if (activeResult) {
      event.preventDefault()
      pick(activeResult)
      return
    }

    const activeExtra = active >= results.length ? extras[active - results.length] : undefined

    if (activeExtra) {
      event.preventDefault()
      pickExtra(activeExtra)
      return
    }

    const normalizedValue = normalize(value)
    const exactSingle = results.find(
      ({ group }) =>
        group.branches.length === 1 &&
        group.aliases.some((alias) => normalize(alias) === normalizedValue),
    )

    if (exactSingle) {
      event.preventDefault()
      pick(exactSingle)
      return
    }

    const hasExactMultiBranch =
      open &&
      results.some(
        ({ group }) =>
          group.branches.length > 1 &&
          group.aliases.some((alias) => normalize(alias) === normalizedValue),
      )

    if (hasExactMultiBranch) {
      event.preventDefault()
      setActive(0)
      return
    }

    event.preventDefault()
    onSubmitText(value)
  }

  const groupRuns: Array<{
    group: CampusGroup
    items: Array<{ item: CampusSuggestion; index: number }>
  }> = []

  results.forEach((item, index) => {
    let run = groupRuns[groupRuns.length - 1]

    if (!run || run.group.id !== item.group.id) {
      run = { group: item.group, items: [] }
      groupRuns.push(run)
    }

    run.items.push({ item, index })
  })

  return (
    <div className={`campus-search ${className ?? ''}`} ref={root} style={style}>
      <div className="kobo-searchfield">
        <Search size={18} aria-hidden="true" />
        <input
          type="text"
          name="location"
          value={value}
          onChange={(event) => {
            void update(event.target.value)
          }}
          onKeyDown={handleKeyDown}
          onFocus={() => {
            if (value && total) {
              setClosed(false)
            }
          }}
          onBlur={() => setClosed(true)}
          autoComplete="off"
          placeholder={placeholder}
          role="combobox"
          aria-label={label}
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
        />
        {!!value && (
          <button
            type="button"
            className="kobo-searchfield__clear"
            onClick={() => (onClear ? onClear() : void update(''))}
            aria-label="Bersihkan pencarian"
          >
            <X size={15} />
          </button>
        )}
      </div>
      {open && (
        <div className="campus-search__list" id={listId} role="listbox">
          {groupRuns.map(({ group, items }) => (
            <div role="group" aria-label={group.name} key={group.id}>
              {group.branches.length > 1 && (
                <div className="campus-search__heading">{group.shortName}</div>
              )}
              {items.map(({ item, index }) => (
                <div
                  id={`${listId}-${index}`}
                  role="option"
                  aria-selected={index === active}
                  key={item.branch.id}
                  className="campus-search__option"
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => pick(item)}
                >
                  <span>{displayLabel(item)}</span>
                  <small>
                    {item.branch.city}, {item.branch.province}
                  </small>
                </div>
              ))}
            </div>
          ))}
          {(['region', 'point'] as const).map((type) => {
            const indexedExtras = extras.map((item, offset) => ({
              item,
              index: results.length + offset,
            }))
            const rows = indexedExtras.filter(({ item }) => item.type === type)

            if (!rows.length) {
              return null
            }

            return (
              <div role="group" aria-label={type === 'point' ? 'Kampus lainnya' : 'Wilayah'} key={type}>
                <div className="campus-search__heading">
                  {type === 'point' ? 'Kampus lainnya' : 'Wilayah'}
                </div>
                {rows.map(({ item, index }) => (
                  <div
                    id={`${listId}-${index}`}
                    role="option"
                    aria-selected={index === active}
                    key={item.key}
                    className="campus-search__option"
                    onPointerDown={(event) => event.preventDefault()}
                    onClick={() => pickExtra(item)}
                  >
                    <span>{item.label}</span>
                    <small>{item.sub}</small>
                  </div>
                ))}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
