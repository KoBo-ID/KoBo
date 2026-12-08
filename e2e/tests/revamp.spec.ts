import type { Locator } from '@playwright/test'

import { expect, test } from './fixtures'
import { hold, newOwnerWorld, newStudent, sql } from './seams'

test.skip(
  Boolean(process.env.BASE_URL),
  'needs the e2e hooks and database, which only the local e2e server provides',
)

async function requireBoundingBox(locator: Locator) {
  const box = await locator.boundingBox()

  if (!box) {
    throw new Error('Expected element to have a bounding box')
  }

  return box
}

test(
  'a listing title is a real link that supports keyboard and new-tab navigation',
  async ({ page }) => {
    await page.goto('/search')
    const card = page.locator('.search-cards-grid .card-hover-lift').first()
    const title = card.getByRole('link')
    await expect(title).toBeVisible()
    const name = await title.innerText()
    const link = page.getByRole('link', { name, exact: true }).first()

    await link.focus()
    await expect(link).toBeFocused()
    const popupPromise = page.context().waitForEvent('page')
    await link.click({ modifiers: ['ControlOrMeta'] })
    const popup = await popupPromise
    await expect(popup).toHaveURL(/\/kos\//)
    await popup.close()
    await expect(page).toHaveURL(/\/search/)

    await link.focus()
    await link.press('Enter')
    await expect(page).toHaveURL(/\/kos\//)
  },
)

test(
  'carousel and survey controls work above the listing link with 44px touch targets',
  async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/')
    const card = page.locator('.kobo-featured-grid .card-hover-lift').first()
    const image = card.locator('img').first()
    await expect(image).toBeVisible()
    const initialSrc = await image.getAttribute('src')

    if (!initialSrc) {
      throw new Error('Expected initial image src')
    }

    const nextButton = card.getByRole('button', { name: 'Foto berikutnya' })
    await nextButton.click()
    await expect(image).not.toHaveAttribute('src', initialSrc)
    await expect(page).toHaveURL(/\/$/)

    const hitArea = await nextButton.evaluate((element) => {
      const rect = element.getBoundingClientRect()
      const after = getComputedStyle(element, '::after')
      return {
        width: rect.width - parseFloat(after.left) - parseFloat(after.right),
        height: rect.height - parseFloat(after.top) - parseFloat(after.bottom),
      }
    })
    expect(hitArea.width).toBeGreaterThanOrEqual(44)
    expect(hitArea.height).toBeGreaterThanOrEqual(44)

    const survey = card.getByRole('button', { name: 'Survey', exact: true })
    const surveyBox = await requireBoundingBox(survey)
    expect(surveyBox.height).toBeGreaterThanOrEqual(44)
    await survey.click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await expect(page).toHaveURL(/\/$/)
  },
)

test('a kos with every room held shows Penuh and keeps its Survey action', async ({ browser }) => {
  const owner = await newOwnerWorld(browser, { label: 'revamp-full', rooms: 1 })
  const student = await newStudent(browser, { label: 'revamp-full-stu' })

  try {
    await hold(owner, student, owner.rooms[0].id)
    const district = `RevampPenuh${Date.now()}`
    await sql('UPDATE "Kos" SET district = $1 WHERE id = $2', [district, owner.kosId])
    await student.page.goto(`/search?q=${district}`)
    const card = student.page.locator('.card-hover-lift').filter({
      has: student.page.getByRole('heading', { name: owner.kosName, exact: true }),
    })
    await expect(card.getByText('Penuh', { exact: true })).toBeVisible()
    await expect(card.getByText('Sisa 0 kamar', { exact: true })).toHaveCount(0)
    await expect(card.getByRole('button', { name: 'Survey', exact: true })).toBeVisible()
  } finally {
    await Promise.all([owner.ctx.close(), student.ctx.close()])
  }
})

test('each page sets its own tab title and Home returns on back', async ({ page }) => {
  await page.goto('/')
  await expect(page).toHaveTitle('KoBo')

  await page.locator('a[href="/search"]').first().click()
  await expect(page).toHaveURL(/\/search/)
  await expect(page).toHaveTitle('KoBo | Cari kos')

  const cardLink = page.locator('.search-cards-grid .card-hover-lift').first().getByRole('link')
  const kosName = (await cardLink.innerText()).trim()
  await cardLink.click()
  await expect(page).toHaveURL(/\/kos\//)
  const escapedName = kosName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  await expect(page).toHaveTitle(new RegExp(`^KoBo \\| ${escapedName}, .+$`))

  await page.goBack()
  await page.goBack()
  await expect(page).toHaveTitle('KoBo')

  await page.goto('/tidak-ada-halaman-ini')
  await expect(page).toHaveTitle('KoBo | Halaman tidak ditemukan')
})

test(
  'popular-campus chips fit the hero at 1280x650 and wrap to at most two rows at 390px',
  async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 650 })
    await page.goto('/')
    const chips = page.getByRole('navigation', { name: 'Kampus populer' }).getByRole('link')
    await expect(chips).toHaveCount(5)
    const lastChipBox = await requireBoundingBox(chips.last())
    expect(lastChipBox.y + lastChipBox.height).toBeLessThanOrEqual(650)
    await page.screenshot({ path: test.info().outputPath('chips-1280x650.png') })

    await page.setViewportSize({ width: 390, height: 844 })
    await expect
      .poll(() =>
        chips.evaluateAll(
          (elements) =>
            new Set(elements.map((element) => Math.round(element.getBoundingClientRect().top)))
              .size,
        ),
      )
      .toBeLessThanOrEqual(2)

    const hits = await chips.evaluateAll((elements) =>
      elements.map((element) => {
        const rect = element.getBoundingClientRect()
        const own = getComputedStyle(element)
        const before = getComputedStyle(element, '::before')
        const left = rect.left + parseFloat(own.borderLeftWidth) + parseFloat(before.left)
        const top = rect.top + parseFloat(own.borderTopWidth) + parseFloat(before.top)
        const width =
          rect.width -
          parseFloat(own.borderLeftWidth) -
          parseFloat(own.borderRightWidth) -
          parseFloat(before.left) -
          parseFloat(before.right)
        const height =
          rect.height -
          parseFloat(own.borderTopWidth) -
          parseFloat(own.borderBottomWidth) -
          parseFloat(before.top) -
          parseFloat(before.bottom)
        return { left, top, right: left + width, bottom: top + height, height }
      }),
    )

    for (const hit of hits) {
      expect(hit.height).toBeGreaterThanOrEqual(44)
    }

    for (let i = 0; i < hits.length; i++) {
      for (let j = i + 1; j < hits.length; j++) {
        const firstHit = hits[i]
        const secondHit = hits[j]
        const overlapsX = firstHit.left < secondHit.right - 0.5 && secondHit.left < firstHit.right - 0.5
        const overlapsY = firstHit.top < secondHit.bottom - 0.5 && secondHit.top < firstHit.bottom - 0.5
        const isOverlapping = overlapsX && overlapsY
        expect(isOverlapping, `chip ${i} and ${j} tap areas overlap`).toBe(false)
      }
    }
  },
)

