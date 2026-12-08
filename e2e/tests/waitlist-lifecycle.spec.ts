import type { Browser, BrowserContext, Page } from '@playwright/test'

import { expect, test } from './fixtures'
import {
  expectHttpErrors,
  expireHold,
  expireOffer,
  heldRoom,
  newOwnerWorld,
  newStudent,
  sql,
  tick,
  trpcPost,
  watch,
  type HeldRoom,
  type Student,
} from './seams'

test.skip(
  Boolean(process.env.BASE_URL),
  'needs the e2e hooks and database, which only the local e2e server provides',
)

const closeAll = (...contexts: BrowserContext[]) =>
  Promise.all(contexts.map((context) => context.close()))

async function getEntryStatus(id: string) {
  const rows = await sql<{ status: string; offeredRoomId: string | null }>(
    'SELECT status, "offeredRoomId" FROM "WaitlistEntry" WHERE id = $1',
    [id],
  )
  return rows[0]
}

async function countOfferMails(to: string) {
  const rows = await sql(
    'SELECT id FROM "EmailOutbox" WHERE "to" = $1 AND template = $2',
    [to, 'waitlist-offer'],
  )
  return rows.length
}

const getToast = (page: Page, text: string) => page.getByText(text)

async function joinWaitlist(student: Student, kosId: string) {
  return trpcPost<{ id: string; position: number }>(student.ctx, 'waitlist.join', {
    kosId,
    roomType: null,
  })
}

async function createFullKos(
  browser: Browser,
  label: string,
  waiterCount: number,
  problems: string[],
) {
  const held = await heldRoom(browser, { label })
  const queue: { student: Student; entryId: string }[] = []

  for (let i = 0; i < waiterCount; i++) {
    const student = await newStudent(browser, { label: `${label}-w${i + 1}` })
    watch(student.page, problems)
    queue.push({ student, entryId: (await joinWaitlist(student, held.owner.kosId)).id })
  }

  watch(held.owner.page, problems)
  const closeAllContexts = () =>
    closeAll(held.owner.ctx, held.student.ctx, ...queue.map((entry) => entry.student.ctx))

  return { held, queue, closeAllContexts }
}

async function offerRoomToFirst(held: HeldRoom, firstEntryId: string, page: Page) {
  await expireHold(held.tenancyId)
  await expect
    .poll(async () => {
      await tick(page, 'waitlist')
      return (await getEntryStatus(firstEntryId)).status
    })
    .toBe('OFFERED')
}

test(
  'a student joins a full kos, sees the position, and leaves the queue',
  async ({ browser, problems }) => {
    const held = await heldRoom(browser, { label: 'wl-join' })
    const firstStudent = await newStudent(browser, { label: 'wl-join-a' })
    const secondStudent = await newStudent(browser, { label: 'wl-join-b' })
    watch(firstStudent.page, problems)
    watch(secondStudent.page, problems)

    try {
      await test.step(
        'the kos page says Kamar Penuh and joining puts the student at #1',
        async () => {
          await firstStudent.page.goto(`/kos/${held.owner.kosId}`)
          const joinCard = firstStudent.page.getByTestId('waitlist-join')
          await expect(joinCard).toContainText('Kamar Penuh')
          await joinCard.getByRole('button', { name: 'Ikut Daftar Tunggu' }).click()
          await expect(
            getToast(
              firstStudent.page,
              'Anda masuk daftar tunggu. Kami kirim email saat kamar tersedia.',
            ),
          ).toBeVisible()
          await expect(firstStudent.page.getByTestId('waitlist-queued')).toContainText(
            'Anda di antrean #1',
          )
          await expect(firstStudent.page.getByTestId('waitlist-queued')).toContainText(
            'Anda punya 24 jam untuk mengajukan sewa.',
          )
        },
      )

      await test.step(
        'a second student is #2, and /my-kos lists the entry with its number',
        async () => {
          const second = await joinWaitlist(secondStudent, held.owner.kosId)
          expect(second.position).toBe(2)
          await secondStudent.page.goto('/my-kos')
          await expect(secondStudent.page.getByTestId('waitlist-entry')).toContainText('Antrean #2')
        },
      )

      await test.step(
        'the first student leaves: the entry is LEFT and the second moves up to #1',
        async () => {
          await firstStudent.page
            .getByTestId('waitlist-queued')
            .getByRole('button', { name: 'Keluar antrean' })
            .click()
          await expect(getToast(firstStudent.page, 'Anda keluar dari daftar tunggu.')).toBeVisible()
          await expect(firstStudent.page.getByTestId('waitlist-join')).toContainText('Kamar Penuh')
          const [{ status }] = await sql<{ status: string }>(
            'SELECT status FROM "WaitlistEntry" WHERE "userId" = $1 AND "kosId" = $2',
            [firstStudent.userId, held.owner.kosId],
          )
          expect(status).toBe('LEFT')
          await secondStudent.page.reload()
          await expect(secondStudent.page.getByTestId('waitlist-entry')).toContainText('Antrean #1')
        },
      )

      await test.step('the leaver finds the entry in the folded history', async () => {
        await firstStudent.page.goto('/my-kos')
        await firstStudent.page.getByText('Riwayat daftar tunggu (1)').click()
        await expect(
          firstStudent.page.getByRole('listitem').filter({ hasText: held.owner.kosName }),
        ).toContainText('Keluar antrean')
      })

      expectHttpErrors(problems)
    } finally {
      await closeAll(held.owner.ctx, held.student.ctx, firstStudent.ctx, secondStudent.ctx)
    }
  },
)

