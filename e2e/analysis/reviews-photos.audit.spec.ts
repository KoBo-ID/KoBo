import { deflateSync } from 'node:zlib'

import { expect, loginAs, test } from './safe-fixtures'

type Room = { id: string; roomNumber: string; status: string; type: string }
type OwnerKos = { id: string; name: string; rooms: Room[] }

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024
const START_DATE_OFFSET_DAYS = 3
const MS_PER_DAY = 86_400_000

const CRC_TABLE = Array.from({ length: 256 }, (_, entryIndex) => {
  let checksum = entryIndex

  for (let bitIndex = 0; bitIndex < 8; bitIndex++) {
    checksum = checksum & 1 ? 0xedb88320 ^ (checksum >>> 1) : checksum >>> 1
  }

  return checksum >>> 0
})

async function trpcData<T>(response: { json(): Promise<unknown> }): Promise<T> {
  const body = (await response.json()) as { result: { data: { json?: T } & T } }
  return (body.result.data.json ?? body.result.data) as T
}

function computeCrc32(buffer: Buffer) {
  let checksum = 0xffffffff

  for (const byte of buffer) {
    checksum = CRC_TABLE[(checksum ^ byte) & 255] ^ (checksum >>> 8)
  }

  return (checksum ^ 0xffffffff) >>> 0
}

function createPngChunk(type: string, data: Buffer) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(computeCrc32(body))

  return Buffer.concat([length, body, crc])
}

function createPng(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr.set([8, 2, 0, 0, 0], 8)
  const rows: Buffer[] = []

  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3)

    for (let x = 0; x < width; x++) {
      row.set([(x * 255) / width, (y * 255) / height, 160], 1 + x * 3)
    }

    rows.push(row)
  }

  return Buffer.concat([
    PNG_SIGNATURE,
    createPngChunk('IHDR', ihdr),
    createPngChunk('IDAT', deflateSync(Buffer.concat(rows))),
    createPngChunk('IEND', Buffer.alloc(0)),
  ])
}

const hasVacantRoom = (kos: OwnerKos) => kos.rooms.some((room) => room.status === 'vacant')

test(
  'a paying tenant reviews their kos, it appears on Detail, and the owner replies in Ulasan',
  async ({ page, browser }) => {
    const baseURL = test.info().project.use.baseURL as string
    const origin = new URL(baseURL).origin

    const ownerContext = await browser.newContext({ baseURL })
    const ownerPage = await ownerContext.newPage()
    await loginAs(ownerPage, 'owner')
    const myKosResponse = await ownerPage.request.get('/api/trpc/owner.myKos')
    const kosList = await trpcData<OwnerKos[]>(myKosResponse)
    const kos = kosList.find(hasVacantRoom)
    expect(kos, 'an owner kos with a vacant room').toBeTruthy()

    if (!kos) {
      throw new Error('Expected an owner kos with a vacant room')
    }

    await loginAs(page, 'student')
    const startDate = new Date(Date.now() + START_DATE_OFFSET_DAYS * MS_PER_DAY)
      .toISOString()
      .slice(0, 10)
    const vacantRooms = kos.rooms.filter((room) => room.status === 'vacant')
    const shuffledRooms = [...vacantRooms].sort(() => Math.random() - 0.5)
    let invoiceId = ''

    for (const room of shuffledRooms) {
      const submitted = await page.request.post('/api/trpc/application.create', {
        data: { roomId: room.id, startDate, durationMonths: 3, occupation: 'Mahasiswa' },
        headers: { origin },
      })

      if (submitted.ok()) {
        const application = await trpcData<{ id: string }>(submitted)
        const approved = await ownerPage.request.post('/api/trpc/application.decide', {
          data: { kosId: kos.id, applicationId: application.id, decision: 'APPROVE' },
          headers: { origin },
        })

        if (!approved.ok()) {
          expect(approved.status(), 'only a lost approval race may fail').toBe(409)
          continue
        }

        const tenancyId = (await trpcData<{ tenancyId: string }>(approved)).tenancyId
        const mineResponse = await page.request.get('/api/trpc/booking.mine')
        const mine = await trpcData<{ id: string; invoices: { id: string }[] }[]>(mineResponse)
        const matchedTenancy = mine.find((tenancy) => tenancy.id === tenancyId)

        if (!matchedTenancy) {
          throw new Error(`Tenancy ${tenancyId} was not returned by booking.mine`)
        }

        invoiceId = matchedTenancy.invoices[0].id
        break
      }

      expect(submitted.status(), 'only a lost race may fail').toBe(409)
    }

    expect(invoiceId, 'student application was approved').toBeTruthy()
    const started = await page.request.post('/api/trpc/payment.start', {
      data: { invoiceId },
      headers: { origin },
    })
    expect(started.ok(), 'demo payment attempt started').toBe(true)
    const paymentId = (await trpcData<{ paymentId: string }>(started)).paymentId
    const paid = await page.request.post('/api/trpc/payment.simulate', {
      data: { paymentId },
      headers: { origin },
    })
    expect(paid.ok(), 'simulated payment').toBe(true)

    const comment = `Kamar nyaman, Wi-Fi lancar (${Date.now()})`
    await page.goto(`/kos/${kos.id}`)
    await page.getByRole('button', { name: 'Tulis Ulasan Kos' }).click()
    await page.getByRole('button', { name: 'Rating keseluruhan: 4 bintang' }).click()
    await page.getByRole('button', { name: 'Kebersihan Kamar & Gedung: 5 bintang' }).click()
    await page.getByLabel('Ceritakan pengalaman tinggal Anda').fill(comment)
    await page.getByRole('button', { name: 'Kirim Ulasan' }).click()
    await expect(page.getByText(comment)).toBeVisible()
    await expect(page.getByText('Email kampus terverifikasi').first()).toBeVisible()

    await ownerPage.goto(`/owner/reviews?kos=${kos.id}`)
    const card = ownerPage.getByTestId('owner-review').filter({ hasText: comment })
    await expect(card).toBeVisible()
    await card.getByRole('button', { name: 'Balas' }).click()
    const reply = `Terima kasih sudah menginap (${Date.now()})`
    await card.getByLabel('Tanggapan Anda').fill(reply)
    await card.getByRole('button', { name: 'Kirim' }).click()
    await expect(card.getByText(reply)).toBeVisible()

    await page.reload()
    await expect(page.locator('.kos-reviews__item').first()).toBeVisible()
    const moreReviews = page.getByRole('button', { name: /Lihat ulasan lainnya/ })

    if (await moreReviews.count()) {
      await moreReviews.click()
    }

    await expect(page.getByText(reply)).toBeVisible()
    await ownerContext.close()
  },
)

