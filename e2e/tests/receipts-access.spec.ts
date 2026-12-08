import type { Page } from '@playwright/test'

import { expect, test } from './fixtures'
import {
  expectHttpErrors,
  heldRoom,
  newContext,
  newOwnerWorld,
  newStudent,
  sessionCompleted,
  sql,
  trpcPost,
  watch,
  webhook,
  type HeldRoom,
} from './seams'

test.skip(
  !!process.env.BASE_URL,
  'needs the e2e hooks and database, which only the local e2e server provides',
)

const RECEIPT_NO = /^KB\/\d{4}\/\d{2}\/\d{4}$/
const FIRST_INVOICE = 1_525_000
const WIB_OFFSET_HOURS = 7
const MS_PER_HOUR = 3_600_000

async function createCashPaidReceipt(browser: Parameters<typeof heldRoom>[0], label: string) {
  const held = await heldRoom(browser, { label })
  const receipt = await trpcPost<{ receiptNumber: number; receiptNo: string }>(
    held.owner.ctx,
    'payment.recordManual',
    {
      kosId: held.owner.kosId,
      invoiceId: held.invoiceId,
      method: 'CASH',
      confirmedAmount: FIRST_INVOICE,
    },
  )

  return { held, ...receipt }
}

const closeHeldWorld = (held: HeldRoom, ...extraActors: { ctx: { close(): Promise<void> } }[]) =>
  Promise.all([
    held.owner.ctx.close(),
    held.student.ctx.close(),
    ...extraActors.map((actor) => actor.ctx.close()),
  ])