test('a student can queue in five kos at once, not six', async ({ browser, problems }) => {
  const held = await heldRoom(browser, { label: 'wl-limit' })
  const student = await newStudent(browser, { label: 'wl-limit-s' })
  const otherContexts: BrowserContext[] = []
  watch(student.page, problems)

  try {
    for (let i = 0; i < 5; i++) {
      const other = await newOwnerWorld(browser, { label: `wl-limit-o${i}`, rooms: 1 })
      otherContexts.push(other.ctx)
      await sql(
        `INSERT INTO "WaitlistEntry" (id, "kosId", "userId", status, "createdAt") VALUES (gen_random_uuid()::text, $1, $2, 'WAITING', now())`,
        [other.kosId, student.userId],
      )
    }

    await student.page.goto(`/kos/${held.owner.kosId}`)
    await student.page
      .getByTestId('waitlist-join')
      .getByRole('button', { name: 'Ikut Daftar Tunggu' })
      .click()
    await expect(
      getToast(student.page, 'Anda hanya bisa mengantre di 5 kos sekaligus.'),
    ).toBeVisible()
    await expect(student.page.getByTestId('waitlist-queued')).toHaveCount(0)
    const rows = await sql(
      'SELECT id FROM "WaitlistEntry" WHERE "userId" = $1 AND "kosId" = $2',
      [student.userId, held.owner.kosId],
    )
    expect(rows).toHaveLength(0)
    expectHttpErrors(problems, 400)
  } finally {
    await closeAll(held.owner.ctx, held.student.ctx, student.ctx, ...otherContexts)
  }
})

test(
  'an offer arrives with a banner and an email; declining passes it to the next in line',
  async ({ browser, problems }) => {
    const { held, queue, closeAllContexts } = await createFullKos(browser, 'wl-offer', 2, problems)
    const [first, second] = queue
    const room = held.owner.rooms[0]

    try {
      await offerRoomToFirst(held, first.entryId, held.owner.page)

      await test.step('only the first student is offered, by email and in /my-kos', async () => {
        expect(await getEntryStatus(second.entryId)).toMatchObject({ status: 'WAITING' })
        await expect.poll(() => countOfferMails(first.student.email)).toBe(1)
        expect(await countOfferMails(second.student.email)).toBe(0)
        await first.student.page.goto('/my-kos')
        const banner = first.student.page.getByTestId('waitlist-offer')
        await expect(banner).toContainText(`Kamar ${room.roomNumber} ditawarkan untuk Anda`)
        await expect(banner).toContainText('sisa')
        await expect(banner.getByRole('button', { name: 'Ajukan Sewa' })).toBeVisible()
        await expect(banner).toContainText(
          'Tawaran ditahan selama pemilik meninjau pengajuan Anda.',
        )
        await second.student.page.goto('/my-kos')
        await expect(second.student.page.getByTestId('waitlist-entry')).toContainText(
          'Antrean berikutnya',
        )
        await expect(second.student.page.getByTestId('waitlist-entry')).toContainText(
          'Kamar sedang ditawarkan ke pengantre sebelum Anda',
        )
        await expect(second.student.page.getByTestId('waitlist-offer')).toHaveCount(0)
      })

      await test.step(
        'Lewati declines it: the room moves to the second student at once',
        async () => {
          await first.student.page
            .getByTestId('waitlist-offer')
            .getByRole('button', { name: 'Lewati' })
            .click()
          await first.student.page
            .getByRole('dialog', { name: 'Lewati tawaran ini?' })
            .getByRole('button', { name: 'Lewati tawaran' })
            .click()
          await expect(
            getToast(
              first.student.page,
              'Penawaran dilewati. Kamar diteruskan ke antrean berikutnya.',
            ),
          ).toBeVisible()
          expect((await getEntryStatus(first.entryId)).status).toBe('DECLINED')
          expect(await getEntryStatus(second.entryId)).toEqual({
            status: 'OFFERED',
            offeredRoomId: room.id,
          })
          await expect.poll(() => countOfferMails(second.student.email)).toBe(1)
          await second.student.page.reload()
          await expect(second.student.page.getByTestId('waitlist-offer')).toContainText(
            `Kamar ${room.roomNumber} ditawarkan untuk Anda`,
          )
        },
      )

      await test.step('"Ajukan Sewa" opens the checkout for the offered room', async () => {
        await second.student.page
          .getByTestId('waitlist-offer')
          .getByRole('button', { name: 'Ajukan Sewa' })
          .click()
        await expect(second.student.page).toHaveURL(
          new RegExp(`/checkout/${held.owner.kosId}\\?room=${room.id}`),
        )
      })

      expectHttpErrors(problems)
    } finally {
      await closeAllContexts()
    }
  },
)

