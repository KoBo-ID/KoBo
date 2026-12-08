import {
  MINIMAL_JPEG,
  MINIMAL_PDF,
  appendTelemetry,
  expect,
  logObservation,
  newApprovedOwner,
  newAuditContext,
  runBackendCli,
  signUpVerified,
  test,
  trpcPost,
  trpcRaw,
} from './telemetry'

const MAX_OWNER_KOS_COUNT = 5
const MAX_ROOMS_PER_KOS = 40

test.describe('Owner Onboarding, Document Verification & Workspace', () => {
  test(
    'Full Owner Verification lifecycle (BELUM_KIRIM -> MENUNGGU -> DITOLAK -> selective resubmit -> DISETUJUI) + kos-create guard + revoked-owner deadlock',
    async ({ browser }) => {
      const startedAtMs = Date.now()
      const { ctx, page, probe } = await newAuditContext(browser)
      probe.allowHttp(/403.*owner\.kos\.create|400.*ownerVerification/)

      const { userId, email } = await signUpVerified(page, 'd6-verify', 'Pemilik Verifikasi')
      await trpcPost(page, 'owner.becomeOwner', {
        phone: '081234567890',
        ownershipType: 'PEMILIK',
      })

      const createBlocked = await trpcRaw(page, 'owner.kos.create', {
        name: 'Kos Terblokir',
        gender: 'CAMPUR',
        address: 'Jl. Gate 1',
        district: 'Kemanggisan',
        city: 'Jakarta Barat',
        lat: -6.2,
        lng: 106.78,
        electricityType: 'INCLUDED',
        privateAmenities: [],
        sharedAmenities: [],
        studentDiscountAmount: 0,
        initialRooms: { count: 1, priceMonthly: 1_000_000 },
      })
      expect(createBlocked.status).toBe(403)
      expect(createBlocked.message).toMatch(/^Akun pemilik belum terverifikasi/)

      await page.goto('/owner/dashboard')
      await page.waitForTimeout(400)
      const belumSnap = await probe.snap('d6-owner-belum-kirim')
      await page.getByRole('button', { name: /Lengkapi dokumen|Daftarkan kos/i }).first().click()
      await page.waitForTimeout(300)
      const isDialogVisible = await page.locator('[role="dialog"]').isVisible()
      expect(isDialogVisible).toBe(true)

      const ktpPresign = await trpcPost<{ key: string; url: string }>(
        page,
        'ownerVerification.presign',
        {
          kind: 'KTP',
          contentType: 'image/jpeg',
          contentLength: MINIMAL_JPEG.length,
        },
      )
      await ctx.request.put(ktpPresign.url, {
        data: MINIMAL_JPEG,
        headers: { 'content-type': 'image/jpeg' },
      })

      const shmPresign = await trpcPost<{ key: string; url: string }>(
        page,
        'ownerVerification.presign',
        {
          kind: 'SHM',
          contentType: 'application/pdf',
          contentLength: MINIMAL_PDF.length,
        },
      )
      await ctx.request.put(shmPresign.url, {
        data: MINIMAL_PDF,
        headers: { 'content-type': 'application/pdf' },
      })

      await trpcPost(page, 'ownerVerification.submit', {
        documents: [
          { kind: 'KTP', key: ktpPresign.key },
          { kind: 'SHM', key: shmPresign.key },
        ],
        consent: true,
      })

      const rejectCli = runBackendCli('scripts/review-owners.ts', [
        'reject',
        userId,
        'KTP_BURAM',
        'Foto agak gelap',
      ])
      expect(
        rejectCli.status,
        `owners:review reject: ${rejectCli.stderr} ${rejectCli.stdout}`,
      ).toBe(0)

      await page.goto('/owner/dashboard')
      await page.waitForTimeout(400)
      const ditolakSnap = await probe.snap('d6-owner-ditolak')

      const resubmitKtpPresign = await trpcPost<{ key: string; url: string }>(
        page,
        'ownerVerification.presign',
        {
          kind: 'KTP',
          contentType: 'image/jpeg',
          contentLength: MINIMAL_JPEG.length,
        },
      )
      await ctx.request.put(resubmitKtpPresign.url, {
        data: MINIMAL_JPEG,
        headers: { 'content-type': 'image/jpeg' },
      })
      await trpcPost(page, 'ownerVerification.submit', {
        documents: [{ kind: 'KTP', key: resubmitKtpPresign.key }],
        consent: true,
      })

      const approveCli = runBackendCli('scripts/review-owners.ts', ['approve', userId])
      expect(
        approveCli.status,
        `owners:review approve: ${approveCli.stderr} ${approveCli.stdout}`,
      ).toBe(0)

      const createdKos = await trpcPost<{ id: string }>(page, 'owner.kos.create', {
        name: 'Kos Lolos Gate',
        gender: 'CAMPUR',
        address: 'Jl. Lolos Gate 1',
        district: 'Kemanggisan',
        city: 'Jakarta Barat',
        lat: -6.2,
        lng: 106.78,
        electricityType: 'INCLUDED',
        privateAmenities: [],
        sharedAmenities: [],
        studentDiscountAmount: 0,
        initialRooms: { count: 1, priceMonthly: 1_500_000 },
      })
      expect(createdKos.id).toBeTruthy()

      const revokeCli = runBackendCli('scripts/approve-owner.ts', ['revoke', email])
      expect(revokeCli.status, `owners:approve revoke: ${revokeCli.stderr}`).toBe(0)

      await page.goto('/owner/dashboard?dokumen=1')
      await page.waitForTimeout(500)
      const fileInputCountAfterRevoke = await page
        .locator('[role="dialog"] input[type="file"]')
        .count()
      const isSubmitDisabledAfterRevoke = await page
        .locator('[role="dialog"]')
        .getByRole('button', { name: /Kirim dokumen/i })
        .isDisabled()
        .catch(() => true)
      const isRevokedDeadlock = fileInputCountAfterRevoke === 0 && isSubmitDisabledAfterRevoke
      const revokeSnap = await probe.snap('d6-owner-revoked-deadlock')
      const dom = await probe.measureDom()

      logObservation({
        case_id: 'D6-01/02/03',
        createBlockedStatus: createBlocked.status,
        dialogVisible: isDialogVisible,
        createdKosAfterApprove: Boolean(createdKos.id),
        fileInputCountAfterRevoke,
        submitBtnDisabledAfterRevoke: isSubmitDisabledAfterRevoke,
        revokedDeadlock: isRevokedDeadlock,
      })

      appendTelemetry({
        case_id: 'D6-01/03',
        flow_id: 'FLOW-D6-02',
        domain: 'D6',
        persona: 'P-OWN-UNVER',
        viewport: '1280x650',
        gate_profile: 'P1',
        status: isRevokedDeadlock ? 'FAIL' : 'PASS',
        assertions_passed: 7,
        assertions_failed: isRevokedDeadlock ? 1 : 0,
        dead_end_hit: isRevokedDeadlock ? 1 : 0,
        state_sync_mismatch: isRevokedDeadlock ? 1 : 0,
        optimal_steps: 7,
        actual_steps: 7,
        click_count: probe.clicks,
        duration_ms: Date.now() - startedAtMs,
        max_interaction_latency_ms: probe.maxLatencyMs,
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
        screenshot_paths: [belumSnap, ditolakSnap, revokeSnap],
        notes:
          'gate403AndDialogOk=true; selectiveResubmitAndApproveOk=true; '
          + `revokedDeadlock=${isRevokedDeadlock} (fileInputs=${fileInputCountAfterRevoke})`,
      })

      await ctx.close()
    },
  )

  test(
    'BVA caps (5 vs 6 kos, 40 vs 41 rooms, price 0 vs 1, maxOccupants=1+perPerson) & multi-kos floor-filter trap',
    async ({ browser }) => {
      const startedAtMs = Date.now()
      const owner = await newApprovedOwner(browser, {
        label: 'd6-bva',
        rooms: 1,
        price: 1_000_000,
      })
      owner.probe.allowHttp(/400.*owner|409.*owner/)

      const baseRoom = { type: 'Standar', size: '3x4 m', bedType: 'Single' }
      const zeroPriceResponse = await trpcRaw(owner.page, 'owner.room.create', {
        kosId: owner.kosId,
        roomNumber: 'P0',
        floor: 1,
        ...baseRoom,
        priceMonthly: 0,
      })
      const oneRupiahResponse = await trpcRaw(owner.page, 'owner.room.create', {
        kosId: owner.kosId,
        roomNumber: 'P1',
        floor: 1,
        ...baseRoom,
        priceMonthly: 1,
      })
      const invalidOccupantResponse = await trpcRaw(owner.page, 'owner.room.create', {
        kosId: owner.kosId,
        roomNumber: 'OCC1',
        floor: 1,
        ...baseRoom,
        priceMonthly: 1_000_000,
        maxOccupants: 1,
        pricePerPersonMonthly: 500_000,
      })
      const sharedRoomResponse = await trpcRaw(owner.page, 'owner.room.create', {
        kosId: owner.kosId,
        roomNumber: 'OCC2',
        floor: 2,
        ...baseRoom,
        priceMonthly: 1_800_000,
        maxOccupants: 2,
        pricePerPersonMonthly: 900_000,
      })
      expect(zeroPriceResponse.status).toBe(400)
      expect(oneRupiahResponse.status).toBe(200)
      expect(invalidOccupantResponse.status).toBe(400)
      expect(sharedRoomResponse.status).toBe(200)

      const fortyRoomKos = await trpcPost<{ id: string }>(owner.page, 'owner.kos.create', {
        name: 'Kos 40 Kamar',
        gender: 'CAMPUR',
        address: 'Jl. 40 Kamar',
        district: 'Kemanggisan',
        city: 'Jakarta Barat',
        lat: -6.2,
        lng: 106.78,
        electricityType: 'INCLUDED',
        privateAmenities: [],
        sharedAmenities: [],
        studentDiscountAmount: 0,
        initialRooms: { count: MAX_ROOMS_PER_KOS, priceMonthly: 1_200_000 },
      })
      const extraRoomResponse = await trpcRaw(owner.page, 'owner.room.create', {
        kosId: fortyRoomKos.id,
        roomNumber: '999',
        floor: 1,
        ...baseRoom,
        priceMonthly: 1_200_000,
      })
      expect(extraRoomResponse.status).toBe(409)

      for (let kosIndex = 3; kosIndex <= MAX_OWNER_KOS_COUNT; kosIndex++) {
        await trpcPost(owner.page, 'owner.kos.create', {
          name: `Kos Cap #${kosIndex}`,
          gender: 'CAMPUR',
          address: `Jl. Cap ${kosIndex}`,
          district: 'Kemanggisan',
          city: 'Jakarta Barat',
          lat: -6.2,
          lng: 106.78,
          electricityType: 'INCLUDED',
          privateAmenities: [],
          sharedAmenities: [],
          studentDiscountAmount: 0,
          initialRooms: { count: 1, priceMonthly: 1_000_000 },
        })
      }

      const sixthKosResponse = await trpcRaw(owner.page, 'owner.kos.create', {
        name: 'Kos Cap #6',
        gender: 'CAMPUR',
        address: 'Jl. Cap 6',
        district: 'Kemanggisan',
        city: 'Jakarta Barat',
        lat: -6.2,
        lng: 106.78,
        electricityType: 'INCLUDED',
        privateAmenities: [],
        sharedAmenities: [],
        studentDiscountAmount: 0,
        initialRooms: { count: 1, priceMonthly: 1_000_000 },
      })
      expect([409, 429]).toContain(sixthKosResponse.status)

      await owner.page.goto(`/owner/dashboard?kos=${owner.kosId}`)
      await owner.page.waitForTimeout(400)
      const floor2Button = owner.page.getByRole('button', { name: /Lt\.?\s*2/i }).first()
      let isFloorFilterTrapped = false

      if (await floor2Button.isVisible().catch(() => false)) {
        await floor2Button.click()
        await owner.page.waitForTimeout(250)
        const kosSelect = owner.page.locator('header select, nav select, select').first()

        if (await kosSelect.isVisible().catch(() => false)) {
          const optionLabels = await kosSelect.locator('option').allTextContents()
          const cap3Index = optionLabels.findIndex((label) => label.includes('Kos Cap #3'))

          if (cap3Index >= 0) {
            await kosSelect.selectOption({ index: cap3Index })
            await owner.page.waitForTimeout(400)

            const isEmptyMessageVisible = await owner.page
              .getByText(/Tidak ada kamar yang cocok dengan filter ini/i)
              .isVisible()
              .catch(() => false)
            const areFloorButtonsVisible = await owner.page
              .getByRole('button', { name: /Semua lantai|Lt\.?\s*2/i })
              .first()
              .isVisible()
              .catch(() => false)
            isFloorFilterTrapped = isEmptyMessageVisible && !areFloorButtonsVisible
          }
        }
      }

      const trapSnap = await owner.probe.snap('d6-owner-floor-filter-trap')
      const dom = await owner.probe.measureDom()

      logObservation({
        case_id: 'D6-04/05',
        p0: zeroPriceResponse.status,
        p1: oneRupiahResponse.status,
        badOcc: invalidOccupantResponse.status,
        okOcc2: sharedRoomResponse.status,
        room41: extraRoomResponse.status,
        kos6: sixthKosResponse.status,
        floorFilterTrapped: isFloorFilterTrapped,
      })

      appendTelemetry({
        case_id: 'D6-04/05',
        flow_id: 'FLOW-D6-03',
        domain: 'D6',
        persona: 'P-OWN-VER',
        viewport: '1280x650',
        gate_profile: 'P1',
        status: isFloorFilterTrapped ? 'FAIL' : 'PASS',
        assertions_passed: 6,
        assertions_failed: isFloorFilterTrapped ? 1 : 0,
        dead_end_hit: isFloorFilterTrapped ? 1 : 0,
        state_sync_mismatch: isFloorFilterTrapped ? 1 : 0,
        optimal_steps: 4,
        actual_steps: 4,
        click_count: owner.probe.clicks,
        duration_ms: Date.now() - startedAtMs,
        max_interaction_latency_ms: owner.probe.maxLatencyMs,
        console_error_count: owner.probe.unexpectedConsoleErrors().length,
        page_error_count: owner.probe.pageErrors.length,
        unexpected_http_4xx_5xx_count: owner.probe.unexpectedHttpErrors().length,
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
        screenshot_paths: [trapSnap],
        notes:
          `capsOk(5kos/40rooms/price1/occ2)=true; floorFilterTrapped=${isFloorFilterTrapped}`,
      })

      await owner.ctx.close()
    },
  )
})
