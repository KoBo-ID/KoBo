const ONES = [
  '',
  'Satu',
  'Dua',
  'Tiga',
  'Empat',
  'Lima',
  'Enam',
  'Tujuh',
  'Delapan',
  'Sembilan',
  'Sepuluh',
  'Sebelas',
]
const SCALES = ['', 'Ribu', 'Juta', 'Miliar']
const MAX_AMOUNT = 999_999_999_999
const GROUP_COUNT = 4

function wordAt(words: readonly string[], index: number): string {
  const word = words[index]
  if (word === undefined) {
    throw new RangeError(`terbilang: index ${index} out of range`)
  }
  return word
}

function formatBelowThousand(amount: number): string[] {
  const words: string[] = []
  const hundreds = Math.floor(amount / 100)
  const rest = amount % 100

  if (hundreds === 1) {
    words.push('Seratus')
  } else if (hundreds > 1) {
    words.push(wordAt(ONES, hundreds), 'Ratus')
  }

  if (rest === 0) {
    return words
  }
  if (rest < 12) {
    words.push(wordAt(ONES, rest))
  } else if (rest < 20) {
    words.push(wordAt(ONES, rest - 10), 'Belas')
  } else {
    words.push(wordAt(ONES, Math.floor(rest / 10)), 'Puluh')
    if (rest % 10) {
      words.push(wordAt(ONES, rest % 10))
    }
  }

  return words
}

export function terbilang(amount: number): string {
  if (!Number.isInteger(amount) || amount < 0 || amount > MAX_AMOUNT) {
    throw new RangeError('terbilang: integer 0..999999999999 required')
  }
  if (amount === 0) {
    return 'Nol Rupiah'
  }

  const words: string[] = []
  const groups = [
    Math.floor(amount / 1_000_000_000),
    Math.floor(amount / 1_000_000) % 1000,
    Math.floor(amount / 1000) % 1000,
    amount % 1000,
  ]
  groups.forEach((group, index) => {
    if (group === 0) {
      return
    }
    const scale = wordAt(SCALES, GROUP_COUNT - 1 - index)
    if (scale === 'Ribu' && group === 1) {
      words.push('Seribu')
    } else {
      words.push(...formatBelowThousand(group), ...(scale ? [scale] : []))
    }
  })

  return `${words.join(' ')} Rupiah`
}
