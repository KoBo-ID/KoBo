import type { Page } from '@playwright/test'

import { ownIp } from '../tests/accounts'
import { expect, test } from './safe-fixtures'

const BASE_URL = 'http://localhost:3100'
const DESKTOP_VIEWPORT = { width: 1280, height: 650 }

interface OwnerRoom {
  id: string
  roomNumber: string
  status: string
}

interface OwnerKos {
  id: string
  name: string
  rooms: OwnerRoom[]
}

function hasVacantRoom(property: OwnerKos): boolean {
  return property.rooms.some((room) => room.status === 'vacant')
}

async function fetchVacantDemoKos(ownerPage: Page): Promise<OwnerKos> {
  await ownerPage.goto('/masuk')
  await ownerPage.getByRole('button', { name: 'Masuk sebagai Pemilik' }).click()
  await expect(ownerPage).toHaveURL(/\/owner\/dashboard/)

  const response = await ownerPage.request.get('/api/trpc/owner.myKos')
  expect(response.ok()).toBe(true)

  const body = (await response.json()) as {
    result: { data: { json?: OwnerKos[] } & OwnerKos[] }
  }
  const properties = body.result.data.json ?? body.result.data
  const kos = properties.find(
    (property) => property.name.startsWith('Kost Uji E2E') && hasVacantRoom(property),
  )
  expect(kos, 'previously created demo property with available room').toBeTruthy()
  if (!kos) {
    throw new Error('Expected previously created demo property with available room')
  }

  return kos
}

test('uninterrupted demo search through owner receipt', async ({ page, browser }) => {
  const ownerContext = await browser.newContext({
    baseURL: BASE_URL,
    viewport: DESKTOP_VIEWPORT,
    reducedMotion: 'reduce',
  })
  const ownerPage = await ownerContext.newPage()
  await ownIp(ownerPage)
  await ownIp(page)

  try {
    const kos = await fetchVacantDemoKos(ownerPage)

    await page.goto('/masuk')
    await page.getByRole('button', { name: 'Masuk sebagai Mahasiswa' }).click()
    await page.goto('/search')
    await page.getByRole('combobox', { name: 'Cari lokasi' }).fill(kos.name)
    await page.getByRole('button', { name: 'Cari', exact: true }).click()

    const kosLink = page.locator(`a[href="/kos/${kos.id}"]`).first()
    await expect(kosLink).toBeVisible()
    await kosLink.click()

    await page.getByRole('button', { name: 'Jadwalkan Survey Gratis' }).first().click()
    await page.getByLabel('Nomor WhatsApp').fill('081234567890')
    await page.getByRole('button', { name: 'Konfirmasi Jadwal Survey Gratis' }).click()
    await expect(page.getByText('berhasil dikonfirmasi')).toBeVisible()

    await page.goto(`/kos/${kos.id}`)
    await page.getByRole('button', { name: 'Ajukan Sewa' }).click()
    await expect(page).toHaveURL(/\/checkout\//)

    const roomId = new URL(page.url()).searchParams.get('room')
    const room = kos.rooms.find((candidateRoom) => candidateRoom.id === roomId)
    expect(room).toBeTruthy()
    if (!room) {
      throw new Error(`Expected selected room ${roomId ?? 'none'} to exist on kos ${kos.id}`)
    }

    const occupation = `Mahasiswa audit perjalanan ${Date.now()}`
    await page.getByLabel('Pekerjaan atau kegiatan utama').fill(occupation)
    await page.getByRole('button', { name: 'Kirim Pengajuan' }).click()
    await expect(page.getByRole('heading', { name: 'Pengajuan Terkirim' })).toBeVisible()

    await ownerPage.goto(`/owner/dashboard?kos=${kos.id}&tab=tindakan`)
    const applicationCard = ownerPage
      .getByTestId('owner-application')
      .filter({ hasText: occupation })
    await applicationCard.getByRole('button', { name: 'Terima' }).click()
    await ownerPage.getByRole('dialog').getByRole('button', { name: 'Terima Pengajuan' }).click()
    await expect(applicationCard).toHaveCount(0)

    await page.goto('/my-kos')
    const tenancyCard = page.getByTestId('tenancy-card').filter({ hasText: kos.name }).first()
    await tenancyCard.getByRole('button', { name: 'Bayar Sekarang' }).click()
    await page.getByRole('button', { name: 'Selesaikan Pembayaran' }).click()
    await expect(tenancyCard).toHaveAttribute('data-status', 'ACTIVE')

    await page.reload()
    const reloadedCard = page.getByTestId('tenancy-card').filter({ hasText: kos.name }).first()
    await expect(reloadedCard).toHaveAttribute('data-status', 'ACTIVE')

    await ownerPage.goto(`/owner/dashboard?kos=${kos.id}`)
    const roomRow = ownerPage.getByRole('row').filter({ hasText: `Kamar ${room.roomNumber}` })
    await expect(roomRow.getByText('Lunas', { exact: true })).toBeVisible()
    await roomRow.getByRole('link', { name: /Lihat kuitansi Kamar/ }).click()
    await expect(ownerPage.getByTestId('kuitansi-no')).toBeVisible()
  } finally {
    await ownerContext.close()
  }
})