async function expectReceipt(
  page: Page,
  receiptNumber: number,
  held: HeldRoom,
  receiptNo: string,
) {
  await page.goto(`/kuitansi/${receiptNumber}`)

  await expect(page.getByTestId('kuitansi-no')).toHaveText(RECEIPT_NO)
  await expect(page.getByTestId('kuitansi-no')).toHaveText(receiptNo)
  await expect(page.getByText(held.owner.kosName).first()).toBeVisible()
  await expect(page.getByText('Penguji E2E').first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Cetak / Simpan PDF' })).toBeVisible()
}

test(
  'the payer and the kos owner can open the receipt, with a KB/YYYY/MM/NNNN number',
  async ({ browser, problems }) => {
    const { held, receiptNumber, receiptNo } = await createCashPaidReceipt(browser, 'rcpt-ok')
    watch(held.student.page, problems)
    watch(held.owner.page, problems)

    try {
      await test.step('payer', () =>
        expectReceipt(held.student.page, receiptNumber, held, receiptNo),
      )
      await test.step('owner', () =>
        expectReceipt(held.owner.page, receiptNumber, held, receiptNo),
      )

      await test.step('the number is year/month of payment plus the receipt sequence', async () => {
        const [{ paidAt }] = await sql<{ paidAt: Date }>(
          'SELECT "paidAt" FROM "Payment" WHERE "receiptNo" = $1',
          [receiptNumber],
        )
        const wib = new Date(paidAt.getTime() + WIB_OFFSET_HOURS * MS_PER_HOUR).toISOString()
        expect(receiptNo).toBe(
          `KB/${wib.slice(0, 4)}/${wib.slice(5, 7)}/${String(receiptNumber).padStart(4, '0')}`,
        )
      })

      expectHttpErrors(problems)
    } finally {
      await closeHeldWorld(held)
    }
  },
)

test(
  'everyone else is refused or asked to sign in, and unknown or unpaid numbers read as not found',
  async ({ browser, problems }) => {
    const { held, receiptNumber } = await createCashPaidReceipt(browser, 'rcpt-deny')
    const stranger = await newStudent(browser, { label: 'rcpt-stranger' })
    const otherOwner = await newOwnerWorld(browser, { label: 'rcpt-owner2', rooms: 1 })
    const visitor = await newContext(browser)
    const unpaid = await heldRoom(browser, { label: 'rcpt-unpaid' })

    for (const page of [stranger.page, otherOwner.page, visitor.page, held.student.page]) {
      watch(page, problems)
    }

    try {
      const attempt = await trpcPost<{ paymentId: string }>(unpaid.student.ctx, 'payment.start', {
        invoiceId: unpaid.invoiceId,
      })
      const [{ receiptNo: attemptNumber }] = await sql<{ receiptNo: number }>(
        'SELECT "receiptNo" FROM "Payment" WHERE id = $1',
        [attempt.paymentId],
      )

      const unauthorizedActors = [
        ['another student', stranger.page],
        ['another owner', otherOwner.page],
      ] as const

      for (const [who, page] of unauthorizedActors) {
        await test.step(`${who} is refused`, async () => {
          await page.goto(`/kuitansi/${receiptNumber}`)
          await expect(
            page.getByRole('heading', { name: 'Kuitansi tidak ditemukan' }),
          ).toBeVisible()
          await expect(
            page.getByText('Kuitansi tidak ditemukan atau bukan milik akun ini.'),
          ).toBeVisible()
          await expect(page.getByRole('link', { name: 'Kembali ke Kos Saya' })).toBeVisible()
          await expect(page.getByTestId('kuitansi-no')).toHaveCount(0)
        })
      }

      await test.step('a signed-out visitor is asked to sign in', async () => {
        await visitor.page.goto(`/kuitansi/${receiptNumber}`)
        await expect(
          visitor.page.getByRole('heading', { name: 'Masuk untuk Melihat Kuitansi' }),
        ).toBeVisible()
        await expect(
          visitor.page.getByText(
            'Kuitansi hanya dapat dibuka oleh penyewa yang membayar dan pemilik kosnya.',
          ),
        ).toBeVisible()
        await visitor.page
          .getByRole('main')
          .getByRole('button', { name: 'Masuk', exact: true })
          .click()
        await expect(visitor.page).toHaveURL(/[/]masuk[?]next=/)
      })

      await test.step(
        'an unknown number and an unpaid attempt read the same as not found',
        async () => {
          for (const invalidNumber of [999_999_999, attemptNumber]) {
            await held.student.page.goto(`/kuitansi/${invalidNumber}`)
            await expect(
              held.student.page.getByRole('heading', { name: 'Kuitansi tidak ditemukan' }),
            ).toBeVisible()
            await expect(
              held.student.page.getByText('Kuitansi tidak ditemukan atau bukan milik akun ini.'),
            ).toBeVisible()
          }

          await held.student.page.goto('/kuitansi/abc')
          await expect(held.student.page.getByText('Nomor kuitansi tidak valid.')).toBeVisible()
        },
      )

      expectHttpErrors(problems, 403, 404)
    } finally {
      await closeHeldWorld(held, stranger, otherOwner, visitor, unpaid.owner, unpaid.student)
    }
  },
)

test(
  'printing hides the site chrome and the download button but keeps the receipt',
  async ({ browser, problems }) => {
    const { held, receiptNumber } = await createCashPaidReceipt(browser, 'rcpt-print')
    const { page } = held.student
    watch(page, problems)

    try {
      await page.goto(`/kuitansi/${receiptNumber}`)
      const chrome = page.locator('header').first()
      const downloadButton = page.getByRole('button', { name: 'Cetak / Simpan PDF' })
      await expect(chrome).toBeVisible()
      await expect(downloadButton).toBeVisible()

      await page.emulateMedia({ media: 'print' })
      await expect(chrome).toBeHidden()
      await expect(downloadButton).toBeHidden()
      await expect(page.getByTestId('kuitansi-no')).toBeVisible()
      await expect(page.getByText(held.owner.kosName).first()).toBeVisible()

      await page.emulateMedia({ media: 'screen' })
      await expect(downloadButton).toBeVisible()
      expectHttpErrors(problems)
    } finally {
      await closeHeldWorld(held)
    }
  },
)

test(
  'a paid receipt has the full kuitansi anatomy and prints without chrome or a stamp over the signature',
  async ({ browser, problems }) => {
    const { held, receiptNumber } = await createCashPaidReceipt(browser, 'rcpt-anatomy')
    const { page } = held.student
    watch(page, problems)

    try {
      await page.goto(`/kuitansi/${receiptNumber}`)
      const paper = page.locator('article.kuitansi-paper')
      await expect(
        paper.getByRole('heading', { level: 1, name: 'KUITANSI PEMBAYARAN SEWA' }),
      ).toBeVisible()
      await expect(paper.getByText('Telah terima dari')).toBeVisible()
      await expect(paper.getByText('Untuk pembayaran')).toBeVisible()
      await expect(paper.getByText(/Rupiah$/).first()).toBeVisible()
      await expect(paper.getByText('Disahkan secara elektronik via KoBo')).toBeVisible()

      await test.step('fields are a description list', async () => {
        expect(await paper.locator('dl').count()).toBeGreaterThanOrEqual(2)
        await expect(paper.locator('dl dt', { hasText: 'Telah terima dari' })).toHaveCount(1)
        await expect(paper.locator('dl dd').first()).toContainText('Penguji E2E')
      })

      await test.step(
        'print: no nav or footer, and the amount box does not overlap the signature',
        async () => {
          await page.emulateMedia({ media: 'print' })
          await expect(page.locator('header').first()).toBeHidden()
          await expect(page.locator('nav:visible')).toHaveCount(0)
          await expect(page.locator('footer:visible')).toHaveCount(0)

          const stampBox = await page.locator('.kuitansi-rpbox').boundingBox()
          const signatureBox = await page.locator('.kuitansi-sign').boundingBox()
          if (!stampBox || !signatureBox) {
            throw new Error('Expected receipt amount box and signature to have bounding boxes')
          }

          const overlapsHorizontally =
            stampBox.x < signatureBox.x + signatureBox.width &&
            signatureBox.x < stampBox.x + stampBox.width
          const overlapsVertically =
            stampBox.y < signatureBox.y + signatureBox.height &&
            signatureBox.y < stampBox.y + stampBox.height
          const hasOverlap = overlapsHorizontally && overlapsVertically
          expect(hasOverlap, 'amount box vs signature').toBe(false)

          await page.emulateMedia({ media: 'screen' })
        },
      )

      expectHttpErrors(problems)
    } finally {
      await closeHeldWorld(held)
    }
  },
)

test(
  'an unpaid invoice has no receipt and says it appears after full payment',
  async ({ browser, problems }) => {
    const held = await heldRoom(browser, { label: 'rcpt-unpaid2' })
    const { page } = held.student
    watch(page, problems)

    try {
      const attempt = await trpcPost<{ paymentId: string }>(held.student.ctx, 'payment.start', {
        invoiceId: held.invoiceId,
      })
      const [{ receiptNo }] = await sql<{ receiptNo: number }>(
        'SELECT "receiptNo" FROM "Payment" WHERE id = $1',
        [attempt.paymentId],
      )

      await page.goto(`/kuitansi/${receiptNo}`)
      await expect(
        page.getByText('Kuitansi tidak ditemukan atau bukan milik akun ini.'),
      ).toBeVisible()
      await expect(page.getByTestId('kuitansi-no')).toHaveCount(0)
      expectHttpErrors(problems, 404)
    } finally {
      await closeHeldWorld(held)
    }
  },
)

const METHODS = [
  { provider: 'MANUAL', label: 'Tunai, dicatat oleh pemilik' },
  { provider: 'MOCK', label: 'Pembayaran online KoBo' },
  { provider: 'XENDIT', label: 'Pembayaran online terverifikasi (Xendit)' },
] as const

for (const { provider, label } of METHODS) {
  test(`a ${provider} payment's kuitansi says "${label}"`, async ({ browser, problems }) => {
    const held = await heldRoom(browser, {
      label: `rcpt-${provider.toLowerCase()}`,
      demo: provider === 'MOCK',
    })
    const { page, ctx } = held.student
    watch(page, problems)

    try {
      let receiptNumber: number

      if (provider === 'MANUAL') {
        const recorded = await trpcPost<{ receiptNumber: number }>(
          held.owner.ctx,
          'payment.recordManual',
          {
            kosId: held.owner.kosId,
            invoiceId: held.invoiceId,
            method: 'CASH',
            confirmedAmount: FIRST_INVOICE,
          },
        )
        receiptNumber = recorded.receiptNumber
      } else {
        const started = await trpcPost<{ paymentId: string }>(ctx, 'payment.start', {
          invoiceId: held.invoiceId,
        })

        if (provider === 'MOCK') {
          await trpcPost(ctx, 'payment.simulate', { paymentId: started.paymentId })
        } else {
          const webhookResponse = await webhook(
            page.request,
            sessionCompleted(started.paymentId, FIRST_INVOICE),
          )
          expect(webhookResponse.json.result).toBe('SETTLED')
        }

        const [receiptRow] = await sql<{ receiptNo: number }>(
          'SELECT "receiptNo" FROM "Payment" WHERE id = $1',
          [started.paymentId],
        )
        receiptNumber = receiptRow.receiptNo

        const [row] = await sql<{ provider: string; status: string }>(
          'SELECT provider, status FROM "Payment" WHERE id = $1',
          [started.paymentId],
        )
        expect(row).toEqual({ provider, status: 'PAID' })
      }

      await page.goto(`/kuitansi/${receiptNumber}`)
      await expect(page.getByTestId('kuitansi-no')).toHaveText(RECEIPT_NO)
      await expect(page.getByText(label)).toBeVisible()
      expectHttpErrors(problems)
    } finally {
      await closeHeldWorld(held)
    }
  })
}
