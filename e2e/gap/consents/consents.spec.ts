import { test, expect } from '../fixtures'
import {
  expectHttpErrors,
  newOwnerWorld,
  newStudent,
  sql,
  trpcPost,
  trpcRaw,
  watch,
} from '../helpers'

const DAY_MS = 86_400_000
const START_OFFSET_DAYS = 3
const DURATION_MONTHS = 3
const PRECONDITION_FAILED_STATUS = 412
const EMERGENCY_CONTACT_MESSAGE =
  'Lengkapi kontak darurat Anda di halaman Profil sebelum mengajukan sewa.'
const TERMS_MESSAGE =
  'Setujui Syarat Penggunaan dan Kebijakan Privasi terbaru sebelum mengajukan sewa.'
const TERMS_VERSION_PATTERN = /\d{4}-\d{2}-\d{2}-[a-z]+/

test(
  'without an emergency contact and the current terms the form says why and the server refuses; with both the application is stored',
  async ({ browser, problems }) => {
  const owner = await newOwnerWorld(browser, { label: 'consent-own', rooms: 1 })
  const student = await newStudent(browser, { label: 'consent-stu' })
  const { page } = student
  watch(page, problems)
  const room = owner.rooms[0]
  const submitButton = page.getByRole('button', { name: 'Kirim Pengajuan' })

  const listApplications = () =>
    sql('SELECT id FROM "RentalApplication" WHERE "userId" = $1', [student.userId])
  const openForm = async () => {
    await page.goto(`/checkout/${owner.kosId}?room=${room.id}`)
    await page.getByLabel('Jurusan').fill('Mahasiswa BINUS')
  }
  const createDirectly = () => {
    const startDate = new Date(Date.now() + START_OFFSET_DAYS * DAY_MS).toISOString().slice(0, 10)
    return trpcRaw(student.ctx, 'application.create', {
      roomId: room.id,
      startDate,
      durationMonths: DURATION_MONTHS,
      program: 'Mahasiswa',
    })
  }

  try {
    await openForm()
    await expect(
      page.getByRole('alert').filter({ hasText: 'lengkapi kontak darurat' }),
    ).toBeVisible()
    await expect(page.getByRole('alert').filter({ hasText: 'versi terbaru' })).toBeVisible()
    await expect(submitButton).toBeDisabled()
    const bypass = await createDirectly()
    expect([bypass.status, bypass.message]).toEqual([
      PRECONDITION_FAILED_STATUS,
      EMERGENCY_CONTACT_MESSAGE,
    ])
    expect(await listApplications()).toHaveLength(0)

    await trpcPost(page, 'auth.updateEmergencyContact', {
      name: 'Bu Sari',
      relation: 'Ibu',
      phone: '081200000009',
      consent: true,
    })
    await openForm()
    await expect(page.getByRole('alert').filter({ hasText: 'versi terbaru' })).toBeVisible()
    await expect(page.getByRole('alert').filter({ hasText: 'kontak darurat' })).toHaveCount(0)
    await expect(submitButton).toBeDisabled()
    const stale = await createDirectly()
    expect([stale.status, stale.message]).toEqual([PRECONDITION_FAILED_STATUS, TERMS_MESSAGE])
    expect(await listApplications()).toHaveLength(0)

    await page.goto('/syarat')
    const pageText = await page.locator('main').textContent()
    const version = pageText?.match(TERMS_VERSION_PATTERN)?.[0]
    expect(version, 'the Syarat page shows its version').toBeTruthy()
    await trpcPost(page, 'auth.acceptTerms', { version })
    await openForm()
    await expect(page.getByRole('alert')).toHaveCount(0)
    await submitButton.click()
    await expect.poll(listApplications).toHaveLength(1)
    await page.reload()
    expect(await listApplications()).toHaveLength(1)
    expectHttpErrors(problems, PRECONDITION_FAILED_STATUS)
  } finally {
    await Promise.all([owner.ctx.close(), student.ctx.close()])
  }
})