test('an offer that runs out is passed on by the waitlist pass', async ({ browser, problems }) => {
  const { held, queue, closeAllContexts } = await createFullKos(browser, 'wl-lapse', 2, problems)
  const [first, second] = queue

  try {
    await offerRoomToFirst(held, first.entryId, held.owner.page)
    await expireOffer(first.entryId)

    await expect
      .poll(async () => {
        await tick(held.owner.page, 'waitlist')
        const firstStatus = (await getEntryStatus(first.entryId)).status
        const secondStatus = (await getEntryStatus(second.entryId)).status

        return [firstStatus, secondStatus]
      })
      .toEqual(['EXPIRED', 'OFFERED'])
    await expect.poll(() => countOfferMails(second.student.email)).toBe(1)

    await first.student.page.goto('/my-kos')
    await expect(first.student.page.getByTestId('waitlist-offer')).toHaveCount(0)
    await first.student.page.getByText('Riwayat daftar tunggu (1)').click()
    await expect(
      first.student.page.getByRole('listitem').filter({ hasText: held.owner.kosName }),
    ).toContainText('Penawaran habis')
    expectHttpErrors(problems)
  } finally {
    await closeAllContexts()
  }
})

test('the owner removes a student from the queue', async ({ browser, problems }) => {
  const { held, queue, closeAllContexts } = await createFullKos(browser, 'wl-remove', 2, problems)
  const [first, second] = queue
  const { owner } = held

  try {
    await owner.page.goto(`/owner/kos?kos=${owner.kosId}`)
    const panel = owner.page
      .locator('section.owner-kos')
      .filter({ has: owner.page.getByRole('heading', { name: /Daftar tunggu/ }) })
    await expect(panel.getByRole('heading', { name: /Daftar tunggu\s*2 pengantre/ })).toBeVisible()
    const rows = panel.getByTestId('owner-waitlist-row')
    await expect(rows).toHaveCount(2)
    await expect(rows.nth(0)).toContainText('#1')
    await expect(rows.nth(1)).toContainText('#2')

    await test.step('Hapus asks again before removing', async () => {
      await rows.nth(0).getByRole('button', { name: /^Hapus / }).click()
      await expect(rows.nth(0).getByRole('button', { name: 'Batal' })).toBeVisible()
      await rows.nth(0).getByRole('button', { name: 'Batal' }).click()
      expect((await getEntryStatus(first.entryId)).status).toBe('WAITING')
      await rows.nth(0).getByRole('button', { name: /^Hapus / }).click()
      await rows.nth(0).getByRole('button', { name: /^Hapus / }).click()
      await expect(getToast(owner.page, 'Pengantre dihapus dari daftar tunggu.')).toBeVisible()
    })

    await test.step(
      'the entry is REMOVED, the second student is now #1, and the removed one sees why',
      async () => {
        expect((await getEntryStatus(first.entryId)).status).toBe('REMOVED')
        await expect(
          panel.getByRole('heading', { name: /Daftar tunggu\s*1 pengantre/ }),
        ).toBeVisible()
        await second.student.page.goto('/my-kos')
        await expect(second.student.page.getByTestId('waitlist-entry')).toContainText('Antrean #1')
        await first.student.page.goto('/my-kos')
        await first.student.page.getByText('Riwayat daftar tunggu (1)').click()
        await expect(
          first.student.page.getByRole('listitem').filter({ hasText: owner.kosName }),
        ).toContainText('Dihapus pemilik')
      },
    )

    expectHttpErrors(problems)
  } finally {
    await closeAllContexts()
  }
})
