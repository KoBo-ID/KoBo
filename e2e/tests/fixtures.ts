import { test as base, expect, type Page } from '@playwright/test'

export const test = base.extend<{ problems: string[] }>({
  problems: [
    async ({ page }, use) => {
      const problems: string[] = []
      page.on('console', (message) => {
        if (message.type() === 'error') {
          problems.push(`console: ${message.text()}`)
        }
      })
      page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`))
      await use(problems)
      expect(problems, 'console errors / uncaught exceptions').toEqual([])
    },
    { auto: true },
  ],
})

export { expect }

export async function loginAs(page: Page, persona: 'student' | 'owner') {
  const baseURL = test.info().project.use.baseURL as string
  const clientIp = `10.88.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`
  const response = await page.context().request.post('/api/auth/demo-login', {
    data: { as: persona },
    headers: { origin: new URL(baseURL).origin, 'cf-connecting-ip': clientIp },
  })
  expect(response.ok(), `demo login as ${persona}`).toBe(true)
}
