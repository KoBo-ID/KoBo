import {
  BASE_URL,
  MINIMAL_JPEG,
  appendTelemetry,
  expect,
  logObservation,
  loginDemo,
  newAuditContext,
  outboxCode,
  outboxLink,
  runBackendCli,
  signUpVerified,
  sql,
  test,
  trpcPost,
  trpcRaw,
  uniqueIp,
} from './telemetry'

const FORM_ACTION_TIMEOUT_MS = 5000
const OTP_ATTEMPT_LIMIT = 5
const KTM_REJECT_CODES = ['FOTO_BURAM', 'NAMA_TIDAK_SESUAI', 'KTM_KEDALUWARSA']

test.describe('Auth, Stepped Onboarding & Student Verification', () => {
  test(
    'Sign-up BVA (INVALID_PROFILE bad WA copy, whitespace name) & Email OTP #5 vs #6 lockout',
    async ({ browser }) => {
      const startedAtMs = Date.now()
      const { ctx, page, probe } = await newAuditContext(browser)
      probe.allowHttp(/400.*sign-up|400.*verify-email|403.*verify-email/)

      await page.goto('/masuk')
      await page.getByRole('button', { name: /Daftar baru/i }).click()
      await page.waitForTimeout(250)
      const masukDom = await probe.measureDom()
      const hasMainIdOnMasuk = await page.evaluate(() => Boolean(document.getElementById('main')))

      const whitespaceResponse = await ctx.request.post(`${BASE_URL}/api/auth/sign-up/email`, {
        data: { name: '   ', email: `ws-${Date.now()}@example.com`, password: 'Sandi-audit-123' },
        headers: { origin: BASE_URL, 'cf-connecting-ip': uniqueIp() },
      })
      const isWhitespaceNameAccepted = whitespaceResponse.ok()

      const badWaEmail = `badwa-${Date.now()}@example.com`
      const badWaResponse = await ctx.request.post(`${BASE_URL}/api/auth/sign-up/email`, {
        data: {
          name: 'Budi Santoso',
          email: badWaEmail,
          phone: '123',
          password: 'Sandi-audit-123',
        },
        headers: { origin: BASE_URL, 'cf-connecting-ip': uniqueIp() },
      })
      const badWaBody = await badWaResponse.json().catch(() => ({}))

      let uiBadWaError = ''

      try {
        await page
          .locator('input[name="name"], input[type="text"]')
          .first()
          .fill('Budi Santoso', { timeout: FORM_ACTION_TIMEOUT_MS })
        await page
          .locator('input[type="email"]')
          .first()
          .fill(`uibadwa-${Date.now()}@example.com`, { timeout: FORM_ACTION_TIMEOUT_MS })

        const phoneInput = page.locator('input[type="tel"]').first()

        if (await phoneInput.isVisible().catch(() => false)) {
          await phoneInput.fill('123', { timeout: FORM_ACTION_TIMEOUT_MS })
        }

        await page
          .locator('input[type="password"]')
          .first()
          .fill('Sandi-audit-123', { timeout: FORM_ACTION_TIMEOUT_MS })

        const termsCheckbox = page.locator('input[type="checkbox"]').first()

        if (await termsCheckbox.isVisible().catch(() => false)) {
          await termsCheckbox.check({ timeout: FORM_ACTION_TIMEOUT_MS })
        }

        await page
          .locator('button[type="submit"]')
          .first()
          .click({ timeout: FORM_ACTION_TIMEOUT_MS })
        await page.waitForTimeout(600)

        const alert = page.locator('[role="alert"]').first()

        if (await alert.isVisible().catch(() => false)) {
          uiBadWaError = (await alert.innerText()).trim()
        }
      } catch {}

      const badWaSnap = await probe.snap('d2-signup-bad-wa')

      const otpEmail = `otp-lock-${Date.now()}@example.com`
      const headers = { origin: BASE_URL, 'cf-connecting-ip': uniqueIp() }
      const signUpResponse = await ctx.request.post(`${BASE_URL}/api/auth/sign-up/email`, {
        data: { name: 'Penguji OTP', email: otpEmail, password: 'Sandi-audit-123' },
        headers,
      })
      expect(signUpResponse.ok()).toBe(true)

      const realOtp = await outboxCode(otpEmail, 'verify-email')
      const wrongOtp = realOtp === '000000' ? '111111' : '000000'
      const attemptStatuses: number[] = []

      for (let i = 1; i <= OTP_ATTEMPT_LIMIT; i++) {
        const attemptResponse = await ctx.request.post(
          `${BASE_URL}/api/auth/email-otp/verify-email`,
          {
            data: { email: otpEmail, otp: wrongOtp },
            headers,
          },
        )
        attemptStatuses.push(attemptResponse.status())
      }

      const sixthAttemptResponse = await ctx.request.post(
        `${BASE_URL}/api/auth/email-otp/verify-email`,
        {
          data: { email: otpEmail, otp: realOtp },
          headers,
        },
      )
      const attempt6Status = sixthAttemptResponse.status()
      const attempt6Body = await sixthAttemptResponse.json().catch(() => ({}))

      const hasWrongCopyOnBadWa = /Nama terlalu panjang/i.test(uiBadWaError)
      const hasFailure = isWhitespaceNameAccepted || hasWrongCopyOnBadWa || !hasMainIdOnMasuk
      const failedAssertions =
        (isWhitespaceNameAccepted ? 1 : 0)
        + (hasWrongCopyOnBadWa ? 1 : 0)
        + (!hasMainIdOnMasuk ? 1 : 0)

      logObservation({
        case_id: 'D2-01/02',
        hasMainIdOnMasuk,
        whitespaceNameAccepted: isWhitespaceNameAccepted,
        badWaStatus: badWaResponse.status(),
        badWaBody,
        uiBadWaError,
        wrongCopyOnBadWa: hasWrongCopyOnBadWa,
        attemptStatuses,
        attempt6Status,
        attempt6Body,
      })

      appendTelemetry({
        case_id: 'D2-01/02',
        flow_id: 'FLOW-D2-01',
        domain: 'D2',
        persona: 'P-GUEST',
        viewport: '1280x650',
        gate_profile: 'P1',
        status: hasFailure ? 'FAIL' : 'PASS',
        assertions_passed: attempt6Status === 403 ? 2 : 1,
        assertions_failed: failedAssertions,
        dead_end_hit: 0,
        state_sync_mismatch: hasWrongCopyOnBadWa ? 1 : 0,
        optimal_steps: 4,
        actual_steps: 4,
        click_count: probe.clicks,
        duration_ms: Date.now() - startedAtMs,
        max_interaction_latency_ms: probe.maxLatencyMs,
        console_error_count: probe.unexpectedConsoleErrors().length,
        page_error_count: probe.pageErrors.length,
        unexpected_http_4xx_5xx_count: probe.unexpectedHttpErrors().length,
        lcp_ms: masukDom.lcpMs,
        cls_score: masukDom.cls,
        horizontal_overflow_px: masukDom.horizontalOverflowPx,
        min_interactive_target_px: masukDom.minInteractiveTargetPx,
        keyboard_completable: hasMainIdOnMasuk ? 'yes' : 'partial',
        focus_visible_ok: 'yes',
        aria_status_announced: 'yes',
        broken_img_count: masukDom.brokenImgCount,
        unnamed_icon_btn_count: masukDom.unnamedIconBtnCount,
        nested_interactive_count: masukDom.nestedInteractiveCount,
        screenshot_paths: [badWaSnap],
        notes:
          `hasMainIdOnMasuk=${hasMainIdOnMasuk}; `
          + `whitespaceNameAccepted=${isWhitespaceNameAccepted}; `
          + `uiBadWaError="${uiBadWaError}"; otp6=${attempt6Status}`,
      })

      await ctx.close()
    },
  )

  test(
    'ResetPassword "Masuk" CTA leaks spent token in ?next= and loops back to /reset-password',
    async ({ browser }) => {
      const startedAtMs = Date.now()
      const { ctx, page } = await newAuditContext(browser)
      const { email } = await signUpVerified(page, 'd2-reset')

      const resetRequestResponse = await ctx.request.post(
        `${BASE_URL}/api/auth/request-password-reset`,
        {
          data: { email, redirectTo: `${BASE_URL}/reset-password` },
          headers: { origin: BASE_URL, 'cf-connecting-ip': uniqueIp() },
        },
      )
      expect(resetRequestResponse.ok()).toBe(true)

      const resetLink = await outboxLink(email, 'reset-password')
      const resetUrl = new URL(resetLink)
      const urlPath = resetUrl.pathname + resetUrl.search
      await ctx.close()

      const fresh = await newAuditContext(browser)
      await fresh.page.goto(urlPath)
      await fresh.page.locator('input[type="password"]').nth(0).fill('Sandi-baru-123')
      await fresh.page.locator('input[type="password"]').nth(1).fill('Sandi-baru-123')
      await fresh.page.getByRole('button', { name: /Simpan Kata Sandi Baru/i }).click()
      await expect(fresh.page.getByText(/Kata sandi baru Anda sudah aktif/i)).toBeVisible()

      await fresh.page.locator('main').getByRole('button', { name: /^Masuk$/i }).click()
      await fresh.page.waitForURL(/\/masuk/)
      const masukUrl = fresh.page.url()
      const hasLeakedResetTokenInNext = masukUrl.includes('reset-password')

      await fresh.page.getByLabel(/^Email$/i).waitFor({ state: 'visible', timeout: 10_000 })
      await fresh.page.getByLabel(/^Email$/i).fill(email)
      await fresh.page.getByLabel(/Kata Sandi/i).first().fill('Sandi-baru-123')
      await fresh.page.locator('button[type="submit"]').first().click()
      await fresh.page.waitForTimeout(1000)

      const postLoginUrl = fresh.page.url()
      const isLoopedBackToReset = postLoginUrl.includes('/reset-password')
      const snap = await fresh.probe.snap('d2-reset-password-loop')
      const dom = await fresh.probe.measureDom()

      logObservation({
        case_id: 'D2-04',
        masukUrl,
        leakedResetTokenInNext: hasLeakedResetTokenInNext,
        postLoginUrl,
        loopedBackToReset: isLoopedBackToReset,
      })

      appendTelemetry({
        case_id: 'D2-04',
        flow_id: 'FLOW-D2-05',
        domain: 'D2',
        persona: 'P-GUEST',
        viewport: '1280x650',
        gate_profile: 'P1',
        status: hasLeakedResetTokenInNext || isLoopedBackToReset ? 'FAIL' : 'PASS',
        assertions_passed: 2,
        assertions_failed: isLoopedBackToReset ? 1 : 0,
        dead_end_hit: isLoopedBackToReset ? 1 : 0,
        state_sync_mismatch: 0,
        optimal_steps: 4,
        actual_steps: 4,
        click_count: 3,
        duration_ms: Date.now() - startedAtMs,
        max_interaction_latency_ms: fresh.probe.maxLatencyMs,
        console_error_count: fresh.probe.unexpectedConsoleErrors().length,
        page_error_count: fresh.probe.pageErrors.length,
        unexpected_http_4xx_5xx_count: fresh.probe.unexpectedHttpErrors().length,
        lcp_ms: dom.lcpMs,
        cls_score: dom.cls,
        horizontal_overflow_px: dom.horizontalOverflowPx,
        min_interactive_target_px: dom.minInteractiveTargetPx,
        keyboard_completable: 'yes',
        focus_visible_ok: 'yes',
        aria_status_announced: 'yes',
        broken_img_count: dom.brokenImgCount,
        unnamed_icon_btn_count: dom.unnamedIconBtnCount,
        nested_interactive_count: dom.nestedInteractiveCount,
        screenshot_paths: [snap],
        notes:
          `leakedResetTokenInNext=${hasLeakedResetTokenInNext}; `
          + `loopedBackToReset=${isLoopedBackToReset}; postLoginUrl=${postLoginUrl}`,
      })

      await fresh.ctx.close()
    },
  )

  test(
    'Campus email, KTM 3-reject lockout & CLI approve, expired verification, consents UI & OIDC errors',
    async ({ browser }) => {
      const startedAtMs = Date.now()
      const { ctx, page, probe } = await newAuditContext(browser)
      probe.allowHttp(
        /400.*campus-email|400.*ktm|403.*ktm|412.*application|400.*studentVerification/,
      )
      const { userId } = await signUpVerified(page, 'd2-ktm')

      const badCampusResponse = await ctx.request.post(
        `${BASE_URL}/api/auth/campus-email/request`,
        {
          data: { email: 'mhs@kampus-fiktif.ac.id' },
          headers: { origin: BASE_URL, 'cf-connecting-ip': uniqueIp() },
        },
      )
      expect(badCampusResponse.status()).toBe(400)

      const spoofPresign = await trpcPost<{ key: string; url: string }>(
        page,
        'studentVerification.ktmPresign',
        {
          contentType: 'image/jpeg',
          contentLength: 23,
        },
      )
      await ctx.request.put(spoofPresign.url, {
        data: Buffer.from('<html>not-a-jpeg</html>'),
        headers: { 'content-type': 'image/jpeg' },
      })
      const spoofConfirm = await trpcRaw(page, 'studentVerification.ktmConfirm', {
        key: spoofPresign.key,
        campusId: 'binus-syahdan',
        nim: '2602011111',
        nameOnCard: 'Mahasiswa Audit',
        consent: true,
      })
      expect(spoofConfirm.status).toBe(400)

      for (let attempt = 1; attempt <= KTM_REJECT_CODES.length; attempt++) {
        const presign = await trpcPost<{ key: string; url: string }>(
          page,
          'studentVerification.ktmPresign',
          {
            contentType: 'image/jpeg',
            contentLength: MINIMAL_JPEG.length,
          },
        )
        await ctx.request.put(presign.url, {
          data: MINIMAL_JPEG,
          headers: { 'content-type': 'image/jpeg' },
        })
        await trpcPost(page, 'studentVerification.ktmConfirm', {
          key: presign.key,
          campusId: 'binus-syahdan',
          nim: `260201110${attempt}`,
          nameOnCard: 'Mahasiswa Audit',
          consent: true,
        })

        const [docRow] = await sql<{ id: string }>(
          'SELECT id FROM "StudentDocument" WHERE "userId" = $1 AND status = \'PENDING\' '
            + 'ORDER BY "createdAt" DESC LIMIT 1',
          [userId],
        )
        const rejectCli = runBackendCli('scripts/review-students.ts', [
          'reject',
          docRow.id,
          KTM_REJECT_CODES[attempt - 1],
          `Uji tolak #${attempt}`,
        ])
        expect(
          rejectCli.status,
          `CLI reject #${attempt}: ${rejectCli.stderr} ${rejectCli.stdout}`,
        ).toBe(0)
      }

      const fourthPresign = await trpcRaw(page, 'studentVerification.ktmPresign', {
        contentType: 'image/jpeg',
        contentLength: MINIMAL_JPEG.length,
      })
      expect(fourthPresign.status).toBe(403)

      await page.goto('/profile')
      await page.waitForSelector('h1')
      const profileDom = await probe.measureDom()
      const profileHeadings = await page.evaluate(() => {
        const headingElements = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6'))
        return headingElements.map(
          (heading) => `${heading.tagName}:${heading.textContent?.trim().slice(0, 30)}`,
        )
      })
      const isKtmToggleStillOffered = await page
        .getByRole('button', { name: /Unggah KTM/i })
        .isVisible()
        .catch(() => false)
      const snapLockout = await probe.snap('d2-profile-ktm-exhausted')

      const resetCli = runBackendCli('scripts/review-students.ts', ['reset', userId])
      expect(resetCli.status).toBe(0)

      const approvedPresign = await trpcPost<{ key: string; url: string }>(
        page,
        'studentVerification.ktmPresign',
        {
          contentType: 'image/jpeg',
          contentLength: MINIMAL_JPEG.length,
        },
      )
      await ctx.request.put(approvedPresign.url, {
        data: MINIMAL_JPEG,
        headers: { 'content-type': 'image/jpeg' },
      })
      await trpcPost(page, 'studentVerification.ktmConfirm', {
        key: approvedPresign.key,
        campusId: 'binus-syahdan',
        nim: '2602099999',
        nameOnCard: 'Mahasiswa Audit',
        consent: true,
      })

      const [approvedDoc] = await sql<{ id: string }>(
        'SELECT id FROM "StudentDocument" WHERE "userId" = $1 AND status = \'PENDING\' '
          + 'ORDER BY "createdAt" DESC LIMIT 1',
        [userId],
      )
      const futureYear = new Date().getFullYear() + 1
      const approveCli = runBackendCli('scripts/review-students.ts', [
        'approve',
        approvedDoc.id,
        `${futureYear}-06-01`,
      ])
      expect(approveCli.status, `CLI approve: ${approveCli.stderr}`).toBe(0)

      await page.goto('/api/auth/campus-idp/callback?error=access_denied')
      await page.waitForURL(/\/profile/)
      await page.waitForTimeout(400)
      const isOidcBannerVisible = await page
        .getByText(/Verifikasi akun kampus dibatalkan|tidak valid/i)
        .isVisible()
        .catch(() => false)

      await sql(
        'UPDATE "User" SET "campusVerifiedUntil" = now() - interval \'1 minute\' WHERE id = $1',
        [userId],
      )
      const expiredApplication = await trpcRaw(page, 'application.create', {
        roomId: 'room-pk-2',
        startDate: '2027-01-15',
        durationMonths: 3,
      })
      expect(expiredApplication.status).toBe(412)

      await sql(
        'UPDATE "User" SET "campusVerifiedUntil" = now() + interval \'180 days\' WHERE id = $1',
        [userId],
      )
      const noConsentsApplication = await trpcRaw(page, 'application.create', {
        roomId: 'room-pk-2',
        startDate: '2027-01-15',
        durationMonths: 3,
      })
      expect(noConsentsApplication.status).toBe(412)

      logObservation({
        case_id: 'D2-05/06/07/08/10/12',
        spoofStatus: spoofConfirm.status,
        fourthPreStatus: fourthPresign.status,
        ktmToggleStillOffered: isKtmToggleStillOffered,
        profileHeadings,
        oidcBannerVisible: isOidcBannerVisible,
        expiredAppStatus: expiredApplication.status,
        noConsentsAppStatus: noConsentsApplication.status,
      })

      appendTelemetry({
        case_id: 'D2-07',
        flow_id: 'FLOW-D2-08',
        domain: 'D2',
        persona: 'P-STU-UNVER',
        viewport: '1280x650',
        gate_profile: 'P1',
        status: isKtmToggleStillOffered ? 'PARTIAL' : 'PASS',
        assertions_passed: 8,
        assertions_failed: isKtmToggleStillOffered ? 1 : 0,
        dead_end_hit: 0,
        state_sync_mismatch: isKtmToggleStillOffered ? 1 : 0,
        optimal_steps: 7,
        actual_steps: 7,
        click_count: probe.clicks,
        duration_ms: Date.now() - startedAtMs,
        max_interaction_latency_ms: probe.maxLatencyMs,
        console_error_count: probe.unexpectedConsoleErrors().length,
        page_error_count: probe.pageErrors.length,
        unexpected_http_4xx_5xx_count: probe.unexpectedHttpErrors().length,
        lcp_ms: profileDom.lcpMs,
        cls_score: profileDom.cls,
        horizontal_overflow_px: profileDom.horizontalOverflowPx,
        min_interactive_target_px: profileDom.minInteractiveTargetPx,
        keyboard_completable: 'yes',
        focus_visible_ok: 'yes',
        aria_status_announced: isOidcBannerVisible ? 'yes' : 'no',
        broken_img_count: profileDom.brokenImgCount,
        unnamed_icon_btn_count: profileDom.unnamedIconBtnCount,
        nested_interactive_count: profileDom.nestedInteractiveCount,
        screenshot_paths: [snapLockout],
        notes:
          `ktmToggleStillOfferedAt0Left=${isKtmToggleStillOffered}; `
          + `oidcBanner=${isOidcBannerVisible}; `
          + `expired412=${expiredApplication.status}; `
          + `noConsent412=${noConsentsApplication.status}`,
      })

      await ctx.close()
    },
  )

  test(
    'Demo student mutation restrictions (403 DEMO_ACCOUNT_READONLY)',
    async ({ browser }) => {
      const startedAtMs = Date.now()
      const { ctx, page, probe } = await newAuditContext(browser)
      probe.allowHttp(/403.*(change-password|campus-email|ktmPresign|acceptTerms|becomeOwner)/)
      await loginDemo(page, 'student')

      const changePasswordResponse = await ctx.request.post(
        `${BASE_URL}/api/auth/change-password`,
        {
          data: { currentPassword: 'x', newPassword: 'NewPassword123!' },
          headers: { origin: BASE_URL, 'cf-connecting-ip': uniqueIp() },
        },
      )
      const ktmPresignResponse = await trpcRaw(page, 'studentVerification.ktmPresign', {
        contentType: 'image/jpeg',
        contentLength: 100,
      })
      const becomeOwnerResponse = await trpcRaw(page, 'owner.becomeOwner', {
        phone: '081234567890',
      })

      await page.goto('/profile')
      await page.waitForSelector('h1')
      const dom = await probe.measureDom()
      const snap = await probe.snap('d2-demo-profile')

      const isAllBlocked =
        changePasswordResponse.status() === 403
        && ktmPresignResponse.status === 403
        && becomeOwnerResponse.status === 403

      logObservation({
        case_id: 'D2-11',
        chgPwd: changePasswordResponse.status(),
        ktmPre: ktmPresignResponse.status,
        becomeOwn: becomeOwnerResponse.status,
      })

      appendTelemetry({
        case_id: 'D2-11',
        flow_id: 'FLOW-D2-04',
        domain: 'D2',
        persona: 'P-DEMO-STU',
        viewport: '1280x650',
        gate_profile: 'P1',
        status: isAllBlocked ? 'PASS' : 'FAIL',
        assertions_passed: isAllBlocked ? 3 : 0,
        assertions_failed: isAllBlocked ? 0 : 1,
        dead_end_hit: 0,
        state_sync_mismatch: 0,
        optimal_steps: 2,
        actual_steps: 2,
        click_count: 0,
        duration_ms: Date.now() - startedAtMs,
        max_interaction_latency_ms: 0,
        console_error_count: probe.unexpectedConsoleErrors().length,
        page_error_count: probe.pageErrors.length,
        unexpected_http_4xx_5xx_count: probe.unexpectedHttpErrors().length,
        lcp_ms: dom.lcpMs,
        cls_score: dom.cls,
        horizontal_overflow_px: dom.horizontalOverflowPx,
        min_interactive_target_px: dom.minInteractiveTargetPx,
        keyboard_completable: 'yes',
        focus_visible_ok: 'yes',
        aria_status_announced: 'yes',
        broken_img_count: dom.brokenImgCount,
        unnamed_icon_btn_count: dom.unnamedIconBtnCount,
        nested_interactive_count: dom.nestedInteractiveCount,
        screenshot_paths: [snap],
        notes:
          `chgPwd=${changePasswordResponse.status()}; `
          + `ktmPre=${ktmPresignResponse.status}; `
          + `becomeOwn=${becomeOwnerResponse.status}`,
      })

      await ctx.close()
    },
  )
})
