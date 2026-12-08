export interface AddressCandidate {
  query: string
  precision: 'exact' | 'area'
}

const DEFAULT_MAX_CANDIDATES = 4
const ADMIN_WORD = /^(kelurahan|kel\.?|kecamatan|kec\.?|desa|kota|kabupaten|kab\.?)\s+/i
const NOISE: RegExp[] = [
  /\b(rt|rw)\.?\s*\d+(\s*\/\s*(rt|rw)?\.?\s*\d+)?/gi,
  /\b(no|nomor)\.?\s*[a-z]?\d+[a-z]?\b/gi,
  /\bblok\.?\s*[a-z0-9-]+\b/gi,
  /\b\d{5}\b/g,
]

export function cleanPart(part: string): string {
  let cleaned = part.trim().replace(ADMIN_WORD, '')
  for (const pattern of NOISE) {
    cleaned = cleaned.replace(pattern, ' ')
  }
  return cleaned.replace(/\s+/g, ' ').replace(/^[\s,.-]+|[\s,.-]+$/g, '')
}

export function addressCandidates(
  input: string,
  max = DEFAULT_MAX_CANDIDATES,
): AddressCandidate[] {
  const cleanedParts = input.split(/[,\n]/).map(cleanPart)
  const parts = cleanedParts.filter((part) => part.length > 0)
  if (parts.length === 0) {
    return []
  }

  const candidates: AddressCandidate[] = []
  const seen = new Set<string>()
  const push = (query: string, precision: AddressCandidate['precision']) => {
    const key = query.toLowerCase()
    if (!query || seen.has(key) || candidates.length >= max) {
      return
    }
    seen.add(key)
    candidates.push({ query, precision })
  }

  push(parts.join(', '), 'exact')
  for (let i = 1; i < parts.length - 1 || (i === 1 && parts.length === 2); i++) {
    if (parts.length - i < 1) {
      break
    }
    push(parts.slice(i).join(', '), 'area')
    if (parts.length - i <= 2) {
      break
    }
  }
  return candidates
}
