import { request as playwrightRequest } from '@playwright/test'

import { expect, test } from '../gap/fixtures'
import {
  expectHttpErrors,
  newContext,
  newOwnerWorld,
  newStudent,
  sql,
  trpcGet,
  trpcPost,
  trpcRaw,
  watch,
} from '../gap/helpers'
import { uniqueIp } from './accounts'

test.skip(
  !!process.env.BASE_URL,
  'needs the e2e hooks and database, which only the local e2e server provides',
)

const PASSWORD = 'Sandi-rahasia-123'

test(
  'a sign-in with an external or sign-in-page ?next= stays on the app origin and leaves /masuk',
  async ({ browser, problems }) => {
    const account = await newStudent(browser, { label: 'next-away' })

    try {
      const blockedNextPaths = [
        'https://evil.example/phish',
        '//evil.example/phish',
        '/Masuk',
        '/%6Dasuk',
      ]

      for (const nextPath of blockedNextPaths) {
        const visitor = await newContext(browser)
        watch(visitor.page, problems)

        await visitor.page.goto(`/masuk?next=${encodeURIComponent(nextPath)}`)
        await visitor.page.getByLabel('Email').fill(account.email)
        await visitor.page.getByLabel('Kata Sandi', { exact: true }).fill(PASSWORD)
        await visitor.page.getByRole('button', { name: 'Masuk ke Akun' }).click()

        await expect(visitor.page).not.toHaveURL(/\/(masuk|%6dasuk)/i)
        const currentUrl = new URL(visitor.page.url())
        const expectedOrigin = new URL(test.info().project.use.baseURL as string).origin
        expect(currentUrl.origin).toBe(expectedOrigin)
        await visitor.ctx.close()
      }

      expectHttpErrors(problems)
    } finally {
      await account.ctx.close()
    }
  },
)

test(
  'a state-changing auth call with the session cookie but a foreign Origin is refused and keeps the session',
  async ({ browser }) => {
    const student = await newStudent(browser, { label: 'origin' })

    try {
      const fetchCurrentUser = () =>
        trpcGet<{ user: { email: string } } | null>(student.ctx, 'auth.me')
      const baseOrigin = new URL(test.info().project.use.baseURL as string).origin

      expect((await fetchCurrentUser())?.user.email).toBe(student.email)

      const foreignResponse = await student.ctx.request.post('/api/auth/sign-out', {
        data: {},
        headers: {
          origin: 'https://evil.example',
          'cf-connecting-ip': uniqueIp(),
        },
      })
      expect(foreignResponse.status()).toBeGreaterThanOrEqual(400)
      expect((await fetchCurrentUser())?.user.email).toBe(student.email)

      const ownOriginResponse = await student.ctx.request.post('/api/auth/sign-out', {
        data: {},
        headers: {
          origin: baseOrigin,
          'cf-connecting-ip': uniqueIp(),
        },
      })
      expect(ownOriginResponse.ok()).toBe(true)
    } finally {
      await student.ctx.close()
    }
  },
)

test('a sixth kos is refused and the owner still has five', async ({ browser }) => {
  const owner = await newOwnerWorld(browser, { label: 'cap5', rooms: 1 })

  try {
    const buildKosInput = (kosNumber: number) => ({
      name: `Kos Cap ${kosNumber}`,
      gender: 'CAMPUR',
      address: 'Jl. Cap',
      district: 'Kebayoran Baru',
      city: 'Jakarta Selatan',
      lat: -6.2,
      lng: 106.8,
      electricityType: 'INCLUDED',
      privateAmenities: [],
      sharedAmenities: [],
      studentDiscountAmount: 0,
    })

    for (let kosNumber = 2; kosNumber <= 5; kosNumber++) {
      await trpcPost(owner.page, 'owner.kos.create', buildKosInput(kosNumber))
    }

    const sixthResponse = await trpcRaw(owner.page, 'owner.kos.create', buildKosInput(6))

    expect(sixthResponse.status).toBeGreaterThanOrEqual(400)
    expect(sixthResponse.message).toBeTruthy()
    expect(sixthResponse.message).not.toMatch(/\b(error|limit|too many)\b/i)

    const [{ count }] = await sql<{ count: number }>(
      'SELECT count(*)::int AS count FROM "Kos" WHERE "ownerId" = (SELECT id FROM "OwnerProfile" WHERE "userId" = $1)',
      [owner.userId],
    )
    expect(count).toBe(5)
  } finally {
    await owner.ctx.close()
  }
})

