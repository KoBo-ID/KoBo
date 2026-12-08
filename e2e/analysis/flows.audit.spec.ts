import type { Page } from '@playwright/test'

import { expect, test } from './safe-fixtures'

const MS_PER_DAY = 86_400_000

interface KosDetailPayload {
  pois: { category: string }[]
  rules: Record<string, unknown>[]
  reviews: Record<string, unknown>[]
}

async function extractTrpcData<T>(response: { json(): Promise<unknown> }): Promise<T> {
  const body = await response.json()
  const payload = Array.isArray(body) ? body[0] : body
  const data = (payload as { result: { data: { json?: T } & T } }).result.data

  return (data.json ?? data) as T
}

function isSearchUrl(url: string) {
  return url.includes('/api/trpc/kos.search')
}

async function waitForSearchAfter(page: Page, action: () => Promise<unknown>) {
  const [response] = await Promise.all([
    page.waitForResponse((item) => isSearchUrl(item.url()) && item.status() === 200),
    action(),
  ])
  return response
}

function createMockedReviews(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `e2e-review-${index}`,
    rating: 4,
    comment: `Ulasan uji ${index + 1}`,
    createdAt: new Date(Date.now() - index * MS_PER_DAY).toISOString(),
    authorName: `Penyewa ${index + 1}`,
    authorCampus: 'Kampus Uji',
    authorAvatar: null,
    verified: index === 0,
    ownerReply:
      index === 6
        ? { text: 'Balasan pemilik untuk ulasan ketujuh.', at: new Date().toISOString() }
        : null,
  }))
}

test('search filters round-trip through the URL and hit kos.search', async ({ page }) => {
  const firstSearchPromise = page.waitForResponse(
    (response) => isSearchUrl(response.url()) && response.status() === 200,
  )
  await page.goto('/search?q=Anggrek')
  const firstResponse = await firstSearchPromise
  const cards = await extractTrpcData<{ name: string; district: string }[]>(firstResponse)

  expect(decodeURIComponent(firstResponse.url())).toContain('Anggrek')
  await expect(page.getByRole('button', { name: 'Hapus kata kunci' })).toBeVisible()

  if (cards.length > 0) {
    await expect(page.getByRole('heading', { name: cards[0].name }).first()).toBeVisible()
  } else {
    await expect(page.getByText('Tidak ada kos yang cocok')).toBeVisible()
  }

  await page.reload()
  await expect(page).toHaveURL(/q=Anggrek/)
  await expect(page.getByRole('button', { name: 'Hapus kata kunci' })).toBeVisible()
})

