import { writeFileSync } from 'node:fs'

import { hold, newOwnerWorld, newStudent } from '../tests/seams'
import { expect, test } from './safe-fixtures'

const TEST_TIMEOUT_MS = 150_000
const SAMPLE_COUNT = 3
const REPORT_PATH = 'notes/analysis/2026-10-27-workflow/artifacts/perf-actions.json'

test('priority interaction timings', async ({ browser }) => {
  test.setTimeout(TEST_TIMEOUT_MS)
  const timings: { action: string; ms: number; sample: number }[] = []

  async function measure(sample: number, action: string, runAction: () => Promise<void>) {
    const startedAt = performance.now()
    await runAction()
    timings.push({ action, ms: performance.now() - startedAt, sample })
    writeFileSync(REPORT_PATH, JSON.stringify(timings, null, 2))
  }

  for (let sampleNumber = 1; sampleNumber <= SAMPLE_COUNT; sampleNumber++) {
    const owner = await newOwnerWorld(browser, {
      label: `perf-owner-${sampleNumber}`,
      rooms: 2,
    })
    const student = await newStudent(browser, {
      label: `perf-student-${sampleNumber}`,
      demo: true,
    })
    const manualStudent = await newStudent(browser, {
      label: `perf-manual-${sampleNumber}`,
    })

    try {
      const studentPage = student.page
      await studentPage.goto('/search')
      await studentPage.getByRole('combobox', { name: 'Cari lokasi' }).fill('tidak-ada-audit')
      await measure(sampleNumber, 'submit search', async () => {
        await studentPage.getByRole('button', { name: 'Cari', exact: true }).click()
        await expect(studentPage.getByText('Tidak ada kos yang cocok')).toBeVisible()
      })

      await studentPage.goto(`/kos/${owner.kosId}`)
      await studentPage.getByRole('button', { name: 'Ajukan Sewa' }).click()
      await studentPage.getByLabel('Pekerjaan atau kegiatan utama').fill('Mahasiswa performa')
      await measure(sampleNumber, 'submit application', async () => {
        await studentPage.getByRole('button', { name: 'Kirim Pengajuan' }).click()
        await expect(
          studentPage.getByRole('heading', { name: 'Pengajuan Terkirim' }),
        ).toBeVisible()
      })

      const ownerPage = owner.page
      await ownerPage.goto(`/owner/dashboard?kos=${owner.kosId}&tab=tindakan`)
      const applicationCard = ownerPage
        .getByTestId('owner-application')
        .filter({ hasText: 'Mahasiswa performa' })
      await applicationCard.getByRole('button', { name: 'Terima' }).click()
      await measure(sampleNumber, 'approve application', async () => {
        await ownerPage
          .getByRole('dialog')
          .getByRole('button', { name: 'Terima Pengajuan' })
          .click()
        await expect(applicationCard).toHaveCount(0)
      })

      await studentPage.goto('/my-kos')
      const tenancyCard = studentPage
        .getByTestId('tenancy-card')
        .filter({ hasText: owner.kosName })
      await measure(sampleNumber, 'start mock payment', async () => {
        await tenancyCard.getByRole('button', { name: 'Bayar Sekarang' }).click()
        await expect(
          studentPage.getByRole('button', { name: 'Selesaikan Pembayaran' }),
        ).toBeVisible()
      })

      await measure(sampleNumber, 'settle mock payment', async () => {
        await studentPage.getByRole('button', { name: 'Selesaikan Pembayaran' }).click()
        await expect(tenancyCard).toHaveAttribute('data-status', 'ACTIVE')
      })

      await hold(owner, manualStudent, owner.rooms[1].id)
      await ownerPage.goto(`/owner/dashboard?kos=${owner.kosId}`)
      const roomNumber = owner.rooms[1].roomNumber
      const row = ownerPage.getByRole('row').filter({ hasText: `Kamar ${roomNumber}` })
      await row.getByRole('button', { name: `Tandai Lunas Kamar ${roomNumber}` }).click()

      const dialog = ownerPage.getByRole('dialog')
      const label = await dialog.getByText(/Ketik jumlah yang diterima/).first().textContent()
      const amount = label?.match(/Rp\s*([\d.]+)/)?.[1].replace(/\./g, '')

      if (!amount) {
        throw Error('Amount not available')
      }

      await dialog.getByLabel(/Ketik jumlah yang diterima/).fill(amount)
      await measure(sampleNumber, 'mark cash paid', async () => {
        await dialog.getByRole('button', { name: 'Catat Lunas' }).click()
        await expect(row.getByText('Lunas', { exact: true })).toBeVisible()
      })
    } finally {
      await owner.ctx.close()
      await student.ctx.close()
      await manualStudent.ctx.close()
    }
  }
})