test('a popular-campus chip on Home opens the campus search', async ({ page }) => {
  await page.goto('/')
  const search = page.waitForResponse(
    (response) => response.url().includes('/api/trpc/kos.search') && response.ok(),
  )
  await page
    .getByRole('navigation', { name: 'Kampus populer' })
    .getByRole('link', { name: 'UI Depok', exact: true })
    .click()
  await expect(page).toHaveURL(/\/search\?campus=ui-depok/)
  await search
})

test(
  'an owner writes house rules and the public page shows them in place of the empty message',
  async ({ browser }) => {
    const owner = await newOwnerWorld(browser, { label: 'revamp-rules', rooms: 1 })

    try {
      await owner.page.goto(`/kos/${owner.kosId}`)
      await expect(
        owner.page.getByText('Pemilik belum mengisi tata tertib dan denda.', { exact: true }),
      ).toBeVisible()

      await owner.page.goto('/owner/kos')
      await owner.page.getByRole('button', { name: 'Aksi lainnya' }).first().click()
      await owner.page.getByRole('menuitem', { name: 'Tata tertib' }).click()
      const dialog = owner.page.getByRole('dialog')
      await dialog.getByRole('button', { name: 'Tambah kelompok aturan' }).click()
      await dialog.getByRole('button', { name: 'Simpan tata tertib' }).click()
      await expect(
        dialog.getByText('Isi judul dan minimal satu aturan di setiap kelompok.'),
      ).toBeVisible()
      await dialog.getByLabel('Judul kelompok').fill('Jam tamu')
      await dialog
        .getByLabel('Aturan (satu per baris)')
        .fill('Tamu pulang pukul 21.00\nTamu lawan jenis tidak masuk kamar')
      await dialog.getByRole('button', { name: 'Simpan tata tertib' }).click()
      await expect(owner.page.getByText('Tata tertib disimpan.')).toBeVisible()

      await owner.page.goto(`/kos/${owner.kosId}`)
      await expect(owner.page.getByText('Jam tamu').first()).toBeVisible()
      await expect(
        owner.page.getByText('Pemilik belum mengisi tata tertib dan denda.', { exact: true }),
      ).toHaveCount(0)
    } finally {
      await owner.ctx.close()
    }
  },
)

test('footer links open the draft Contact, Terms and Privacy pages', async ({ page }) => {
  const footerLinks = [
    ['Hubungi kami', 'Hubungi kami', '/kontak'],
    ['Syarat dan ketentuan', 'Syarat dan ketentuan', '/syarat'],
    ['Kebijakan privasi', 'Kebijakan privasi', '/privasi'],
  ] as const

  for (const [link, heading, path] of footerLinks) {
    await page.goto('/search')
    await page
      .getByRole('navigation', { name: 'Informasi KoBo' })
      .getByRole('link', { name: link, exact: true })
      .click()
    await expect(page).toHaveURL(new RegExp(`${path}$`))
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible()
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  }
})

