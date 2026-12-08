import { test, expect } from '../fixtures'
import { expectHttpErrors, newOwnerWorld, newStudent, sql, trpcRaw, watch } from '../helpers'

const DAY_MS = 86_400_000
const START_OFFSET_DAYS = 3
const DURATION_MONTHS = 3
const PRECONDITION_FAILED_STATUS = 412
const OUTBOX_ATTEMPTS = 40
const OUTBOX_POLL_MS = 250
const JPEG_HEADER = [0xff, 0xd8, 0xff, 0xe0]
const KTM_BODY_BYTES = 2048

async function outboxCode(recipient: string): Promise<string> {
  for (let attempt = 0; attempt < OUTBOX_ATTEMPTS; attempt++) {
    const [row] = await sql<{ payload: { code?: string } }>(
      'SELECT payload FROM "EmailOutbox" WHERE "to" = $1 AND template = $2 ORDER BY "createdAt" DESC LIMIT 1',
      [recipient, 'campus-email'],
    )
    if (row?.payload.code) {
      return row.payload.code
    }
    await new Promise((resolve) => setTimeout(resolve, OUTBOX_POLL_MS))
  }
  throw new Error(`no campus-email code queued for ${recipient}`)
}

test(
  'an unverified student is guided to verify, is refused by the server, then verifies by email code and applies',
  async ({ browser, problems }) => {
  const owner = await newOwnerWorld(browser, { label: 'stu-own', rooms: 1 })
  const student = await newStudent(browser, { label: 'stu-code' })
  const { page } = student
  watch(page, problems)
  const room = owner.rooms[0]
  const submitButton = page.getByRole('button', { name: 'Kirim Pengajuan' })
  const listApplications = () =>
    sql('SELECT id FROM "RentalApplication" WHERE "userId" = $1', [student.userId])

  try {
    await page.goto(`/checkout/${owner.kosId}?room=${room.id}`)
    await expect(page.getByTestId('verify-prompt')).toContainText(
      'Verifikasi status mahasiswa dulu',
    )
    await expect(submitButton).toBeVisible()

    await submitButton.click()
    await expect(page.getByRole('alert')).toContainText('Verifikasi status mahasiswa dulu')
    const startDate = new Date(Date.now() + START_OFFSET_DAYS * DAY_MS).toISOString().slice(0, 10)
    const direct = await trpcRaw(student.ctx, 'application.create', {
      roomId: room.id,
      startDate,
      durationMonths: DURATION_MONTHS,
    })
    expect(direct.status).toBe(PRECONDITION_FAILED_STATUS)
    expect(direct.message).toMatch(/^Verifikasi status mahasiswa/)
    expect(await listApplications()).toHaveLength(0)
    expectHttpErrors(problems, PRECONDITION_FAILED_STATUS)

    await page.goto('/profile/verifikasi')
    const campusEmail = `mhs-${Date.now()}@binus.ac.id`
    await page.getByLabel('Email Kampus').fill(campusEmail)
    await page.getByRole('button', { name: 'Kirim kode' }).click()
    await expect(page.getByText(`Kode dikirim ke ${campusEmail}`)).toBeVisible()
    await expect(page.getByText(/Kode berlaku 10 menit/)).toBeVisible()
    await page.getByLabel('Kode 6 digit').fill(await outboxCode(campusEmail))
    await page.getByRole('button', { name: 'Verifikasi', exact: true }).click()
    await expect(
      page.getByTestId('student-verification').getByText(/Terverifikasi lewat email kampus/),
    ).toBeVisible()

    await page.goto(`/checkout/${owner.kosId}?room=${room.id}`)
    await expect(page.getByTestId('verify-prompt')).toHaveCount(0)
    await submitButton.click()
    await expect(page.getByRole('heading', { name: 'Pengajuan Terkirim' })).toBeVisible()
    expect(await listApplications()).toHaveLength(1)
  } finally {
    await Promise.all([owner.ctx.close(), student.ctx.close()])
  }
})

test('a KTM upload reaches "KTM sedang ditinjau" and can be withdrawn', async ({
  browser,
  problems,
}) => {
  const student = await newStudent(browser, { label: 'stu-ktm' })
  const { page } = student
  watch(page, problems)
  const ktmPhoto = {
    name: 'ktm.jpg',
    mimeType: 'image/jpeg',
    buffer: Buffer.concat([Buffer.from(JPEG_HEADER), Buffer.alloc(KTM_BODY_BYTES, 1)]),
  }

  try {
    await page.goto('/profile/verifikasi')
    await page.getByRole('button', { name: /Unggah KTM/ }).click()
    await page.getByLabel('Kampus', { exact: true }).fill('Binus')
    await page.getByRole('option').first().click()
    await page.getByLabel('NIM').fill('2501234567')
    await page.getByLabel('Nama di KTM').fill('Mahasiswa Penguji')
    await page.getByLabel(/Foto KTM/).setInputFiles(ktmPhoto)
    await page.getByLabel(/Saya setuju foto KTM disimpan secara privat/).check()
    await page.getByRole('button', { name: 'Kirim KTM' }).click()
    await expect(
      page.getByTestId('student-verification').getByText('KTM sedang ditinjau'),
    ).toBeVisible()
    const documents = await sql(
      'SELECT id FROM "StudentDocument" WHERE "userId" = $1 AND status = $2',
      [student.userId, 'PENDING'],
    )
    expect(documents).toHaveLength(1)

    await page.getByRole('button', { name: 'Tarik pengajuan' }).click()
    await expect(page.getByText('KTM sedang ditinjau')).toHaveCount(0)
    await expect(page.getByRole('button', { name: /Unggah KTM/ })).toBeVisible()
  } finally {
    await student.ctx.close()
  }
})
