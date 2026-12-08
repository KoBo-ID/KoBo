import type { Browser, Page } from '@playwright/test'

import { signUpVerified } from '../tests/accounts'
import { expect } from '../tests/fixtures'
import { newContext, sql, trpcPost } from '../tests/seams'

export * from '../tests/seams'

const OWNER_PHONE = '081234567890'

export async function signUpVerifiedOwner(browser: Browser, label: string) {
  const { ctx, page } = await newContext(browser)
  const email = await signUpVerified(page, label)
  const [{ id: userId }] = await sql<{ id: string }>(
    'SELECT id FROM "User" WHERE email = $1',
    [email],
  )
  await trpcPost(page, 'owner.becomeOwner', { phone: OWNER_PHONE })
  await sql(
    `UPDATE "OwnerProfile" SET "approvedAt" = now(), "verificationStatus" = 'DISETUJUI' WHERE "userId" = $1`,
    [userId],
  )
  return { ctx, page, email, userId }
}

export async function unnamedControls(page: Page) {
  return page.evaluate(() => {
    const nameOf = (element: Element) => {
      const ariaLabel = element.getAttribute('aria-label')?.trim()
      if (ariaLabel) {
        return ariaLabel
      }

      const labelledBy = element.getAttribute('aria-labelledby')
      const labelIds = labelledBy ? labelledBy.split(/\s+/) : []
      const hasLabelText = labelIds.some((labelId) =>
        document.getElementById(labelId)?.textContent?.trim(),
      )
      if (hasLabelText) {
        return 'labelledby'
      }

      if ((element.textContent ?? '').trim()) {
        return 'text'
      }
      if (element.getAttribute('title')?.trim()) {
        return 'title'
      }
      if (element.querySelector('img[alt]:not([alt=""])')) {
        return 'img'
      }
      return ''
    }

    const isVisible = (element: Element) => {
      const box = (element as HTMLElement).getBoundingClientRect()
      const computed = getComputedStyle(element)
      const hasSize = box.width > 0 && box.height > 0
      return hasSize && computed.visibility !== 'hidden' && computed.display !== 'none'
    }

    const controls = [...document.querySelectorAll('button, a[href], [role="button"]')]
    const unnamed = controls.filter((element) => isVisible(element) && !nameOf(element))
    return unnamed.map((element) => element.outerHTML.slice(0, 160))
  })
}

export { expect }