test('toggling filters updates the URL, refetches, and survives a reload', async ({ page }) => {
  await page.goto('/search')
  await expect(page.locator('.search-cards-grid[aria-busy="false"]')).toBeVisible()

  const genderResponse = await waitForSearchAfter(page, () =>
    page.getByRole('button', { name: 'Khusus Putri' }).click(),
  )
  expect(decodeURIComponent(genderResponse.url())).toContain('"gender":"putri"')
  await expect(page).toHaveURL(/gender=putri/)

  await waitForSearchAfter(page, async () => {
    await page.getByRole('button', { name: /Filter/ }).click()
    await page.getByRole('button', { name: 'Diskon Kampus Mitra' }).click()
  })
  await expect(page).toHaveURL(/discount=1/)
  await expect(page.locator('.kobo-control__count')).toHaveText('1')

  await page.reload()
  await expect(page).toHaveURL(/gender=putri/)
  await expect(page).toHaveURL(/discount=1/)
  await expect(page.getByRole('button', { name: 'Khusus Putri' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(page.locator('.kobo-control__count')).toHaveText('1')
})

test('location filter via URL survives reload', async ({ page }) => {
  const firstSearchPromise = page.waitForResponse(
    (response) => isSearchUrl(response.url()) && response.status() === 200,
  )
  await page.goto('/search?loc=loc-kemanggisan')

  expect(decodeURIComponent((await firstSearchPromise).url())).toMatch(/"lat":-6\.1993/)
  const locationInput = page.getByRole('combobox', { name: 'Cari lokasi' })
  await expect(locationInput).toHaveValue(/Kemanggisan/i)

  await page.reload()
  await expect(page).toHaveURL(/loc=loc-kemanggisan/)
  await expect(locationInput).toHaveValue(/Kemanggisan/i)
})

test('detail renders from kos.detail', async ({ page }) => {
  const detailResponsePromise = page.waitForResponse(
    (response) => response.url().includes('/api/trpc/kos.detail') && response.status() === 200,
  )
  await page.goto('/kos/kos-1')
  const kosDetail = await extractTrpcData<{
    name: string
    address: string
    rooms: { type: string }[]
    owner: { name: string }
  }>(await detailResponsePromise)

  await expect(page.getByRole('heading', { level: 1, name: kosDetail.name })).toBeVisible()
  await expect(page.getByText(kosDetail.address).first()).toBeVisible()
  await expect(page.getByRole('heading', { name: kosDetail.owner.name }).first()).toBeVisible()
  const typeCount = new Set(kosDetail.rooms.map((room) => room.type)).size
  const roomRegion = page.getByRole('region', { name: 'Pilihan tipe kamar & ketersediaan' })
  await expect(roomRegion.getByText(`${typeCount} tipe kamar`, { exact: true })).toBeVisible()
})

test(
  'detail sections expose accessible filters, complete rules, and the loaded review remainder',
  async ({ page }) => {
    let loadedReviews = 7
    await page.route('**/api/trpc/kos.detail*', async (route) => {
      const response = await route.fetch()
      const body = (await response.json()) as {
        result: { data: { json?: KosDetailPayload } & KosDetailPayload }
      }
      const data = body.result.data.json ?? body.result.data
      const campusPois = data.pois.filter((poi) => poi.category === 'campus')
      data.pois = campusPois.slice(0, 1)
      data.rules = [
        ...data.rules,
        {
          id: 'e2e-long-rule',
          tier: 4,
          categoryTitle: 'Klausul panjang untuk pengujian',
          rules: ['Aturan utuh yang harus tetap tersedia setelah panel dibuka.'],
          penaltyAmount: 125000,
          penaltyClause:
            'Klausul akhir tetap terlihat setelah halaman digulir sampai bagian paling bawah tanpa pemotongan teks.',
        },
      ]
      data.reviews = createMockedReviews(loadedReviews)
      await route.fulfill({ response, body: JSON.stringify(body) })
    })

    await page.goto('/kos/kos-1')
    const categories = page.locator('.kos-poi__categories button')
    await expect(categories).toHaveCount(7)
    await expect(categories.first()).toHaveAttribute('aria-pressed', 'true')
    await page.getByRole('button', { name: 'Makan & Warung' }).click()
    await expect(page.getByRole('button', { name: 'Makan & Warung' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(page.getByText('Belum ada data lokasi untuk kategori ini.')).toBeVisible()
    await expect(
      page.getByText(/estimasi jarak jalan kaki riil|Bebas Macet & Hemat Ongkos/),
    ).toHaveCount(0)

    const ruleButtons = page.locator('.kos-rules__toggle')
    await expect(ruleButtons.first()).toHaveAttribute('aria-expanded', 'false')
    await expect(ruleButtons.nth(1)).toHaveAttribute('aria-expanded', 'false')
    await page.getByRole('button', { name: 'Buka semua' }).click()
    await expect(ruleButtons.first()).toHaveAttribute('aria-expanded', 'true')
    await expect(ruleButtons.nth(1)).toHaveAttribute('aria-expanded', 'true')
    await page.getByRole('button', { name: 'Tutup semua' }).click()
    await expect(ruleButtons.first()).toHaveAttribute('aria-expanded', 'false')

    const ruleButton = page.getByRole('button', { name: /Klausul panjang untuk pengujian/ })
    await expect(ruleButton).toHaveAttribute('aria-expanded', 'false')
    const rulePanel = page.locator(`#${await ruleButton.getAttribute('aria-controls')}`)
    await ruleButton.focus()
    await page.keyboard.press('Space')
    await expect(ruleButton).toHaveAttribute('aria-expanded', 'true')
    await expect(rulePanel).toContainText(
      'Aturan utuh yang harus tetap tersedia setelah panel dibuka.',
    )
    await expect(rulePanel).toContainText(
      'Klausul akhir tetap terlihat setelah halaman digulir sampai bagian paling bawah tanpa pemotongan teks.',
    )
    await page.keyboard.press('Enter')
    await expect(ruleButton).toHaveAttribute('aria-expanded', 'false')
    await expect(rulePanel).toBeHidden()
    await page.keyboard.press('Space')
    await expect(ruleButton).toHaveAttribute('aria-expanded', 'true')
    await expect(rulePanel).toBeVisible()

    await expect(page.getByText(/^Ulasan uji [1-5]$/)).toHaveCount(5)
    const showMoreButton = page.getByRole('button', { name: 'Lihat ulasan lainnya (2)' })
    await expect(showMoreButton).toHaveAttribute('aria-expanded', 'false')
    await showMoreButton.click()
    await expect(page.getByText(/^Ulasan uji [1-7]$/)).toHaveCount(7)
    await expect(page.getByText('Balasan pemilik untuk ulasan ketujuh.')).toBeVisible()
    const showLessButton = page.getByRole('button', { name: 'Lihat lebih sedikit ulasan' })
    await expect(showLessButton).toBeFocused()
    await showLessButton.click()
    await expect(page.getByText(/^Ulasan uji [1-7]$/).filter({ visible: true })).toHaveCount(5)
    await expect(showMoreButton).toBeFocused()

    loadedReviews = 5
    await page.reload()
    await expect(page.getByText(/^Ulasan uji [1-5]$/)).toHaveCount(5)
    await expect(page.getByRole('button', { name: /Lihat ulasan lainnya/ })).toHaveCount(0)
  },
)

test('an unknown kos id shows the not-found state', async ({ page, problems }) => {
  await page.goto('/kos/tidak-ada-kos-ini')

  await expect(page.getByRole('heading', { name: 'Kos tidak ditemukan' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Cari Kos Lain' })).toBeVisible()
  expect(problems.length).toBeGreaterThan(0)
  expect(problems.every((problem) => problem.includes('404'))).toBe(true)
  problems.length = 0
})

test('an unknown owner id shows the not-found state', async ({ page, problems }) => {
  await page.goto('/owner/tidak-ada-pemilik')

  await expect(page.getByRole('heading', { name: 'Pemilik tidak ditemukan' })).toBeVisible()
  expect(problems.every((problem) => problem.includes('404'))).toBe(true)
  problems.length = 0
})

test('owner profile lists that owner kos from owner.publicProfile', async ({ page }) => {
  const profileResponsePromise = page.waitForResponse(
    (response) =>
      response.url().includes('/api/trpc/owner.publicProfile') && response.status() === 200,
  )
  await page.goto('/owner/owner-1')
  const ownerProfile = await extractTrpcData<{
    owner: { name: string }
    kos: { name: string }[]
  }>(await profileResponsePromise)

  await expect(page.getByRole('heading', { level: 1, name: ownerProfile.owner.name })).toBeVisible()
  for (const kosItem of ownerProfile.kos) {
    await expect(page.getByText(kosItem.name).first()).toBeVisible()
  }
})

test('detail to checkout navigation', async ({ page }) => {
  await page.goto('/kos/kos-1')
  await page.getByRole('button', { name: 'Ajukan Sewa' }).click()

  await expect(page).toHaveURL(/\/checkout\/kos-1/)
  await expect(page.getByRole('heading').first()).toBeVisible()
})

test('unknown search text stays unchanged and continues through place search', async ({ page }) => {
  await page.goto('/search')
  const locationInput = page.getByRole('combobox', { name: 'Cari lokasi' })
  await expect(locationInput).toHaveAttribute('autocomplete', 'off')

  await locationInput.focus()
  await expect(page.getByRole('listbox')).toHaveCount(0)
  await expect(page.getByText('Jadikan titik acuan peta')).toHaveCount(0)
  await locationInput.fill('ban')
  await expect(page.getByText('Jadikan titik acuan peta')).toHaveCount(0)
  await locationInput.fill('banten')
  await expect(locationInput).toHaveValue('banten')
  await expect(page.getByRole('listbox')).toHaveCount(0)

  await page.getByRole('button', { name: 'Cari', exact: true }).click()
  await expect(page).toHaveURL(/q=banten/)
  await expect(locationInput).toHaveValue('banten')
})

test('the home search box submits unknown text as typed', async ({ page }) => {
  await page.goto('/')
  const locationInput = page.getByRole('combobox', { name: 'Cari area atau lokasi' })

  await locationInput.fill('banten')
  await expect(page.getByText('Jadikan titik acuan peta')).toHaveCount(0)
  await locationInput.press('Enter')

  await expect(page).toHaveURL(/\/search\?q=banten/)
})

test(
  'a place the map knows becomes the reference point, and the text stays as typed',
  async ({ page }) => {
    const place = { label: 'Banten', lat: -6.4, lng: 106.0, radiusMeters: 80_000 }
    await page.route('**/api/trpc/place.search*', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ result: { data: place } }),
      }),
    )

    await page.goto('/search')
    const locationInput = page.getByRole('combobox', { name: 'Cari lokasi' })
    const searchResponsePromise = page.waitForResponse(
      (response) =>
        isSearchUrl(response.url()) &&
        /"radius":80000/.test(decodeURIComponent(response.url())) &&
        response.status() === 200,
    )
    await locationInput.fill('banten')
    await page.getByRole('button', { name: 'Cari', exact: true }).click()
    await searchResponsePromise

    await expect(page).toHaveURL(/lat=-6\.4/)
    await expect(page).toHaveURL(/place=Banten/)
    await expect(page).toHaveURL(/r=80000/)
    await expect(page).not.toHaveURL(/q=/)
    await expect(locationInput).toHaveValue('banten')
    await expect(page.getByRole('heading', { name: /Kos di Sekitar Banten/i })).toBeVisible()

    await page.reload()
    await expect(locationInput).toHaveValue('Banten')
  },
)

test(
  'an unknown place or a geocoder outage falls back to a text search and says so',
  async ({ page, problems }) => {
    await page.route('**/api/trpc/place.search*', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ result: { data: null } }),
      }),
    )

    await page.goto('/search?q=zzzz')
    await expect(page.getByText('tidak ditemukan di peta')).toBeVisible()

    await page.unroute('**/api/trpc/place.search*')
    await page.route('**/api/trpc/place.search*', (route) =>
      route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            message: 'Pencarian lokasi sedang tidak tersedia. Coba lagi sebentar.',
            code: -32603,
            data: { code: 'SERVICE_UNAVAILABLE', httpStatus: 503 },
          },
        }),
      }),
    )

    await page.goto('/search?q=yyyy')
    await expect(page.getByText('Pencarian lokasi sedang tidak tersedia')).toBeVisible()
    expect(problems.every((problem) => problem.includes('503'))).toBe(true)
    problems.length = 0
  },
)
