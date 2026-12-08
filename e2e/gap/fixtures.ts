import type { Browser, BrowserContext } from '@playwright/test'

import { test as base, expect, loginAs } from '../tests/fixtures'
import { applyFault } from './mutations/faults'

export { expect, loginAs }

type NewContextOptions = Parameters<Browser['newContext']>[0]

export const test = base.extend<{ faulty: void }>({
  faulty: [
    async ({ browser, context }, use) => {
      const fault = process.env.FAULT
      if (!fault) {
        return use()
      }

      await applyFault(context, fault)
      const original = browser.newContext.bind(browser)
      ;(browser as Browser).newContext = (async (options?: NewContextOptions) => {
        const createdContext: BrowserContext = await original(options)
        await applyFault(createdContext, fault)
        return createdContext
      }) as Browser['newContext']

      await use()
      browser.newContext = original
    },
    { auto: true },
  ],
})
