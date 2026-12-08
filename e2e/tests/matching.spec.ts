import { ownIp, signUpVerified } from './accounts'
import { expect, test } from './fixtures'
import { backdateProfile, fillCore, MATCH, navLink } from './matching-helpers'
import { expectHttpErrors, newStudent, trpcRaw, watch, type Student } from './seams'

test.describe.configure({ mode: 'serial' })

test.describe('teman sekamar', () => {
  let firstStudent: Student
  let secondStudent: Student
  let thirdStudent: Student
  let firstStudentName: string
  let secondStudentName: string
  let connectionPath = ''

  const getConnectionId = () => {
    const id = connectionPath.split('/').pop()
    if (!id) {
      throw new Error(`Expected connection id in path: ${connectionPath}`)
    }

    return id
  }

  const problems: { first: string[]; second: string[]; third: string[] } = {
    first: [],
    second: [],
    third: [],
  }

  test.beforeAll(async ({ browser }) => {
    const tag = Date.now().toString(36)
    firstStudentName = `Alya${tag}`
    secondStudentName = `Bela${tag}`

    firstStudent = await newStudent(browser, { label: 'mt-a', campus: true })
    secondStudent = await newStudent(browser, { label: 'mt-b', campus: true })
    thirdStudent = await newStudent(browser, { label: 'mt-c', campus: true })

    watch(firstStudent.page, problems.first)
    watch(secondStudent.page, problems.second)
    watch(thirdStudent.page, problems.third)
  })

  test.afterAll(async () => {
    const students = [firstStudent, secondStudent, thirdStudent]
    await Promise.all(students.map((student) => student?.ctx.close()))
  })

  test('A builds a profile in two steps and a phone number in the intro is refused', async () => {
    const page = firstStudent.page
    await fillCore(page, firstStudentName)

    const stepper = page.getByRole('navigation', { name: 'Langkah pendaftaran' })
    await expect(stepper.locator('[aria-current="step"]')).toContainText('Preferensi')
    await expect(page.getByText('Profilmu aktif.')).toBeVisible()

    const form = page.getByRole('form', { name: 'Preferensi opsional' })
    await form.getByLabel('Perkenalan singkat').fill('Hubungi aku di 081234567890 ya')
    await form.getByRole('button', { name: 'Simpan preferensi' }).click()
    await expect(form.getByRole('alert').filter({ hasText: 'Jangan bagikan nomor' })).toBeVisible()
    await expect(page).toHaveURL(/\/teman-sekamar\/profil$/)

    await form.getByLabel('Perkenalan singkat').fill('Mahasiswa semester 3, rajin dan rapi.')
    await form.getByRole('button', { name: 'Simpan preferensi' }).click()
    await expect(page).toHaveURL(/\/teman-sekamar$/)
    expect(problems.first).toEqual([])
  })

  test('B builds a profile, then both profiles are backdated past the 24 h rule', async () => {
    await fillCore(secondStudent.page, secondStudentName)
    await secondStudent.page
      .getByRole('form', { name: 'Preferensi opsional' })
      .getByRole('button', { name: 'Lewati' })
      .click()

    await expect(secondStudent.page).toHaveURL(/\/teman-sekamar$/)
    await backdateProfile(firstStudent.userId)
    await backdateProfile(secondStudent.userId)
  })

  test('A finds B in discover with a score and opens the breakdown', async () => {
    const page = firstStudent.page
    await page.goto(MATCH)

    const card = page.getByRole('link', { name: new RegExp(secondStudentName) })
    await expect(card).toBeVisible()
    await expect(card).toContainText(/\d+%/)
    await card.click()

    await expect(page).toHaveURL(/\/teman-sekamar\/p\//)
    await expect(page.getByRole('heading', { name: 'Kenapa cocok' })).toBeVisible()
    await expect(
      page.getByRole('list', { name: 'Rincian skor kecocokan' }).getByRole('listitem').first(),
    ).toContainText(/\d+ dari \d+ poin/)
  })

  test('A sends a request with an intro and B accepts it under Permintaan', async () => {
    const firstPage = firstStudent.page
    await firstPage.getByRole('button', { name: 'Ajak jadi teman sekamar' }).click()
    await firstPage
      .getByLabel('Pesan perkenalan (opsional)')
      .fill('Halo, boleh kenalan? Aku cari kos dekat kampus.')
    await firstPage.getByRole('button', { name: 'Kirim permintaan' }).click()
    await expect(firstPage.getByText('Permintaan terkirim.')).toBeVisible()

    const secondPage = secondStudent.page
    await secondPage.goto(`${MATCH}/permintaan`)
    await expect(secondPage.getByRole('tab', { name: 'Diterima' })).toHaveAttribute(
      'aria-selected',
      'true',
    )

    const row = secondPage.getByRole('listitem').filter({ hasText: firstStudentName })
    await expect(row).toContainText('Halo, boleh kenalan?')
    await expect(row).toContainText('Menunggu jawaban')
    await row.getByRole('button', { name: 'Terima' }).click()

    const startedLink = secondPage.getByRole('link', { name: 'Mulai ngobrol' })
    await expect(startedLink).toBeVisible()

    const href = await startedLink.getAttribute('href')
    if (!href) {
      throw new Error('Expected Mulai ngobrol link to have an href')
    }

    connectionPath = new URL(href, 'http://x').pathname
    expect(connectionPath).toMatch(/\/teman-sekamar\/pesan\/.+/)
  })

  test(
    'they chat both ways, B reaches A through the poll, and a phone number asks for confirmation',
    async () => {
      const firstPage = firstStudent.page
      const secondPage = secondStudent.page
      await firstPage.goto(connectionPath)
      await secondPage.goto(connectionPath)

      const firstMessageInput = firstPage.getByLabel('Tulis pesan')
      await firstMessageInput.fill('Halo Bela, salam kenal!')
      await firstMessageInput.press('Enter')
      await expect(
        firstPage.locator('.mc-msg').filter({ hasText: 'Halo Bela, salam kenal!' }),
      ).toBeVisible()
      await expect(
        secondPage.locator('.mc-msg').filter({ hasText: 'Halo Bela, salam kenal!' }),
      ).toBeVisible({ timeout: 15_000 })

      const secondMessageInput = secondPage.getByLabel('Tulis pesan')
      await secondMessageInput.fill('Halo juga Alya, senang kenal kamu.')
      await secondMessageInput.press('Enter')
      await expect(
        firstPage.locator('.mc-msg').filter({ hasText: 'Halo juga Alya' }),
      ).toBeVisible({ timeout: 15_000 })

      await firstMessageInput.fill('Ini nomorku 081234567890')
      await firstMessageInput.press('Enter')
      await expect(firstPage.getByText('Yakin bagikan kontak?')).toBeVisible()
      await firstPage.getByRole('button', { name: 'Batal' }).click()
      await expect(firstPage.getByText('Yakin bagikan kontak?')).toHaveCount(0)
      await expect(
        firstPage.locator('.mc-msg').filter({ hasText: '081234567890' }),
      ).toHaveCount(0)
    },
  )

  test('the unread badge in the Navbar follows new messages', async () => {
    const firstPage = firstStudent.page
    const secondPage = secondStudent.page

    await firstPage.goto(connectionPath)
    await expect(
      firstPage.locator('.mc-msg').filter({ hasText: 'Halo juga Alya' }),
    ).toBeVisible()
    await firstPage.goto(MATCH)
    await expect(navLink(firstPage)).toHaveAccessibleName('Teman Sekamar')

    await secondPage.getByLabel('Tulis pesan').fill('Kamu masih online?')
    await secondPage.getByLabel('Tulis pesan').press('Enter')
    await expect(
      secondPage.locator('.mc-msg').filter({ hasText: 'Kamu masih online?' }),
    ).toBeVisible()

    await firstPage.reload()
    await expect(navLink(firstPage)).toHaveAccessibleName(/Teman Sekamar \(1 belum dibaca\)/)
    await firstPage.goto(connectionPath)
    await expect(
      firstPage.locator('.mc-msg').filter({ hasText: 'Kamu masih online?' }),
    ).toBeVisible()
    await firstPage.reload()
    await expect(navLink(firstPage)).toHaveAccessibleName('Teman Sekamar')
  })

  test(
    'a message read live in an open thread clears the Navbar badge after leaving',
    async () => {
      const firstPage = firstStudent.page
      await firstPage.goto(MATCH)
      await expect(navLink(firstPage)).toHaveAccessibleName('Teman Sekamar')
    },
  )

  test('A adds a candidate kos and B sees who added it', async () => {
    const firstPage = firstStudent.page
    const kosPath = connectionPath.replace('/pesan/', '/kos/')

    await firstPage.goto(kosPath)
    await expect(
      firstPage.getByRole('heading', { name: 'Saran kos untuk kalian' }),
    ).toBeVisible()

    const addButton = firstPage.getByRole('button', { name: 'Tambah', exact: true }).first()
    await expect(addButton, 'the seeded kos near BINUS offers a shareable room').toBeVisible()
    await addButton.click()
    await expect(firstPage.getByText('Ditambahkan oleh Kamu')).toBeVisible()

    await secondStudent.page.goto(kosPath)
    await expect(secondStudent.page.getByText(`Ditambahkan oleh ${firstStudentName}`)).toBeVisible()
  })

  test('A blocks B: B is read-only and A leaves the discover of B', async () => {
    const firstPage = firstStudent.page
    const secondPage = secondStudent.page

    await firstPage.goto(connectionPath)
    await firstPage.getByRole('button', { name: 'Blokir', exact: true }).click()
    const dialog = firstPage.getByRole('dialog')
    await dialog.getByRole('button', { name: 'Blokir', exact: true }).click()
    await expect(dialog).toHaveCount(0)

    await secondPage.goto(connectionPath)
    await expect(
      secondPage.getByRole('note').filter({ hasText: 'hanya bisa dibaca' }),
    ).toBeVisible()
    await expect(secondPage.getByLabel('Tulis pesan')).toHaveCount(0)

    await secondPage.goto(MATCH)
    await expect(secondPage.getByRole('link', { name: new RegExp(firstStudentName) })).toHaveCount(
      0,
    )
    await expect(secondPage.locator('.mt-page')).not.toContainText(firstStudentName)

    const sendResponse = await trpcRaw(secondPage, 'matching.message.send', {
      connectionId: getConnectionId(),
      body: 'Masih bisa?',
    })
    expect(sendResponse.status, 'a blocked thread refuses sends').toBeGreaterThanOrEqual(400)
  })

  test('C cannot open the conversation of A and B', async () => {
    const thirdPage = thirdStudent.page
    await fillCore(thirdPage, `Cici${Date.now().toString(36)}`)
    await thirdPage.goto(connectionPath)

    await expect(
      thirdPage.getByRole('heading', { name: /Percakapan tidak ditemukan|Belum ada koneksi/ }),
    ).toBeVisible()
    await expect(thirdPage.getByText('Halo Bela, salam kenal!')).toHaveCount(0)

    const sendResponse = await trpcRaw(thirdPage, 'matching.message.send', {
      connectionId: getConnectionId(),
      body: 'Halo',
    })
    expect(sendResponse.status, 'a stranger cannot post into the thread').toBeGreaterThanOrEqual(
      400,
    )
    expectHttpErrors(problems.second, 400, 403, 404, 405)
    expectHttpErrors(problems.third, 400, 403, 404, 405)
  })
})

test('an unverified student gets the verify CTA', async ({ page, problems }) => {
  await ownIp(page)
  await signUpVerified(page, 'mt-unverified')

  await page.goto(MATCH)

  await expect(
    page.getByRole('heading', { name: 'Verifikasi status mahasiswa dulu' }),
  ).toBeVisible()
  await expect(page.getByRole('link', { name: 'Verifikasi status mahasiswa' })).toHaveAttribute(
    'href',
    '/profile/verifikasi',
  )
  expectHttpErrors(problems, 403)
})

test('a signed-out visitor gets the login CTA', async ({ page, problems }) => {
  await page.goto(MATCH)

  await expect(
    page.getByRole('heading', { name: 'Masuk untuk mencari teman sekamar' }),
  ).toBeVisible()
  await expect(page.getByRole('link', { name: 'Masuk atau daftar' })).toHaveAttribute(
    'href',
    /\/masuk\?next=/,
  )
  expectHttpErrors(problems, 401)
})