test(
  'on a phone, a booking bar appears above the dock once the booking box is out of view',
  async ({ browser }) => {
    const owner = await newOwnerWorld(browser, { label: 'revamp-bar', rooms: 1 })
    const student = await newStudent(browser, { label: 'revamp-bar-stu', campus: true })

    try {
      const { page } = student
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(`/kos/${owner.kosId}`)
      const bar = page.getByRole('region', { name: 'Ringkasan pengajuan sewa' })
      await expect(bar).toBeVisible()
      const dock = await requireBoundingBox(page.locator('.mobile-only-dock'))
      const barBox = await requireBoundingBox(bar)
      expect(barBox.y + barBox.height).toBeLessThanOrEqual(dock.y + 1)
      await page.screenshot({ path: test.info().outputPath('phone-bar-390.png') })

      await page.locator('aside.booking-sidebar').scrollIntoViewIfNeeded()
      await expect(bar).toHaveCount(0)
      await page.evaluate(() => window.scrollTo(0, 0))
      await expect(bar).toBeVisible()
      await bar.getByRole('button', { name: 'Ajukan', exact: true }).click()
      await expect(page).toHaveURL(/\/checkout\//)
    } finally {
      await Promise.all([owner.ctx.close(), student.ctx.close()])
    }
  },
)

test('a long kos name is truncated with an ellipsis, not clipped', async ({ browser }) => {
  const owner = await newOwnerWorld(browser, {
    label: 'revamp-long-' + 'x'.repeat(70),
    rooms: 1,
  })

  try {
    const district = `RevampLong${Date.now()}`
    await sql('UPDATE "Kos" SET district = $1 WHERE id = $2', [district, owner.kosId])
    await owner.page.goto(`/search?q=${district}`)
    const heading = owner.page.getByRole('heading', { name: owner.kosName, exact: true })
    await expect(heading).toBeVisible()
    const result = await heading.evaluate((element) => {
      const rect = element.getBoundingClientRect()
      const hit = document.elementFromPoint(rect.left + 8, rect.bottom + 6)
      return {
        overflow: getComputedStyle(element).textOverflow,
        truncated: element.scrollWidth > element.clientWidth,
        stretchedLinkHit: hit?.closest('a') === element.querySelector('a'),
      }
    })
    expect(result).toEqual({ overflow: 'ellipsis', truncated: true, stretchedLinkHit: true })
  } finally {
    await owner.ctx.close()
  }
})

test(
  'a new kos explains missing rules and locations without empty POI filters',
  async ({ browser }) => {
    const owner = await newOwnerWorld(browser, { label: 'revamp-empty', rooms: 1 })

    try {
      await owner.page.goto(`/kos/${owner.kosId}`)
      await expect(
        owner.page.getByText('Pemilik belum mengisi tata tertib dan denda.', { exact: true }),
      ).toBeVisible()
      await expect(owner.page.getByRole('heading', { name: 'Lokasi dan sekitar kos' })).toBeVisible()
      const chips = await owner.page.locator('.nearby-chips button').count()
      if (chips === 0) {
        await expect(
          owner.page.getByText('Belum ada data lokasi untuk kos ini.', { exact: true }),
        ).toBeVisible()
      } else {
        expect(chips).toBeLessThanOrEqual(16)
        await expect(
          owner.page.locator('.nearby-route, .kos-poi button[aria-expanded]').first(),
        ).toBeVisible()
      }
      await expect(owner.page.locator('.kos-rules__groups')).toHaveCount(0)
      await expect(owner.page.locator('.kos-rules .section-sub, .kos-poi .section-sub')).toHaveCount(
        0,
      )
    } finally {
      await owner.ctx.close()
    }
  },
)

test.describe('landing motion', () => {
  test('reduced motion never arms a reveal and every stage is visible at once', async ({ page }) => {
    await page.goto('/')
    await expect(page.locator('.whyr__stage').first()).toBeVisible()
    expect(await page.locator('[data-reveal="armed"]').count()).toBe(0)
    await expect(page.locator('.whyr__title')).toHaveCSS('opacity', '1')
  })

  test.describe('with motion allowed', () => {
    test.use({ reducedMotion: 'no-preference' })

    test(
      'hero is usable immediately and each why row reveals once it scrolls into view',
      async ({ page }) => {
        await page.goto('/')
        await expect(
          page.getByRole('navigation', { name: 'Kampus populer' }).getByRole('link'),
        ).toHaveCount(5)
        const row = page.locator('.whyr__row').nth(3)
        await row.scrollIntoViewIfNeeded()
        await expect(row).toHaveAttribute('data-reveal', 'in')
        await expect(row.locator('.whyr__stage')).toHaveCSS('opacity', '1', { timeout: 3000 })
        await expect(row.locator('.whyr__pin').last()).toHaveCSS('opacity', '1', { timeout: 3000 })
        const fitsViewport = await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        )
        expect(fitsViewport).toBe(true)
      },
    )
  })
})