test(
  'an owner uploads a photo: it is resized in the browser, stored, and shows up in the kos photos',
  async ({ page }) => {
    await loginAs(page, 'owner')
    await page.goto('/owner/kos')
    await page.getByRole('button', { name: 'Aksi lainnya' }).first().click()
    await page.getByRole('menuitem', { name: 'Kelola foto' }).click()

    const photos = page.getByTestId('kos-photo')
    await expect(page.getByText('Foto Kos', { exact: true })).toBeVisible()
    await expect(page.getByText('Memuat foto…')).toHaveCount(0)
    const beforeCount = await photos.count()

    await page.getByTestId('photo-input').setInputFiles({
      name: 'ruang-tamu.png',
      mimeType: 'image/png',
      buffer: createPng(1000, 600),
    })
    await expect(photos).toHaveCount(beforeCount + 1)

    const lastPhoto = photos.last().getByRole('img')
    const src = await lastPhoto.getAttribute('src')
    expect(src).toBeTruthy()

    if (!src) {
      throw new Error('Uploaded photo is missing src attribute')
    }

    const served = await page.request.get(src)
    expect(served.ok()).toBe(true)
    expect(served.headers()['content-type']).toBe('image/webp')
    expect((await served.body()).byteLength).toBeLessThan(MAX_UPLOAD_BYTES)

    await photos.last().getByRole('button', { name: /Hapus foto/ }).click()
    await page
      .getByRole('dialog')
      .filter({ hasText: 'Hapus foto ini?' })
      .getByRole('button', { name: 'Hapus Foto', exact: true })
      .click()
    await expect(photos).toHaveCount(beforeCount)
  },
)

test('an owner edits a room from Kelola Properti', async ({ page }) => {
  await loginAs(page, 'owner')
  await page.goto('/owner/kos')
  const firstAction = page.getByRole('button', { name: /^Aksi Kamar / }).first()
  await expect(firstAction).toBeVisible()
  const label = await firstAction.getAttribute('aria-label')

  if (!label) {
    throw new Error('Room action button is missing aria-label')
  }

  const roomNumber = label.replace('Aksi Kamar ', '')
  await firstAction.click()
  await page.getByRole('menuitem', { name: 'Edit kamar' }).click()

  const roomType = `Tipe Uji ${Date.now()}`
  await page.getByLabel('Tipe Kamar').fill(roomType)
  await page.getByRole('button', { name: 'Simpan Perubahan' }).click()
  await expect(
    page.getByRole('row').filter({ hasText: roomNumber }).filter({ hasText: roomType }).first(),
  ).toBeVisible()
})
