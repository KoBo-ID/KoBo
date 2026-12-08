import { writeFileSync } from 'node:fs'

import { apply, newOwnerWorld, newStudent } from '../tests/seams'
import { expect, type Locator, type Page, test } from './safe-fixtures'

const MAX_TAB_PRESSES = 100
const ARTIFACTS_DIR = 'notes/analysis/2026-10-27-workflow/artifacts'
const REPORT_PATH = `${ARTIFACTS_DIR}/focus-styles.json`

interface FocusStyleSnapshot {
  outlineStyle: string
  outlineWidth: string
  outlineColor: string
  boxShadow: string
  borderColor: string
  backgroundColor: string
  focusVisible: boolean
}

interface FocusObservation {
  label: string
  before: FocusStyleSnapshot
  after: FocusStyleSnapshot
}

function readFocusStyle(target: Locator): Promise<FocusStyleSnapshot> {
  return target.evaluate((element) => {
    const computedStyle = getComputedStyle(element)
    return {
      outlineStyle: computedStyle.outlineStyle,
      outlineWidth: computedStyle.outlineWidth,
      outlineColor: computedStyle.outlineColor,
      boxShadow: computedStyle.boxShadow,
      borderColor: computedStyle.borderColor,
      backgroundColor: computedStyle.backgroundColor,
      focusVisible: element.matches(':focus-visible'),
    }
  })
}

async function observeFocusStyle(
  page: Page,
  target: Locator,
  label: string,
  observations: FocusObservation[],
) {
  await expect(target).toBeVisible()
  const before = await readFocusStyle(target)

  for (let i = 0; i < MAX_TAB_PRESSES; i++) {
    const isFocused = await target.evaluate((element) => element === document.activeElement)
    if (isFocused) {
      break
    }
    await page.keyboard.press('Tab')
  }

  await expect(target).toBeFocused()
  const after = await readFocusStyle(target)
  await target.screenshot({ path: `${ARTIFACTS_DIR}/focus-${label}.png` })
  observations.push({ label, before, after })
}

test('focus presentation on priority controls', async ({ page, browser }) => {
  const observations: FocusObservation[] = []
  await page.goto('/masuk')
  await observeFocusStyle(page, page.getByLabel('Email'), 'login-email', observations)

  const owner = await newOwnerWorld(browser, { label: 'audit-focus-owner', rooms: 1 })
  const student = await newStudent(browser, { label: 'audit-focus-student' })

  try {
    await student.page.goto(`/checkout/${owner.kosId}?room=${owner.rooms[0].id}`)
    await observeFocusStyle(
      student.page,
      student.page.getByLabel('Pekerjaan atau kegiatan utama'),
      'application-field',
      observations,
    )

    await apply(student, owner.rooms[0].id, { occupation: 'Mahasiswa focus' })
    await owner.page.goto(`/owner/dashboard?kos=${owner.kosId}&tab=tindakan`)
    const approveButton = owner.page
      .getByTestId('owner-application')
      .filter({ hasText: 'Mahasiswa focus' })
      .getByRole('button', { name: 'Terima' })
    await observeFocusStyle(owner.page, approveButton, 'owner-approve', observations)

    writeFileSync(REPORT_PATH, JSON.stringify(observations, null, 2))
  } finally {
    await owner.ctx.close()
    await student.ctx.close()
  }
})