test(
  'sign-up refuses a short password, a malformed email and a duplicate email, and creates no second account',
  async ({ browser, problems }) => {
    const existing = await newStudent(browser, { label: 'dup' })
    const visitor = await newContext(browser)
    const { page } = visitor
    watch(page, problems)

    try {
      await page.goto('/masuk')
      await page.getByRole('button', { name: 'Daftar baru' }).click()
      const form = page.locator('main')
      const submitSignUpForm = async (email: string, password: string) => {
        await form.getByLabel('Nama Lengkap').fill('Calon Penyewa')
        await form.getByLabel('Email').fill(email)
        await form.getByLabel('Kata Sandi', { exact: true }).fill(password)

        const consent = form.getByLabel(/Saya menyetujui/)
        if (!(await consent.isChecked())) {
          await consent.check()
        }

        await form.getByRole('button', { name: 'Daftar Sekarang' }).click()
      }

      expect(await form.getByLabel('Nama Lengkap').getAttribute('maxlength')).toBe('80')

      await submitSignUpForm(`gap-short-${Date.now()}@example.com`, 'pendek')
      const isPasswordTooShort = await form
        .getByLabel('Kata Sandi', { exact: true })
        .evaluate((inputElement: HTMLInputElement) => inputElement.validity.tooShort)
      expect(isPasswordTooShort).toBe(true)

      await submitSignUpForm('bukan-email', PASSWORD)
      const isEmailTypeMismatch = await form
        .getByLabel('Email')
        .evaluate((inputElement: HTMLInputElement) => inputElement.validity.typeMismatch)
      expect(isEmailTypeMismatch).toBe(true)
      await expect(form.getByText(/Masukkan kode 6 digit/)).toHaveCount(0)

      await submitSignUpForm(existing.email, PASSWORD)
      await expect(form.getByText(/Masukkan kode 6 digit/)).toBeVisible()
      await expect(form.getByRole('alert')).toHaveCount(0)
      expect(await sql('SELECT id FROM "User" WHERE email = $1', [existing.email])).toHaveLength(1)
      expect(await sql(`SELECT id FROM "User" WHERE email = 'bukan-email'`)).toHaveLength(0)

      const headers = {
        origin: new URL(test.info().project.use.baseURL as string).origin,
        'cf-connecting-ip': `10.66.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`,
      }
      const shortPasswordResponse = await page.context().request.post('/api/auth/sign-up/email', {
        data: {
          name: 'X Y',
          email: `gap-api-short-${Date.now()}@example.com`,
          password: 'pendek',
        },
        headers,
      })
      expect(shortPasswordResponse.status()).toBeGreaterThanOrEqual(400)

      const malformedEmailResponse = await page.context().request.post('/api/auth/sign-up/email', {
        data: {
          name: 'X Y',
          email: 'bukan-email',
          password: PASSWORD,
        },
        headers,
      })
      expect(malformedEmailResponse.status()).toBeGreaterThanOrEqual(400)
      expect(await sql(`SELECT id FROM "User" WHERE email LIKE 'gap-api-short-%'`)).toHaveLength(0)

      const longNameResponse = await page.context().request.post('/api/auth/sign-up/email', {
        data: {
          name: 'x'.repeat(81),
          email: `gap-api-long-${Date.now()}@example.com`,
          password: PASSWORD,
        },
        headers,
      })
      expect(longNameResponse.status()).toBe(400)
      expect((await longNameResponse.json()).message).toBe(
        'Nama terlalu panjang (maksimal 80 karakter).',
      )
      expect(await sql(`SELECT id FROM "User" WHERE email LIKE 'gap-api-long-%'`)).toHaveLength(0)
      expect(problems.filter((problem) => !/status of 4\d\d/.test(problem))).toEqual([])
      problems.splice(0)
    } finally {
      await Promise.all([existing.ctx.close(), visitor.ctx.close()])
    }
  },
)

test(
  'cookie-less sign-in and sign-up with a foreign Origin are refused; no Origin (curl) is allowed; the session cookie is SameSite Lax',
  async ({ browser, baseURL }) => {
    if (!baseURL) {
      throw new Error('Expected baseURL to be configured')
    }

    const account = await newStudent(browser, { label: 'origin' })
    const api = await playwrightRequest.newContext({ baseURL })
    const buildClientIpHeader = () => ({
      'cf-connecting-ip': `10.67.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`,
    })

    try {
      const credentials = { email: account.email, password: PASSWORD }
      const foreignHeaders = { origin: 'https://evil.example', ...buildClientIpHeader() }

      const foreignSignInResponse = await api.post('/api/auth/sign-in/email', {
        data: credentials,
        headers: foreignHeaders,
      })
      expect(foreignSignInResponse.status()).toBe(403)

      const foreignSignUpEmail = `gap-evil-${Date.now()}@example.com`
      const foreignSignUpResponse = await api.post('/api/auth/sign-up/email', {
        data: {
          name: 'Evil',
          email: foreignSignUpEmail,
          password: PASSWORD,
        },
        headers: foreignHeaders,
      })
      expect(foreignSignUpResponse.status()).toBe(403)
      expect(
        await sql('SELECT id FROM "User" WHERE email = $1', [foreignSignUpEmail]),
      ).toHaveLength(0)

      const crossSiteResponse = await api.post('/api/auth/sign-in/email', {
        data: credentials,
        headers: {
          'sec-fetch-site': 'cross-site',
          'sec-fetch-mode': 'navigate',
          ...buildClientIpHeader(),
        },
      })
      expect(crossSiteResponse.status()).toBe(403)

      const bareResponse = await api.post('/api/auth/sign-in/email', {
        data: credentials,
        headers: buildClientIpHeader(),
      })
      expect(bareResponse.status()).toBe(200)

      const visitor = await newContext(browser)
      try {
        const signInResponse = await visitor.page.context().request.post(
          '/api/auth/sign-in/email',
          {
            data: credentials,
            headers: {
              origin: new URL(baseURL).origin,
              ...buildClientIpHeader(),
            },
          },
        )
        expect(signInResponse.status()).toBe(200)

        const cookies = await visitor.page.context().cookies()
        const sessionCookie = cookies.find((cookie) => /session_token/.test(cookie.name))
        expect(sessionCookie?.sameSite).toBe('Lax')
        expect(sessionCookie?.httpOnly).toBe(true)
      } finally {
        await visitor.ctx.close()
      }
    } finally {
      await api.dispose()
      await account.ctx.close()
    }
  },
)
